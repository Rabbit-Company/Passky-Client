// The parts of the sign in, create and settings screens that only a local vault has.

import type { Account } from "../../core/account.ts";
import { freeVaultName, validVaultName, vaultName, type VaultFiles } from "../../core/vault-files.ts";
import { StorageAccessError, defaultObjectName, validStorageSettings, vaultNameOf, type StorageSettings } from "../../core/vault-storage.ts";
import { VaultFile } from "../../vault-file/index.ts";
import { button } from "../components/button.ts";
import { confirmDialog } from "../components/dialog.ts";
import { checkbox, passwordField, selectField, textField, type Field } from "../components/fields.ts";
import { toast } from "../components/toast.ts";
import { cx, h, replace } from "../dom.ts";
import { describeError, t } from "../i18n.ts";
import { icon } from "../icons.ts";

/** Where the account is kept, for the line under its name: the server, or that it is a local vault. */
export function accountPlace(account: Account): string {
	return account.local ? t("localVault") : new URL(account.server).host;
}

/**
 * A vault of this device by its name, a vault file the person picked, or a vault in a storage. The last two are not
 * on this device yet.
 */
export type VaultChoice = { name: string } | { name: string; text: string; folder?: string } | { name: string; storage: StorageSettings };

/** A name of a vault can not hold a colon, so these never stand for one. */
const FROM_FILE = ":file";
const FROM_STORAGE = ":storage";

/**
 * What a browser asks for before Passky can reach a storage from it. The app says so once when it starts. `note`
 * is what the person has to set up at the storage, and `allow` asks the browser for its permission.
 */
export const storageAccess: { note: () => string | null; allow: (endpoint: string) => Promise<boolean> } = {
	note: () => null,
	allow: async () => true,
};

/** Asks the browser to let Passky reach the storage. Has to run while the person clicks. */
export async function allowStorage(settings: StorageSettings): Promise<void> {
	if (!(await storageAccess.allow(settings.endpoint))) throw new StorageAccessError();
}

/** Settings that are valid in every field, to check one field at a time against. */
const sampleStorage: StorageSettings = {
	endpoint: "https://storage.example",
	region: "auto",
	bucket: "bucket",
	accessKeyId: "id",
	secretAccessKey: "secret",
	object: "vault.passky",
};

/**
 * The fields that say where a vault is synced to. `check` marks the fields that hold something a storage can not
 * have and says whether all of them are fine.
 */
export function storageFields(current: Partial<StorageSettings>): { root: HTMLElement; value(): StorageSettings; check(): boolean } {
	const text = (name: keyof StorageSettings, label: string, more: { hint?: string; placeholder?: string; maxLength: number }) =>
		textField({ label, name: `storage-${name}`, value: current[name] ?? "", monospace: true, ...more });
	const fields = {
		endpoint: text("endpoint", t("syncEndpoint"), { hint: t("syncEndpointHint"), placeholder: "https://", maxLength: 512 }),
		region: text("region", t("syncRegion"), { hint: t("syncRegionHint"), maxLength: 32 }),
		bucket: text("bucket", t("syncBucket"), { maxLength: 63 }),
		accessKeyId: text("accessKeyId", t("syncAccessKey"), { maxLength: 128 }),
		secretAccessKey: passwordField({
			label: t("syncSecretKey"),
			name: "storage-secretAccessKey",
			value: current.secretAccessKey ?? "",
			autocomplete: "off",
			maxLength: 256,
		}),
		object: text("object", t("syncObject"), { hint: t("syncObjectHint"), maxLength: 512 }),
	};
	if (!current.region) fields.region.input.value = "auto";

	const value = (): StorageSettings => ({
		endpoint: fields.endpoint.value().trim(),
		region: fields.region.value().trim(),
		bucket: fields.bucket.value().trim(),
		accessKeyId: fields.accessKeyId.value().trim(),
		secretAccessKey: fields.secretAccessKey.value().trim(),
		object: fields.object.value().trim(),
	});

	const note = storageAccess.note();

	return {
		root: h(
			"div",
			{ class: "space-y-4", attrs: { "data-storage-fields": "" } },
			note
				? h(
						"div",
						{ class: "flex gap-3 rounded-lg bg-indigo-50 p-3 text-indigo-800 dark:bg-indigo-500/10 dark:text-indigo-300", attrs: { role: "note" } },
						icon("information-circle", "size-5 shrink-0"),
						h("p", { class: "text-sm break-words" }, note),
					)
				: null,
			fields.endpoint.root,
			h("div", { class: "grid gap-4 sm:grid-cols-2" }, fields.bucket.root, fields.region.root),
			fields.accessKeyId.root,
			fields.secretAccessKey.root,
			fields.object.root,
		),
		value,
		check() {
			const settings = value();
			let fine = true;
			for (const name of Object.keys(fields) as (keyof StorageSettings)[]) {
				const valid = validStorageSettings({ ...sampleStorage, [name]: settings[name] });
				fields[name].setError(valid ? null : t(name === "endpoint" ? "syncEndpointError" : "syncFieldError"));
				fine &&= valid;
			}
			return fine;
		},
	};
}

/** Asks where a vault is kept that this device has no copy of yet. */
function askForStorage(
	current: Partial<StorageSettings> | null,
	done: (settings: StorageSettings) => void,
	texts: { title: string; text: string } = { title: t("syncGetTitle"), text: t("syncGetText") },
): void {
	const fields = storageFields(current ?? {});
	confirmDialog({
		...texts,
		confirm: t("continue"),
		icon: "server",
		extra: fields.root,
		canConfirm: fields.check,
		onConfirm: async () => {
			const settings = fields.value();
			// This dialog shows the message of what went wrong as it is.
			if (!(await storageAccess.allow(settings.endpoint))) throw new Error(t("syncAccessRefused"));
			done(settings);
		},
	});
}

/**
 * Lets the person say which storage keeps a new vault, where a vault can not do without one. `vault` is the name
 * the vault is about to get.
 */
export function storageChoice(compact: boolean, vault: () => string): { root: HTMLElement; value(): StorageSettings | null } {
	let chosen: StorageSettings | null = null;
	const place = h("p", { class: cx(compact ? "text-xs" : "text-sm", "break-all text-gray-600 dark:text-gray-400"), attrs: { "data-storage-chosen": "" } });
	place.hidden = true;
	const suggested = () => (validVaultName(vaultName(vault())) ? { object: defaultObjectName(vaultName(vault())) } : {});

	const choose = button({
		label: t("localVaultChooseStorage"),
		variant: "secondary",
		size: "sm",
		icon: "server",
		onClick: () =>
			askForStorage(
				chosen ?? suggested(),
				(settings) => {
					chosen = settings;
					place.hidden = false;
					place.textContent = t("localVaultStorageChosen", { place: `${new URL(settings.endpoint).host}/${settings.bucket}/${settings.object}` });
				},
				{ title: t("syncNewTitle"), text: t("syncNewText") },
			),
	});

	return { root: h("div", { class: "space-y-2", attrs: { "data-storage-choice": "" } }, choose, place), value: () => chosen };
}

interface WaitingChoice {
	picked: { name: string; text: string; path?: string } | null;
	stored: StorageSettings | null;
	selected: string;
	keepSynced: boolean;
}
const waitingChoices = new WeakMap<VaultFiles, WaitingChoice>();

export function forgetVaultChoice(files: VaultFiles): void {
	waitingChoices.delete(files);
}

/**
 * Chooses the local vault to open: one of this device, a file from elsewhere, such as a copy from another computer,
 * or a vault in a storage. `remembered` is the vault that was open last. `options` leave out the storage, or the
 * vault by one name, where those make no sense to choose.
 */
export function vaultChooser(
	files: VaultFiles,
	remembered: string,
	compact: boolean,
	options: { storage?: boolean; file?: boolean; exclude?: string | null; keep?: boolean } = {},
): { root: HTMLElement; value(): VaultChoice | null } {
	const waiting = options.keep ? waitingChoices.get(files) : undefined;
	let names: string[] = [];
	let picked: { name: string; text: string; path?: string } | null = waiting?.picked ?? null;
	// For a file in a folder that another program carries to the other devices. Off, so a file is only read by default.
	const keepSynced = checkbox({ label: t("localVaultKeepSynced"), name: "keep-synced" });
	const synced = h(
		"div",
		{ class: "space-y-1", attrs: { "data-keep-synced": "" } },
		keepSynced.root,
		h("p", { class: cx(compact ? "text-xs" : "text-sm", "text-gray-600 dark:text-gray-400") }, t("localVaultKeepSyncedHint")),
	);
	keepSynced.input.checked = waiting?.keepSynced === true;
	let stored: StorageSettings | null = waiting?.stored ?? null;
	let selected = waiting?.selected ?? remembered;
	const remember = () => {
		if (!options.keep) return;
		if (picked || stored) waitingChoices.set(files, { picked, stored, selected, keepSynced: keepSynced.input.checked });
		else waitingChoices.delete(files);
	};
	keepSynced.input.addEventListener("change", remember);
	// Until the vaults of this device are known, the remembered one stays chosen.
	let listed = false;
	const list = h("div");

	const render = () => {
		const choices = [
			...names.map((name) => ({ value: name, label: name })),
			...(picked ? [{ value: FROM_FILE, label: t("localVaultFromFile", { name: picked.name }) }] : []),
			...(stored ? [{ value: FROM_STORAGE, label: t("localVaultFromStorage", { name: vaultNameOf(stored.object) }) }] : []),
		];
		if (listed && !choices.some((choice) => choice.value === selected)) selected = choices[0]?.value ?? "";
		// Only where the device can keep hold of the file, and only on the sign in screen.
		synced.hidden = !(selected === FROM_FILE && picked?.path && options.storage !== false);
		remember();

		replace(
			list,
			choices.length > 0
				? selectField({
						label: t("localVaultSelect"),
						name: "vault",
						value: selected,
						choices,
						stacked: true,
						compact,
						onChange: (value) => {
							selected = value;
							render();
						},
					})
				: listed
					? h("p", { class: "text-sm text-gray-600 dark:text-gray-400", attrs: { "data-no-vaults": "" } }, t("localVaultNone"))
					: null,
		);
	};

	const open = button({
		label: t("localVaultOpenFile"),
		variant: "ghost",
		size: "sm",
		icon: "folder",
		onClick: async () => {
			try {
				const file = await files.choose();
				if (!file) return;
				// Says at once when the file is no vault. Whether the password opens it shows when it is entered.
				VaultFile.idOf(file.text);
				picked = file;
				selected = FROM_FILE;
				render();
			} catch (caught) {
				toast(describeError(caught), "error");
			}
		},
	});

	const get = button({
		label: t("localVaultGet"),
		variant: "ghost",
		size: "sm",
		icon: "server",
		onClick: () =>
			askForStorage(stored, (settings) => {
				stored = settings;
				selected = FROM_STORAGE;
				render();
			}),
	});

	render();
	void files.list().then(
		(found) => {
			names = found.filter((name) => name !== options.exclude);
			listed = true;
			render();
		},
		(caught) => {
			listed = true;
			render();
			toast(describeError(caught), "error");
		},
	);

	return {
		root: h(
			"div",
			{ class: compact ? "space-y-1" : "space-y-2" },
			list,
			synced,
			h("div", { class: "flex flex-wrap justify-end gap-x-2" }, options.storage === false ? null : get, options.file === false ? null : open),
		),
		value: () => {
			if (selected === FROM_FILE)
				return (
					picked && { name: picked.name, text: picked.text, ...(picked.path && !synced.hidden && keepSynced.input.checked ? { folder: picked.path } : {}) }
				);
			if (selected === FROM_STORAGE) return stored && { name: vaultNameOf(stored.object), storage: stored };
			return listed && selected ? { name: selected } : null;
		},
	};
}

/** The name of a new local vault, filled in with one that is free. */
export function vaultNameField(files: VaultFiles, compact: boolean): Field {
	const field = textField({
		compact,
		hintOnFocus: true,
		label: t("localVaultName"),
		name: "vault-name",
		hint: t("localVaultNameHint"),
		maxLength: 64,
	});
	void files.list().then(
		(names) => {
			if (!field.input.value) field.input.value = freeVaultName(t("localVaultDefaultName"), names);
		},
		() => undefined,
	);
	return field;
}

/** What a local vault is and that nobody can recover it, with the box to tick before one is made. */
/**
 * What a local vault is and what it asks of the person. `browser` is set where the vault is kept in a browser, which
 * can clear it, so its file is the one in the storage.
 */
export function vaultWarning(compact: boolean, browser = false): { root: HTMLElement; confirmed(): boolean } {
	const understood = checkbox({ label: t("localVaultUnderstand"), name: "understand" });
	const text = cx(compact ? "text-xs" : "text-sm");

	return {
		root: h(
			"div",
			{ class: "space-y-3", attrs: { "data-vault-warning": "" } },
			h("p", { class: cx(text, "text-gray-600 dark:text-gray-400") }, t(browser ? "localVaultBrowserIntro" : "localVaultIntro")),
			h(
				"div",
				{ class: "flex gap-3 rounded-lg bg-amber-50 p-3 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300", attrs: { role: "note" } },
				icon("exclamation-triangle", "size-5 shrink-0"),
				h("p", { class: text }, t(browser ? "localVaultBrowserWarning" : "localVaultWarning")),
			),
			understood.root,
		),
		confirmed: () => understood.input.checked,
	};
}
