import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Account } from "../../src/core/account.ts";
import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { LegacyAccount } from "../../src/core/legacy-account.ts";
import { generateSshKey } from "../../src/core/ssh.ts";
import type { FillOutcome } from "../../src/platform/fill.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const password = "correct horse battery staple";
const gpg = Bun.which("gpg");

setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;
let root: HTMLElement;
let context: Context;
let platform: ReturnType<typeof testPlatform>;

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

const buttonNamed = (scope: ParentNode, name: string) =>
	[...scope.querySelectorAll<HTMLButtonElement>("button")].find(
		(candidate) => candidate.textContent?.trim() === name || candidate.getAttribute("aria-label") === name,
	);
const menuItem = (label: string) =>
	[...document.querySelectorAll<HTMLButtonElement>("[role=menu] [role=menuitem]")].find((item) => item.textContent?.trim() === label);
const openDialog = () => document.querySelector<HTMLDialogElement>("dialog[open]")!;
const metaParts = (scope: ParentNode) =>
	[...scope.querySelectorAll("p")]
		.map((line) => [...line.querySelectorAll(":scope > span > span > .truncate")].map((part) => part.textContent))
		.filter((parts) => parts.length > 0);

function set(scope: ParentNode, selector: string, value: string): void {
	const input = scope.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
	input.value = value;
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function signedIn(account?: Account): Promise<Account> {
	counter += 1;
	const owner =
		account ??
		(await register(server.url, `keyuser${counter}`, `key${counter}@example.com`, password, { pins: new KdfPins(memoryStore()), securityKeys: null }, fast));
	context.setAccount(owner);
	context.show({ name: "main", section: "vault" });
	return owner;
}

async function addKey(kind: "SSH key" | "PGP key", fields: Record<string, string>): Promise<HTMLDialogElement> {
	buttonNamed(root, "Add password")!.click();
	menuItem(kind)!.click();
	const dialog = openDialog();
	for (const [name, value] of Object.entries(fields)) set(dialog, `[name=${name}]`, value);
	return dialog;
}

beforeAll(async () => {
	if (serverMissing) return;
	server = await startServer();
});

afterAll(async () => {
	if (serverMissing) return;
	await server.stop();
});

beforeEach(async () => {
	for (const dialog of document.querySelectorAll("dialog")) dialog.remove();
	document.querySelector("[data-menu]")?.remove();
	root = document.createElement("div");
	document.body.replaceChildren(root);
	platform = testPlatform();
	context = await startApp(root, platform, "10.0.0");
});

describe.skipIf(serverMissing)("the new item menu", () => {
	test("offers every item type and closes with Escape", async () => {
		await signedIn();
		const add = buttonNamed(root, "Add password")!;
		add.click();

		expect([...document.querySelectorAll("[role=menuitem]")].map((item) => item.textContent?.trim())).toEqual([
			"Login",
			"SSO login",
			"SSH key",
			"PGP key",
			"Secure note",
			"Payment card",
			"Identity",
		]);
		expect(add.getAttribute("aria-expanded")).toBe("true");

		document.querySelector("[role=menu]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		expect(document.querySelector("[role=menu]")).toBeNull();
		expect(document.activeElement).toBe(add);
	});

	test("is not offered by servers that can not store items", async () => {
		counter += 1;
		const pins = new KdfPins(memoryStore());
		const legacy = await LegacyAccount.register(server.api, `keylegacy${counter}`, `legacy${counter}@example.com`, password, pins, fast);
		await signedIn(legacy);

		buttonNamed(root, "Add password")!.click();
		expect(document.querySelector("[role=menu]")).toBeNull();
		expect(openDialog().querySelector("input[name=website]")).not.toBeNull();
	});
});

describe.skipIf(serverMissing)("SSH keys", () => {
	test("are generated, saved and shown with their fingerprint", async () => {
		const owner = await signedIn();
		const dialog = await addKey("SSH key", { "key-name": "Deploy key" });

		buttonNamed(dialog, "Generate a new SSH key")!.click();
		const keyType = dialog.querySelector<HTMLSelectElement>("select[name=ssh-key-type]")!;
		expect(keyType.value).toBe("mldsa87-p384");
		expect(keyType.options[0]?.value).toBe("mldsa87-p384");
		keyType.value = "ecdsa-p384";
		keyType.dispatchEvent(new Event("change", { bubbles: true }));
		buttonNamed(dialog, "Generate")!.click();
		await until(() => dialog.querySelector<HTMLTextAreaElement>("[name=private-key]")!.value.includes("OPENSSH"));
		expect(dialog.querySelector<HTMLTextAreaElement>("[name=public-key]")!.value).toStartWith("ecdsa-sha2-nistp384 ");

		dialog.querySelector("form")!.requestSubmit();
		await until(() => owner.entries.length === 1);
		expect(owner.entries[0]).toMatchObject({
			website: "Deploy key",
			kind: "ssh-key",
			username: "",
			password: "",
		});

		await until(() => root.textContent?.includes("SSH keys") === true);
		[...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((button) => button.textContent?.includes("Deploy key"))!.click();

		await until(() => root.textContent?.includes("SHA256:") === true);
		expect(metaParts(root)).toContainEqual(["SSH key", "ECDSA P-384"]);
		expect(root.textContent).toContain("no passphrase");
		expect(root.textContent).toContain("Hidden until you confirm it is you");
		expect(root.textContent).not.toContain("OPENSSH PRIVATE KEY");
	});

	test("encrypt generated private keys when a passphrase is entered", async () => {
		const owner = await signedIn();
		const dialog = await addKey("SSH key", { "key-name": "Protected deploy key", passphrase: "my key phrase" });
		buttonNamed(dialog, "Generate a new SSH key")!.click();
		const keyType = dialog.querySelector<HTMLSelectElement>("select[name=ssh-key-type]")!;
		expect(keyType.value).toBe("mldsa87-p384");
		buttonNamed(dialog, "Generate")!.click();
		await until(() => dialog.querySelector<HTMLTextAreaElement>("[name=private-key]")!.value.includes("OPENSSH"));
		expect(dialog.querySelector<HTMLTextAreaElement>("[name=public-key]")!.value).toStartWith("ssh-mldsa87-p384 ");
		dialog.querySelector("form")!.requestSubmit();
		await until(() => owner.entries.length === 1);
		expect(owner.entries[0]!.password).toBe("my key phrase");

		[...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((button) => button.textContent?.includes("Protected deploy key"))!.click();
		await until(() => root.textContent?.includes("SHA256:") === true);
		expect(metaParts(root)).toContainEqual(["SSH key", "ML-DSA-87 + ECDSA P-384"]);
		expect(root.textContent).not.toContain("no passphrase");
	});

	test("get a strong random passphrase from the generator settings, saved with the key", async () => {
		const owner = await signedIn();
		const dialog = await addKey("SSH key", { "key-name": "Generated passphrase key" });
		const passphrase = dialog.querySelector<HTMLInputElement>("[name=passphrase]")!;
		buttonNamed(dialog, "Generate a passphrase")!.click();
		const first = passphrase.value;
		// The default generator settings make 24 characters with letters, digits and symbols.
		expect(first).toHaveLength(24);
		expect(passphrase.type).toBe("text");
		buttonNamed(dialog, "Generate a passphrase")!.click();
		expect(passphrase.value).not.toBe(first);

		buttonNamed(dialog, "Generate a new SSH key")!.click();
		buttonNamed(dialog, "Generate")!.click();
		await until(() => dialog.querySelector<HTMLTextAreaElement>("[name=private-key]")!.value.includes("OPENSSH"));
		dialog.querySelector("form")!.requestSubmit();
		await until(() => owner.entries.length === 1);
		expect(owner.entries[0]!.password).toBe(passphrase.value);
	});

	test("are not saved with a passphrase changed after the key was made", async () => {
		const owner = await signedIn();
		const dialog = await addKey("SSH key", { "key-name": "Changed passphrase key", passphrase: "first phrase" });
		buttonNamed(dialog, "Generate a new SSH key")!.click();
		buttonNamed(dialog, "Generate")!.click();
		await until(() => dialog.querySelector<HTMLTextAreaElement>("[name=private-key]")!.value.includes("OPENSSH"));

		buttonNamed(dialog, "Generate a passphrase")!.click();
		dialog.querySelector("form")!.requestSubmit();
		await until(() => dialog.textContent?.includes("The key was made with another passphrase") === true);
		expect(owner.entries).toHaveLength(0);

		set(dialog, "[name=passphrase]", "first phrase");
		dialog.querySelector("form")!.requestSubmit();
		await until(() => owner.entries.length === 1);
		expect(owner.entries[0]!.password).toBe("first phrase");
	});

	test("show the private key only after the master password", async () => {
		const owner = await signedIn();
		const key = await generateSshKey("laptop");
		const dialog = await addKey("SSH key", {
			"key-name": "Laptop",
			"private-key": key.privateKey,
		});
		dialog.querySelector("form")!.requestSubmit();
		await until(() => owner.entries.length === 1);
		expect(owner.entries[0]!.data).toContain(key.publicKey);

		[...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((button) => button.textContent?.includes("Laptop"))!.click();
		await until(() => buttonNamed(root, "Show") !== undefined);
		buttonNamed(root, "Show")!.click();

		const prompt = openDialog();
		set(prompt, "input[name=password]", "not the master password");
		prompt.querySelector("form")!.requestSubmit();
		await until(() => prompt.textContent?.includes("Master password is incorrect.") === true);
		expect(root.textContent).not.toContain("OPENSSH PRIVATE KEY");

		set(prompt, "input[name=password]", password);
		prompt.querySelector("form")!.requestSubmit();
		await until(() => root.textContent?.includes("BEGIN OPENSSH PRIVATE KEY") === true);
	});

	test("refuse a public key that does not belong to the private key", async () => {
		const owner = await signedIn();
		const first = await generateSshKey("");
		const second = await generateSshKey("");
		const dialog = await addKey("SSH key", {
			"key-name": "Mismatch",
			"private-key": first.privateKey,
			"public-key": second.publicKey,
		});

		dialog.querySelector("form")!.requestSubmit();
		await until(() => dialog.textContent?.includes("do not belong together") === true);
		expect(owner.entries).toHaveLength(0);
	});

	test("copy the public key from the list", async () => {
		const owner = await signedIn();
		const key = await generateSshKey("ci");
		const dialog = await addKey("SSH key", {
			"key-name": "CI",
			"public-key": key.publicKey,
		});
		dialog.querySelector("form")!.requestSubmit();
		await until(() => owner.entries.length === 1);

		await until(() => buttonNamed(root, "Copy public key CI") !== undefined);
		buttonNamed(root, "Copy public key CI")!.click();
		await until(() => platform.copied.includes(key.publicKey));
	});

	test("are not suggested as logins", async () => {
		const owner = await signedIn();
		const key = await generateSshKey("");
		await owner.add({
			website: "burrowgate.org",
			username: "",
			password: "",
			message: "",
			folder: "",
			favorite: false,
			otp: "",
			kind: "ssh-key",
			data: JSON.stringify({ publicKey: key.publicKey, privateKey: "" }),
		});

		const tabRoot = document.createElement("div");
		document.body.replaceChildren(tabRoot);
		const tabContext = await startApp(
			tabRoot,
			testPlatform({
				name: "extension",
				currentTab: async () => ({
					url: "https://burrowgate.org/login",
					fill: async () => "filled" as FillOutcome,
				}),
			}),
			"10.0.0",
		);
		tabContext.setAccount(owner);
		tabContext.show({ name: "main", section: "vault" });
		await Bun.sleep(100);

		expect(tabRoot.textContent).not.toContain("Suggested for");
	});

	test("offers the public key in the popup and sends only that key to the page", async () => {
		const owner = await signedIn();
		const key = await generateSshKey("ci");
		await owner.add({
			website: "CI key",
			username: "",
			password: "",
			message: "",
			folder: "",
			favorite: false,
			otp: "",
			kind: "ssh-key",
			data: JSON.stringify({ publicKey: key.publicKey, privateKey: key.privateKey }),
		});
		const filled: { publicKey: string; host: string }[] = [];
		const tabRoot = document.createElement("div");
		document.body.replaceChildren(tabRoot);
		const close = window.close;
		const closed: boolean[] = [];
		window.close = () => void closed.push(true);
		try {
			const tabContext = await startApp(
				tabRoot,
				testPlatform({
					name: "extension",
					currentTab: async () => ({
						url: "https://autofill.me/form/ssh-key-generator",
						fill: async () => "filled" as FillOutcome,
						hasSshPublicKeyField: async () => true,
						fillSshPublicKey: async (publicKey, host) => (filled.push({ publicKey, host }), "filled" as const),
					}),
				}),
				"10.0.0",
			);
			tabContext.setAccount(owner);
			tabContext.show({ name: "main", section: "vault" });
			await until(() => tabRoot.querySelector("section[aria-label='Fill an SSH public key on autofill.me']") !== null);
			const suggestion = tabRoot.querySelector("section[aria-label='Fill an SSH public key on autofill.me']")!;
			suggestion.querySelector<HTMLButtonElement>("li > button")!.click();
			await until(() => tabRoot.querySelector("article h2")?.textContent === "CI key");
			expect(filled).toHaveLength(0);
			buttonNamed(suggestion, "Fill CI key")!.click();
			await until(() => closed.length === 1);
			expect(filled).toEqual([{ publicKey: key.publicKey.trim(), host: "autofill.me" }]);
			expect(closed).toEqual([true]);
		} finally {
			window.close = close;
		}
	});

	test("opens the SSH key editor from the extension creation tab", async () => {
		const owner = await signedIn();
		const tabRoot = document.createElement("div");
		document.body.replaceChildren(tabRoot);
		const tabContext = await startApp(tabRoot, testPlatform({ name: "extension" }), "10.0.0", { newSshKey: true });
		tabContext.setAccount(owner);
		tabContext.show({ name: "main", section: "vault" });
		await until(() => openDialog()?.querySelector("input[name=key-name]") !== null);
		expect(openDialog().textContent).toContain("Add SSH key");
	});
});

describe.skipIf(serverMissing)("generating a PGP key", () => {
	const choose = (dialog: HTMLElement, name: string, value: string) => {
		const select = dialog.querySelector<HTMLSelectElement>(`select[name=${name}]`)!;
		select.value = value;
		select.dispatchEvent(new Event("change", { bubbles: true }));
	};

	test("fills in a protected v6 key with the chosen details and saves it", async () => {
		const owner = await signedIn();
		const dialog = await addKey("PGP key", {});
		expect(dialog.querySelector<HTMLElement>("input[name=pgp-name]")!.closest("[hidden]")).not.toBeNull();

		buttonNamed(dialog, "Generate a new PGP key")!.click();
		set(dialog, "[name=pgp-name]", "Alice Tester");
		set(dialog, "[name=pgp-email]", "alice@example.com");
		expect(dialog.querySelector<HTMLSelectElement>("select[name=pgp-key-type]")!.value).toBe("mldsa87-ed448");
		expect(dialog.querySelector<HTMLElement>("select[name=pgp-format]")!.closest("[hidden]")).not.toBeNull();
		choose(dialog, "pgp-expires", "2");
		buttonNamed(dialog, "Generate a passphrase")!.click();
		// The generated one is replaced by the one typed, which the key is then protected with.
		expect(dialog.querySelector<HTMLInputElement>("[name=pgp-passphrase]")!.value).toHaveLength(24);
		set(dialog, "[name=pgp-passphrase]", "pgp passphrase");
		buttonNamed(dialog, "Generate")!.click();

		await until(() => dialog.querySelector<HTMLTextAreaElement>("[name=private-key]")!.value.includes("PGP PRIVATE KEY"));
		expect(dialog.querySelector<HTMLTextAreaElement>("[name=public-key]")!.value).toStartWith("-----BEGIN PGP PUBLIC KEY BLOCK-----");
		expect(dialog.querySelector<HTMLInputElement>("[name=passphrase]")!.value).toBe("pgp passphrase");
		expect(dialog.querySelector<HTMLInputElement>("[name=key-name]")!.value).toBe("Alice Tester <alice@example.com>");
		expect(dialog.querySelector<HTMLElement>("input[name=pgp-name]")!.closest("[hidden]")).not.toBeNull();

		dialog.querySelector("form")!.requestSubmit();
		await until(() => owner.entries.length === 1);
		expect(owner.entries[0]).toMatchObject({
			website: "Alice Tester <alice@example.com>",
			kind: "pgp-key",
			password: "pgp passphrase",
		});

		[...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((button) => button.textContent?.includes("Alice"))!.click();
		await until(() => metaParts(root).some((parts) => parts.join("|") === "PGP key|ML-DSA-87 + Ed448"));
	});

	test("asks for a name or an email first", async () => {
		await signedIn();
		const dialog = await addKey("PGP key", {});
		buttonNamed(dialog, "Generate a new PGP key")!.click();
		buttonNamed(dialog, "Generate")!.click();

		await until(() => dialog.textContent?.includes("Enter a name, an email or both.") === true);
		expect(dialog.querySelector<HTMLTextAreaElement>("[name=private-key]")!.value).toBe("");

		set(dialog, "[name=pgp-email]", "not an email");
		buttonNamed(dialog, "Generate")!.click();
		await until(() => dialog.textContent?.includes("Enter a valid email address.") === true);
	});

	test("is not offered when editing a saved key", async () => {
		const owner = await signedIn();
		const dialog = await addKey("PGP key", {});
		buttonNamed(dialog, "Generate a new PGP key")!.click();
		set(dialog, "[name=pgp-name]", "Editable");
		buttonNamed(dialog, "Generate")!.click();
		await until(() => dialog.querySelector<HTMLTextAreaElement>("[name=private-key]")!.value.includes("PGP PRIVATE KEY"));
		dialog.querySelector("form")!.requestSubmit();
		await until(() => owner.entries.length === 1);

		[...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((button) => button.textContent?.includes("Editable"))!.click();
		await until(() => buttonNamed(root, "Edit item") !== undefined);
		buttonNamed(root, "Edit item")!.click();
		await until(() => openDialog()?.textContent?.includes("Edit PGP key") === true);
		expect(buttonNamed(openDialog(), "Generate a new PGP key")).toBeUndefined();
	});
});

describe.skipIf(serverMissing || !gpg)("PGP keys", () => {
	let home = "";

	beforeAll(() => {
		home = mkdtempSync(join(tmpdir(), "passky-ui-gpg-"));
	});

	afterAll(() => {
		Bun.spawnSync(["gpgconf", "--homedir", home, "--kill", "all"], {
			stdout: "ignore",
			stderr: "ignore",
		});
		rmSync(home, { recursive: true, force: true });
	});

	const gpgRun = (...args: string[]) => {
		const result = Bun.spawnSync([gpg!, "--homedir", home, "--batch", "--yes", "--pinentry-mode", "loopback", "--passphrase", "", ...args], {
			stdout: "pipe",
			stderr: "pipe",
		});
		if (result.exitCode !== 0) throw new Error(result.stderr.toString());
		return result.stdout.toString();
	};

	test("are imported with their user IDs and named after them", async () => {
		const owner = await signedIn();
		gpgRun("--quick-gen-key", "Alice <alice@example.com>", "ed25519", "default", "never");
		const publicKey = gpgRun("--armor", "--export", "alice@example.com");
		const privateKey = gpgRun("--armor", "--export-secret-keys", "alice@example.com");

		const dialog = await addKey("PGP key", {
			"public-key": publicKey,
			"private-key": privateKey,
		});
		dialog.querySelector("form")!.requestSubmit();
		await until(() => owner.entries.length === 1);
		expect(owner.entries[0]).toMatchObject({
			website: "Alice <alice@example.com>",
			kind: "pgp-key",
		});

		[...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((button) => button.textContent?.includes("Alice"))!.click();
		await until(() => root.textContent?.includes("User IDs") === true);
		await until(() => metaParts(root).some((parts) => parts.join("|") === "PGP key|EdDSA Ed25519"));
		expect(root.textContent).toContain("alice@example.com");
	});

	test("refuse a private key pasted as the public key", async () => {
		const owner = await signedIn();
		gpgRun("--quick-gen-key", "Bob <bob@example.com>", "ed25519", "default", "never");
		const privateKey = gpgRun("--armor", "--export-secret-keys", "bob@example.com");

		const dialog = await addKey("PGP key", {
			"key-name": "Bob",
			"public-key": privateKey,
		});
		dialog.querySelector("form")!.requestSubmit();
		await until(() => dialog.textContent?.includes("not a valid public key") === true);
		expect(owner.entries).toHaveLength(0);
	});
});
