/**
 * Browsers turn navigator.clipboard off on plain HTTP pages, such as the web vault on Umbrel at http://umbrel.local.
 * There Passky copies the way the old web vault did: it selects a hidden text box and runs execCommand("copy"), which
 * browsers still allow right after a click.
 */
export async function copyText(
	text: string,
	clipboard: Pick<Clipboard, "writeText"> | null = navigator.clipboard ?? null,
	doc: Document = document,
): Promise<void> {
	if (clipboard) {
		try {
			return await clipboard.writeText(text);
		} catch {}
	}
	if (!legacyCopy(text, doc)) throw new Error("The browser does not allow copying to the clipboard");
}

/**
 * Clears the clipboard if it still holds what Passky copied. On plain HTTP the clipboard can not be read, and
 * execCommand("copy") only works right after a click, so a timed clear there usually does nothing.
 */
export async function clearText(
	expected: string,
	clipboard: Pick<Clipboard, "readText" | "writeText"> | null = navigator.clipboard ?? null,
	doc: Document = document,
): Promise<void> {
	if (!clipboard) return void legacyCopy("", doc);
	try {
		if ((await clipboard.readText()) !== expected) return;
	} catch {}
	await clipboard.writeText("").catch(() => undefined);
}

export function legacyCopy(text: string, doc: Document = document): boolean {
	const field = doc.createElement("textarea");
	field.value = text;
	field.readOnly = true;
	field.setAttribute("aria-hidden", "true");
	field.style.position = "fixed";
	field.style.top = "0";
	field.style.left = "0";
	field.style.opacity = "0";

	// The copy event sets the text itself, so an empty text clears the clipboard too.
	const write = (event: ClipboardEvent) => {
		event.clipboardData?.setData("text/plain", text);
		event.preventDefault();
	};

	const focused = doc.activeElement as HTMLElement | null;
	doc.body.append(field);
	field.select();
	doc.addEventListener("copy", write);
	try {
		return doc.execCommand("copy");
	} catch {
		return false;
	} finally {
		doc.removeEventListener("copy", write);
		field.remove();
		focused?.focus?.({ preventScroll: true });
	}
}
