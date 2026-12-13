import { emptyEntry, validateEntry, type StoredEntry } from "@rabbit-company/passky-api";

import { knownSsoProviders, ssoData, ssoProvider } from "../../core/sso.ts";
import { websiteUrl } from "../../core/website.ts";
import { button, setBusy } from "../components/button.ts";
import { customFieldsEditor } from "../components/custom-fields.ts";
import { openDialog } from "../components/dialog.ts";
import { formError, selectField, textField, toggle } from "../components/fields.ts";
import type { Context } from "../context.ts";
import { h } from "../dom.ts";
import { describeError, t } from "../i18n.ts";
import { avatar } from "../components/visuals.ts";
import { currentPage } from "./autofill.ts";
import {
	customFieldRows,
	detailActions,
	detailBack,
	detailField,
	folderLink,
	folderPicker,
	itemTimes,
	vaultTarget,
	type DetailActions,
	type ItemTarget,
} from "./vault.ts";

export function ssoDetail(context: Context, entry: StoredEntry, actions: DetailActions): HTMLElement {
	const provider = ssoProvider(entry.data);
	const url = websiteUrl(entry.website);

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
				avatar(entry.website, context.settings.websiteIcons, "size-14"),
				h(
					"div",
					{ class: "min-w-0 flex-1" },
					h("h2", { class: "truncate text-xl font-bold tracking-tight" }, entry.website),
					h("p", { class: "mt-0.5 text-sm text-indigo-600 dark:text-indigo-400" }, t("signInWith", { provider })),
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
			detailField(context, t("ssoProvider"), provider),
			entry.username ? detailField(context, t("ssoAccount"), entry.username) : null,
			customFieldRows(context, entry),
			entry.message ? detailField(context, t("note"), entry.message, { multiline: true }) : null,
			url
				? button({ label: t("openWebsite"), icon: "arrow-top-right-on-square", variant: "secondary", onClick: () => void context.platform.openUrl(url) })
				: null,
			itemTimes(entry),
		),
	);
}

export function editSso(
	context: Context,
	entry: StoredEntry | null,
	done: () => void,
	initialFolder = "",
	target = vaultTarget(context, entry),
	offer?: { website: string; provider: string },
): void {
	const savedProvider = entry ? ssoProvider(entry.data) : (offer?.provider ?? "");
	let selected = knownSsoProviders.includes(savedProvider as (typeof knownSsoProviders)[number]) ? savedProvider : savedProvider ? "other" : "Google";
	const website = textField({
		label: t("website"),
		name: "sso-website",
		value: entry?.website ?? offer?.website ?? "",
		placeholder: "passky.org",
		maxLength: 100,
	});
	if (!entry && !offer && context.platform.name === "extension")
		void currentPage(context).then((current) => {
			if (current?.page.secure && !website.value().trim()) website.input.value = current.page.host;
		});
	const account = textField({ label: t("ssoAccount"), name: "sso-account", value: entry?.username ?? "", required: false, maxLength: 100 });
	const custom = textField({
		label: t("ssoProviderName"),
		name: "sso-provider-name",
		value: selected === "other" ? savedProvider : "",
		required: false,
		maxLength: 60,
	});
	custom.root.hidden = selected !== "other";
	const provider = selectField({
		label: t("ssoProvider"),
		name: "sso-provider",
		value: selected,
		choices: [...knownSsoProviders.map((value) => ({ value, label: value })), { value: "other", label: t("ssoOther") }],
		onChange: (value) => {
			selected = value;
			custom.root.hidden = value !== "other";
			if (value === "other") custom.input.focus();
		},
	});
	const message = textField({ label: t("note"), name: "sso-note", value: entry?.message ?? "", multiline: true, required: false, maxLength: 5000 });
	const folder = folderPicker(context.account!, entry?.folder ?? initialFolder);
	const extra = customFieldsEditor(entry?.data ?? "");
	let favorite = entry?.favorite ?? false;
	const error = formError();
	const save = button({ label: t("save"), type: "submit" });
	let dialog: ReturnType<typeof openDialog>;

	const form = h(
		"form",
		{
			class: "space-y-5",
			on: {
				submit: async (event) => {
					event.preventDefault();
					error.show(null);
					website.setError(null);
					custom.setError(null);
					const chosen = selected === "other" ? custom.value().trim() : selected;
					if (!chosen || chosen.length > 60) return custom.setError(t("ssoProviderRequired"));
					const value = emptyEntry({
						website: website.value().trim(),
						username: account.value().trim(),
						message: message.value(),
						folder: target.personal ? folder.value().trim() : (entry?.folder ?? ""),
						favorite: target.personal ? favorite : (entry?.favorite ?? false),
						kind: "note",
						data: extra.apply(ssoData(chosen)),
					});
					if (validateEntry(value) !== null) return website.setError(t("errorInvalidField"));
					setBusy(save, true, t("saving"));
					try {
						await target.save(value);
						dialog.close();
						done();
					} catch (caught) {
						error.show(describeError(caught));
						setBusy(save, false, t("save"));
					}
				},
			},
		},
		website.root,
		provider,
		custom.root,
		account.root,
		extra.root,
		message.root,
		target.personal ? folder.root : null,
		target.personal ? toggle({ label: t("favorite"), checked: favorite, onChange: (checked) => (favorite = checked) }) : null,
		error.root,
		h(
			"div",
			{ class: "flex flex-col-reverse gap-3 sm:flex-row sm:justify-end" },
			button({ label: t("cancel"), variant: "secondary", onClick: () => dialog.close() }),
			save,
		),
	);

	dialog = openDialog({ title: entry ? t("editSso") : t("addSso"), content: form });
	website.input.focus();
}
