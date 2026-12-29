import type { StoredEntry } from "@rabbit-company/passky-api";

import { passkeyAlgorithmName, readPasskey } from "../../core/passkey.ts";

export { readPasskey };
import { button } from "../components/button.ts";
import type { Context } from "../context.ts";
import { cx, h } from "../dom.ts";
import { t } from "../i18n.ts";
import { formatDateTime } from "../dates.ts";
import { icon } from "../icons.ts";
import { customFieldRows, detailActions, detailBack, detailField, folderLink, linkedItems, type DetailActions } from "./vault.ts";

export function passkeyAvatar(size = "size-10"): HTMLElement {
	return h(
		"div",
		{
			class: cx("flex shrink-0 items-center justify-center rounded-xl bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300", size),
			attrs: { "aria-hidden": "true" },
		},
		icon("finger-print", size === "size-10" ? "size-5" : "size-7"),
	);
}

/** Shown when the website said that it no longer accepts the passkey. Passky only marks it, so the person decides. */
function siteRemovedNotice(entry: StoredEntry, actions: DetailActions): HTMLElement {
	return h(
		"div",
		{
			class: "flex gap-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300",
			attrs: { "data-site-removed": "" },
		},
		icon("exclamation-triangle", "size-5 shrink-0"),
		h(
			"div",
			{ class: "min-w-0 flex-1" },
			h("p", {}, t("passkeySiteRemoved", { site: entry.website })),
			h(
				"div",
				{ class: "mt-2 flex flex-wrap gap-2" },
				actions.remove ? button({ label: t("delete"), icon: "trash", variant: "secondary", size: "sm", onClick: actions.remove }) : null,
				actions.keepPasskey ? button({ label: t("passkeyKeep"), variant: "ghost", size: "sm", onClick: actions.keepPasskey }) : null,
			),
		),
	);
}

export function passkeyDetail(context: Context, entry: StoredEntry, actions: DetailActions): HTMLElement {
	const passkey = readPasskey(entry.data);
	const created = passkey ? formatDateTime(passkey.created) : "";

	return h(
		"article",
		{ class: "mx-auto max-w-2xl p-4 sm:p-8" },
		detailBack(actions),
		h(
			"header",
			{ class: "flex flex-wrap items-center gap-4" },
			h(
				"div",
				{ class: "flex min-w-0 grow basis-[max-content] items-center gap-4" },
				passkeyAvatar("size-14"),
				h(
					"div",
					{ class: "min-w-0 flex-1 [&>:not(h2)]:w-0 [&>:not(h2)]:min-w-full" },
					h("h2", { class: "truncate text-xl font-bold tracking-tight" }, entry.website),
					h("p", { class: "mt-0.5 text-sm text-gray-500 dark:text-gray-400" }, t("passkey")),
					folderLink(
						entry,
						actions,
						"mt-0.5 inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white",
					),
				),
			),
			detailActions(context, entry, null, actions),
		),
		h(
			"div",
			{ class: "mt-8 space-y-3" },
			passkey
				? null
				: h(
						"div",
						{
							class: "flex gap-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300",
						},
						icon("exclamation-triangle", "size-5 shrink-0"),
						t("passkeyDamaged"),
					),
			passkey?.siteRemovedAt ? siteRemovedNotice(entry, actions) : null,
			detailField(context, t("website"), entry.website),
			entry.username ? detailField(context, t("username"), entry.username) : null,
			created ? detailField(context, t("passkeyCreated"), created) : null,
			passkey && passkeyAlgorithmName(passkey.algorithm) ? detailField(context, t("passkeyAlgorithm"), passkeyAlgorithmName(passkey.algorithm)!) : null,
			linkedItems(context, entry, actions),
			customFieldRows(context, entry),
			entry.message ? detailField(context, t("note"), entry.message, { multiline: true }) : null,
			h(
				"div",
				{
					class:
						"flex gap-3 rounded-xl bg-white p-3 text-sm text-gray-600 shadow-xs ring-1 ring-gray-900/10 ring-inset dark:bg-white/5 dark:text-gray-400 dark:shadow-none dark:ring-0",
				},
				icon("shield-check", "size-5 shrink-0"),
				t("passkeyExplained"),
			),
		),
	);
}
