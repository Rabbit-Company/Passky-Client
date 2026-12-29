import { emptyEntry, validateEntry, type Entry, type StoredEntry } from "@rabbit-company/passky-api";

import {
	KeyItemError,
	keyAlgorithm,
	keyFingerprint,
	prepareKeyItem,
	readKeyData,
	summarizeKeyItem,
	unprotectedPrivateKey,
	type KeyKind,
	type KeyProblem,
	type KeySummary,
} from "../../core/items.ts";
import { formatFingerprint } from "../../core/pgp.ts";
import { KeyCheckError } from "../../core/key-material.ts";
import {
	PgpGenerateError,
	generatePgpKey,
	pgpAlgorithms,
	pgpVersions,
	type GeneratedPgpKey,
	type PgpAlgorithm,
	type PgpVersion,
} from "../../core/pgp-generate.ts";
import { matchesSnapshotKeys } from "../../core/snapshot-lock.ts";
import { canGenerateSshKey, generateSshKey, sshAlgorithms, type SshAlgorithm } from "../../core/ssh.ts";
import { button, setBusy } from "../components/button.ts";
import { confirmDialog, openDialog } from "../components/dialog.ts";
import { fingerprintPrompt } from "../components/fingerprint.ts";
import { metaLine } from "../components/meta.ts";
import { customFieldsEditor } from "../components/custom-fields.ts";
import { formError, generateButton, passwordField, selectField, textField, toggle, type Field } from "../components/fields.ts";
import { generateForLimit } from "../../core/generator.ts";
import { toast } from "../components/toast.ts";
import type { Context } from "../context.ts";
import { cx, h, replace } from "../dom.ts";
import { describeError, plural, t } from "../i18n.ts";
import { icon, type IconName } from "../icons.ts";
import type { CurrentPage } from "./autofill.ts";
import {
	copyButton,
	customFieldRows,
	detailActions,
	detailBack,
	detailField,
	folderLink,
	folderPicker,
	itemTimes,
	vaultTarget,
	type DetailActions,
} from "./vault.ts";

const maximumKeyFile = 64 * 1024;

export function keyIcon(kind: KeyKind): IconName {
	return kind === "ssh-key" ? "command-line" : "envelope";
}

export function keyLabel(kind: KeyKind): string {
	return kind === "ssh-key" ? t("sshKey") : t("pgpKey");
}

export function keyAvatar(kind: KeyKind, size = "size-10"): HTMLElement {
	return h(
		"div",
		{
			class: cx(
				"flex shrink-0 items-center justify-center rounded-xl",
				size,
				kind === "ssh-key" ? "bg-slate-800 text-emerald-300 dark:bg-slate-700" : "bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300",
			),
			attrs: { "aria-hidden": "true" },
		},
		icon(keyIcon(kind), size === "size-10" ? "size-5" : "size-7"),
	);
}

export function sshPublicKeyFillBlock(current: CurrentPage, entries: StoredEntry[], select: (id: number) => void): HTMLElement {
	return h(
		"section",
		{
			class: "border-b border-gray-200 bg-emerald-50/60 px-4 py-3 dark:border-white/10 dark:bg-emerald-500/5",
			attrs: { "aria-label": t("sshFillFor", { host: current.page.host }) },
		},
		h(
			"p",
			{ class: "flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300" },
			icon("command-line", "size-4"),
			t("sshFillFor", { host: current.page.host }),
		),
		h(
			"ul",
			{ class: "mt-2 space-y-1" },
			entries.map((entry) => {
				const fill = button({
					label: t("fill"),
					size: "sm",
					onClick: async () => {
						setBusy(fill, true);
						try {
							if (!current.page.secure || !current.tab.fillSshPublicKey) return void toast(t("fillInsecure"), "error", 6000);
							const publicKey = readKeyData(entry.data).publicKey.trim();
							if (!publicKey) return void toast(t("sshFillNoFields"), "error", 8000);
							const outcome = await current.tab.fillSshPublicKey(publicKey, current.page.host).catch(() => "no-fields" as const);
							if (outcome === "filled") window.close();
							else toast(outcome === "wrong-page" ? t("fillWrongPage") : t("sshFillNoFields"), "error", 8000);
						} finally {
							setBusy(fill, false);
						}
					},
				});
				fill.setAttribute("aria-label", t("sshFillWith", { key: entry.website }));
				return h(
					"li",
					{ class: "flex items-center gap-3 rounded-lg bg-white px-3 py-2 ring-1 ring-gray-900/10 dark:bg-white/5 dark:ring-white/10" },
					h(
						"button",
						{ type: "button", class: "flex min-w-0 flex-1 items-center gap-3 text-left", on: { click: () => select(entry.id) } },
						keyAvatar("ssh-key", "size-8"),
						h("p", { class: "min-w-0 flex-1 truncate text-sm font-semibold" }, entry.website),
					),
					fill,
				);
			}),
		),
	);
}

function fileName(name: string): string {
	return (
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "key"
	);
}

/** Asks for the master password, or a fingerprint where fingerprint unlock is on, before something sensitive is shown or used. */
export async function confirmIdentity(context: Context): Promise<boolean> {
	const account = context.account!;
	const biometrics = context.platform.biometrics;
	const password = passwordField({
		label: t("masterPassword"),
		name: "password",
		autocomplete: "current-password",
	});

	return new Promise((resolve) => {
		let confirmed = false;
		const focusPassword = () => password.input.focus();
		const fingerprint = biometrics
			? fingerprintPrompt({
					biometrics,
					purpose: "confirm",
					compact: true,
					accept: async (keys) => matchesSnapshotKeys(account.snapshot(), keys),
					onAccepted: () => {
						confirmed = true;
						dialog.close();
					},
					onPasswordNeeded: focusPassword,
				})
			: null;
		const dialog = confirmDialog({
			title: t("confirmIdentity"),
			text: t("confirmIdentityText"),
			confirm: t("continue"),
			icon: "lock-closed",
			extra: h("div", { class: "space-y-3" }, fingerprint?.root ?? null, password.root),
			onConfirm: async () => {
				fingerprint?.stop();
				if (!(await account.verifyMasterPassword(password.value()))) throw new Error(t("wrongPassword"));
				void biometrics?.renew(account.snapshot()).catch(() => undefined);
				confirmed = true;
			},
		});
		dialog.element.addEventListener("close", () => {
			fingerprint?.stop();
			resolve(confirmed);
		});
		if (!fingerprint) queueMicrotask(focusPassword);
	});
}

function keyBlock(label: string, value: string, actions: HTMLElement[]): HTMLElement {
	return h(
		"div",
		{ class: "rounded-xl bg-white px-4 py-3 shadow-xs ring-1 ring-gray-900/10 ring-inset dark:bg-white/5 dark:shadow-none dark:ring-0" },
		h(
			"div",
			{ class: "flex items-center justify-between gap-2" },
			h("p", { class: "text-xs font-medium text-gray-500 dark:text-gray-400" }, label),
			h("div", { class: "-my-1 flex items-center" }, actions),
		),
		h(
			"pre",
			{
				class:
					"relative mt-1 max-h-40 overflow-auto font-mono select-text text-xs leading-relaxed break-all whitespace-pre-wrap text-gray-800 dark:text-gray-200",
			},
			value,
		),
	);
}

function iconAction(label: string, name: IconName, onClick: () => void): HTMLButtonElement {
	return h(
		"button",
		{
			type: "button",
			title: label,
			class: "rounded-md p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-900 dark:hover:bg-white/10 dark:hover:text-white",
			attrs: { "aria-label": label },
			on: { click: onClick },
		},
		icon(name, "size-4"),
	);
}

function privateKeyBlock(context: Context, entry: StoredEntry, privateKey: string): HTMLElement {
	const root = h("div");
	let unlocked = false;
	const extension = entry.kind === "ssh-key" ? "" : "-private.asc";

	const unlock = async (then: () => void) => {
		if (!unlocked && !(await confirmIdentity(context))) return;
		unlocked = true;
		then();
	};

	const download = () =>
		confirmDialog({
			title: t("downloadPrivateTitle"),
			text: t("downloadPrivateText"),
			confirm: t("download"),
			icon: "arrow-down-tray",
			onConfirm: () =>
				context.platform.saveFile({
					name: `${fileName(entry.website)}${extension}`,
					type: entry.kind === "pgp-key" ? "application/pgp-keys" : "text/plain",
					content: privateKey,
				}),
		});

	const render = () =>
		replace(
			root,
			unlocked
				? keyBlock(t("privateKey"), privateKey, [
						iconAction(t("hide"), "eye-slash", () => ((unlocked = false), render())),
						copyButton(context, t("privateKey"), () => privateKey),
						iconAction(t("download"), "arrow-down-tray", download),
					])
				: h(
						"div",
						{
							class:
								"flex items-center gap-3 rounded-xl bg-white px-4 py-3 shadow-xs ring-1 ring-gray-900/10 ring-inset dark:bg-white/5 dark:shadow-none dark:ring-0",
						},
						h(
							"div",
							{ class: "min-w-0 flex-1" },
							h(
								"p",
								{
									class: "text-xs font-medium text-gray-500 dark:text-gray-400",
								},
								t("privateKey"),
							),
							h("p", { class: "mt-1 text-sm text-gray-500 dark:text-gray-400" }, t("privateKeyHidden")),
						),
						button({
							label: t("showPrivateKey"),
							icon: "lock-open",
							variant: "secondary",
							size: "sm",
							onClick: () => void unlock(render),
						}),
					),
		);
	render();

	return root;
}

export function keyDetail(context: Context, entry: StoredEntry, actions: DetailActions): HTMLElement {
	const kind = entry.kind as KeyKind;
	const keys = readKeyData(entry.data);
	const metaClass = "mt-0.5 text-sm text-gray-500 dark:text-gray-400";
	const meta = h("div", {}, metaLine([keyLabel(kind)], metaClass));
	const facts = h("div", { class: "space-y-3" });
	const warning = h("div");

	void summarizeKeyItem(kind, entry.data).then((summary) => {
		const algorithm = keyAlgorithm(summary);
		replace(meta, metaLine([keyLabel(kind), algorithm], metaClass));
		replace(facts, keyFacts(context, summary));
		if (unprotectedPrivateKey(summary))
			replace(
				warning,
				h(
					"div",
					{
						class: "flex gap-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300",
					},
					icon("exclamation-triangle", "size-5 shrink-0"),
					t("unprotectedKey"),
				),
			);
	});

	const publicExtension = kind === "ssh-key" ? ".pub" : "-public.asc";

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
				keyAvatar(kind, "size-14"),
				h(
					"div",
					{ class: "min-w-0 flex-1 [&>:not(h2)]:w-0 [&>:not(h2)]:min-w-full" },
					h("h2", { class: "truncate text-xl font-bold tracking-tight" }, entry.website),
					meta,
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
			warning,
			facts,
			keys.publicKey
				? keyBlock(t("publicKey"), keys.publicKey.trim(), [
						copyButton(context, t("publicKey"), () => keys.publicKey.trim()),
						iconAction(
							t("download"),
							"arrow-down-tray",
							() =>
								void context.platform.saveFile({
									name: `${fileName(entry.website)}${publicExtension}`,
									type: kind === "pgp-key" ? "application/pgp-keys" : "text/plain",
									content: keys.publicKey.endsWith("\n") ? keys.publicKey : `${keys.publicKey}\n`,
								}),
						),
					])
				: null,
			keys.privateKey ? privateKeyBlock(context, entry, keys.privateKey) : null,
			entry.password
				? detailField(context, t("passphrase"), entry.password, {
						secret: true,
					})
				: null,
			customFieldRows(context, entry),
			entry.message ? detailField(context, t("note"), entry.message, { multiline: true }) : null,
			itemTimes(entry),
		),
	);
}

function keyFacts(context: Context, summary: KeySummary): HTMLElement[] {
	const fingerprint = keyFingerprint(summary);
	const facts: HTMLElement[] = [];

	if (fingerprint) facts.push(detailField(context, t("fingerprint"), summary.kind === "pgp-key" ? formatFingerprint(fingerprint) : fingerprint));

	if (summary.kind === "pgp-key") {
		const key = summary.publicKey ?? summary.privateKey;
		if (key && key.userIds.length > 0)
			facts.push(
				h(
					"div",
					{ class: "rounded-xl bg-white px-4 py-3 shadow-xs ring-1 ring-gray-900/10 ring-inset dark:bg-white/5 dark:shadow-none dark:ring-0" },
					h("p", { class: "text-xs font-medium text-gray-500 dark:text-gray-400" }, t("userIds")),
					h(
						"ul",
						{ class: "mt-1 space-y-0.5 text-sm" },
						key.userIds.map((id) => h("li", { class: "break-all" }, id)),
					),
				),
			);
	}

	return facts;
}

function keyFileButton(target: Field, accept: string): HTMLElement[] {
	const input = h("input", { type: "file", accept, hidden: true });
	input.addEventListener("change", async () => {
		const file = input.files?.[0];
		input.value = "";
		if (!file) return;
		if (file.size > maximumKeyFile) return target.setError(t("keyTooLarge"));
		target.input.value = await file.text();
		target.setError(null);
		target.input.dispatchEvent(new Event("input", { bubbles: true }));
	});

	return [
		input,
		button({
			label: t("loadFile"),
			icon: "arrow-up-tray",
			variant: "secondary",
			size: "sm",
			onClick: () => input.click(),
		}),
	];
}

const problemMessages: Record<KeyProblem, () => string> = {
	"missing-key": () => t("missingKey"),
	"invalid-public-key": () => t("invalidPublicKey"),
	"invalid-private-key": () => t("invalidPrivateKey"),
	"keys-do-not-match": () => t("keysDoNotMatch"),
	"too-large": () => t("keyTooLarge"),
};

const keyTypeNames: Record<SshAlgorithm | PgpAlgorithm, string> = {
	"mldsa87-ed448": "ML-DSA-87 + Ed448",
	"mldsa65-ed25519": "ML-DSA-65 + Ed25519",
	"mldsa44-ed25519": "ML-DSA-44 + Ed25519",
	"mldsa87-p384": "ML-DSA-87 + ECDSA P-384",
	ed448: "Ed448",
	"ecdsa-p521": "ECDSA P-521",
	"ecdsa-p384": "ECDSA P-384",
	"rsa-4096": "RSA 4096",
	"rsa-3072": "RSA 3072",
};

function keyTypeLabel(algorithm: SshAlgorithm | PgpAlgorithm): string {
	const name = keyTypeNames[algorithm];
	return algorithm.startsWith("mldsa") ? t("keyTypePostQuantum", { name }) : name;
}

function sshHint(algorithm: SshAlgorithm): string {
	if (algorithm === "mldsa44-ed25519") return t("sshHintPostQuantum");
	if (algorithm === "mldsa87-p384") return t("sshHintCompositeP384");
	return algorithm.startsWith("ecdsa") ? t("sshHintEcdsa") : t("sshHintRsa");
}

function pgpHint(algorithm: PgpAlgorithm): string {
	if (algorithm.startsWith("mldsa")) return t("pgpHintPostQuantum");
	return algorithm === "ed448" ? t("pgpHintEd448") : t("pgpHintClassic");
}

const hintClass = "text-sm text-gray-500 dark:text-gray-400";
const panelClass = "space-y-4 rounded-xl bg-gray-50 p-4 ring-1 ring-gray-900/10 dark:bg-white/5 dark:ring-white/10";

/** Key type picker with a line about compatibility under it. */
function keyTypeField<T extends SshAlgorithm | PgpAlgorithm>(
	name: string,
	algorithms: readonly T[],
	hint: (algorithm: T) => string,
	onChange: (algorithm: T) => void,
): HTMLElement {
	const description = h("p", { class: hintClass }, hint(algorithms[0]!));
	const field = selectField<T>({
		label: t("keyType"),
		name,
		value: algorithms[0]!,
		choices: algorithms.map((algorithm) => ({ value: algorithm, label: keyTypeLabel(algorithm) })),
		stacked: true,
		onChange: (chosen) => {
			description.textContent = hint(chosen);
			onChange(chosen);
		},
	});
	return h("div", { class: "space-y-2" }, field, description);
}

function sshGenerator(
	comment: () => string,
	passphrase: () => string,
	onGenerated: (key: { privateKey: string; publicKey: string }, passphrase: string) => void,
): HTMLElement {
	let algorithm: SshAlgorithm = sshAlgorithms[0];
	const generate = button({
		label: t("generate"),
		icon: "sparkles",
		onClick: async () => {
			setBusy(generate, true);
			try {
				const secret = passphrase();
				onGenerated(await generateSshKey(comment(), algorithm, secret), secret);
			} catch (caught) {
				toast(caught instanceof KeyCheckError ? t("keyCheckFailed") : t("sshKeyGenerateFailed"), "error");
			}
			setBusy(generate, false);
		},
	});

	const root = h(
		"div",
		{ class: panelClass },
		keyTypeField("ssh-key-type", sshAlgorithms, sshHint, (chosen) => (algorithm = chosen)),
		h("div", { class: "flex justify-end" }, generate),
	);
	root.hidden = true;
	return root;
}

/**
 * A passphrase field with a button that fills in a strong random passphrase, made with the settings of the password
 * generator. Passky saves it with the key, so nobody has to remember it.
 */
function passphraseField(context: Context, options: Parameters<typeof passwordField>[0]): ReturnType<typeof passwordField> {
	const generate = generateButton(t("generatePassphrase"));
	const field = passwordField({ ...options, extra: generate });
	generate.addEventListener("click", () => {
		field.input.value = generateForLimit(context.settings.generator, options.maxLength ?? KEY_PASSPHRASE_MAX).value;
		field.reveal(true);
		field.input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	return field;
}

const KEY_PASSPHRASE_MAX = 100;

function pgpGenerator(context: Context, onGenerated: (key: GeneratedPgpKey, passphrase: string) => void): HTMLElement {
	const fullName = textField({
		label: t("pgpName"),
		name: "pgp-name",
		autocomplete: "name",
		required: false,
		showOptional: false,
		maxLength: 100,
	});
	const email = textField({
		label: t("email"),
		name: "pgp-email",
		type: "email",
		inputMode: "email",
		autocomplete: "email",
		required: false,
		showOptional: false,
		maxLength: 200,
	});
	const secret = passphraseField(context, {
		label: t("passphrase"),
		name: "pgp-passphrase",
		hint: t("pgpPassphraseHint"),
		autocomplete: "new-password",
		required: false,
		showOptional: true,
		maxLength: KEY_PASSPHRASE_MAX,
	});
	let algorithm: PgpAlgorithm = pgpAlgorithms[0];
	let chosenVersion: PgpVersion = 4;
	let years = 0;
	const version = () => (pgpVersions(algorithm).includes(chosenVersion) ? chosenVersion : pgpVersions(algorithm)[0]!);

	const format = selectField<PgpVersion>({
		label: t("pgpFormat"),
		name: "pgp-format",
		value: chosenVersion,
		choices: [
			{ value: 4, label: t("pgpFormatV4") },
			{ value: 6, label: t("pgpFormatV6") },
		],
		onChange: (chosen) => (chosenVersion = chosen),
	});
	const formatGroup = h("div", { class: "space-y-2" }, format, h("p", { class: hintClass }, t("pgpFormatHint")));
	const showFormat = () => (formatGroup.hidden = pgpVersions(algorithm).length < 2);
	const keyType = keyTypeField("pgp-key-type", pgpAlgorithms, pgpHint, (chosen) => {
		algorithm = chosen;
		showFormat();
	});
	showFormat();
	const expiry = selectField<number>({
		label: t("pgpExpires"),
		name: "pgp-expires",
		value: years,
		choices: [0, 1, 2, 5].map((count) => ({
			value: count,
			label: count === 0 ? t("pgpNever") : plural(count, "pgpOneYear", "pgpYears"),
		})),
		onChange: (chosen) => (years = chosen),
	});

	const generate = button({
		label: t("generate"),
		icon: "sparkles",
		onClick: async () => {
			fullName.setError(null);
			email.setError(null);
			setBusy(generate, true);
			try {
				onGenerated(
					await generatePgpKey({
						name: fullName.value(),
						email: email.value(),
						algorithm,
						version: version(),
						expiresInYears: years,
						passphrase: secret.value(),
					}),
					secret.value(),
				);
			} catch (caught) {
				const reason = caught instanceof PgpGenerateError ? caught.message : "unsupported";
				if (reason === "missing-user-id") fullName.setError(t("pgpNeedsUserId"));
				else if (reason === "invalid-email") email.setError(t("pgpInvalidEmail"));
				else if (reason === "invalid-user-id") fullName.setError(t("pgpInvalidName"));
				else if (reason === "key-check-failed") toast(t("keyCheckFailed"), "error");
				else toast(t("pgpGenerateFailed"), "error");
			}
			setBusy(generate, false);
		},
	});

	const root = h(
		"div",
		{ class: panelClass },
		fullName.root,
		email.root,
		keyType,
		formatGroup,
		expiry,
		secret.root,
		h("div", { class: "flex justify-end" }, generate),
	);
	root.hidden = true;
	return root;
}

export function editKeyItem(
	context: Context,
	kind: KeyKind,
	entry: StoredEntry | null,
	done: () => void,
	initialFolder = "",
	target = vaultTarget(context, entry),
): void {
	const account = context.account!;
	const keys = entry ? readKeyData(entry.data) : { publicKey: "", privateKey: "" };
	const name = textField({
		label: t("keyName"),
		name: "key-name",
		value: entry?.website ?? "",
		placeholder: kind === "ssh-key" ? t("sshKeyNamePlaceholder") : t("pgpKeyNamePlaceholder"),
		hint: t("keyNameHint"),
		required: false,
		showOptional: false,
		maxLength: 100,
	});
	const publicKey = textField({
		label: t("publicKey"),
		name: "public-key",
		value: keys.publicKey,
		multiline: true,
		monospace: true,
		required: false,
		placeholder: kind === "ssh-key" ? "ssh-ed25519 AAAA..." : "-----BEGIN PGP PUBLIC KEY BLOCK-----",
	});
	const privateKey = textField({
		label: t("privateKey"),
		name: "private-key",
		value: keys.privateKey,
		multiline: true,
		monospace: true,
		required: false,
		placeholder: kind === "ssh-key" ? "-----BEGIN OPENSSH PRIVATE KEY-----" : "-----BEGIN PGP PRIVATE KEY BLOCK-----",
	});
	const passphrase = passphraseField(context, {
		label: t("passphrase"),
		name: "passphrase",
		value: entry?.password ?? "",
		hint: kind === "ssh-key" ? t("sshPassphraseHint") : undefined,
		autocomplete: "off",
		required: false,
		showOptional: true,
		maxLength: KEY_PASSPHRASE_MAX,
	});
	const folder = folderPicker(account, entry?.folder ?? initialFolder);
	const message = textField({
		label: t("note"),
		name: "message",
		value: entry?.message ?? "",
		multiline: true,
		required: false,
		maxLength: 5000,
	});
	const extra = customFieldsEditor(entry?.data ?? "");
	let favorite = entry?.favorite ?? false;
	const favoriteToggle = toggle({
		label: t("favorite"),
		checked: favorite,
		onChange: (checked) => (favorite = checked),
	});
	const error = formError();
	const save = button({ label: t("save"), type: "submit" });
	let dialog: ReturnType<typeof openDialog>;

	publicKey.input.classList.add("text-xs");
	privateKey.input.classList.add("text-xs");
	for (const [field, accept] of [
		[publicKey, kind === "ssh-key" ? ".pub,text/plain" : ".asc,.gpg,.pgp,.txt,text/plain"],
		[privateKey, kind === "ssh-key" ? "*" : ".asc,.gpg,.pgp,.key,.txt,text/plain"],
	] as const) {
		const [input, load] = keyFileButton(field, accept);
		field.root.querySelector("label")?.append(load!);
		field.root.append(input!);
	}

	// The key made in this window, with the passphrase it is protected with, so a passphrase changed after it can not
	// be saved with a key it does not open.
	let made: { privateKey: string; passphrase: string } | null = null;
	const sshPanel =
		kind === "ssh-key" && !entry && canGenerateSshKey()
			? sshGenerator(
					() => name.value().trim(),
					() => passphrase.value(),
					(generated, secret) => {
						publicKey.input.value = generated.publicKey;
						privateKey.input.value = generated.privateKey;
						made = { privateKey: generated.privateKey, passphrase: secret };
						sshPanel!.hidden = true;
						toast(t("sshKeyGenerated"));
					},
				)
			: null;
	const generator = sshPanel
		? button({
				label: t("generateSshKey"),
				icon: "sparkles",
				variant: "secondary",
				full: true,
				onClick: () => {
					sshPanel.hidden = !sshPanel.hidden;
					if (!sshPanel.hidden) sshPanel.querySelector<HTMLSelectElement>("select[name=ssh-key-type]")?.focus();
				},
			})
		: null;

	const pgpPanel =
		kind === "pgp-key" && !entry && canGenerateSshKey()
			? pgpGenerator(context, (generated, secret) => {
					privateKey.input.value = generated.privateKey;
					publicKey.input.value = generated.publicKey;
					passphrase.input.value = secret;
					made = { privateKey: generated.privateKey, passphrase: secret };
					if (!name.value().trim()) name.input.value = generated.userId.slice(0, 100);
					pgpPanel!.hidden = true;
					toast(t("pgpKeyGenerated"));
				})
			: null;
	const pgpToggle = pgpPanel
		? button({
				label: t("generatePgpKey"),
				icon: "sparkles",
				variant: "secondary",
				full: true,
				onClick: () => {
					pgpPanel.hidden = !pgpPanel.hidden;
					if (!pgpPanel.hidden) pgpPanel.querySelector<HTMLInputElement>("input[name=pgp-name]")?.focus();
				},
			})
		: null;

	const form = h(
		"form",
		{
			class: "space-y-5",
			on: {
				submit: async (event) => {
					event.preventDefault();
					for (const field of [name, publicKey, privateKey, passphrase, message]) field.setError(null);
					folder.setError(null);
					error.show(null);
					if (made && privateKey.input.value === made.privateKey && passphrase.value() !== made.passphrase) {
						passphrase.setError(t("keyPassphraseChanged"));
						return passphrase.input.focus();
					}
					setBusy(save, true, t("saving"));

					try {
						const prepared = await prepareKeyItem(kind, {
							publicKey: publicKey.value(),
							privateKey: privateKey.value(),
						});
						const suggestedName =
							prepared.summary.kind === "ssh-key"
								? prepared.summary.publicKey?.comment
								: (prepared.summary.publicKey ?? prepared.summary.privateKey)?.userIds[0];
						const value: Entry = emptyEntry({
							website: name.value().trim() || (suggestedName ?? "").slice(0, 100),
							password: passphrase.value(),
							message: message.value(),
							folder: folder.value().trim(),
							favorite,
							kind,
							data: extra.apply(prepared.data),
						});

						if (validateEntry(value) !== null) {
							if (value.website.length < 2) name.setError(t("keyNameRequired"));
							else error.show(t("errorInvalidField"));
							return setBusy(save, false, t("save"));
						}

						await target.save(value);
						dialog.close();
						done();
					} catch (caught) {
						if (caught instanceof KeyItemError) {
							const message = problemMessages[caught.problem]();
							if (caught.problem === "invalid-public-key") publicKey.setError(message);
							else if (caught.problem === "invalid-private-key" || caught.problem === "keys-do-not-match") privateKey.setError(message);
							else error.show(message);
						} else {
							error.show(describeError(caught));
						}
						setBusy(save, false, t("save"));
					}
				},
			},
		},
		name.root,
		kind === "ssh-key" ? passphrase.root : null,
		generator ?? pgpToggle,
		sshPanel ?? pgpPanel,
		privateKey.root,
		publicKey.root,
		kind === "pgp-key" ? passphrase.root : null,
		extra.root,
		target.personal ? folder.root : null,
		message.root,
		target.personal ? favoriteToggle : null,
		error.root,
		h(
			"div",
			{ class: "flex flex-col-reverse gap-3 sm:flex-row sm:justify-end" },
			button({
				label: t("cancel"),
				variant: "secondary",
				onClick: () => dialog.close(),
			}),
			save,
		),
	);

	dialog = openDialog({
		title: entry ? (kind === "ssh-key" ? t("editSshKey") : t("editPgpKey")) : kind === "ssh-key" ? t("addSshKey") : t("addPgpKey"),
		content: form,
	});
	queueMicrotask(() => name.input.focus());
}
