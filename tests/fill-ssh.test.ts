import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";

import { fillSshPublicKey } from "../src/platform/fill-ssh.ts";

const visit = (url: string) => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);
const originalRect = HTMLElement.prototype.getBoundingClientRect;
const publicKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakePublicKeyForTesting test@example.com";

beforeEach(() => {
	visit("https://autofill.me/form/ssh-key-generator");
	HTMLElement.prototype.getBoundingClientRect = function () {
		const offscreen = this.closest("[data-offscreen]");
		const left = offscreen ? -10_000 : 0;
		return { width: 200, height: 30, top: 0, left, right: left + 200, bottom: 30 } as DOMRect;
	};
});

afterEach(() => {
	HTMLElement.prototype.getBoundingClientRect = originalRect;
	document.body.replaceChildren();
});

afterAll(() => visit("https://app.passky.test/"));

describe("filling an SSH public key", () => {
	test("finds the Autofill.me field and dispatches input and change", () => {
		document.body.innerHTML = `<label for="ssh-key">Your SSH Public Key:</label><textarea id="ssh-key" name="sshKey" placeholder="Enter your SSH public key here..."></textarea>`;
		const field = document.querySelector<HTMLTextAreaElement>("textarea")!;
		const events: string[] = [];
		field.addEventListener("input", () => events.push("input"));
		field.addEventListener("change", () => events.push("change"));

		expect(fillSshPublicKey(null, "")).toBe("has-fields");
		expect(field.value).toBe("");
		expect(fillSshPublicKey(publicKey, "autofill.me")).toBe("filled");
		expect(field.value).toBe(publicKey);
		expect(events).toEqual(["input", "change"]);
	});

	test("ignores ambiguous and private key fields", () => {
		document.body.innerHTML = `
			<textarea id="sshKey" aria-label="SSH key"></textarea>
			<textarea id="private" aria-label="SSH private key" placeholder="SSH public key"></textarea>
			<textarea id="pgp" aria-label="PGP public key"></textarea>`;

		expect(fillSshPublicKey(null, "")).toBe("no-fields");
		expect(fillSshPublicKey(publicKey, "autofill.me")).toBe("no-fields");
		expect([...document.querySelectorAll("textarea")].map((field) => field.value)).toEqual(["", "", ""]);
	});

	test("skips invisible and offscreen decoys", () => {
		document.body.innerHTML = `
			<div style="opacity: 0"><textarea aria-label="SSH public key"></textarea></div>
			<div data-offscreen><textarea aria-label="SSH public key"></textarea></div>
			<textarea id="visible" aria-label="SSH public key"></textarea>`;

		expect(fillSshPublicKey(publicKey, "autofill.me")).toBe("filled");
		expect([...document.querySelectorAll("textarea")].map((field) => field.value)).toEqual(["", "", publicKey]);
	});

	test("requires a chosen field when several public key fields are visible", () => {
		document.body.innerHTML = `<textarea id="first" aria-label="SSH public key"></textarea><textarea id="second" aria-label="SSH public key"></textarea>`;
		expect(fillSshPublicKey(null, "")).toBe("no-fields");
		expect(fillSshPublicKey(publicKey, "autofill.me")).toBe("no-fields");
		const second = document.querySelector<HTMLTextAreaElement>("#second")!;
		second.focus();
		expect(fillSshPublicKey(null, "")).toBe("has-fields");
		expect(fillSshPublicKey(publicKey, "autofill.me")).toBe("filled");
		expect(document.querySelector<HTMLTextAreaElement>("#first")!.value).toBe("");
		expect(second.value).toBe(publicKey);
	});

	test("fills only the field selected by the page button", () => {
		document.body.innerHTML = `<textarea id="first" aria-label="SSH public key"></textarea><textarea id="second" aria-label="SSH public key"></textarea>`;
		const first = document.querySelector<HTMLTextAreaElement>("#first")!;
		const second = document.querySelector<HTMLTextAreaElement>("#second")!;
		expect(fillSshPublicKey("find", "", second)).toBe(true);
		second.dataset.passkySshTarget = "selected";
		first.focus();
		expect(fillSshPublicKey(publicKey, "autofill.me", "selected")).toBe("filled");
		expect([first.value, second.value]).toEqual(["", publicKey]);
		expect(second.hasAttribute("data-passky-ssh-target")).toBe(false);
	});

	test("rejects a changed site and an insecure page", () => {
		document.body.innerHTML = `<textarea aria-label="SSH public key"></textarea>`;
		expect(fillSshPublicKey(publicKey, "other.example")).toBe("wrong-page");
		visit("http://autofill.me/form/ssh-key-generator");
		expect(fillSshPublicKey(publicKey, "autofill.me")).toBe("wrong-page");
		expect(document.querySelector("textarea")!.value).toBe("");
	});
});
