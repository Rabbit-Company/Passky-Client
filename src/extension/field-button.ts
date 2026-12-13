import { brandMark } from "./brand-mark.ts";

const GAP = 6;
type TextField = HTMLInputElement | HTMLTextAreaElement;

/** A host on top of the page that neither the website's styles nor an open dialog can hide or move. */
export function floatingHost(theme: string): HTMLElement {
	const host = document.createElement("div");
	host.dataset.theme = theme;
	host.setAttribute("popover", "manual");
	const style = { all: "initial", position: "fixed", "z-index": "2147483647", "color-scheme": theme };
	for (const [name, value] of Object.entries(style)) host.style.setProperty(name, value, "important");
	// The cursor stays in the field.
	host.addEventListener("mousedown", (event) => event.preventDefault());
	// Many websites close their sign-in window on a press outside of it.
	for (const name of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) host.addEventListener(name, (event) => event.stopPropagation());
	return host;
}

/** Everything outside an open modal dialog is inert, so the host goes into the dialog of its field. */
export function showFloating(host: HTMLElement, input: TextField): void {
	(input.closest("dialog") ?? document.documentElement).append(host);
	try {
		host.showPopover?.();
	} catch {}
}

export function moveFloating(host: HTMLElement, box: Record<"left" | "top" | "width" | "height", number> | Record<"left" | "top" | "width", number>): void {
	for (const [name, value] of Object.entries(box)) {
		const size = `${value}px`;
		if (host.style.getPropertyValue(name) !== size) host.style.setProperty(name, size, "important");
	}
}

/** The website's own icons over the end of the field, such as the eye that shows a password. */
function iconsOver(input: TextField, field: DOMRect): DOMRect[] {
	const found: DOMRect[] = [];
	let around = input.parentElement;
	for (let level = 0; around && level < 3 && around !== document.body; level += 1, around = around.parentElement) {
		const all = around.querySelectorAll<HTMLElement>("*");
		if (all.length > 80) break;
		for (const element of all) {
			if (element === input || element.contains(input) || element.hasAttribute("popover")) continue;
			const rect = element.getBoundingClientRect();
			const small = rect.width > 0 && rect.height > 0 && rect.width <= Math.min(96, field.width / 2);
			if (!small || rect.right <= field.left || rect.left >= field.right || rect.bottom <= field.top + 2 || rect.top >= field.bottom - 2) continue;
			const style = getComputedStyle(element);
			if (style.visibility !== "hidden" && style.opacity !== "0") found.push(rect);
		}
		if (around.tagName === "FORM") break;
	}
	return found;
}

/** Where the button goes, or null while the field is scrolled away or covered. */
export function buttonSpot(input: TextField): { left: number; top: number; size: number } | null {
	const field = input.getBoundingClientRect();
	const middle = field.top + (input instanceof HTMLTextAreaElement ? Math.min(field.height / 2, 20) : field.height / 2);
	if (field.width === 0 || field.height === 0 || middle < 0 || middle > window.innerHeight) return null;
	const front = document.elementFromPoint?.(field.left + Math.min(12, field.width / 4), middle);
	if (front && front !== input && !input.parentElement?.contains(front)) return null;

	const size = Math.round(Math.max(16, Math.min(24, field.height - 6)));
	const style = getComputedStyle(input);
	const rtl = style.direction === "rtl";
	const top = Math.round(middle - size / 2);
	let left = rtl ? field.left + GAP : field.right - size - GAP;
	const icons = iconsOver(input, field);
	for (let step = 0; step < 4; step += 1) {
		const icon = icons.find((rect) => rect.left < left + size && rect.right > left);
		if (!icon) break;
		left = rtl ? icon.right + 4 : icon.left - size - 4;
	}
	// Icons drawn as a background have no element, but the field keeps its text away from them.
	const padding = parseFloat(rtl ? style.paddingLeft : style.paddingRight) || 0;
	if (icons.length === 0 && padding >= 28 && style.backgroundImage && style.backgroundImage !== "none")
		left = rtl ? field.left + padding : field.right - padding - size;
	// Edge draws its own eye inside password fields.
	else if (icons.length === 0 && input instanceof HTMLInputElement && input.type === "password" && / Edg\//.test(navigator.userAgent)) left += rtl ? 28 : -28;

	const room = rtl ? field.right - (left + size) : left - field.left;
	if (room < 48) left = rtl ? field.left - size - 4 : field.right + 4;
	if (left < 0 || left + size > window.innerWidth) return null;
	return { left: Math.round(left), top, size };
}

export function fieldButton(theme: string, label: string, onClick: () => void): HTMLElement {
	const host = floatingHost(theme);
	const shadow = host.attachShadow({ mode: "closed" });
	const style = document.createElement("style");
	style.textContent =
		"button{all:unset;display:block;box-sizing:border-box;width:100%;height:100%;border-radius:25%;background:#e8edff;cursor:pointer;transition:background .15s ease}button:hover{background:#d3dcff}button:active{background:#c3cfff}svg{display:block;width:100%;height:100%}@media(prefers-reduced-motion:reduce){button{transition:none}}";
	const button = document.createElement("button");
	button.type = "button";
	// The down arrow opens the menu from the field, so the page keeps its own tab order.
	button.tabIndex = -1;
	button.title = label;
	button.setAttribute("aria-label", label);
	button.append(brandMark());
	button.addEventListener("click", onClick);
	shadow.append(style, button);
	return host;
}
