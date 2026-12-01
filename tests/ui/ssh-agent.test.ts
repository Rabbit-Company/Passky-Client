import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";

import type { Account } from "../../src/core/account.ts";
import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { generateSshKey } from "../../src/core/ssh.ts";
import type {
  SshAgent,
  SshAgentKey,
  SshAgentPrompt,
  SshAgentStatus,
} from "../../src/platform/platform.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const password = "correct horse battery staple";
const configLine =
  'Host *\n\tIdentityAgent "/run/user/1000/app/com.rabbitcompany.passky/ssh-agent.sock"\n';

setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;
let root: HTMLElement;
let context: Context;
let platform: ReturnType<typeof testPlatform>;
let agent: ReturnType<typeof fakeAgent>;

function fakeAgent(initial: Partial<SshAgentStatus> = {}) {
  let status: SshAgentStatus = {
    available: true,
    running: true,
    socket: "/run/agent.sock",
    configured: false,
    needsConfig: true,
    pageant: null,
    sandboxed: false,
    keys: 0,
    error: null,
    configLine,
    ...initial,
  };
  const sent: SshAgentKey[][] = [];
  const answers: { id: number; allow: boolean; remember: boolean }[] = [];
  const setups: boolean[] = [];
  let prompt: ((prompt: SshAgentPrompt) => void) | null = null;
  let failSetup = false;

  const api: SshAgent = {
    status: async () => status,
    setKeys: async (keys) => {
      sent.push(keys);
      status = { ...status, keys: keys.length };
      return [];
    },
    attach: async (onPrompt) => void (prompt = onPrompt),
    answer: async (id, allow, remember) =>
      void answers.push({ id, allow, remember }),
    setup: async (enable) => {
      setups.push(enable);
      if (failSetup) throw new Error("read-only");
      status = { ...status, configured: enable };
      return status;
    },
  };

  return {
    api,
    sent,
    answers,
    setups,
    ask: (request: SshAgentPrompt) => prompt!(request),
    failSetup: () => void (failSetup = true),
  };
}

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

const buttonNamed = (scope: ParentNode, name: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) =>
      candidate.textContent?.trim() === name ||
      candidate.getAttribute("aria-label") === name,
  );
const openDialog = () =>
  document.querySelector<HTMLDialogElement>("dialog[open]");
const agentGroup = () =>
  root.querySelector<HTMLElement>("section[aria-label='SSH agent']");

async function start(status: Partial<SshAgentStatus> = {}): Promise<void> {
  agent = fakeAgent(status);
  platform = testPlatform({ name: "app", sshAgent: agent.api });
  context = await startApp(root, platform, "10.0.0");
}

async function signedIn(): Promise<Account> {
  counter += 1;
  const account = await register(
    server.url,
    `agentuser${counter}`,
    `agent${counter}@example.com`,
    password,
    { pins: new KdfPins(memoryStore()), securityKeys: null },
    fast,
  );
  context.setAccount(account);
  context.show({ name: "main", section: "vault" });
  return account;
}

async function addSshKey(
  account: Account,
  name: string,
  withPrivate: boolean,
  passphrase = "",
): Promise<string> {
  const key = await generateSshKey(name);
  await account.add({
    website: name,
    username: "",
    password: passphrase,
    message: "",
    folder: "",
    favorite: false,
    otp: "",
    kind: "ssh-key",
    data: JSON.stringify({
      publicKey: key.publicKey,
      privateKey: withPrivate ? key.privateKey : "",
    }),
  });
  return key.privateKey;
}

beforeAll(async () => {
  if (serverMissing) return;
  server = await startServer();
});

afterAll(async () => {
  if (serverMissing) return;
  await server.stop();
});

beforeEach(() => {
  for (const dialog of document.querySelectorAll("dialog")) dialog.remove();
  root = document.createElement("div");
  document.body.replaceChildren(root);
});

describe.skipIf(serverMissing)("the vault keys given to the agent", () => {
  test("are the unlocked SSH keys that carry a private key", async () => {
    await start();
    const account = await signedIn();
    const privateKey = await addSshKey(
      account,
      "Laptop",
      true,
      "secret phrase",
    );
    await addSshKey(account, "Public only", false);
    await account.add({
      website: "example.com",
      username: "alice",
      password: "hunter22",
      message: "",
      folder: "",
      favorite: false,
      otp: "",
      kind: "login",
      data: "",
    });
    context.show({ name: "main", section: "vault" });

    await until(() => agent.sent.at(-1)?.length === 1);
    expect(agent.sent.at(-1)![0]).toMatchObject({
      name: "Laptop",
      privateKey,
      passphrase: "secret phrase",
    });
  });

  test("are taken back when the vault locks or the user signs out", async () => {
    await start();
    const account = await signedIn();
    await addSshKey(account, "Laptop", true);
    context.show({ name: "main", section: "vault" });
    await until(() => agent.sent.at(-1)?.length === 1);

    account.lock();
    context.show({ name: "locked" });
    await until(() => agent.sent.at(-1)?.length === 0);

    context.setAccount(null);
    expect(agent.sent.at(-1)).toEqual([]);
  });

  test("are sent again only when they change", async () => {
    await start();
    const account = await signedIn();
    await addSshKey(account, "Laptop", true);
    context.show({ name: "main", section: "vault" });
    await until(() => agent.sent.at(-1)?.length === 1);

    const calls = agent.sent.length;
    context.show({ name: "main", section: "generator" });
    context.show({ name: "main", section: "vault" });
    expect(agent.sent.length).toBe(calls);
  });
});

describe.skipIf(serverMissing)("a signing request", () => {
  const request = {
    id: 41,
    key: "Laptop",
    fingerprint: "SHA256:abc",
    program: "git push origin main",
  };

  test("names the program and the key and is allowed with remember", async () => {
    await start();
    agent.ask(request);

    const dialog = openDialog()!;
    expect(dialog.textContent).toContain("Allow SSH access?");
    expect(dialog.textContent).toContain(
      "git push origin main wants to sign in with Laptop.",
    );
    expect(dialog.textContent).toContain("SHA256:abc");

    dialog.querySelector<HTMLButtonElement>("[role=switch]")!.click();
    buttonNamed(dialog, "Allow")!.click();

    await until(() => agent.answers.length === 1);
    expect(agent.answers).toEqual([{ id: 41, allow: true, remember: true }]);
    expect(openDialog()).toBeNull();
  });

  test("is denied when the dialog is dismissed", async () => {
    await start();
    agent.ask({ ...request, program: null });

    const dialog = openDialog()!;
    expect(dialog.textContent).toContain(
      "A program on this computer wants to sign in with Laptop.",
    );
    buttonNamed(dialog, "Cancel")!.click();

    await until(() => agent.answers.length === 1);
    expect(agent.answers).toEqual([{ id: 41, allow: false, remember: false }]);
  });

  test("never remembers a denial", async () => {
    await start();
    agent.ask(request);

    const dialog = openDialog()!;
    dialog.querySelector<HTMLButtonElement>("[role=switch]")!.click();
    buttonNamed(dialog, "Deny")!.click();

    await until(() => agent.answers.length === 1);
    expect(agent.answers).toEqual([{ id: 41, allow: false, remember: false }]);
  });
});

describe.skipIf(serverMissing)("the SSH agent settings", () => {
  test("show how many keys are ready and set up ssh with one click", async () => {
    await start();
    const account = await signedIn();
    await addSshKey(account, "Laptop", true);
    await addSshKey(account, "Server", true);
    context.show({ name: "main", section: "settings" });

    await until(
      () => agentGroup()?.textContent?.includes("2 keys are ready") === true,
    );
    expect(agentGroup()!.textContent).toContain(
      "ssh and git do not use Passky yet.",
    );
    expect(agentGroup()!.textContent).toContain("IdentityAgent");

    buttonNamed(agentGroup()!, "Set up")!.click();
    await until(
      () =>
        agentGroup()?.textContent?.includes("Set up in ~/.ssh/config.") ===
        true,
    );
    expect(agent.setups).toEqual([true]);
    expect(agentGroup()!.textContent).not.toContain("IdentityAgent");

    buttonNamed(agentGroup()!, "Remove")!.click();
    await until(() => buttonNamed(agentGroup()!, "Set up") !== undefined);
    expect(agent.setups).toEqual([true, false]);
  });

  test("offer the lines to copy when the config can not be changed", async () => {
    await start();
    await signedIn();
    agent.failSetup();
    context.show({ name: "main", section: "settings" });

    await until(
      () => buttonNamed(agentGroup() ?? root, "Set up") !== undefined,
    );
    buttonNamed(agentGroup()!, "Set up")!.click();
    await until(
      () =>
        agentGroup()?.textContent?.includes(
          "could not change ~/.ssh/config",
        ) === true,
    );

    buttonNamed(agentGroup()!, "Copy")!.click();
    await until(() => platform.copied.includes(configLine.trim()));
  });

  test("explain that a sandboxed app needs the lines added by hand", async () => {
    await start({ sandboxed: true });
    await signedIn();
    context.show({ name: "main", section: "settings" });

    await until(
      () => agentGroup()?.textContent?.includes("from its sandbox") === true,
    );
    expect(agentGroup()!.textContent).toContain("0 keys are ready");
  });

  test("say when another Passky already runs the agent", async () => {
    await start({ running: false, error: "in-use", configLine: null });
    await signedIn();
    context.show({ name: "main", section: "settings" });

    await until(
      () =>
        agentGroup()?.textContent?.includes("Another Passky window") === true,
    );
    expect(buttonNamed(agentGroup()!, "Set up")).toBeUndefined();
  });

  test("are not shown without an agent", async () => {
    platform = testPlatform();
    context = await startApp(root, platform, "10.0.0");
    await signedIn();
    context.show({ name: "main", section: "settings" });
    await Bun.sleep(50);

    expect(agentGroup()).toBeNull();
  });
});

describe.skipIf(serverMissing)("the SSH agent settings on Windows", () => {
  const windows = {
    socket: "\\\\.\\pipe\\openssh-ssh-agent",
    configured: true,
    needsConfig: false,
    pageant: "running" as const,
    configLine: null,
  };

  test("need no setup for ssh and show the one Git setting and Pageant support", async () => {
    await start(windows);
    await signedIn();
    context.show({ name: "main", section: "settings" });

    await until(
      () =>
        agentGroup()?.textContent?.includes(
          "ssh in Windows finds Passky by itself.",
        ) === true,
    );
    expect(agentGroup()!.textContent).toContain(
      "git config --global core.sshCommand C:/Windows/System32/OpenSSH/ssh.exe",
    );
    expect(agentGroup()!.textContent).toContain("Passky answers as Pageant.");
    expect(buttonNamed(agentGroup()!, "Set up")).toBeUndefined();
    expect(buttonNamed(agentGroup()!, "Remove")).toBeUndefined();

    buttonNamed(agentGroup()!, "Copy")!.click();
    await until(() =>
      platform.copied.includes(
        "git config --global core.sshCommand C:/Windows/System32/OpenSSH/ssh.exe",
      ),
    );
  });

  test("explain how to turn off the Windows agent when it holds the pipe", async () => {
    await start({ ...windows, socket: null, error: "windows-service" });
    await signedIn();
    context.show({ name: "main", section: "settings" });

    await until(
      () =>
        agentGroup()?.textContent?.includes(
          "The SSH agent built into Windows is running",
        ) === true,
    );
    expect(agentGroup()!.textContent).toContain(
      "Stop-Service ssh-agent; Set-Service ssh-agent -StartupType Disabled",
    );
    expect(agentGroup()!.textContent).toContain("Passky answers as Pageant.");
    expect(agentGroup()!.textContent).not.toContain("core.sshCommand");
  });

  test("say when Pageant itself is already running", async () => {
    await start({ ...windows, pageant: "in-use" });
    await signedIn();
    context.show({ name: "main", section: "settings" });

    await until(
      () =>
        agentGroup()?.textContent?.includes("Pageant is already running") ===
        true,
    );
  });

  test("say when Pageant support could not start", async () => {
    await start({ ...windows, pageant: "failed" });
    await signedIn();
    context.show({ name: "main", section: "settings" });

    await until(
      () =>
        agentGroup()?.textContent?.includes(
          "could not start Pageant support",
        ) === true,
    );
    expect(agentGroup()!.textContent).not.toContain(
      "Pageant is already running",
    );
  });

  test("say why nothing works when both are taken", async () => {
    await start({
      ...windows,
      running: false,
      socket: null,
      pageant: "in-use",
      error: "windows-service",
    });
    await signedIn();
    context.show({ name: "main", section: "settings" });

    await until(
      () =>
        agentGroup()?.textContent?.includes("Stop-Service ssh-agent") === true,
    );
    expect(agentGroup()!.textContent).toContain(
      "The SSH agent built into Windows is running",
    );
  });
});
