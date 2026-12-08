import { clearErrors, loggedErrors, recentErrors, type LoggedError } from "../../core/error-log.ts";
import type { Context } from "../context.ts";
import { formatDateTime } from "../dates.ts";
import { h } from "../dom.ts";
import { t } from "../i18n.ts";
import { button } from "./button.ts";
import { onRepeatedClicks, openDiagnostics } from "./diagnostics.ts";
import { openDialog, type DialogHandle } from "./dialog.ts";
import { metaLine } from "./meta.ts";
import { toast } from "./toast.ts";

let open: DialogHandle | null = null;

function errorRow(entry: LoggedError): HTMLElement {
	return h(
		"li",
		{ class: "py-2", attrs: { "data-error": "" } },
		metaLine([formatDateTime(entry.time), entry.where], "text-xs text-gray-500 dark:text-gray-400"),
		h("p", { class: "mt-0.5 font-mono text-xs break-words text-red-600 dark:text-red-400" }, entry.message),
	);
}

export function openErrorLog(context: Context): DialogHandle {
	if (open?.element.open && open.element.isConnected) return open;

	const list = h("ul", { class: "relative max-h-[45vh] divide-y divide-gray-100 overflow-y-auto pr-4 dark:divide-white/5" });
	const empty = h("p", { class: "text-sm text-gray-500 dark:text-gray-400" }, t("errorLogEmpty"));
	const copy = button({
		label: t("copyErrors"),
		icon: "clipboard-document",
		onClick: async () => {
			await context.platform.copy([`Passky ${context.version} | ${context.platform.name}`, ...(await recentErrors())].join("\n"));
			toast(t("errorsCopied"));
		},
	});
	const clear = button({
		label: t("clearErrors"),
		icon: "trash",
		variant: "secondary",
		onClick: async () => {
			await clearErrors();
			await show();
		},
	});
	const diagnostics = button({
		label: t("diagnostics"),
		icon: "shield-check",
		variant: "secondary",
		onClick: () => {
			open?.close();
			openDiagnostics(context);
		},
	});

	const show = async () => {
		const entries = (await loggedErrors()).reverse();
		list.replaceChildren(...entries.map(errorRow));
		list.hidden = entries.length === 0;
		empty.hidden = entries.length > 0;
		copy.disabled = clear.disabled = entries.length === 0;
	};
	void show();

	open = openDialog({
		title: t("errorLog"),
		wide: true,
		onClose: () => {
			open = null;
		},
		content: h(
			"div",
			{ class: "space-y-4", attrs: { "data-error-log": "" } },
			h("p", { class: "text-sm text-gray-600 dark:text-gray-300" }, t("errorLogText")),
			empty,
			list,
			h("div", { class: "flex flex-col-reverse gap-3 sm:flex-row sm:justify-end" }, diagnostics, clear, copy),
		),
	});
	return open;
}

/** The Passky logo; clicking it five times in a row opens the error log. */
export function errorLogLogo(context: Context, className: string): HTMLImageElement {
	const image = h("img", { src: "assets/logo.svg", alt: "", class: className });
	onRepeatedClicks(image, 5, () => openErrorLog(context));
	return image;
}
