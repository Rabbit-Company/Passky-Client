import { diagnosticChecks, environment, report, runCheck, summarize, type Check, type CheckResult, type DiagnosticsInfo } from "../../core/diagnostics.ts";
import { recentErrors } from "../../core/error-log.ts";
import type { Context } from "../context.ts";
import { cx, h } from "../dom.ts";
import { currentLanguage, t } from "../i18n.ts";
import { icon } from "../icons.ts";
import { button } from "./button.ts";
import { openDialog, type DialogHandle } from "./dialog.ts";
import { metaLine } from "./meta.ts";
import { toast } from "./toast.ts";

let open: DialogHandle | null = null;

export function diagnosticsInfo(context: Context): DiagnosticsInfo {
	return {
		version: context.version,
		build: process.env.PASSKY_TARGET ?? "development",
		platform: context.platform.name,
		server: context.settings.server,
		language: `${currentLanguage()} (setting: ${context.settings.language})`,
		theme: context.settings.theme,
		layout: context.compact ? "compact" : "full",
	};
}

function statusIcon(result: CheckResult | "pending" | "running"): SVGSVGElement {
	if (result === "pending") return icon("clock", "size-5 shrink-0 text-gray-300 dark:text-gray-600");
	if (result === "running") return icon("arrow-path", "size-5 shrink-0 animate-spin text-indigo-500");
	if (result.status === "pass") return icon("check-circle", "size-5 shrink-0 text-green-600 dark:text-green-400");
	if (result.status === "fail") return icon("exclamation-triangle", "size-5 shrink-0 text-red-600 dark:text-red-400");
	return icon("information-circle", "size-5 shrink-0 text-gray-400");
}

function checkRow(check: Check): { root: HTMLElement; show(state: CheckResult | "pending" | "running"): void } {
	const mark = h("span", { class: "mt-0.5 flex" });
	const detail = h("p", { class: "text-xs break-words" });
	const time = h("span", { class: "shrink-0 text-xs text-gray-400 tabular-nums" });
	const root = h(
		"li",
		{ class: "flex gap-3 py-2", attrs: { "data-check": check.name } },
		mark,
		h(
			"div",
			{ class: "min-w-0 flex-1" },
			h("div", { class: "flex items-baseline justify-between gap-3" }, metaLine([check.group, check.name], "text-sm"), time),
			detail,
		),
	);

	const show = (state: CheckResult | "pending" | "running") => {
		mark.replaceChildren(statusIcon(state));
		const result = typeof state === "string" ? null : state;
		root.dataset.status = typeof state === "string" ? state : state.status;
		time.textContent = result ? `${result.ms} ms` : "";
		detail.textContent = result?.detail ?? "";
		detail.hidden = !result?.detail;
		detail.className = cx("text-xs break-words", result?.status === "fail" ? "font-mono text-red-600 dark:text-red-400" : "text-gray-500 dark:text-gray-400");
	};
	show("pending");

	return { root, show };
}

export function openDiagnostics(context: Context, checks: Check[] = diagnosticChecks()): DialogHandle {
	if (open?.element.open && open.element.isConnected) return open;

	const info = diagnosticsInfo(context);
	let results: CheckResult[] = [];
	let running = false;
	let closed = false;

	const rows = checks.map(checkRow);
	const summary = h("p", { class: "text-sm font-medium", attrs: { role: "status", "aria-live": "polite" } });
	const device = h("pre", {
		class: "mt-2 rounded-lg bg-gray-50 p-3 font-mono text-xs break-all whitespace-pre-wrap text-gray-700 dark:bg-white/5 dark:text-gray-300",
	});
	const again = button({ label: t("runAgain"), icon: "arrow-path", variant: "secondary", onClick: () => void run() });
	const copy = button({
		label: t("copyReport"),
		icon: "clipboard-document",
		onClick: async () => {
			await context.platform.copy(report(info, results, await recentErrors()));
			toast(t("reportCopied"));
		},
	});

	const showDevice = () => {
		const { device: details, features } = environment(info);
		device.textContent = [...details, ...features].map(([label, value]) => `${label}: ${value}`).join("\n");
	};

	const run = async () => {
		if (running) return;
		running = true;
		results = [];
		again.disabled = copy.disabled = true;
		summary.className = "text-sm font-medium text-gray-600 dark:text-gray-300";
		summary.textContent = t("diagnosticsRunning");
		rows.forEach((row) => row.show("pending"));
		showDevice();

		for (const [index, check] of checks.entries()) {
			if (closed) return;
			rows[index]!.show("running");
			const result = await runCheck(check);
			results.push(result);
			rows[index]!.show(result);
		}

		const counts = summarize(results);
		summary.className = cx("text-sm font-medium", counts.fail ? "text-red-600 dark:text-red-400" : "text-green-700 dark:text-green-400");
		summary.textContent = counts.fail ? t("diagnosticsFailed") : t("diagnosticsPassed");
		again.disabled = copy.disabled = false;
		running = false;
	};

	open = openDialog({
		title: t("diagnostics"),
		wide: true,
		onClose: () => {
			closed = true;
			open = null;
		},
		content: h(
			"div",
			{ class: "space-y-4", attrs: { "data-diagnostics": "" } },
			h("p", { class: "text-sm text-gray-600 dark:text-gray-300" }, t("diagnosticsText")),
			summary,
			h(
				"ul",
				{ class: "relative max-h-[45vh] divide-y divide-gray-100 overflow-y-auto pr-4 dark:divide-white/5" },
				rows.map((row) => row.root),
			),
			h(
				"details",
				{ class: "text-sm" },
				h("summary", { class: "cursor-pointer font-medium text-gray-700 dark:text-gray-200" }, t("diagnosticsDevice")),
				device,
			),
			h("div", { class: "flex flex-col-reverse gap-3 sm:flex-row sm:justify-end" }, again, copy),
		),
	});

	void run();
	return open;
}

/** Calls `onTrigger` when the element is clicked `count` times, each within a second of the last. */
export function onRepeatedClicks(element: HTMLElement, count: number, onTrigger: () => void): void {
	let clicks = 0;
	let last = 0;
	element.addEventListener("click", () => {
		const now = Date.now();
		clicks = now - last < 1000 ? clicks + 1 : 1;
		last = now;
		if (clicks < count) return;
		clicks = 0;
		onTrigger();
	});
}
