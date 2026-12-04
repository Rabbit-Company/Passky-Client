import { afterEach, expect, test } from "bun:test";

import { clearText, copyText } from "../src/platform/web-clipboard.ts";

const original = document.execCommand;

afterEach(() => {
	document.execCommand = original;
});

/** Acts like a browser on plain HTTP: execCommand("copy") fires a copy event and keeps the text it sets. */
function legacyClipboard(allowed = true) {
	const copied: string[] = [];
	document.execCommand = ((command: string) => {
		if (command !== "copy" || !allowed) return false;
		const data = new DataTransfer();
		document.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, cancelable: true }));
		copied.push(data.getData("text/plain"));
		return true;
	}) as typeof document.execCommand;
	return copied;
}

test("copies with navigator.clipboard when the browser allows it", async () => {
	const copied = legacyClipboard();
	const written: string[] = [];
	await copyText("secret", { writeText: async (text) => void written.push(text) });
	expect(written).toEqual(["secret"]);
	expect(copied).toEqual([]);
});

test("copies through a hidden text box on plain HTTP and leaves nothing behind", async () => {
	const copied = legacyClipboard();
	const button = document.createElement("button");
	document.body.replaceChildren(button);
	button.focus();

	await copyText("secret", null);

	expect(copied).toEqual(["secret"]);
	expect(document.querySelector("textarea")).toBeNull();
	expect(document.activeElement).toBe(button);
});

test("falls back when navigator.clipboard refuses", async () => {
	const copied = legacyClipboard();
	await copyText("secret", { writeText: () => Promise.reject(new Error("denied")) });
	expect(copied).toEqual(["secret"]);
});

test("reports an error when the browser allows neither way", async () => {
	legacyClipboard(false);
	await expect(copyText("secret", null)).rejects.toThrow();
});

test("clears through a hidden text box on plain HTTP", async () => {
	const copied = legacyClipboard();
	await clearText("secret", null);
	expect(copied).toEqual([""]);
});

test("keeps the clipboard when something else was copied since", async () => {
	const written: string[] = [];
	await clearText("secret", { readText: async () => "something else", writeText: async (text) => void written.push(text) });
	expect(written).toEqual([]);
});
