import type { Entry } from "@rabbit-company/passky-api";

import { exportBackup, exportCannotKeepHiddenFields, exportEntries, type ExportFormat } from "../../core/exporters.ts";
import { fieldsInNote } from "../../core/custom-fields.ts";
import { ImportError, importFile, readBackupFile, type ImportFormat } from "../../core/importers.ts";
import { planImport } from "../../core/import-plan.ts";
import { VaultFilesError, validVaultName, vaultName, type VaultFiles } from "../../core/vault-files.ts";
import { copyToLocalVault, isVaultFile, readVaultFile } from "../../core/vault-transfer.ts";
import { confirmDialog } from "../components/dialog.ts";
import { passwordField } from "../components/fields.ts";
import { toast } from "../components/toast.ts";
import { strengthMeter, strengthOf } from "../components/visuals.ts";
import type { Context } from "../context.ts";
import { h } from "../dom.ts";
import { describeError, passwordCount, t } from "../i18n.ts";
import { icon, type IconName } from "../icons.ts";
import { minimumMasterPasswordBits } from "./auth.ts";
import { vaultChooser, vaultNameField, vaultWarning } from "./local-vault.ts";
import { card, pageHeader } from "./shell.ts";

const managers: Record<ImportFormat, { name: string; logo: string; accept: string }> = {
	passky: {
		name: "Passky",
		logo: "assets/logo.svg",
		accept: ".json,.passky,application/json",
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
		// A vault file is a whole vault with a master password of its own, which is asked for.
		if (format === "passky") {
			const text = await file.text();
			if (isVaultFile(text)) return bringInVault(context, text);
		}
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

/**
 * Copies the items of a local vault into the vault that is open, after the master password of that vault opened it.
 * `file` is the text of a vault file that was picked already. Without one the vaults of this device are offered.
 */
function bringInVault(context: Context, file: string | null): void {
	const files = context.platform.vaults;
	const account = context.account!;
	const chooser = file === null && files ? vaultChooser(files, "", false, { storage: false, exclude: account.local ? account.username : null }) : null;
	const password = passwordField({ label: t("transferVaultPassword"), name: "vault-password", autocomplete: "off" });

	confirmDialog({
		title: t("transferFromVault"),
		text: file === null ? t("transferFromVaultDialog") : t("transferVaultFileText"),
		confirm: t("continue"),
		icon: "arrow-down-tray",
		extra: h("div", { class: "space-y-4", attrs: { "data-bring-in-vault": "" } }, chooser?.root ?? null, password.root),
		canConfirm: () => {
			const entered = password.value().length > 0;
			password.setError(entered ? null : t("enterMasterPassword"));
			return entered;
		},
		onConfirm: async () => {
			const choice = chooser?.value() ?? null;
			if (file === null && (!choice || "storage" in choice)) throw new Error(t("localVaultChoose"));
			try {
				let text = file;
				if (choice && "text" in choice && typeof choice.text === "string") text = choice.text;
				else if (choice && files) text = (await files.read(choice.name))?.text ?? null;
				if (text === null) throw new VaultFilesError("missing");
				const { entries, damaged } = await readVaultFile(text, password.value());
				// Asked once this dialog closed, as only one is open at a time.
				setTimeout(() => void confirmImport(context, entries, damaged, t("localVault")));
			} catch (caught) {
				throw new Error(describeError(caught));
			}
		},
	});
	queueMicrotask(() => (chooser ? null : password.input.focus()));
}

/** Makes a new local vault on this device with a copy of everything the account holds. */
function copyToVault(context: Context, files: VaultFiles): void {
	const name = vaultNameField(files, false);
	const meter = strengthMeter({ hints: true });
	const password = passwordField({
		label: t("masterPassword"),
		name: "password",
		hint: t("masterPasswordHint"),
		hintOnFocus: true,
		autocomplete: "new-password",
		onInput: meter.update,
	});
	const confirm = passwordField({ label: t("confirmMasterPassword"), name: "confirm", autocomplete: "new-password" });
	const warning = vaultWarning(false);
	const understood = h("p", { class: "text-sm text-red-600 dark:text-red-400", hidden: true, attrs: { role: "alert" } }, t("localVaultUnderstandRequired"));

	confirmDialog({
		title: t("transferToVault"),
		text: t("transferToVaultDialog"),
		confirm: t("createVault"),
		icon: "arrow-up-tray",
		extra: h(
			"div",
			{ class: "space-y-4", attrs: { "data-copy-to-vault": "" } },
			name.root,
			h("div", { class: "space-y-2" }, password.root, meter.root),
			confirm.root,
			warning.root,
			understood,
		),
		canConfirm: () => {
			const named = validVaultName(vaultName(name.value()));
			const strong = strengthOf(password.value()).bits >= minimumMasterPasswordBits;
			const same = password.value() === confirm.value();
			name.setError(named ? null : t("vaultErrorName"));
			password.setError(strong ? null : t("passwordTooWeak"));
			confirm.setError(same ? null : t("passwordsDoNotMatch"));
			const fine = named && strong && same;
			understood.hidden = !fine || warning.confirmed();
			return fine && warning.confirmed();
		},
		onConfirm: async () => {
			try {
				const copy = await copyToLocalVault(context.account!, files, name.value(), password.value());
				toast(
					[
						t("transferToVaultDone", { name: copy.name, items: passwordCount(copy.copied) }),
						copy.failed > 0 ? t("transferToVaultFailed", { count: copy.failed }) : "",
					]
						.filter(Boolean)
						.join(" "),
					copy.failed > 0 ? "error" : "success",
					10000,
				);
			} catch (caught) {
				throw new Error(describeError(caught));
			}
		},
	});
}

/** One of the things to do with a local vault: what it is, and the button that starts it. */
function vaultAction(symbol: IconName, title: string, text: string, onClick: () => void): HTMLElement {
	return h(
		"button",
		{
			type: "button",
			class:
				"flex w-full items-center gap-4 rounded-xl bg-gray-50 p-4 text-left ring-1 ring-gray-200 transition hover:bg-gray-100 dark:bg-white/5 dark:ring-white/10 dark:hover:bg-white/10",
			on: { click: onClick },
		},
		h("div", { class: "flex size-10 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white" }, icon(symbol)),
		h("div", {}, h("p", { class: "text-sm font-semibold" }, title), h("p", { class: "text-sm text-gray-600 dark:text-gray-400" }, text)),
	);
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
	const files = context.platform.vaults;
	const account = context.account!;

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
		files
			? h(
					"section",
					{ attrs: { "aria-label": t("transferLocalTitle") } },
					card(
						h("h2", { class: "text-base font-semibold" }, t("transferLocalTitle")),
						h("p", { class: "mt-1 text-sm text-gray-600 dark:text-gray-400" }, t("transferLocalText")),
						h(
							"div",
							{ class: "mt-4 space-y-2 sm:mt-5" },
							vaultAction("arrow-down-tray", t("transferFromVault"), t("transferFromVaultText"), () => bringInVault(context, null)),
							// A browser keeps a vault only together with a storage, and that is set up where a vault is created.
							account.local || files.needsStorage
								? null
								: vaultAction("arrow-up-tray", t("transferToVault"), t("transferToVaultText"), () => copyToVault(context, files)),
						),
					),
				)
			: null,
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
						// The backup of a local vault is its file, which opens on any device. The encrypted items alone would not.
						click: () => void context.platform.saveFile(context.account!.backupFile() ?? exportBackup([...context.account!.encryptedEntries()])),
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
