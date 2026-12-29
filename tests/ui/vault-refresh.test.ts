import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { register, signIn } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const password = "correct horse battery staple";

setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;

async function until(check: () => boolean, timeout = 5000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

beforeAll(async () => {
	if (serverMissing) return;
	server = await startServer();
});

afterAll(async () => {
	if (serverMissing) return;
	await server.stop();
});

test.skipIf(serverMissing)("checks the vault as soon as Passky comes back to the front", async () => {
	const pins = new KdfPins(memoryStore());
	const account = await register(server.url, "refreshuser", "refresh@example.com", password, { pins, securityKeys: null }, fast);
	const root = document.createElement("div");
	document.body.replaceChildren(root);
	const context = await startApp(root, testPlatform(), "10.0.0");
	context.setAccount(account);
	context.show({ name: "main", section: "vault" });

	const other = (await signIn(server.url, "refreshuser", password, { pins, securityKeys: null })).account!;
	await other.add(emptyEntry({ website: "changed.example", username: "ana", password: "Secret-changed" }));
	expect(root.textContent).not.toContain("changed.example");

	window.dispatchEvent(new Event("focus"));
	await until(() => root.textContent!.includes("changed.example"));
});
