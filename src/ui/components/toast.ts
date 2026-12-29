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

/** A button in a toast, such as Undo. It closes the toast when pressed. */
export interface ToastAction {
	label: string;
	run: () => void;
}

export function toast(message: string, kind: "success" | "error" = "success", duration = 3500, action?: ToastAction): void {
	const item: HTMLElement = h(
		"div",
		{
			class:
				"pointer-events-auto flex w-full max-w-sm animate-toast items-start gap-3 rounded-xl bg-white p-4 text-sm shadow-lg ring-1 ring-gray-900/10 dark:bg-gray-800 dark:ring-white/10",
		},
		icon(kind === "success" ? "check-circle" : "exclamation-triangle", `size-5 shrink-0 ${kind === "success" ? "text-emerald-500" : "text-red-500"}`),
		h("p", { class: "flex-1 text-gray-900 dark:text-gray-100" }, message),
		action
			? h(
					"button",
					{
						type: "button",
						class: "-my-1 shrink-0 rounded-md px-2 py-1 font-semibold text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-500/10",
						on: {
							click: () => {
								item.remove();
								action.run();
							},
						},
					},
					action.label,
				)
			: null,
	);

	toastRegion().append(item);
	setTimeout(() => item.remove(), duration);
}
