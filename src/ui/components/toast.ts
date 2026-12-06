import { h } from "../dom.ts";
import { icon } from "../icons.ts";

let region: HTMLElement | null = null;

/** Keeps toasts inside the active modal so its backdrop cannot cover them. */
export function placeToasts(): void {
	if (!region?.isConnected) return;
	const dialogs = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
	const parent = dialogs[dialogs.length - 1] ?? document.body;
	if (region.parentElement !== parent) parent.append(region);
}

function toastRegion(): HTMLElement {
	if (region?.isConnected) {
		placeToasts();
		return region;
	}

	region = h("div", {
		class: "pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col items-center gap-2 p-4 sm:items-end sm:p-6",
		attrs: { "aria-live": "polite", role: "status" },
	});
	document.body.append(region);
	placeToasts();

	return region;
}

export function toast(message: string, kind: "success" | "error" = "success", duration = 3500): void {
	const item = h(
		"div",
		{
			class:
				"pointer-events-auto flex w-full max-w-sm animate-toast items-start gap-3 rounded-xl bg-white p-4 text-sm shadow-lg ring-1 ring-gray-900/10 dark:bg-gray-800 dark:ring-white/10",
		},
		icon(kind === "success" ? "check-circle" : "exclamation-triangle", `size-5 shrink-0 ${kind === "success" ? "text-emerald-500" : "text-red-500"}`),
		h("p", { class: "text-gray-900 dark:text-gray-100" }, message),
	);

	toastRegion().append(item);
	setTimeout(() => item.remove(), duration);
}
