export type SshPublicKeyFillOutcome = "filled" | "no-fields" | "wrong-page";

export function fillSshPublicKey(publicKey: "find", expectedHost: string, source: Element): boolean;
export function fillSshPublicKey(publicKey: null, expectedHost: string): "has-fields" | "no-fields";
export function fillSshPublicKey(publicKey: string, expectedHost: string, target?: string): SshPublicKeyFillOutcome;
export function fillSshPublicKey(publicKey: string | null, expectedHost: string, source?: Element | string): SshPublicKeyFillOutcome | "has-fields" | boolean {
	type Field = HTMLInputElement | HTMLTextAreaElement;
	const host = location.hostname.toLowerCase().replace(/^www\./, "");
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
	const allowed = (location.protocol === "https:" || local) && (!expectedHost || host === expectedHost);
	if (!allowed) return publicKey === "find" ? false : publicKey === null ? "no-fields" : "wrong-page";

	const words = (value: string) =>
		value
			.replace(/([a-z])([A-Z])/g, "$1 $2")
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, " ")
			.trim();
	const asksForPublicKey = (field: Field) => {
		const labels = [...(field.labels ?? [])].map((label) => label.textContent ?? "");
		const labelledBy = (field.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "");
		const text = words(
			[...labels, ...labelledBy, field.getAttribute("aria-label"), field.getAttribute("placeholder"), field.getAttribute("title"), field.name, field.id]
				.filter(Boolean)
				.join(" "),
		);
		if (/\b(private|secret|passphrase)\b/.test(text)) return false;
		return (/\bssh\b/.test(text) && /\bpublic\b/.test(text) && /\bkey\b/.test(text)) || /\bauthorized keys\b/.test(text);
	};
	const usable = (field: Field) => {
		if (field.disabled || field.readOnly || (field instanceof HTMLInputElement && !["text", "search", ""].includes(field.type))) return false;
		// The style of a field already has what it inherits, and a visible one can be in a hidden box.
		if (["hidden", "collapse"].includes(getComputedStyle(field).visibility)) return false;
		const box = field.getBoundingClientRect();
		let { top, bottom } = box;
		let fixed = false;
		for (let current: Element | null = field; current;) {
			if (current.getAttribute("aria-hidden") === "true" || current.hasAttribute("inert")) return false;
			const style = getComputedStyle(current);
			if (style.display === "none" || Number.parseFloat(style.opacity) <= 0.01) return false;
			const scrolls = current !== field && current !== document.scrollingElement && /auto|scroll/.test(style.overflowY);
			if (!fixed && scrolls && current.scrollHeight > current.clientHeight) {
				// Scrolling this box can bring the field to where the box is.
				const frame = current.getBoundingClientRect();
				if (bottom - frame.top + current.scrollTop <= 0) return false;
				({ top, bottom } = frame);
			}
			if (style.position === "fixed") fixed = true;
			current = current.parentElement ?? (current.getRootNode() instanceof ShadowRoot ? (current.getRootNode() as ShadowRoot).host : null);
		}
		// Further down or up is fine when people can scroll there. Fields moved off the page are traps.
		const reachable = fixed ? Math.min(bottom, window.innerHeight) - Math.max(top, 0) >= 4 : bottom + window.scrollY > 0;
		return box.width >= 4 && box.height >= 4 && Math.min(box.right, window.innerWidth) - Math.max(box.left, 0) >= 4 && reachable;
	};
	/** In view right now. When there is a choice, such a field wins over one further down the page. */
	const onScreen = (element: Field) => {
		const box = element.getBoundingClientRect();
		return Math.min(box.bottom, window.innerHeight) - Math.max(box.top, 0) >= 4;
	};
	const fields: Field[] = [];
	const collect = (root: Document | ShadowRoot) => {
		for (const element of root.querySelectorAll("*")) {
			if ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && asksForPublicKey(element) && usable(element)) fields.push(element);
			if (element.shadowRoot) collect(element.shadowRoot);
		}
	};
	collect(document);
	if (publicKey === "find") return fields.includes(source as Field);
	const focused = document.activeElement;
	const only = (candidates: Field[]) => (candidates.length === 1 ? candidates[0] : undefined);
	const field =
		typeof source === "string"
			? fields.find((candidate) => candidate.dataset.passkySshTarget === source)
			: (fields.find((candidate) => candidate === focused) ?? only(fields.filter(onScreen)) ?? only(fields));
	if (publicKey === null) return field ? "has-fields" : "no-fields";
	if (!field || !publicKey || (field.maxLength > 0 && publicKey.length > field.maxLength)) return "no-fields";
	if (typeof source === "string") delete field.dataset.passkySshTarget;
	const setter = Object.getOwnPropertyDescriptor((field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement).prototype, "value")?.set;
	field.focus({ preventScroll: true });
	if (setter) setter.call(field, publicKey);
	else field.value = publicKey;
	field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
	field.dispatchEvent(new Event("change", { bubbles: true }));
	field.blur();
	return "filled";
}
