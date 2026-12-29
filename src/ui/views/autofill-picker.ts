import { emptyEntry, type StoredEntry } from "@rabbit-company/passky-api";

import { browserPackages, loginApps, rememberableApp, withLoginApps } from "../../core/login-apps.ts";
import { accountNamesOf, loginEmail } from "../../core/login-email.ts";
import { entryTitle, loginName } from "../../core/login-name.ts";
import { matchesPage, readPage } from "../../core/site-match.ts";
import { isSsoEntry, ssoProvider } from "../../core/sso.ts";
import { otpCode, parseOtp } from "../../core/totp.ts";
import type { AutofillRequest } from "../../platform/platform.ts";
import { backLayer } from "../back.ts";
import { confirmDialog } from "../components/dialog.ts";
import { metaLine } from "../components/meta.ts";
import { toast } from "../components/toast.ts";
import { avatar } from "../components/visuals.ts";
import type { Context } from "../context.ts";
import { h, replace } from "../dom.ts";
import { t } from "../i18n.ts";
import { icon } from "../icons.ts";
import { syncNote } from "../components/sync-note.ts";

async function remember(context: Context, entry: StoredEntry, app: string): Promise<void> {
	const account = context.account!;
	if (!account.capabilities.itemTypes || loginApps(entry.data).includes(app)) return;

	const value = emptyEntry({
		...entry,
		data: withLoginApps(entry.data, [...loginApps(entry.data), app]),
	});
	delete (value as Partial<StoredEntry>).id;
	await account.update(entry.id, value).catch(() => undefined);
}

export function autofillPicker(context: Context, request: AutofillRequest): HTMLElement {
	// For a verification code only logins that keep a code secret can help.
	const logins = context.account!.entries.filter((entry) =>
		request.oneTimeCode ? entry.kind === "login" && parseOtp(entry.otp ?? "") !== null : entry.kind === "login" || isSsoEntry(entry),
	);
	// iOS names the website and never the app that asks, while Android names the app, which can be a browser.
	const fromBrowser = request.package === null ? request.domain !== null : browserPackages.has(request.package);
	const domain = fromBrowser ? request.domain : null;
	const page = domain ? readPage(`https://${domain}`) : null;
	const app = page ? null : rememberableApp(request.package) ? request.package : null;
	const matching = page ? logins.filter((entry) => matchesPage(entry.website, page)) : app ? logins.filter((entry) => loginApps(entry.data).includes(app)) : [];
	const target = domain ?? request.label ?? request.package ?? "";
	const targetDetail = !domain && request.label && request.label !== request.package ? request.package : null;
	const list = h("ul", {
		class: "space-y-2.5",
		attrs: { role: "list" },
	});
	const heading = h("h2", { class: "text-sm font-semibold text-gray-700 dark:text-gray-200" });
	const count = h("span", { class: "text-xs font-medium text-gray-500 dark:text-gray-400" });
	const hint = h("p", { class: "text-xs leading-5 text-indigo-900 dark:text-indigo-100" });
	const hintCard = h(
		"div",
		{ class: "mb-4 flex items-start gap-2.5 rounded-xl bg-indigo-50 px-3.5 py-3 ring-1 ring-indigo-100 dark:bg-indigo-500/10 dark:ring-indigo-400/15" },
		icon("information-circle", "mt-0.5 size-4 shrink-0 text-indigo-600 dark:text-indigo-300"),
		hint,
	);
	const search = h("input", {
		type: "search",
		placeholder: t("autofillSearch"),
		class:
			"w-full rounded-xl border-0 bg-gray-100 py-3 pr-4 pl-11 text-base text-gray-900 outline-none ring-1 ring-transparent placeholder:text-gray-500 focus:ring-2 focus:ring-indigo-500 dark:bg-white/5 dark:text-white dark:placeholder:text-gray-400",
		attrs: { "aria-label": t("autofillSearch"), autocomplete: "off", spellcheck: "false" },
	});
	let busy = false;

	const fill = async (entry: StoredEntry) => {
		if (busy) return;
		busy = true;
		if (app) await remember(context, entry, app);
		const otp = request.oneTimeCode ? parseOtp(entry.otp ?? "") : null;
		if (otp) await context.platform.autofill?.fillCode?.((await otpCode(otp)).code).catch(() => undefined);
		else await context.platform.autofill?.fill((request.asksEmail && loginEmail(entry)) || entry.username, entry.password).catch(() => undefined);
		busy = false;
	};

	const choose = (entry: StoredEntry) => {
		if (busy) return;
		if (isSsoEntry(entry)) return toast(t("signInWith", { provider: ssoProvider(entry.data) }));
		if (app && !loginApps(entry.data).includes(app)) {
			confirmDialog({
				title: t("autofillConfirmTitle"),
				text: t("autofillConfirmText", { app, website: entryTitle(entry) }),
				confirm: t("fill"),
				icon: "device-phone-mobile",
				onConfirm: () => fill(entry),
			});
			return;
		}
		void fill(entry);
	};

	const row = (entry: StoredEntry) =>
		h(
			"li",
			{ class: "overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-gray-900/8 dark:bg-gray-900 dark:ring-white/10" },
			h(
				"button",
				{
					type: "button",
					class:
						"flex min-h-18 w-full items-center gap-3.5 px-4 py-3 text-left transition-colors hover:bg-indigo-50/70 active:bg-indigo-100/70 dark:hover:bg-white/5 dark:active:bg-white/10",
					on: { click: () => choose(entry) },
				},
				avatar(entry.website, context.settings.websiteIcons, "size-11", loginName(entry)),
				h(
					"div",
					{ class: "min-w-0 flex-1" },
					h("p", { class: "truncate text-sm font-semibold text-gray-900 dark:text-white" }, entryTitle(entry)),
					loginName(entry)
						? metaLine([entry.website, entry.username], "mt-1 flex-nowrap text-xs text-gray-500 dark:text-gray-400")
						: h(
								"p",
								{ class: "mt-1 truncate text-xs text-gray-500 dark:text-gray-400" },
								isSsoEntry(entry) ? t("signInWith", { provider: ssoProvider(entry.data) }) : entry.username,
							),
				),
				icon(isSsoEntry(entry) ? "information-circle" : "chevron-right", "size-5 shrink-0 text-gray-400 dark:text-gray-500"),
			),
		);

	const render = () => {
		const query = search.value.trim().toLowerCase();
		const shown = query
			? logins.filter((entry) => `${loginName(entry)} ${entry.website} ${accountNamesOf(entry).join(" ")}`.toLowerCase().includes(query))
			: matching.length > 0
				? matching
				: logins;
		heading.textContent = !query && matching.length > 0 ? t("autofillSuggested") : t("autofillAll");
		count.textContent = t("entries", { count: shown.length });
		hint.textContent = app && context.account!.capabilities.itemTypes && !shown.some((entry) => matching.includes(entry)) ? t("autofillRemember") : "";
		hintCard.hidden = hint.textContent === "";
		replace(
			list,
			shown.length > 0
				? shown.map(row)
				: h(
						"li",
						{
							class:
								"flex flex-col items-center gap-3 rounded-2xl bg-white px-4 py-10 text-center text-sm text-gray-500 ring-1 ring-gray-900/8 dark:bg-gray-900 dark:text-gray-400 dark:ring-white/10",
						},
						icon("magnifying-glass", "size-6 text-gray-400 dark:text-gray-500"),
						t("autofillNothing"),
					),
		);
	};

	let releaseSearch: (() => void) | null = null;
	search.addEventListener("input", () => {
		if (search.value && !releaseSearch) {
			releaseSearch = backLayer(() => {
				releaseSearch = null;
				search.value = "";
				search.blur();
				render();
			});
		} else if (!search.value && releaseSearch) {
			releaseSearch();
			releaseSearch = null;
		}
		render();
	});
	render();

	// A login tapped above the keyboard fills right after unlocking, but only while it still belongs to the website that
	// asks, so an old suggestion can never hand a password to another site.
	const tapped = request.entryId && !request.oneTimeCode ? matching.find((entry) => String(entry.id) === request.entryId && !isSsoEntry(entry)) : undefined;
	if (tapped) queueMicrotask(() => choose(tapped));

	return h(
		"main",
		{ class: "flex h-full flex-col overflow-hidden bg-gray-50 dark:bg-gray-950" },
		h(
			"header",
			{ class: "shrink-0 border-b border-gray-200 bg-white px-5 pt-5 pb-4 dark:border-white/10 dark:bg-gray-900" },
			h(
				"div",
				{ class: "mx-auto w-full max-w-lg" },
				h(
					"div",
					{ class: "flex items-center gap-3" },
					h("img", { src: "assets/logo.svg", alt: "", class: "size-10 shrink-0" }),
					h("h1", { class: "text-xl font-bold tracking-tight text-gray-950 dark:text-white" }, t("autofillTitle")),
				),
				h(
					"div",
					{ class: "mt-5 flex items-center gap-3 rounded-2xl bg-indigo-50 px-4 py-3.5 ring-1 ring-indigo-100 dark:bg-indigo-500/10 dark:ring-indigo-400/15" },
					h(
						"span",
						{
							class:
								"flex size-9 shrink-0 items-center justify-center rounded-xl bg-white text-indigo-600 shadow-sm dark:bg-indigo-400/15 dark:text-indigo-300",
						},
						icon(fromBrowser ? "globe-alt" : "device-phone-mobile", "size-5"),
					),
					h(
						"div",
						{ class: "min-w-0" },
						h("p", { class: "truncate text-sm font-semibold text-indigo-950 dark:text-indigo-100" }, target),
						targetDetail ? h("p", { class: "mt-0.5 truncate text-xs text-indigo-700/70 dark:text-indigo-200/65" }, targetDetail) : null,
					),
				),
				h(
					"div",
					{ class: "relative mt-4" },
					h("span", { class: "pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-gray-400" }, icon("magnifying-glass", "size-5")),
					search,
				),
			),
		),
		h(
			"div",
			{ class: "relative min-h-0 flex-1 overflow-y-auto px-4 py-5" },
			h(
				"div",
				{ class: "mx-auto w-full max-w-lg" },
				hintCard,
				h("div", { class: "mb-3 flex items-center justify-between gap-3 px-1" }, heading, count),
				list,
				syncNote(() => context.account?.syncedAt ?? null, "mt-4"),
			),
		),
	);
}
