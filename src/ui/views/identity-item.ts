import { emptyEntry, validateEntry, type Entry, type StoredEntry } from "@rabbit-company/passky-api";

import { countryCodes, countryName } from "../../core/countries.ts";
import { IDENTITY_FIELD_MAX, identityData, identityName, identitySummary, readIdentity, type IdentityData, type IdentityField } from "../../core/identities.ts";
import { identityFill } from "../../core/identity-fill.ts";
import { button, setBusy } from "../components/button.ts";
import { customFieldsEditor } from "../components/custom-fields.ts";
import type { openDialog } from "../components/dialog.ts";
import { formError, passwordField, selectField, textField, toggle, type Field, type FieldOptions } from "../components/fields.ts";
import { metaLine } from "../components/meta.ts";
import { toast } from "../components/toast.ts";
import type { Context } from "../context.ts";
import { formatDate } from "../dates.ts";
import { cx, h } from "../dom.ts";
import { currentLanguage, t, type MessageKey } from "../i18n.ts";
import { icon } from "../icons.ts";
import type { CurrentPage } from "./autofill.ts";
import { article, dialogShell, header, saving } from "./note-card.ts";
import { customFieldRows, detailField, folderPicker, itemTimes, vaultTarget, type DetailActions, type ItemTarget } from "./vault.ts";

const round = (name: "identification" | "question-mark-circle", colors: string, size: string) =>
	h(
		"div",
		{ class: cx("flex shrink-0 items-center justify-center rounded-xl", colors, size), attrs: { "aria-hidden": "true" } },
		icon(name, size === "size-10" || size === "size-8" ? "size-5" : "size-7"),
	);

export const identityAvatar = (size = "size-10"): HTMLElement => round("identification", "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300", size);

/** For items of a type that only a newer version of Passky knows. */
export const unknownAvatar = (size = "size-10"): HTMLElement =>
	round("question-mark-circle", "bg-gray-100 text-gray-600 dark:bg-white/10 dark:text-gray-300", size);

/** The name and the place of an identity, without what its title already says. */
export function identityLine(entry: Pick<Entry, "website" | "data">): string[] {
	const parts = identitySummary(readIdentity(entry.data)).filter((part) => part !== entry.website);
	return parts.length > 0 ? parts : [t("identity")];
}

function addressLines(identity: IdentityData): string {
	return [
		identity.address1,
		identity.address2,
		[identity.postalCode, identity.city].filter(Boolean).join(" "),
		identity.state,
		countryName(identity.country, currentLanguage()),
	]
		.filter(Boolean)
		.join("\n");
}

export function identityDetail(context: Context, entry: StoredEntry, actions: DetailActions): HTMLElement {
	const identity = readIdentity(entry.data);
	const field = (label: MessageKey, value: string, options: Parameters<typeof detailField>[3] = {}) =>
		value ? detailField(context, t(label), value, options) : null;

	return article(
		actions,
		header(entry, identityAvatar("size-14"), h("p", { class: "mt-0.5 text-sm text-gray-500 dark:text-gray-400" }, t("identity")), context, actions),
		h(
			"div",
			{ class: "mt-8 space-y-3" },
			field("fullName", identityName(identity)),
			field("email", identity.email),
			field("phone", identity.phone),
			field("company", identity.company),
			field("address", addressLines(identity), { multiline: true, copy: addressLines(identity) }),
			field("birthdate", identity.birthdate ? formatDate(`${identity.birthdate}T12:00:00`) : ""),
			field("taxNumber", identity.taxNumber, { secret: true }),
			field("nationalId", identity.nationalId, { secret: true }),
			field("passportNumber", identity.passport, { secret: true }),
			field("licenseNumber", identity.license, { secret: true }),
			customFieldRows(context, entry),
			field("note", entry.message, { multiline: true }),
			itemTimes(entry),
		),
	);
}

export function unknownDetail(context: Context, entry: StoredEntry, actions: DetailActions): HTMLElement {
	return article(
		actions,
		header(entry, unknownAvatar("size-14"), h("p", { class: "mt-0.5 text-sm text-gray-500 dark:text-gray-400" }, t("unknownItem")), context, actions),
		h("div", { class: "mt-8 space-y-3" }, h("p", { class: "text-sm text-gray-600 dark:text-gray-300" }, t("unknownItemText")), itemTimes(entry)),
	);
}

const group = (title: string, hint: string | null, ...children: (HTMLElement | null)[]) =>
	h(
		"fieldset",
		{ class: "space-y-4" },
		h("legend", { class: "text-sm font-semibold text-gray-900 dark:text-white" }, title),
		hint ? h("p", { class: "text-sm text-gray-500 dark:text-gray-400" }, hint) : null,
		...children,
	);

const pair = (...children: HTMLElement[]) => h("div", { class: "grid gap-4 sm:grid-cols-2" }, ...children);

export function editIdentity(
	context: Context,
	entry: StoredEntry | null,
	done: () => void,
	initialFolder = "",
	target: ItemTarget = vaultTarget(context, entry),
): void {
	const identity = readIdentity(entry?.data ?? "");
	const title = textField({
		label: t("cardName"),
		name: "identity-name",
		value: entry?.website ?? "",
		placeholder: t("identityNamePlaceholder"),
		required: false,
		showOptional: true,
		maxLength: 100,
	});
	const fields = new Map<IdentityField, Field>();
	const input = (name: IdentityField, label: MessageKey, options: Partial<FieldOptions> = {}): HTMLElement => {
		const settings = { label: t(label), name, value: identity[name], required: false, showOptional: false, maxLength: IDENTITY_FIELD_MAX, ...options };
		const field = options.type === "password" ? passwordField({ ...settings, autocomplete: "off" }) : textField(settings);
		fields.set(name, field);
		return field.root;
	};

	const language = currentLanguage();
	const collator = new Intl.Collator(language);
	const countries = countryCodes.map((code) => ({ value: code, label: countryName(code, language) })).sort((a, b) => collator.compare(a.label, b.label));
	// An imported country that Passky does not know stays as it was written.
	if (identity.country && !countryCodes.includes(identity.country)) countries.unshift({ value: identity.country, label: identity.country });
	let country = identity.country;

	const folder = folderPicker(context.account!, entry?.folder ?? initialFolder);
	const message = textField({ label: t("note"), name: "message", value: entry?.message ?? "", multiline: true, required: false, maxLength: 5000 });
	const extra = customFieldsEditor(entry?.data ?? "");
	let favorite = entry?.favorite ?? false;
	const error = formError();
	const save = button({ label: t("save"), type: "submit" });
	let dialog: ReturnType<typeof openDialog>;

	const form = h(
		"form",
		{
			class: "space-y-6",
			on: {
				submit: (event) => {
					event.preventDefault();
					error.show(null);
					const typed = { ...Object.fromEntries([...fields].map(([name, field]) => [name, field.value()])), country };
					const data = identityData(typed);
					const details = readIdentity(data);
					if (Object.values(details).every((value) => !value)) return error.show(t("identityEmpty"));
					const name = title.value().trim() || identityName(details) || details.company;
					const value = emptyEntry({
						website: name.length > 1 ? name.slice(0, 100) : t("identity"),
						message: message.value(),
						folder: folder.value().trim(),
						favorite,
						kind: "identity",
						data: extra.apply(data),
					});
					if (validateEntry(value) !== null) return error.show(t("errorInvalidField"));
					void saving(target, value, done, () => dialog, error, save);
				},
			},
		},
		title.root,
		group(
			t("identityPerson"),
			null,
			pair(input("firstName", "firstName"), input("lastName", "lastName")),
			pair(input("middleName", "middleName"), input("birthdate", "birthdate", { type: "date", maxLength: undefined })),
			pair(
				input("email", "email", { type: "email", inputMode: "email" }),
				input("phone", "phone", { type: "tel", inputMode: "tel", placeholder: "+386 40 123 456" }),
			),
		),
		group(
			t("address"),
			null,
			input("company", "company"),
			input("address1", "addressLine1"),
			input("address2", "addressLine2"),
			pair(input("postalCode", "postalCode"), input("city", "city")),
			pair(
				input("state", "state"),
				selectField({
					label: t("country"),
					name: "country",
					value: country,
					choices: [{ value: "", label: t("countryNone") }, ...countries],
					stacked: true,
					onChange: (value) => (country = value),
				}),
			),
		),
		group(
			t("identityDocuments"),
			t("identityDocumentsText"),
			pair(input("taxNumber", "taxNumber", { type: "password" }), input("nationalId", "nationalId", { type: "password" })),
			pair(input("passport", "passportNumber", { type: "password" }), input("license", "licenseNumber", { type: "password" })),
		),
		extra.root,
		target.personal ? folder.root : null,
		message.root,
		target.personal ? toggle({ label: t("favorite"), checked: favorite, onChange: (checked) => (favorite = checked) }) : null,
		error.root,
		h(
			"div",
			{ class: "flex flex-col-reverse gap-3 sm:flex-row sm:justify-end" },
			button({ label: t("cancel"), variant: "secondary", onClick: () => dialog.close() }),
			save,
		),
	);

	dialog = dialogShell(entry ? t("editIdentity") : t("addIdentity"), form);
	queueMicrotask(() => title.input.focus());
}

export async function fillIdentity(current: CurrentPage, entry: StoredEntry, close: () => void = () => window.close()): Promise<void> {
	if (!current.page.secure) return void toast(t("fillInsecure"), "error", 6000);
	if (!current.tab.fillIdentity) return void toast(t("fillFailed"), "error", 6000);
	const outcome = await current.tab.fillIdentity(identityFill(entry.data), current.page.host).catch(() => "failed" as const);
	if (outcome === "filled") return close();
	toast(outcome === "no-fields" ? t("identityFillNoFields") : outcome === "wrong-page" ? t("fillWrongPage") : t("fillFailed"), "error", 8000);
}

export function identityFillBlock(current: CurrentPage, identities: StoredEntry[], select: (id: number) => void): HTMLElement {
	return h(
		"section",
		{
			class: "border-b border-gray-200 bg-sky-50/60 px-4 py-3 dark:border-white/10 dark:bg-sky-500/5",
			attrs: { "aria-label": t("identityFillFor", { host: current.page.host }) },
		},
		h(
			"p",
			{ class: "flex items-center gap-1.5 text-xs font-semibold text-sky-700 dark:text-sky-300" },
			icon("identification", "size-4"),
			t("identityFillFor", { host: current.page.host }),
		),
		h(
			"ul",
			{ class: "mt-2 space-y-1" },
			identities.map((entry) => {
				const fill = button({
					label: t("fill"),
					size: "sm",
					onClick: async () => {
						setBusy(fill, true);
						await fillIdentity(current, entry);
						setBusy(fill, false);
					},
				});
				fill.setAttribute("aria-label", t("identityFillWith", { identity: entry.website }));
				return h(
					"li",
					{ class: "flex items-center gap-3 rounded-lg bg-white px-3 py-2 ring-1 ring-gray-900/10 dark:bg-white/5 dark:ring-white/10" },
					h(
						"button",
						{ type: "button", class: "flex min-w-0 flex-1 items-center gap-3 text-left", on: { click: () => select(entry.id) } },
						identityAvatar("size-8"),
						h(
							"div",
							{ class: "min-w-0" },
							h("p", { class: "truncate text-sm font-semibold" }, entry.website),
							metaLine(identityLine(entry), "flex-nowrap text-xs text-gray-500 dark:text-gray-400"),
						),
					),
					fill,
				);
			}),
		),
	);
}
