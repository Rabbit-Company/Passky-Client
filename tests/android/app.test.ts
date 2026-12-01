import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { emptyEntry } from "@rabbit-company/passky-api";

import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { freePort, startServer } from "../support/server.ts";
import {
  PACKAGE,
  Page,
  adb,
  passkyPid,
  shell,
  sleep,
  tapText,
  touchWhenAsked,
  waitForForeground,
  waitForText,
} from "./device.ts";

const enabled = Bun.env.PASSKY_ANDROID_E2E === "1";
const apk = join(
  import.meta.dir,
  "..",
  "..",
  "src-tauri",
  "gen",
  "android",
  "app",
  "build",
  "outputs",
  "apk",
  "universal",
  "debug",
  "app-universal-debug.apk",
);
const password = "Correct-Horse-Battery-Staple-2026!";
const username = `android${Date.now().toString(36)}`;
const services = `${PACKAGE}/${PACKAGE}.PasskyCredentialService`;

setDefaultTimeout(180_000);

let server: Awaited<ReturnType<typeof startServer>>;
let pages: ReturnType<typeof Bun.serve>;
let pagesPort = 0;
let passky: Page;
const reports: Record<string, unknown>[] = [];

const loginPage = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Login test</title>
<style>body{font:20px sans-serif;margin:24px}label{display:block;padding:18px 0}input{font-size:22px;width:100%;padding:12px}</style>
<form><label for="u">Username field</label><input id="u" name="username" autocomplete="username"><label for="p">Password field</label><input id="p" type="password" name="password" autocomplete="current-password"></form>
<script>setInterval(() => fetch("/report", { method: "POST", body: JSON.stringify({ page: "login", username: document.getElementById("u").value, password: document.getElementById("p").value }) }), 500);</script>`;

const passkeyPage = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Passkey test</title>
<style>body{font:20px sans-serif;margin:24px}button{font-size:22px;padding:16px;width:100%;margin:10px 0}</style>
<button id="create">Create passkey</button><button id="get">Sign in with passkey</button>
<script>
const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
const report = (data) => fetch("/report", { method: "POST", body: JSON.stringify({ page: "passkey", ...data }) });
let key = null;
document.getElementById("create").onclick = async () => {
  try {
    const c = await navigator.credentials.create({ publicKey: { rp: { id: "localhost", name: "Local test" }, user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "tester@localhost", displayName: "Local Tester" }, challenge: crypto.getRandomValues(new Uint8Array(32)), pubKeyCredParams: [{ type: "public-key", alg: -7 }], authenticatorSelection: { residentKey: "required", userVerification: "required" } } });
    key = await crypto.subtle.importKey("spki", c.response.getPublicKey(), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    report({ created: b64(c.rawId) });
  } catch (e) { report({ error: e.name + ": " + e.message }); }
};
document.getElementById("get").onclick = async () => {
  try {
    const c = await navigator.credentials.get({ publicKey: { rpId: "localhost", challenge: crypto.getRandomValues(new Uint8Array(32)), userVerification: "required" } });
    const der = new Uint8Array(c.response.signature);
    const part = (o) => { let b = der.slice(o + 2, o + 2 + der[o + 1]); while (b.length > 32 && b[0] === 0) b = b.slice(1); const p = new Uint8Array(32); p.set(b, 32 - b.length); return [p, o + 2 + der[o + 1]]; };
    const [r, n] = part(2); const [s] = part(n); const raw = new Uint8Array(64); raw.set(r, 0); raw.set(s, 32);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", c.response.clientDataJSON));
    const data = new Uint8Array(c.response.authenticatorData.byteLength + 32); data.set(new Uint8Array(c.response.authenticatorData)); data.set(hash, c.response.authenticatorData.byteLength);
    report({ signedIn: b64(c.rawId), valid: key ? await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, raw, data) : null });
  } catch (e) { report({ error: e.name + ": " + e.message }); }
};
</script>`;

function lastReport(page: string): Record<string, unknown> | undefined {
  return reports.filter((report) => report.page === page).at(-1);
}

async function waitForReport(
  page: string,
  check: (report: Record<string, unknown>) => boolean,
  timeout = 30_000,
): Promise<Record<string, unknown>> {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const report = lastReport(page);
    if (report && check(report)) return report;
    await sleep(300);
  }
  throw new Error(
    `No matching report from ${page}: ${JSON.stringify(lastReport(page))}`,
  );
}

async function openPasskyPage(): Promise<Page> {
  passky?.close();
  const started = Date.now();
  while (!passkyPid() && Date.now() - started < 20_000) await sleep(300);
  passky = await Page.open(
    `webview_devtools_remote_${passkyPid()}`,
    freePort(),
  );
  return passky;
}

async function launchPassky(): Promise<Page> {
  shell(`am start -n ${PACKAGE}/.MainActivity`);
  await waitForForeground(PACKAGE);
  return openPasskyPage();
}

const clickButton = (page: Page, text: string) =>
  page.evaluate<boolean>(
    `(() => { const b = [...document.querySelectorAll("button, [role=switch]")].find((c) => c.textContent.trim() === ${JSON.stringify(text)} || c.getAttribute("aria-label") === ${JSON.stringify(text)}); b?.click(); return !!b; })()`,
  );

describe.skipIf(!enabled)("Passky on Android", () => {
  beforeAll(async () => {
    const device =
      adb("devices")
        .split("\n")
        .slice(1)
        .find((line) => line.endsWith("\tdevice")) ?? "";
    if (!device.startsWith("emulator-"))
      throw new Error(
        `Run the Android tests on an emulator only, found: ${device || "nothing"}`,
      );
    if (!existsSync(apk))
      throw new Error(
        "Build the debug APK first: bunx tauri android build --debug --apk --target x86_64",
      );

    server = await startServer();
    if (new URL(server.url).hostname !== "127.0.0.1")
      throw new Error(`Refusing a test server at ${server.url}`);
    pagesPort = freePort();
    pages = Bun.serve({
      hostname: "127.0.0.1",
      port: pagesPort,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/report" && request.method === "POST") {
          reports.push(JSON.parse(await request.text()));
          return new Response("ok");
        }
        return new Response(path === "/passkey" ? passkeyPage : loginPage, {
          headers: { "content-type": "text/html" },
        });
      },
    });

    const serverPort = new URL(server.url).port;
    adb("reverse", `tcp:${serverPort}`, `tcp:${serverPort}`);
    adb("reverse", `tcp:${pagesPort}`, `tcp:${pagesPort}`);

    const account = await register(
      server.url,
      username,
      `${username}@example.com`,
      password,
      { pins: new KdfPins(memoryStore()), securityKeys: null },
      { memory: 19_456, iterations: 2, parallelism: 1 },
    );
    await account.add(
      emptyEntry({
        website: "github.com",
        username: "ana",
        password: "Android-Test-Pass-1",
      }),
    );

    adb("install", "-r", apk);
    shell(`pm clear ${PACKAGE}`);
    for (const [name, value] of [
      ["autofill_service", `${PACKAGE}/${PACKAGE}.PasskyAutofillService`],
      ["credential_service", services],
      ["credential_service_primary", services],
    ] as const) {
      if (shell(`settings get secure ${name}`) !== value)
        shell(`settings put secure ${name} ${value}`);
    }
  });

  afterAll(async () => {
    passky?.close();
    pages?.stop(true);
    await server?.stop();
  });

  test("signs in to the local test server only", async () => {
    const page = await launchPassky();
    await page.waitFor(`document.querySelector("input[name=username]")`);

    const local = `http://127.0.0.1:${new URL(server.url).port}`;
    const chosen = await page.evaluate<string>(`(async () => {
			const fill = (sel, v) => { const e = document.querySelector(sel); e.value = v; e.dispatchEvent(new Event("input", { bubbles: true })); };
			[...document.querySelectorAll("[role=radio]")].find((r) => r.textContent.trim().startsWith("Custom")).click();
			await new Promise((r) => setTimeout(r, 200));
			fill("input[name=server]", ${JSON.stringify(local)});
			const radio = [...document.querySelectorAll("[role=radio]")].find((r) => r.getAttribute("aria-checked") === "true");
			if (!radio?.textContent.trim().startsWith("Custom") || document.querySelector("input[name=server]").value !== ${JSON.stringify(local)}) return "refused";
			fill("input[name=username]", ${JSON.stringify(username)});
			fill("input[name=password]", ${JSON.stringify(password)});
			document.querySelector("form button[type=submit]").click();
			return "submitted";
		})()`);
    expect(chosen).toBe("submitted");

    await sleep(1500);
    await page.evaluate(
      `document.querySelector("dialog[open] form")?.requestSubmit()`,
    );
    await page.waitFor(
      `document.body.textContent.includes("github.com")`,
      60_000,
    );
  });

  test("goes back from an item and a page, then leaves the app", async () => {
    const page = passky;
    await page.evaluate(
      `[...document.querySelectorAll("ul[role=list] li button")].find((b) => b.textContent.includes("github.com")).click()`,
    );
    await page.waitFor(`document.querySelector("article h2")`);
    shell("input keyevent KEYCODE_BACK");
    await page.waitFor(`!document.querySelector("article h2")`);

    await clickButton(page, "Settings");
    await page.waitFor(
      `document.body.textContent.includes("Lock after inactivity")`,
    );
    shell("input keyevent KEYCODE_BACK");
    await page.waitFor(`document.querySelector("input[type=search]")`);

    shell("input keyevent KEYCODE_BACK");
    await sleep(1500);
    expect(
      adb("shell", `dumpsys activity activities | grep -m1 topResumedActivity`),
    ).not.toContain(PACKAGE);
    expect(passkyPid()).not.toBe("");
  });

  test("turns on fingerprint unlock and unlocks with the sensor", async () => {
    const page = await launchPassky();
    await clickButton(page, "Settings");
    await page.waitFor(
      `document.querySelector("[role=switch][aria-label='Unlock with fingerprint']")`,
    );
    await clickButton(page, "Unlock with fingerprint");
    await page.waitFor(
      `document.querySelector("dialog[open] input[name=password]")`,
    );
    await page.evaluate(
      `(() => { const i = document.querySelector("dialog[open] input[name=password]"); i.value = ${JSON.stringify(password)}; i.dispatchEvent(new Event("input", { bubbles: true })); i.form.requestSubmit(); })()`,
    );
    await touchWhenAsked();
    await page.waitFor(
      `document.querySelector("[role=switch][aria-label='Unlock with fingerprint']")?.getAttribute("aria-checked") === "true"`,
    );

    await clickButton(page, "Lock");
    await touchWhenAsked();
    await page.waitFor(`document.querySelector("ul[role=list]")`);
  });

  test("fills a login in Chrome after the fingerprint", async () => {
    shell(
      `am start -a android.intent.action.VIEW -d http://localhost:${pagesPort}/login -p com.android.chrome`,
    );
    await waitForText("Username field");
    await tapText("Username field");
    await tapText("Fill with Passky").catch(() => {
      throw new Error(
        'Chrome did not offer Passky. In Chrome open Settings, Autofill services and choose "Autofill using another service". Chrome turns this off whenever Android switches to another provider.',
      );
    });
    await waitForForeground(PACKAGE);
    await touchWhenAsked();

    const page = await openPasskyPage();
    await page.waitFor(
      `[...document.querySelectorAll("li button")].some((b) => b.textContent.includes("github.com"))`,
    );
    await page.evaluate(
      `[...document.querySelectorAll("li button")].find((b) => b.textContent.includes("github.com")).click()`,
    );

    await waitForReport(
      "login",
      (report) =>
        report.username === "ana" && report.password === "Android-Test-Pass-1",
    );
  });

  test("creates a passkey in Chrome and signs in with a valid signature", async () => {
    shell(
      `am start -a android.intent.action.VIEW -d http://localhost:${pagesPort}/passkey -p com.android.chrome`,
    );
    await tapText("Create passkey");
    await tapText("Continue");
    await waitForForeground(PACKAGE);
    await touchWhenAsked();
    let page = await openPasskyPage();
    await page.waitFor(
      `[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Save passkey")`,
    );
    await clickButton(page, "Save passkey");
    const created = await waitForReport(
      "passkey",
      (report) =>
        typeof report.created === "string" || typeof report.error === "string",
    );
    expect(created.error).toBeUndefined();

    await tapText("Sign in with passkey");
    await tapText("Continue");
    await waitForForeground(PACKAGE);
    await touchWhenAsked();
    page = await openPasskyPage();
    await page.waitFor(
      `[...document.querySelectorAll("button")].some((b) => b.textContent.includes("Local Tester"))`,
    );
    await page.evaluate(
      `[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Local Tester")).click()`,
    );

    const signed = await waitForReport(
      "passkey",
      (report) =>
        typeof report.signedIn === "string" || typeof report.error === "string",
    );
    expect(signed).toMatchObject({ signedIn: created.created, valid: true });
  });
});
