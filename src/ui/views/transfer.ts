import type { Entry } from "@rabbit-company/passky-api";

import { exportBackup, exportCannotKeepHiddenFields, exportEntries, type ExportFormat } from "../../core/exporters.ts";
import { fieldsInNote } from "../../core/custom-fields.ts";
import { ImportError, importFile, readBackupFile, type ImportFormat } from "../../core/importers.ts";
import { planImport } from "../../core/import-plan.ts";
import { confirmDialog } from "../components/dialog.ts";
import { toast } from "../components/toast.ts";
import type { Context } from "../context.ts";
import { h } from "../dom.ts";
import { describeError, passwordCount, t } from "../i18n.ts";
import { icon } from "../icons.ts";
import { card, pageHeader } from "./shell.ts";

const managers: Record<ImportFormat, { name: string; logo: string; accept: string }> = {
	passky: {
		name: "Passky",
		logo: "assets/logo.svg",
		accept: ".json,application/json",
	},
	bitwarden: {
		name: "Bitwarden",
		logo: "assets/managers/bitwarden.svg",
		accept: ".json,.csv",
	},
	protonpass: {
		name: "Proton Pass",
		logo: "assets/managers/protonpass.svg",
		accept: ".zip,.json,.csv",
	},
	apple: {
		name: "Apple Passwords",
		logo: "assets/managers/apple-passwords.svg",
		accept: ".csv,text/csv",
	},
	lastpass: {
		name: "LastPass",
		logo: "assets/managers/lastpass.svg",
		accept: ".csv,text/csv",
	},
	chromium: {
		name: "Chrome, Edge, Brave",
		logo: "assets/managers/chrome.svg",
		accept: ".csv,text/csv",
	},
	firefox: {
		name: "Firefox",
		logo: "assets/managers/firefox.svg",
		accept: ".csv,text/csv",
	},
	onepassword: {
		name: "1Password",
		logo: "assets/managers/onepassword.svg",
		accept: ".1pux,.csv,text/csv",
	},
	dashlane: {
		name: "Dashlane",
		logo: "assets/managers/dashlane.svg",
		accept: ".zip,.csv,text/csv",
	},
	nordpass: {
		name: "NordPass",
		logo: "assets/managers/nordpass.svg",
		accept: ".csv,text/csv",
	},
	enpass: {
		name: "Enpass",
		logo: "assets/managers/enpass.svg",
		accept: ".json,.csv",
	},
	keepassxc: {
		name: "KeePassXC",
		logo: "assets/managers/keepassxc.svg",
		accept: ".csv,text/csv",
	},
	keepass: {
		name: "KeePass",
		logo: "assets/managers/keepass.svg",
		accept: ".xml,text/xml,application/xml",
	},
	keeper: {
		name: "Keeper",
		logo: "assets/managers/keeper.svg",
		accept: ".json,.csv,text/csv",
	},
	kaspersky: {
		name: "Kaspersky",
		logo: "assets/managers/kaspersky.svg",
		accept: ".txt,text/plain",
	},
	roboform: {
		name: "RoboForm",
		logo: "assets/managers/roboform.svg",
		accept: ".csv,text/csv",
	},
	csv: {
		name: "",
		logo: "assets/managers/csv.svg",
		accept: ".csv,text/csv",
	},
};

/** The tile's name, and the source named in messages, where "Other (CSV)" would read oddly. */
function tileName(format: ImportFormat): string {
	return format === "csv" ? t("importOtherCsv") : managers[format].name;
}

function sourceName(format: ImportFormat): string {
	return format === "csv" ? t("importCsvSource") : managers[format].name;
}

const exportManagers: Exclude<ExportFormat, "passky-backup">[] = [
	"passky",
	"bitwarden",
	"protonpass",
	"lastpass",
	"keepassxc",
	"nordpass",
	"keeper",
	"dashlane",
];

const maximumFileSize = 20 * 1024 * 1024;

function pickFile(accept: string): Promise<File | null> {
	return new Promise((resolve) => {
		const input = h("input", {
			type: "file",
			accept,
			hidden: true,
			on: {
				change: async () => {
					const file = input.files?.[0];
					input.remove();
					if (file && file.size > maximumFileSize) toast(t("importTooLarge", { size: maximumFileSize / 1024 / 1024 }), "error", 6000);
					resolve(file && file.size <= maximumFileSize ? file : null);
				},
				cancel: () => {
					input.remove();
					resolve(null);
				},
			},
		});
		document.body.append(input);
		input.click();
	});
}

function tile(name: string, logo: string, label: string, onClick: () => void): HTMLElement {
	return h(
		"button",
		{
			type: "button",
			class:
				"flex items-center gap-3 rounded-xl px-3 py-2 text-left ring-1 ring-gray-200 transition hover:bg-gray-50 hover:ring-gray-300 sm:p-3 dark:ring-white/10 dark:hover:bg-white/5",
			attrs: { "aria-label": label },
			on: { click: onClick },
		},
		h("img", {
			src: logo,
			alt: "",
			class: "size-8 rounded-lg bg-white object-contain p-1 sm:size-9",
		}),
		h("span", { class: "flex-1 text-sm font-medium" }, name),
		icon("chevron-right", "size-4 text-gray-400 sm:hidden"),
	);
}

async function runImport(context: Context, format: ImportFormat): Promise<void> {
	if (context.platform.openInTab) return context.show({ name: "main", section: "transfer" });
	const manager = managers[format];
	const file = await pickFile(manager.accept);
	if (file === null) return;

	let entries: Entry[];
	let skipped = 0;

	try {
		const result = await importFile(format, file);
		entries = result.entries;
		skipped = result.skipped.length;
	} catch (caught) {
		if (caught instanceof ImportError && caught.reason === "encrypted-backup" && format === "passky") return restoreBackup(context, await file.text());
		const reason = caught instanceof ImportError ? caught.reason : null;
		toast(
			reason === "encrypted-backup"
				? t("importEncrypted")
				: reason === "encrypted-export"
					? t("importEncryptedExport", { manager: sourceName(format) })
					: format === "csv"
						? t("importInvalidCsv")
						: t("importInvalid", { manager: sourceName(format) }),
			"error",
			6000,
		);
		return;
	}

	await confirmImport(context, entries, skipped, sourceName(format));
}

async function restoreBackup(context: Context, content: string): Promise<void> {
	try {
		const result = await context.account!.readBackup(readBackupFile(content));
		await confirmImport(context, result.entries, result.failed, "Passky");
	} catch {
		toast(t("importInvalid", { manager: "Passky" }), "error", 6000);
	}
}

async function confirmImport(context: Context, entries: Entry[], skipped: number, manager: string): Promise<void> {
	if (entries.length === 0) return toast(t("importNothing"), "error");

	const account = context.account!;
	// Older servers have no place for custom fields, so there they stay readable in the note.
	const fitting = account.capabilities.itemTypes ? entries : entries.map(fieldsInNote);
	const plan = planImport(account.entries, fitting, account.capabilities.itemTypes);
	if (plan.add.length === 0 && plan.names.length === 0) return toast(t("importNothingNew"));

	confirmDialog({
		title: t("importFrom", { manager }),
		text: [
			`${passwordCount(plan.add.length)}.`,
			plan.names.length > 0 ? t("importNames", { count: plan.names.length }) : "",
			plan.duplicates > 0 ? t("importDuplicates", { count: plan.duplicates }) : "",
			skipped > 0 ? t("importSkipped", { count: skipped }) : "",
		]
			.filter(Boolean)
			.join(" "),
		confirm: t("importTitle"),
		icon: "arrow-down-tray",
		onConfirm: async () => {
			try {
				const summary = plan.add.length > 0 ? await account.import(plan.add) : { imported: 0 };
				await account.nameLogins(plan.names);
				toast(
					[
						summary.imported > 0 || plan.names.length === 0 ? t("imported", { count: summary.imported }) : "",
						plan.names.length > 0 ? t("importedNames", { count: plan.names.length }) : "",
					]
						.filter(Boolean)
						.join(" "),
				);
			} catch (caught) {
				throw new Error(describeError(caught));
			}
		},
	});
}

function runExport(context: Context, format: Exclude<ExportFormat, "passky-backup">): void {
	if (exportCannotKeepHiddenFields(format, context.account!.entries)) return toast(t("exportHiddenFieldsUnsupported"), "error", 10000);
	confirmDialog({
		title: t("exportWarningTitle"),
		text: t("exportWarningText"),
		confirm: t("exportConfirm"),
		danger: true,
		icon: "exclamation-triangle",
		onConfirm: async () => {
			const entries = [...context.account!.entries];
			if (exportCannotKeepHiddenFields(format, entries)) throw new Error(t("exportHiddenFieldsUnsupported"));
			await context.platform.saveFile(exportEntries(format, entries));
			if (format === "protonpass") toast(t("exportProtonPassHint"), "success", 10000);
		},
	});
}

export function transferView(context: Context): HTMLElement {
	const importable = Object.entries(managers) as [ImportFormat, (typeof managers)[ImportFormat]][];

	return h(
		"div",
		{ class: "mx-auto max-w-2xl space-y-6 p-4 sm:p-8" },
		pageHeader(t("transfer")),
		card(
			h("h2", { class: "text-base font-semibold" }, t("importTitle")),
			h("p", { class: "mt-1 text-sm text-gray-600 dark:text-gray-400" }, t("importText")),
			h(
				"div",
				{
					class: "mt-4 grid grid-cols-1 gap-2 sm:mt-5 sm:grid-cols-3 sm:gap-3",
				},
				importable.map(([format, manager]) =>
					tile(tileName(format), manager.logo, t("importFrom", { manager: sourceName(format) }), () => void runImport(context, format)),
				),
			),
		),
		card(
			h("h2", { class: "text-base font-semibold" }, t("exportTitle")),
			h("p", { class: "mt-1 text-sm text-gray-600 dark:text-gray-400" }, t("exportText")),
			h(
				"button",
				{
					type: "button",
					class:
						"mt-5 flex w-full items-center gap-4 rounded-xl bg-indigo-50 p-4 text-left ring-1 ring-indigo-200 transition hover:bg-indigo-100 dark:bg-indigo-500/10 dark:ring-indigo-500/30 dark:hover:bg-indigo-500/20",
					on: {
						click: () => void context.platform.saveFile(exportBackup([...context.account!.encryptedEntries()])),
					},
				},
				h(
					"div",
					{
						class: "flex size-10 items-center justify-center rounded-lg bg-indigo-600 text-white",
					},
					icon("lock-closed"),
				),
				h(
					"div",
					{},
					h("p", { class: "text-sm font-semibold" }, t("exportBackup")),
					h("p", { class: "text-sm text-gray-600 dark:text-gray-400" }, t("exportBackupText")),
				),
			),
			h(
				"div",
				{ class: "mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3 sm:gap-3" },
				exportManagers.map((format) =>
					tile(managers[format].name, managers[format].logo, t("exportAs", { manager: managers[format].name }), () => runExport(context, format)),
				),
			),
		),
	);
}
