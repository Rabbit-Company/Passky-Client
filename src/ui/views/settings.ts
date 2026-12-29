import { forgetBreaches } from "../breaches.ts";
import type { SecurityKeyInfo } from "../../core/account.ts";
import { LocalAccount, type VaultVersion } from "../../core/local-account.ts";
import { defaultObjectName, isFolder, type SyncPlace } from "../../core/vault-storage.ts";
import { RestAccount } from "../../core/rest-account.ts";
import type {
	AppAutofill,
	BackgroundClipboard,
	BiometricStatus,
	Biometrics,
	PasskeyProvider,
	PermissionToggle,
	SsoDetection,
	SshAgent,
	SshAgentStatus,
} from "../../platform/platform.ts";
import type { BrowserHelpAction } from "../../extension/browser-help.ts";
import { enableFingerprint, say } from "../components/fingerprint.ts";
import { metaLine } from "../components/meta.ts";
import { autoLockOptions, clipboardClearOptions, passwordAgeOptions, themes, type Settings } from "../../core/settings.ts";
import { button, setBusy } from "../components/button.ts";
import { confirmDialog, openDialog } from "../components/dialog.ts";
import { checkbox, formError, passwordField, switchControl, textField } from "../components/fields.ts";
import { syncText } from "../components/sync-note.ts";
import { toast } from "../components/toast.ts";
import { showUpdate } from "../components/update-prompt.ts";
import { qrCode, strengthMeter, strengthOf } from "../components/visuals.ts";
import type { Context } from "../context.ts";
import { formatDate, formatDateTime, formatTime } from "../dates.ts";
import { cx, h, replace, type Child } from "../dom.ts";
import { describeError, errorText, languages, passwordCount, plural, t, type Language, type MessageKey } from "../i18n.ts";
import { icon, type IconName } from "../icons.ts";
import { openLegal } from "../legal.ts";
import { accountPlace, allowStorage, storageFields } from "./local-vault.ts";
import { pageHeader } from "./shell.ts";
import { premiumStoreUrl } from "../../core/premium-store.ts";

type Tone = "normal" | "danger";

/** The moment the date and time format examples show, in the afternoon so 12 and 24 hour times differ. */
const formatSample = new Date(2026, 9, 15, 14, 43);

function group(title: string, tone: Tone, ...rows: Child[]): HTMLElement {
	return h(
		"section",
		{ class: "space-y-2", attrs: { "aria-label": title } },
		h(
			"h2",
			{
				class: cx(
					"px-1 text-xs font-semibold tracking-wide uppercase",
					tone === "danger" ? "text-red-600 dark:text-red-400" : "text-gray-500 dark:text-gray-400",
				),
			},
			title,
		),
		h(
			"div",
			{
				class: cx(
					"divide-y overflow-hidden rounded-2xl bg-white shadow-xs ring-1 dark:bg-gray-900",
					tone === "danger"
						? "divide-red-100 ring-red-200 dark:divide-red-500/10 dark:ring-red-500/30"
						: "divide-gray-200 ring-gray-900/10 dark:divide-white/5 dark:ring-white/10",
				),
			},
			...rows,
		),
	);
}

function row(
	options: {
		icon: IconName;
		title: string;
		description?: Child;
		action?: HTMLElement | null;
		tone?: Tone;
	},
	...below: Child[]
): HTMLElement {
	const danger = options.tone === "danger";

	return h(
		"div",
		{ class: "px-4 py-3" },
		h(
			"div",
			{ class: "flex items-center gap-3" },
			h(
				"div",
				{
					class: cx(
						"flex size-9 shrink-0 items-center justify-center rounded-lg",
						danger ? "bg-red-50 text-red-600 dark:bg-red-500/10 dark:text-red-400" : "bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-400",
					),
				},
				icon(options.icon, "size-5"),
			),
			h(
				"div",
				{ class: "min-w-0 flex-1" },
				h("p", { class: "text-sm font-medium" }, options.title),
				options.description ? h("p", { class: "mt-0.5 text-xs text-gray-500 dark:text-gray-400" }, options.description) : null,
			),
			options.action ? h("div", { class: "shrink-0" }, options.action) : null,
		),
		below.some(Boolean) ? h("div", { class: "mt-3 space-y-2 sm:pl-12" }, ...below) : null,
	);
}

function small(
	label: string,
	onClick: () => void,
	options: {
		icon?: IconName;
		variant?: "secondary" | "danger" | "primary";
		name?: string;
		disabled?: boolean;
	} = {},
): HTMLButtonElement {
	const element = button({
		label,
		size: "sm",
		variant: options.variant ?? "secondary",
		disabled: options.disabled ?? false,
		onClick,
		...(options.icon ? { icon: options.icon } : {}),
	});
	if (options.name) element.setAttribute("aria-label", options.name);
	return element;
}

function badge(text: string, tone: "green" | "amber" | "indigo" | "gray"): HTMLElement {
	const tones = {
		green: "bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-500/30",
		amber: "bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/30",
		indigo: "bg-indigo-50 text-indigo-700 ring-indigo-600/20 dark:bg-indigo-500/10 dark:text-indigo-300 dark:ring-indigo-500/30",
		gray: "bg-gray-50 text-gray-600 ring-gray-500/20 dark:bg-white/5 dark:text-gray-300 dark:ring-white/10",
	};
	return h(
		"span",
		{
			class: cx("inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium ring-1 ring-inset", tones[tone]),
		},
		text,
	);
}

function compactSelect<T extends string | number>(
	label: string,
	name: string,
	value: T,
	choices: { value: T; label: string }[],
	onChange: (value: T) => void,
): HTMLElement {
	const select = h(
		"select",
		{
			name,
			class:
				"col-start-1 row-start-1 w-full cursor-pointer appearance-none rounded-lg bg-white py-1.5 pr-8 pl-3 text-sm/6 text-gray-900 outline-1 -outline-offset-1 outline-gray-300 scheme-light hover:outline-gray-400 focus:outline-2 focus:-outline-offset-2 focus:outline-indigo-600 dark:bg-white/5 dark:text-white dark:outline-white/10 dark:scheme-dark dark:*:bg-gray-800 dark:hover:outline-white/20 dark:focus:outline-indigo-500",
			attrs: { "aria-label": label },
			on: { change: () => onChange(choices[select.selectedIndex]!.value) },
		},
		choices.map((choice) => h("option", { value: String(choice.value), selected: choice.value === value }, choice.label)),
	);

	return h(
		"div",
		{ class: "grid w-36 shrink-0 grid-cols-1" },
		select,
		icon("chevron-down", "pointer-events-none col-start-1 row-start-1 mr-2.5 size-4 self-center justify-self-end text-gray-500 dark:text-gray-400"),
	);
}

function hasSecondFactor(context: Context): boolean {
	const profile = context.account!.profile;
	return profile.totp || profile.yubiKeys.length > 0 || profile.securityKeys > 0;
}

function otpField(context: Context) {
	const field = textField({
		label: t("twoFactorCode"),
		name: "otp",
		hint: t("twoFactorPrompt"),
		autocomplete: "one-time-code",
		inputMode: "numeric",
		monospace: true,
		maxLength: 44,
		required: false,
		showOptional: false,
	});
	field.root.hidden = !context.account!.capabilities.secondFactorForPasswordChange || !hasSecondFactor(context);

	return field;
}

function failing<T>(work: Promise<T>): Promise<T> {
	return work.catch((caught) => Promise.reject(new Error(describeError(caught))));
}

function withPassword(options: {
	title: string;
	text: string;
	confirm: string;
	danger?: boolean;
	icon?: IconName;
	extra?: HTMLElement;
	canConfirm?: () => boolean;
	onConfirm: (password: string) => Promise<void>;
}): void {
	const password = passwordField({
		label: t("masterPassword"),
		name: "password",
		autocomplete: "current-password",
	});

	confirmDialog({
		...options,
		extra: h("div", { class: "space-y-4" }, options.extra ?? null, password.root),
		canConfirm: () => {
			const entered = password.value().length > 0;
			password.setError(entered ? null : t("enterMasterPassword"));
			return (options.canConfirm?.() ?? true) && entered;
		},
		onConfirm: () => failing(options.onConfirm(password.value())),
	});
	queueMicrotask(() => password.input.focus());
}

function signOutAfterChange(context: Context, message: string): void {
	toast(message, "success", 6000);
	context.setAccount(null);
	context.show({ name: "sign-in" });
}

export function upgradeSecurity(context: Context, offered = false): void {
	const password = passwordField({
		label: t("masterPassword"),
		name: "password",
	});
	const otp = otpField(context);

	confirmDialog({
		title: t("upgradeTitle"),
		text: offered ? `${t("upgradeText")} ${t("upgradeWarning")}` : t("upgradeWarning"),
		confirm: t("upgradeButton"),
		...(offered ? { cancel: t("upgradeLater") } : {}),
		icon: "shield-check",
		extra: h("div", { class: "space-y-4" }, password.root, otp.root),
		onConfirm: async () => {
			await failing(context.account!.upgradeSecurity(password.value(), otp.value().replace(/\s/g, ""), context.pins));
			signOutAfterChange(context, t("upgraded"));
		},
	});
}

function changeMasterPassword(context: Context): void {
	const meter = strengthMeter({ hints: true });
	const current = passwordField({
		label: t("currentMasterPassword"),
		name: "current",
	});
	const next = passwordField({
		label: t("newMasterPassword"),
		name: "new",
		autocomplete: "new-password",
		onInput: meter.update,
	});
	const confirm = passwordField({
		label: t("confirmMasterPassword"),
		name: "confirm",
		autocomplete: "new-password",
	});
	const otp = otpField(context);

	confirmDialog({
		title: t("changeMasterPassword"),
		text: t("masterPasswordHint"),
		confirm: t("changeMasterPassword"),
		icon: "key",
		extra: h("div", { class: "space-y-4" }, current.root, h("div", { class: "space-y-2" }, next.root, meter.root), confirm.root, otp.root),
		canConfirm: () => {
			next.setError(strengthOf(next.value()).bits >= 75 ? null : t("passwordTooWeak"));
			confirm.setError(next.value() === confirm.value() ? null : t("passwordsDoNotMatch"));
			return strengthOf(next.value()).bits >= 75 && next.value() === confirm.value();
		},
		onConfirm: async () => {
			await failing(context.account!.changeMasterPassword(current.value(), next.value(), otp.value().replace(/\s/g, ""), context.pins));
			signOutAfterChange(context, t("masterPasswordChanged"));
		},
	});
}

function codeList(codes: string[]): HTMLElement {
	return h(
		"div",
		{},
		h("p", { class: "text-xs font-medium text-gray-500" }, t("backupCodes")),
		h(
			"ul",
			{
				class: "mt-1 grid grid-cols-2 gap-2 rounded-lg bg-gray-50 p-3 font-mono text-sm select-all dark:bg-white/5",
			},
			codes.map((code) => h("li", { class: "text-center" }, code)),
		),
	);
}

function showBackupCodes(codes: string[], setup?: { secret: string; uri: string }): void {
	const done = button({ label: t("done"), full: true });
	const dialog = openDialog({
		title: setup ? t("twoFactorSetupTitle") : t("backupCodes"),
		content: h(
			"div",
			{ class: "space-y-5" },
			h("p", { class: "text-sm text-gray-600 dark:text-gray-300" }, setup ? t("twoFactorSetupText") : t("backupCodesText")),
			setup ? h("div", { class: "flex justify-center" }, qrCode(setup.uri)) : null,
			setup ? secretBlock(setup.secret) : null,
			codeList(codes),
			done,
		),
	});
	done.addEventListener("click", () => dialog.close());
}

function secretBlock(secret: string): HTMLElement {
	return h(
		"div",
		{},
		h("p", { class: "text-xs font-medium text-gray-500" }, t("secretKey")),
		h(
			"p",
			{
				class: "mt-1 rounded-lg bg-gray-50 p-3 text-center font-mono text-sm tracking-widest break-all select-all dark:bg-white/5",
			},
			secret,
		),
	);
}

async function enableTotp(context: Context, rerender: () => void): Promise<void> {
	const account = context.account!;
	const setup = await account.startTotp();

	if (!account.capabilities.confirmsTotpSetup) {
		showBackupCodes(setup.backupCodes ?? [], setup);
		return rerender();
	}

	const code = textField({
		label: t("authenticatorCode"),
		name: "totp",
		hint: t("totpConfirmHint"),
		autocomplete: "one-time-code",
		inputMode: "numeric",
		monospace: true,
		maxLength: 6,
	});
	const error = formError();
	const submit = button({ label: t("turnOn"), type: "submit", full: true });
	let dialog: { close(): void };

	const form = h(
		"form",
		{
			class: "space-y-5",
			on: {
				submit: async (event) => {
					event.preventDefault();
					error.show(null);
					setBusy(submit, true);
					try {
						const codes = await account.confirmTotp(code.value().replace(/\s/g, ""));
						dialog.close();
						rerender();
						if (codes) showBackupCodes(codes);
						else toast(t("twoFactorEnabled"));
					} catch (caught) {
						error.show(describeError(caught));
						setBusy(submit, false);
						code.input.select();
					}
				},
			},
		},
		h("p", { class: "text-sm text-gray-600 dark:text-gray-300" }, t("totpScanText")),
		h("div", { class: "flex justify-center" }, qrCode(setup.uri)),
		secretBlock(setup.secret),
		code.root,
		error.root,
		submit,
	);

	dialog = openDialog({ title: t("twoFactorSetupTitle"), content: form });
	queueMicrotask(() => code.input.focus());
}

function yubiKeyDialog(context: Context, rerender: () => void, remove?: string): void {
	const otp = textField({
		label: t("yubiKeys"),
		name: "yubikey",
		hint: t("yubiKeyPrompt"),
		monospace: true,
		maxLength: 44,
	});

	confirmDialog({
		title: remove ? t("removeYubiKey") : t("addYubiKey"),
		text: t("yubiKeyPrompt"),
		confirm: remove ? t("removeYubiKey") : t("addYubiKey"),
		danger: Boolean(remove),
		extra: otp.root,
		onConfirm: async () => {
			if (remove) {
				await failing(context.account!.removeYubiKey(remove, otp.value().trim()));
			} else {
				const codes = await failing(context.account!.addYubiKey(otp.value().trim()));
				if (codes) showBackupCodes(codes);
			}
			rerender();
		},
	});
	queueMicrotask(() => otp.input.focus());
}

function removeYubiKey(context: Context, id: string, rerender: () => void): void {
	if (context.account!.capabilities.yubiKeyRemoval === "otp") return yubiKeyDialog(context, rerender, id);

	withPassword({
		title: t("removeYubiKey"),
		text: t("removeYubiKeyText", { id }),
		confirm: t("removeYubiKey"),
		danger: true,
		icon: "trash",
		onConfirm: async (password) => {
			await context.account!.removeYubiKey(id, password);
			rerender();
		},
	});
}

function nameDialog(title: string, confirm: string, value: string, onConfirm: (name: string) => Promise<void>): void {
	const name = textField({
		label: t("securityKeyName"),
		name: "key-name",
		value,
		placeholder: t("securityKeyNamePlaceholder"),
		maxLength: 64,
	});

	confirmDialog({
		title,
		text: t("securityKeyNameText"),
		confirm,
		icon: "finger-print",
		extra: name.root,
		canConfirm: () => {
			const valid = name.value().trim().length > 0;
			name.setError(valid ? null : t("securityKeyNameRequired"));
			return valid;
		},
		onConfirm: () => failing(onConfirm(name.value().trim())),
	});
	queueMicrotask(() => name.input.select());
}

function securityKeyItem(context: Context, key: SecurityKeyInfo, rerender: () => void): HTMLElement {
	const used = key.lastUsed ? t("securityKeyUsed", { date: formatDate(key.lastUsed) }) : t("securityKeyNeverUsed");

	return h(
		"li",
		{
			class: "flex items-center gap-2 rounded-lg bg-gray-50 py-1.5 pr-1.5 pl-3 dark:bg-white/5",
		},
		h(
			"div",
			{ class: "min-w-0 flex-1" },
			h("p", { class: "truncate text-sm font-medium" }, key.name),
			metaLine([t("securityKeyAdded", { date: formatDate(key.created) }), used], "text-xs text-gray-500 dark:text-gray-400"),
		),
		button({
			label: t("rename"),
			icon: "pencil-square",
			iconOnly: true,
			variant: "ghost",
			size: "sm",
			onClick: () =>
				nameDialog(t("renameSecurityKey"), t("save"), key.name, async (name) => (await context.account!.renameSecurityKey(key.id, name), rerender())),
		}),
		button({
			label: t("remove"),
			icon: "trash",
			iconOnly: true,
			variant: "ghost",
			size: "sm",
			onClick: () =>
				withPassword({
					title: t("removeSecurityKey"),
					text: t("removeSecurityKeyText", { name: key.name }),
					confirm: t("remove"),
					danger: true,
					icon: "trash",
					onConfirm: async (password) => {
						await context.account!.removeSecurityKey(key.id, password);
						rerender();
					},
				}),
		}),
	);
}

function securityKeysRow(context: Context, rerender: () => void): HTMLElement {
	const account = context.account!;
	const available = context.platform.securityKeys !== null;
	const list = h("ul", { class: "space-y-2" });

	void account
		.securityKeys()
		.then((keys) =>
			replace(
				list,
				keys.map((key) => securityKeyItem(context, key, rerender)),
			),
		)
		.catch((caught) => replace(list, h("li", { class: "text-sm text-red-600 dark:text-red-400" }, describeError(caught))));

	const add = small(
		t("add"),
		() =>
			nameDialog(t("addSecurityKey"), t("addSecurityKey"), "", async (name) => {
				const codes = await account.addSecurityKey(name);
				rerender();
				if (codes) showBackupCodes(codes);
				else toast(t("securityKeyReady"));
			}),
		{ icon: "plus", name: t("addSecurityKey"), disabled: !available },
	);

	return row(
		{
			icon: "finger-print",
			title: t("securityKeys"),
			description: available ? t("securityKeysText") : t("securityKeysUnavailable"),
			action: add,
		},
		account.profile.securityKeys > 0 ? list : null,
	);
}

function backupCodesRow(context: Context, rerender: () => void): HTMLElement | null {
	const account = context.account!;
	if (!account.capabilities.backupCodes || !hasSecondFactor(context)) return null;

	return row({
		icon: "clipboard-document",
		title: t("backupCodes"),
		description: t("backupCodesLeft", {
			count: account.profile.backupCodes ?? 0,
		}),
		action: small(
			t("renew"),
			() =>
				withPassword({
					title: t("newBackupCodes"),
					text: t("newBackupCodesText"),
					confirm: t("newBackupCodes"),
					icon: "arrow-path",
					onConfirm: async (password) => {
						const codes = await account.replaceBackupCodes(password);
						rerender();
						showBackupCodes(codes);
					},
				}),
			{ icon: "arrow-path", name: t("newBackupCodes") },
		),
	});
}

function accountCard(context: Context): HTMLElement {
	const account = context.account!;
	const profile = account.profile;
	const premium = Boolean(profile.premiumExpires && new Date(profile.premiumExpires) > new Date());

	return h(
		"section",
		{
			class: "flex items-center gap-4 rounded-2xl bg-white p-4 shadow-xs ring-1 ring-gray-900/10 dark:bg-gray-900 dark:ring-white/10",
			attrs: { "aria-label": t("account") },
		},
		h(
			"div",
			{
				class: "flex size-12 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-lg font-semibold text-white uppercase dark:bg-indigo-500",
			},
			account.username.slice(0, 1),
		),
		h(
			"div",
			{ class: "min-w-0 flex-1" },
			h("p", { class: "truncate text-base font-semibold" }, account.username),
			h(
				"p",
				{ class: "truncate text-xs text-gray-500 dark:text-gray-400" },
				account.local ? t("localVaultOnDevice") : t("connectedTo", { server: accountPlace(account) }),
			),
			h(
				"div",
				{ class: "mt-2 flex flex-wrap gap-1.5" },
				premium
					? badge(t("premium"), "indigo")
					: badge(profile.maxPasswords === null ? t("unlimitedPlan") : t("freePlan", { count: profile.maxPasswords }), "gray"),
				account.usesLegacySecurity ? badge(t("upgradeNeeded"), "amber") : badge(t("argon2Badge"), "green"),
			),
		),
	);
}

function securitySection(context: Context, rerender: () => void): HTMLElement {
	const account = context.account!;
	const upgrade = account.canUpgradeSecurity
		? h(
				"div",
				{ class: "bg-amber-50 px-4 py-3 dark:bg-amber-500/10" },
				h(
					"div",
					{ class: "flex gap-3" },
					icon("exclamation-triangle", "mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400"),
					h(
						"div",
						{ class: "min-w-0 flex-1" },
						h(
							"p",
							{
								class: "text-sm font-semibold text-amber-900 dark:text-amber-200",
							},
							t("upgradeTitle"),
						),
						h("p", { class: "mt-1 text-xs text-amber-800 dark:text-amber-300" }, t("upgradeText")),
					),
				),
				h(
					"div",
					{ class: "mt-3 flex justify-end" },
					small(t("upgradeButton"), () => upgradeSecurity(context), {
						icon: "shield-check",
						variant: "primary",
					}),
				),
			)
		: null;

	const totpAction = account.profile.totp
		? small(t("disableTwoFactor"), () =>
				withPassword({
					title: t("authenticatorApp"),
					text: t("disableTwoFactorText"),
					confirm: t("disableTwoFactor"),
					danger: true,
					onConfirm: async (password) => {
						await account.disableTotp(password);
						rerender();
					},
				}),
			)
		: small(t("enableTwoFactor"), () => void enableTotp(context, rerender).catch((caught) => toast(describeError(caught), "error")));

	const yubiKeyList = h(
		"ul",
		{ class: "space-y-2" },
		account.profile.yubiKeys.map((id) =>
			h(
				"li",
				{
					class: "flex items-center justify-between gap-2 rounded-lg bg-gray-50 py-1.5 pr-1.5 pl-3 dark:bg-white/5",
				},
				h("span", { class: "truncate font-mono text-sm" }, id),
				button({
					label: t("removeYubiKey"),
					variant: "ghost",
					size: "sm",
					onClick: () => removeYubiKey(context, id, rerender),
				}),
			),
		),
	);

	// A second factor guards signing in to a server. A local vault has none to sign in to.
	const secondFactors: Child[] = account.local
		? []
		: [
				row({
					icon: "device-phone-mobile",
					title: t("authenticatorApp"),
					description: account.profile.totp ? t("twoFactorOn") : t("twoFactorOff"),
					action: totpAction,
				}),
				account.capabilities.securityKeys ? securityKeysRow(context, rerender) : null,
				row(
					{
						icon: "key",
						title: t("yubiKeys"),
						description: account.profile.yubiKeys.length > 0 ? t("yubiKeysLinked", { count: account.profile.yubiKeys.length }) : t("yubiKeysText"),
						action: small(t("add"), () => yubiKeyDialog(context, rerender), {
							icon: "plus",
							name: t("addYubiKey"),
						}),
					},
					account.profile.yubiKeys.length > 0 ? yubiKeyList : null,
				),
				backupCodesRow(context, rerender),
			];

	return group(
		t("security"),
		"normal",
		upgrade,
		row({
			icon: "lock-closed",
			title: t("masterPassword"),
			description: t("masterPasswordRow"),
			action: small(t("change"), () => changeMasterPassword(context), {
				name: t("changeMasterPassword"),
			}),
		}),
		context.platform.biometrics ? fingerprintRow(context, context.platform.biometrics) : null,
		...secondFactors,
	);
}

function autofillServiceRow(autofill: AppAutofill): HTMLElement {
	const holder = h("div");

	const render = (enabled: boolean) =>
		replace(
			holder,
			row({
				icon: "key",
				title: t("autofillService"),
				description: enabled ? t("autofillServiceOn") : t("autofillServiceOff"),
				action: small(enabled ? t("change") : t("turnOn"), () => void autofill.setup().catch(() => undefined), {
					name: t("autofillService"),
					variant: enabled ? "secondary" : "primary",
				}),
			}),
		);

	const refresh = () => void autofill.enabled().then(render, () => undefined);
	const visible = () => {
		if (!holder.isConnected) return document.removeEventListener("visibilitychange", visible);
		if (document.visibilityState === "visible") refresh();
	};
	document.addEventListener("visibilitychange", visible);
	render(false);
	refresh();
	return holder;
}

/** Turns the toggle on or off, explains why that did not work, and returns whether it is on now. */
async function changePermission(toggle: PermissionToggle, on: boolean, texts: { denied: string; failed: (reason: string) => string }): Promise<boolean> {
	if (on) {
		const granted = await toggle.enable().catch((caught: unknown) => {
			toast(texts.failed(caught instanceof Error ? caught.message : String(caught)), "error", 10_000);
			return null;
		});
		if (granted === false) toast(texts.denied, "error");
	} else await toggle.disable().catch(() => undefined);
	return toggle.enabled().catch(() => false);
}

function permissionRow(
	toggle: PermissionToggle,
	options: {
		icon: IconName;
		title: string;
		description: string;
		denied: string;
		failed: (reason: string) => string;
	},
): HTMLElement {
	const holder = h("div");

	const render = (enabled: boolean) => {
		const change = async (on: boolean) => {
			render(await changePermission(toggle, on, options));
		};
		replace(
			holder,
			row({
				icon: options.icon,
				title: options.title,
				description: options.description,
				action: switchControl({
					label: options.title,
					checked: enabled,
					onChange: (on) => void change(on),
				}),
			}),
		);
	};

	render(false);
	void toggle.enabled().then(render, () => undefined);
	return holder;
}

function passkeyProviderRow(provider: PasskeyProvider): HTMLElement {
	return permissionRow(provider, {
		icon: "finger-print",
		title: t("passkeyProvider"),
		description: t("passkeyProviderText"),
		denied: t("passkeyProviderDenied"),
		failed: (reason) => t("passkeyProviderFailed", { reason }),
	});
}

const browserHelpGroups: { title: MessageKey; actions: [BrowserHelpAction, MessageKey][] }[] = [
	{
		title: "helpFilling",
		actions: [
			["suggestLogins", "helpSuggestLogins"],
			["suggestIdentities", "helpSuggestIdentities"],
			["suggestSshKeys", "helpSuggestSshKeys"],
			["fillCodes", "helpFillCodes"],
			["copyCodes", "helpCopyCodes"],
			["suggestPasswords", "helpSuggestPasswords"],
			["openMenu", "helpOpenMenu"],
		],
	},
	{
		title: "helpSaving",
		actions: [
			["saveLogins", "helpSaveLogins"],
			["saveSignups", "helpSaveSignups"],
			["saveProviders", "helpSaveProviders"],
			["saveCards", "helpSaveCards"],
		],
	},
];

function choiceRow(title: string, action: HTMLElement, description?: string): HTMLElement {
	return h(
		"div",
		{ class: "flex items-center justify-between gap-4 px-4 py-3" },
		h(
			"div",
			{ class: "min-w-0" },
			h("p", { class: "text-sm break-words" }, title),
			description ? h("p", { class: "mt-0.5 text-xs text-gray-500 dark:text-gray-400" }, description) : null,
		),
		h("div", { class: "flex shrink-0" }, action),
	);
}

function browserHelpDialog(detection: SsoDetection, onChange: () => void): void {
	const choices = h("div", { class: "space-y-5" });
	const ignored = h("div");

	const render = async (enabled: boolean) => {
		const actions = await detection.actions();
		const focused = focusedControl(choices);
		const actionSwitch = (action: BrowserHelpAction, label: string) => {
			const control = switchControl({
				label,
				checked: actions[action],
				onChange: (on) =>
					void detection.setAction(action, on).catch((caught: unknown) => {
						toast(describeError(caught), "error");
						void render(enabled);
					}),
			});
			control.disabled = !enabled;
			return control;
		};

		replace(
			choices,
			h(
				"div",
				{ class: "rounded-2xl ring-1 ring-gray-900/10 dark:ring-white/10" },
				choiceRow(
					t("helpOnWebsites"),
					switchControl({
						label: t("helpOnWebsites"),
						checked: enabled,
						onChange: async (on) => {
							const now = await changePermission(detection, on, {
								denied: t("ssoDetectionDenied"),
								failed: (reason) => t("ssoDetectionFailed", { reason }),
							});
							onChange();
							await render(now);
						},
					}),
					t("helpOnWebsitesText"),
				),
			),
			h(
				"div",
				{ class: cx("space-y-5 transition-opacity", !enabled && "opacity-50") },
				...browserHelpGroups.map(({ title, actions: choicesInGroup }) =>
					group(t(title), "normal", ...choicesInGroup.map(([action, label]) => choiceRow(t(label), actionSwitch(action, t(label))))),
				),
			),
		);
		refocus(choices, focused);
	};

	const renderIgnored = async () => {
		const sites = await detection.ignoredSites().catch(() => []);
		ignored.hidden = sites.length === 0;
		replace(
			ignored,
			group(
				t("ssoIgnoredSites"),
				"normal",
				...sites.map((site) =>
					choiceRow(
						site,
						small(t("ssoAllowAgain"), () => void detection.forgetSite(site).then(renderIgnored), { name: `${t("ssoAllowAgain")} ${site}` }),
					),
				),
			),
		);
	};

	ignored.hidden = true;
	const dialog = openDialog({
		title: t("ssoDetection"),
		content: h(
			"div",
			{ class: "space-y-5" },
			choices,
			ignored,
			h("div", { class: "flex justify-end" }, button({ label: t("done"), onClick: () => dialog.close() })),
		),
	});
	void detection
		.enabled()
		.catch(() => false)
		.then(render)
		.catch((caught: unknown) => toast(describeError(caught), "error"));
	void renderIgnored();
}

function ssoDetectionRow(detection: SsoDetection): HTMLElement {
	const status = h("span", {}, t("ssoDetectionText"));
	const refresh = () =>
		void detection.enabled().then(
			(enabled) => (status.textContent = enabled ? t("twoFactorOn") : t("ssoDetectionText")),
			() => undefined,
		);
	refresh();

	return row({
		icon: "globe-alt",
		title: t("ssoDetection"),
		description: status,
		action: small(t("change"), () => browserHelpDialog(detection, refresh), { name: `${t("change")} ${t("ssoDetection")}` }),
	});
}

function backgroundClipboardRow(clipboard: BackgroundClipboard): HTMLElement {
	return permissionRow(clipboard, {
		icon: "clipboard-document",
		title: t("backgroundClipboard"),
		description: t("backgroundClipboardText"),
		denied: t("backgroundClipboardDenied"),
		failed: (reason) => t("backgroundClipboardFailed", { reason }),
	});
}

let knownFingerprintStatus: BiometricStatus | null = null;
let knownAgentStatus: SshAgentStatus | null = null;

function fingerprintRow(context: Context, biometrics: Biometrics): HTMLElement {
	const holder = h("div");
	holder.hidden = true;

	const render = (status: BiometricStatus) => {
		knownFingerprintStatus = status;
		holder.hidden = false;
		const change = async (on: boolean) => {
			if (on) {
				if (await enableFingerprint(context.account!, biometrics)) toast(say(biometrics.method, "fingerprintEnabled"), "success");
			} else {
				await biometrics.disable().then(
					() => toast(say(biometrics.method, "fingerprintDisabled")),
					() => toast(say(biometrics.method, "fingerprintKeyring"), "error"),
				);
			}
			await refresh();
		};

		const description = !status.enrolled
			? say(biometrics.method, "fingerprintNoneEnrolled")
			: status.enabled && !status.unlockable
				? say(biometrics.method, "fingerprintUnlockPaused")
				: say(biometrics.method, "fingerprintUnlockText");
		replace(
			holder,
			row({
				icon: "finger-print",
				title: say(biometrics.method, "fingerprintUnlock"),
				description,
				action: status.enrolled
					? switchControl({
							label: say(biometrics.method, "fingerprintUnlock"),
							checked: status.enabled,
							onChange: (on) => void change(on),
						})
					: null,
			}),
		);
	};

	const refresh = () => biometrics.status().then(render, () => undefined);
	if (knownFingerprintStatus) render(knownFingerprintStatus);
	void refresh();
	return holder;
}

function themeSwitch(context: Context, onChange: (theme: Settings["theme"]) => void): HTMLElement {
	const icons: Record<Settings["theme"], IconName> = {
		system: "computer-desktop",
		light: "sun",
		dark: "moon",
	};
	const labels: Record<Settings["theme"], string> = {
		system: t("themeSystem"),
		light: t("themeLight"),
		dark: t("themeDark"),
	};

	return h(
		"div",
		{
			class: "flex gap-0.5 rounded-lg bg-gray-100 p-0.5 dark:bg-white/5",
			attrs: { role: "radiogroup", "aria-label": t("theme") },
		},
		themes.map((theme) => {
			const active = context.settings.theme === theme;
			return h(
				"button",
				{
					type: "button",
					title: labels[theme],
					class: cx(
						"rounded-md p-1.5 transition-colors",
						active
							? "bg-white text-indigo-600 shadow-xs dark:bg-white/10 dark:text-indigo-400"
							: "text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white",
					),
					attrs: {
						role: "radio",
						"aria-checked": String(active),
						"aria-label": labels[theme],
					},
					on: { click: () => onChange(theme) },
				},
				icon(icons[theme], "size-4"),
			);
		}),
	);
}

function focusedControl(scope: HTMLElement): string | null {
	const active = document.activeElement;
	if (!active || !scope.contains(active)) return null;
	return active.getAttribute("name") ?? active.getAttribute("aria-label");
}

function refocus(scope: HTMLElement, control: string | null): void {
	if (!control) return;
	const escaped = CSS.escape(control);
	scope.querySelector<HTMLElement>(`[name="${escaped}"], [aria-label="${escaped}"]:not([role=radiogroup])`)?.focus();
}

/**
 * A group of preferences that draws itself again after a change, keeping the focus, while the rest of the page stays.
 * Returns null when the group has nothing to show here.
 */
function preferenceGroup(context: Context, title: string, rows: (update: (changes: Partial<Settings>) => void) => Child[]): HTMLElement | null {
	const build = () => {
		const shown = rows(update).filter((child) => child !== null && child !== undefined && child !== false);
		return shown.length > 0 ? group(title, "normal", ...shown) : null;
	};
	const update = (changes: Partial<Settings>) =>
		void context.updateSettings(changes).then(() => {
			if (!section) return;
			const control = focusedControl(section);
			const next = build()!;
			section.replaceWith(next);
			section = next;
			refocus(next, control);
		});
	let section = build();
	return section;
}

function vaultSection(context: Context): HTMLElement | null {
	return preferenceGroup(context, t("vault"), (update) => [
		row({
			icon: "lock-closed",
			title: t("autoLock"),
			action: compactSelect(
				t("autoLock"),
				"autolock",
				context.settings.autoLockMinutes,
				autoLockOptions.map((minutes) => ({
					value: minutes,
					label: plural(minutes, "minute", "minutes"),
				})),
				(autoLockMinutes) => update({ autoLockMinutes }),
			),
		}),
		row({
			icon: "clipboard-document",
			title: t("clipboardClear"),
			action: compactSelect(
				t("clipboardClear"),
				"clipboard",
				context.settings.clipboardClearSeconds,
				clipboardClearOptions.map((seconds) => ({
					value: seconds,
					label: t("seconds", { count: seconds }),
				})),
				(clipboardClearSeconds) => update({ clipboardClearSeconds }),
			),
		}),
		context.platform.backgroundClipboard ? backgroundClipboardRow(context.platform.backgroundClipboard) : null,
	]);
}

function securityCheckSection(context: Context): HTMLElement | null {
	return preferenceGroup(context, t("securityCheck"), (update) => [
		row({
			icon: "arrow-path",
			title: t("passwordAge"),
			description: t("passwordAgeText"),
			action: compactSelect(
				t("passwordAge"),
				"password-age",
				context.settings.passwordAgeMonths,
				passwordAgeOptions.map((months) => ({
					value: months,
					label:
						months === 0
							? t("passwordAgeNever")
							: months === 12
								? t("passwordAgeYear")
								: months % 12 === 0
									? t("passwordAgeYears", { count: months / 12 })
									: t("passwordAgeMonths", { count: months }),
				})),
				(passwordAgeMonths) => update({ passwordAgeMonths }),
			),
		}),
		context.platform.breachLookup
			? row({
					icon: "shield-check",
					title: t("breachCheck"),
					description: t("breachCheckText"),
					action: switchControl({
						label: t("breachCheck"),
						checked: context.settings.breachCheck,
						onChange: (breachCheck) => {
							if (!breachCheck && context.account) forgetBreaches(context.account);
							update({ breachCheck });
						},
					}),
				})
			: null,
	]);
}

function appearanceSection(context: Context): HTMLElement | null {
	return preferenceGroup(context, t("appearance"), (update) => [
		row({
			icon: "sun",
			title: t("theme"),
			action: themeSwitch(context, (theme) => update({ theme })),
		}),
		row({
			icon: "language",
			title: t("language"),
			action: compactSelect(
				t("language"),
				"language",
				context.settings.language,
				[{ value: "system" as const, label: t("languageSystem") }, ...Object.entries(languages).map(([value, label]) => ({ value: value as Language, label }))],
				(language) => void context.updateSettings({ language }),
			),
		}),
		row({
			icon: "calendar-days",
			title: t("dateFormat"),
			description: t("dateFormatExample", { value: formatDate(formatSample) }),
			action: compactSelect(
				t("dateFormat"),
				"dateFormat",
				context.settings.dateFormat,
				[
					{ value: "localized", label: t("dateFormatLocal") },
					{ value: "year-month-day", label: "YYYY-MM-DD" },
					{ value: "day-month-year-dots", label: "DD.MM.YYYY" },
					{ value: "day-month-year-slashes", label: "DD/MM/YYYY" },
					{ value: "month-day-year", label: "MM/DD/YYYY" },
				],
				(dateFormat) => void context.updateSettings({ dateFormat }),
			),
		}),
		row({
			icon: "clock",
			title: t("timeFormat"),
			description: t("timeFormatExample", { value: formatTime(formatSample) }),
			action: compactSelect(
				t("timeFormat"),
				"timeFormat",
				context.settings.timeFormat,
				[
					{ value: "localized", label: t("dateFormatLocal") },
					{ value: "24-hour", label: t("timeFormat24") },
					{ value: "12-hour", label: t("timeFormat12") },
				],
				(timeFormat) => void context.updateSettings({ timeFormat }),
			),
		}),
		row({
			icon: "globe-alt",
			title: t("websiteIcons"),
			description: t("websiteIconsText"),
			action: switchControl({
				label: t("websiteIcons"),
				checked: context.settings.websiteIcons,
				onChange: (websiteIcons) => update({ websiteIcons }),
			}),
		}),
	]);
}

/** How Passky fills in and saves logins and passkeys in other apps and on websites. */
function autofillSection(context: Context): HTMLElement | null {
	const { passkeyProvider, ssoDetection, autofill } = context.platform;
	if (!passkeyProvider && !ssoDetection && !autofill) return null;
	return group(
		t("autofillAndPasskeys"),
		"normal",
		autofill ? autofillServiceRow(autofill) : null,
		passkeyProvider ? passkeyProviderRow(passkeyProvider) : null,
		ssoDetection ? ssoDetectionRow(ssoDetection) : null,
	);
}

function accountSection(context: Context, rerender: () => void): HTMLElement | null {
	// A local vault has no plan and no limit.
	if (context.account!.local) return null;

	const profile = context.account!.profile;
	const premium = profile.premiumExpires && new Date(profile.premiumExpires) > new Date();
	const plan = premium ? t("premium") : profile.maxPasswords === null ? t("unlimitedPlan") : t("freePlan", { count: profile.maxPasswords });
	const sales = context.platform.premiumSales;
	const store = sales ? premiumStoreUrl(context.account!.server) : null;
	const license = textField({
		label: t("license"),
		name: "license",
		placeholder: "XXXXX-XXXXX-XXXXX-XXXXX-XXXXX",
		monospace: true,
		maxLength: 29,
		compact: true,
	});
	// A medium button is as tall as the compact field next to it, and Enter in the field redeems too.
	const redeem = button({ label: t("redeem"), type: "submit", variant: "secondary" });
	const redeemForm = h(
		"form",
		{
			class: "flex items-start gap-2",
			attrs: { novalidate: true },
			on: {
				submit: async (event: Event) => {
					event.preventDefault();
					license.setError(null);
					setBusy(redeem, true);
					try {
						await context.account!.redeemLicense(license.value().trim());
						rerender();
					} catch (caught) {
						license.setError(describeError(caught));
					} finally {
						setBusy(redeem, false);
					}
				},
			},
		},
		h("div", { class: "min-w-0 flex-1" }, license.root),
		redeem,
	);

	return group(
		t("account"),
		"normal",
		row({
			icon: "star",
			title: plan,
			description: premium ? t("premiumUntil", { date: formatDate(profile.premiumExpires!) }) : sales ? t("premiumText") : undefined,
			action: store ? small(premium ? t("renew") : t("buyPremium"), () => void context.platform.openUrl(store).catch(() => undefined)) : null,
		}),
		sales ? row({ icon: "ticket", title: t("license") }, redeemForm) : null,
	);
}

const WINDOWS_AGENT_OFF = "Stop-Service ssh-agent; Set-Service ssh-agent -StartupType Disabled";
const GIT_WINDOWS_SSH = "git config --global core.sshCommand C:/Windows/System32/OpenSSH/ssh.exe";

function codeBlock(context: Context, text: string, note: string, failed = false): HTMLElement {
	return h(
		"div",
		{ class: "space-y-2" },
		h(
			"p",
			{
				class: cx("text-xs", failed ? "text-red-600 dark:text-red-400" : "text-gray-500 dark:text-gray-400"),
			},
			note,
		),
		h(
			"div",
			{
				class: "flex items-start gap-1 rounded-lg bg-gray-50 p-2 dark:bg-white/5",
			},
			h(
				"pre",
				{
					class: "min-w-0 flex-1 overflow-x-auto font-mono select-text text-xs leading-relaxed whitespace-pre text-gray-800 dark:text-gray-200",
				},
				text,
			),
			button({
				label: t("copy"),
				icon: "clipboard-document",
				iconOnly: true,
				variant: "ghost",
				size: "sm",
				onClick: () => void context.platform.copy(text),
			}),
		),
	);
}

function agentDescription(context: Context, status: SshAgentStatus): string {
	const unlocked = context.account !== null && !context.account.locked;
	if (!status.running) return status.error === "in-use" ? t("agentInUse") : status.error === "windows-service" ? t("agentWindowsService") : t("agentFailed");
	if (!unlocked) return t("agentLocked");
	return plural(status.keys, "agentRunningOne", "agentRunning");
}

function configRows(
	context: Context,
	agent: SshAgent,
	status: SshAgentStatus,
	render: (status: SshAgentStatus, failed?: boolean) => void,
	failed: boolean,
): HTMLElement | null {
	if (!status.running) return null;

	const change = async (enable: boolean) => {
		try {
			render(await agent.setup(enable));
			toast(enable ? t("agentSetupDone") : t("agentRemoved"));
		} catch {
			render(status, true);
		}
	};

	const manual =
		status.configLine && (!status.configured || failed)
			? codeBlock(context, status.configLine.trim(), failed ? t("agentSetupFailed") : status.sandboxed ? t("agentManualSandboxed") : t("agentManual"), failed)
			: null;

	return row(
		{
			icon: "key",
			title: t("agentSetup"),
			description: status.configured ? t("agentConfigured") : t("agentNotConfigured"),
			// A sandbox keeps Passky out of ~/.ssh, so there the lines below are the only way.
			action:
				status.sandboxed && !status.configured
					? null
					: small(status.configured ? t("agentRemoveButton") : t("agentSetupButton"), () => void change(!status.configured), {
							variant: status.configured ? "secondary" : "primary",
						}),
		},
		manual,
	);
}

function windowsRows(context: Context, status: SshAgentStatus): HTMLElement[] {
	const openssh = status.socket !== null;

	return [
		openssh
			? row(
					{
						icon: "key",
						title: t("agentSetup"),
						description: t("agentWindowsReady"),
					},
					codeBlock(context, GIT_WINDOWS_SSH, t("agentWindowsGit")),
				)
			: row(
					{
						icon: "exclamation-triangle",
						title: t("agentWindowsOpenSsh"),
						description: status.error === "windows-service" ? t("agentWindowsService") : status.error === "in-use" ? t("agentInUse") : t("agentFailed"),
					},
					status.error === "windows-service" ? codeBlock(context, WINDOWS_AGENT_OFF, t("agentWindowsServiceFix")) : null,
				),
		row({
			icon: "command-line",
			title: t("agentPageant"),
			description: status.pageant === "running" ? t("agentPageantReady") : status.pageant === "in-use" ? t("agentPageantInUse") : t("agentPageantFailed"),
		}),
	];
}

function agentSection(context: Context): HTMLElement | null {
	const agent = context.platform.sshAgent;
	if (!agent) return null;

	const body = h("div");
	const root = group(t("sshAgent"), "normal", body);

	const render = (status: SshAgentStatus, failed = false) => {
		knownAgentStatus = status;
		replace(
			root.lastElementChild as HTMLElement,
			row({
				icon: "command-line",
				title: t("sshAgent"),
				description: agentDescription(context, status),
			}),
			...(status.needsConfig ? [configRows(context, agent, status, render, failed)] : windowsRows(context, status)),
		);
	};

	if (knownAgentStatus) render(knownAgentStatus);
	void agent
		.status()
		.then((status) => render(status))
		.catch(() => undefined);
	return root;
}

function updatesSection(context: Context): HTMLElement | null {
	const updater = context.platform.updater;
	if (!updater) return null;

	const checkNow = small(
		t("updateCheckNow"),
		async () => {
			setBusy(checkNow, true);
			try {
				const update = await updater.check();
				if (update) showUpdate(context.platform, update);
				else toast(t("updateUpToDate"));
			} catch {
				toast(t("updateCheckFailed"), "error");
			}
			setBusy(checkNow, false);
		},
		{ icon: "arrow-path" },
	);

	return group(
		t("updates"),
		"normal",
		row({
			icon: "arrow-down-tray",
			title: t("updateCheckAutomatically"),
			description: t("updateCheckAutomaticallyText"),
			action: switchControl({
				label: t("updateCheckAutomatically"),
				checked: context.settings.checkForUpdates,
				onChange: (checkForUpdates) => void context.updateSettings({ checkForUpdates }),
			}),
		}),
		row({
			icon: "arrow-path",
			title: t("updateCheckNowTitle"),
			description: t("version", { version: context.version }),
			action: checkNow,
		}),
	);
}

/**
 * The choice to stay signed in when the network changes. Loosening it waits for the next sign in, where every factor
 * is asked again, while tightening it binds the running session to its current IP right away.
 */
function networkRow(context: Context, account: RestAccount): HTMLElement {
	const pending = () => context.settings.stayOnNetworkChange && account.ipBound;
	const describe = () => [t("stayOnNetworkChangeText"), ...(pending() ? [h("br"), t("stayOnNetworkChangeNextSignIn")] : [])];
	const element: HTMLElement = row({
		icon: "globe-alt",
		title: t("stayOnNetworkChange"),
		description: h("span", { class: "network-description" }, ...describe()),
		action: switchControl({
			label: t("stayOnNetworkChange"),
			checked: context.settings.stayOnNetworkChange,
			onChange: async (stayOnNetworkChange) => {
				await context.updateSettings({ stayOnNetworkChange });
				if (!stayOnNetworkChange) await tighten();
				refresh();
			},
		}),
	});
	const refresh = () => {
		const description = element.querySelector(".network-description");
		if (description) replace(description as HTMLElement, ...describe());
	};
	const tighten = async () => {
		try {
			await account.bindToIp();
		} catch (caught) {
			toast(describeError(caught), "error");
		}
	};
	// A session that still follows the network after the choice was turned off is bound as soon as this shows.
	if (!context.settings.stayOnNetworkChange && !account.ipBound) void tighten().then(refresh);
	return element;
}

function sessionsSection(context: Context): HTMLElement | null {
	const account = context.account;
	if (!(account instanceof RestAccount)) return null;

	// The rows sit in their own list inside the card, so they get the card's dividers here.
	const holder = h("div", { class: "divide-y divide-gray-200 dark:divide-white/5" });
	// The web app never follows the network, so a token copied from a browser stays tied to its IP.
	const network = context.platform.name === "web" ? null : networkRow(context, account);
	const section = group(t("activeSessions"), "normal", ...(network ? [network] : []), holder);
	section.querySelector("h2")!.after(h("p", { class: "px-1 text-xs text-gray-500 dark:text-gray-400" }, t("activeSessionsText")));
	const names: Record<string, string> = {
		web: t("sessionWeb"),
		"chromium-extension": t("sessionChromium"),
		"firefox-extension": t("sessionFirefox"),
		"safari-extension": t("sessionSafari"),
		android: t("sessionAndroid"),
		windows: t("sessionWindows"),
		linux: t("sessionLinux"),
		macos: t("sessionMacos"),
		ios: t("sessionIos"),
	};
	const load = async () => {
		try {
			const sessions = await account.activeSessions();
			if (!section.isConnected) return;
			if (sessions === null) return (section.hidden = true);
			replace(
				holder,
				...(sessions.length === 0
					? [row({ icon: "computer-desktop", title: t("sessionsEmpty") })]
					: sessions.map((session) =>
							row({
								icon: "computer-desktop",
								title: `${names[session.client] ?? t("sessionUnknown")}${session.version ? ` ${session.version}` : ""}${session.current ? ` (${t("sessionCurrent")})` : ""}`,
								description: [
									t("sessionCreated", { time: formatDateTime(session.createdAt) }),
									h("br"),
									t("sessionLastSeen", { time: formatDateTime(session.lastSeenAt) }),
									...(session.ipBound === false
										? [
												h("br"),
												h(
													"span",
													{
														class:
															"mt-1 inline-flex items-center rounded-md bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-amber-600/20 ring-inset dark:bg-amber-400/10 dark:text-amber-300 dark:ring-amber-400/20",
													},
													t("sessionAnyNetwork"),
												),
											]
										: []),
								],
								action: small(t("sessionRevoke"), async () => {
									try {
										await account.revokeSession(session.id);
										toast(t("sessionRevoked"));
										if (session.current) {
											context.setAccount(null);
											context.show({ name: "sign-in" });
										} else await load();
									} catch (caught) {
										toast(describeError(caught), "error");
									}
								}),
							}),
						)),
				row({
					icon: "arrow-right-start-on-rectangle",
					title: t("sessionsRevokeAll"),
					description: t("sessionsRevokeAllText"),
					action: small(t("sessionsRevokeAll"), () => {
						confirmDialog({
							title: t("sessionsRevokeAll"),
							text: `${t("sessionsRevokeAllText")} ${t("sessionsRevokeAllStolen")}`,
							confirm: t("sessionsRevokeAll"),
							onConfirm: async () => {
								await account.revokeAllSessions();
								context.setAccount(null);
								context.show({ name: "sign-in" });
							},
						});
					}),
				}),
			);
		} catch {
			if (section.isConnected)
				replace(holder, row({ icon: "exclamation-triangle", title: t("sessionsFailed"), action: small(t("sessionsRetry"), () => void reload()) }));
		}
	};
	const reload = () => {
		replace(holder, row({ icon: "clock", title: t("sessionsLoading") }));
		return load();
	};
	void reload();
	return section;
}

/** The earlier versions the device kept of a local vault, to go back to one. `done` runs after the vault went back. */
async function earlierVersions(account: LocalAccount, done: () => void): Promise<void> {
	const versions = await account.versions();

	const goBack = (version: VaultVersion) => {
		handle.close();
		withPassword({
			title: t("restoreVersionTitle"),
			text: t("restoreVersionText", { date: formatDateTime(new Date(version.savedAt)) }),
			confirm: t("restore"),
			icon: "arrow-uturn-left",
			onConfirm: async (password) => {
				await account.restoreVersion(version.time, password);
				toast(t("versionRestored"), "success");
				done();
			},
		});
	};

	const handle = openDialog({
		title: t("earlierVersions"),
		content:
			versions.length === 0
				? h("p", { class: "text-sm text-gray-600 dark:text-gray-400" }, t("earlierVersionsNone"))
				: h(
						"div",
						{ class: "space-y-3" },
						h("p", { class: "text-sm text-gray-600 dark:text-gray-400" }, t("earlierVersionsText")),
						h(
							"ul",
							{ class: "relative max-h-80 space-y-2 overflow-y-auto", attrs: { "data-versions": "" } },
							versions.map((version) =>
								h(
									"li",
									{ class: "flex items-center justify-between gap-3 rounded-lg bg-gray-50 py-1.5 pr-1.5 pl-3 dark:bg-white/5" },
									h(
										"div",
										{ class: "min-w-0" },
										h("p", { class: "truncate text-sm font-medium" }, formatDateTime(new Date(version.savedAt))),
										h("p", { class: "text-xs text-gray-500 dark:text-gray-400" }, passwordCount(version.items)),
									),
									button({ label: t("restore"), variant: "ghost", size: "sm", onClick: () => goBack(version) }),
								),
							),
						),
					),
	});
}

/** Whether a failed sync says this about the copy in the storage. */
const syncFailedWith = (error: unknown, reason: string): boolean =>
	error instanceof Error && error.name === "SyncError" && "reason" in error && error.reason === reason;

/**
 * Puts the vault of this device in the place of the copy in the storage, for a copy this device does not take in.
 * `settings` name the storage while the vault does not sync with it yet.
 */
function replaceStoredCopy(account: LocalAccount, settings: SyncPlace | null, done: () => void): void {
	withPassword({
		title: t("syncReplaceTitle"),
		text: t("syncReplaceText"),
		confirm: t("syncReplace"),
		danger: true,
		icon: "exclamation-triangle",
		onConfirm: async (password) => {
			await account.replaceStoredCopy(password, settings ?? undefined);
			toast(t("syncReplaced"), "success");
			done();
		},
	});
}

/**
 * Asks for the master password the vault got on another device, and moves this device on to it. `settings` name
 * the storage while the vault does not sync with it yet.
 */
function newMasterPassword(account: LocalAccount, settings: SyncPlace | null, done: () => void): void {
	const password = passwordField({ label: t("newMasterPassword"), name: "password", autocomplete: "off" });
	const instead = h(
		"button",
		{
			type: "button",
			class: "text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400",
			on: {
				click: () => {
					handle.close();
					replaceStoredCopy(account, settings, done);
				},
			},
		},
		t("syncUseThisDevice"),
	);

	const handle = confirmDialog({
		title: t("syncOtherPasswordTitle"),
		text: t("syncOtherPasswordText"),
		confirm: t("continue"),
		icon: "key",
		extra: h("div", { class: "space-y-3" }, password.root, instead),
		canConfirm: () => {
			const entered = password.value().length > 0;
			password.setError(entered ? null : t("enterMasterPassword"));
			return entered;
		},
		onConfirm: async () => {
			if (!(await failing(account.takeOverPassword(password.value(), settings ?? undefined)))) throw new Error(t("syncOtherPasswordWrong"));
			toast(t("syncOtherPasswordDone"), "success");
			done();
		},
	});
	queueMicrotask(() => password.input.focus());
}

/** Asks where the vault should sync to and starts syncing. */
/** Asks where the vault syncs to and starts syncing there. With a storage set already, it changes to the new one. */
function setUpSync(account: LocalAccount, done: () => void): void {
	const place = account.syncPlace;
	const current = place && !isFolder(place) ? place : null;
	const fields = storageFields(current ?? { object: defaultObjectName(account.username) });

	withPassword({
		title: current ? t("syncChangeTitle") : t("syncSetUpTitle"),
		text: current ? t("syncChangeText") : t("syncSetUpText"),
		confirm: current ? t("save") : t("syncStart"),
		icon: "server",
		extra: fields.root,
		canConfirm: fields.check,
		onConfirm: async (password) => {
			const settings = fields.value();
			await allowStorage(settings);
			try {
				await account.startSync(settings, password);
			} catch (caught) {
				if (!syncFailedWith(caught, "other-key")) throw caught;
				// The storage has this vault with another master password. That one is asked for once this dialog closed.
				setTimeout(() => newMasterPassword(account, settings, done));
				return;
			}
			toast(current ? t("syncChanged") : t("syncStarted"), "success");
			done();
		},
	});
}

/** Where a local vault syncs to and how the last sync went, with what to do about one that failed. */
/**
 * Asks which file in a folder the vault syncs through, then for the master password, and starts syncing there. With
 * a place set already, the vault moves to the new file.
 */
async function setUpFolderSync(context: Context, account: LocalAccount, done: () => void): Promise<void> {
	const folders = context.platform.vaultFolders;
	if (!folders) return;
	const changing = account.syncPlace !== null;
	// The dialog of the system comes first: the app only takes a path that was picked there.
	const path = await folders.choose(account.username);
	if (path === null) return;
	const settings = { path };

	withPassword({
		title: changing ? t("syncChangeTitle") : t("syncFolderTitle"),
		text: changing ? t("syncFolderChangeText") : t("syncFolderText"),
		confirm: changing ? t("save") : t("syncStart"),
		icon: "folder",
		extra: h("p", { class: "rounded-lg bg-gray-50 p-3 font-mono text-sm break-all dark:bg-white/5", attrs: { "data-folder-path": "" } }, path),
		onConfirm: async (password) => {
			try {
				await account.startSync(settings, password);
			} catch (caught) {
				if (!syncFailedWith(caught, "other-key")) throw caught;
				// The file holds this vault with another master password. That one is asked for once this dialog closed.
				setTimeout(() => newMasterPassword(account, settings, done));
				return;
			}
			toast(changing ? t("syncChanged") : t("syncStarted"), "success");
			done();
		},
	});
}

function syncSection(context: Context, rerender: () => void): HTMLElement | null {
	const account = context.account;
	if (!(account instanceof LocalAccount)) return null;
	const settings = account.syncPlace;
	const throughFolder = () => void setUpFolderSync(context, account, rerender).catch((caught) => toast(describeError(caught), "error"));

	if (!settings)
		return group(
			t("syncGroup"),
			"normal",
			row({
				icon: "server",
				title: t("syncOffTitle"),
				description: t("syncOffRow"),
				action: small(t("syncSetUp"), () => setUpSync(account, rerender), { name: t("syncSetUpTitle") }),
			}),
			context.platform.vaultFolders
				? row({
						icon: "folder",
						title: t("syncFolderTitle"),
						description: t("syncFolderRow"),
						action: small(t("syncFolderSetUp"), throughFolder, { name: t("syncFolderTitle") }),
					})
				: null,
		);

	const status = h("p", { attrs: { "data-sync-status": "", role: "status" } });
	const actions = h("div", { class: "flex shrink-0 flex-col items-end gap-1.5" });
	// An extension can lose the permission to reach the storage, and gets it back with a click.
	const syncNow = () =>
		void (isFolder(settings) ? Promise.resolve() : allowStorage(settings)).then(() => account.sync()).catch((caught) => toast(describeError(caught), "error"));

	const update = () => {
		const current = account.syncStatus;
		const failed = current.state === "failed" ? current.error : null;
		status.className = failed ? "text-red-600 dark:text-red-400" : "";
		status.textContent =
			current.state === "failed"
				? (errorText(failed) ?? t("errorGeneric"))
				: current.state === "synced"
					? syncText(current.at, Date.now(), true)
					: current.state === "syncing"
						? t("syncSyncing")
						: t("syncWaiting");

		replace(
			actions,
			h(
				"div",
				{ class: "contents" },
				syncFailedWith(failed, "other-key")
					? small(t("syncEnterPassword"), () => newMasterPassword(account, null, rerender), { variant: "primary" })
					: syncFailedWith(failed, "older-copy")
						? small(t("syncReplace"), () => replaceStoredCopy(account, null, rerender))
						: null,
				small(t("syncNow"), syncNow, { icon: "arrow-path", disabled: current.state === "syncing" }),
			),
		);
	};

	const section = group(
		t("syncGroup"),
		"normal",
		row({
			icon: isFolder(settings) ? "folder" : "server",
			title: isFolder(settings) ? t("syncOnFolderTitle") : t("syncOnTitle", { place: new URL(settings.endpoint).host }),
			description: h(
				"span",
				{ class: "block space-y-0.5" },
				h("span", { class: "block break-all", attrs: { "data-sync-place": "" } }, isFolder(settings) ? settings.path : `${settings.bucket}/${settings.object}`),
				status,
			),
			action: actions,
		}),
		row({
			icon: "pencil-square",
			title: t("syncChange"),
			description: t("syncChangeRow"),
			action: small(t("change"), () => (isFolder(settings) ? throughFolder() : setUpSync(account, rerender)), { name: t("syncChangeTitle") }),
		}),
		// What a browser keeps can be gone tomorrow, so a vault there never stops syncing.
		context.platform.vaults?.needsStorage
			? null
			: row({
					icon: "x-mark",
					title: t("syncStop"),
					description: t("syncStopRow"),
					action: small(
						t("syncStop"),
						() =>
							confirmDialog({
								title: t("syncStopTitle"),
								text: t("syncStopText"),
								confirm: t("syncStop"),
								icon: "server",
								onConfirm: async () => {
									await failing(account.stopSync());
									toast(t("syncStopped"), "success");
									rerender();
								},
							}),
						{ name: t("syncStopTitle") },
					),
				}),
	);

	let shown = false;
	const stop = account.watchSync(() => {
		if (!section.isConnected) return void (shown && stop());
		shown = true;
		update();
	});
	update();
	return section;
}

/** The copy of a local vault to keep somewhere else, since the file on this device is the only one. */
function vaultFileSection(context: Context, rerender: () => void): HTMLElement | null {
	const account = context.account!;
	const file = account.backupFile();
	if (!file) return null;

	return group(
		t("vaultFile"),
		"normal",
		row({
			icon: "document-text",
			title: file.name,
			description: t("vaultFileRow"),
			action: small(
				t("saveCopy"),
				() => void context.platform.saveFile(account.backupFile() ?? file).catch((caught) => toast(describeError(caught), "error")),
				{
					icon: "arrow-down-tray",
				},
			),
		}),
		account instanceof LocalAccount
			? row({
					icon: "clock",
					title: t("earlierVersions"),
					description: t("earlierVersionsRow"),
					action: small(t("restore"), () => void earlierVersions(account, rerender).catch((caught) => toast(describeError(caught), "error")), {
						name: t("earlierVersions"),
					}),
				})
			: null,
	);
}

function dangerSection(context: Context): HTMLElement {
	const account = context.account!;
	const texts = account.local
		? {
				title: t("deleteVault"),
				row: t("deleteVaultRow"),
				question: t("deleteVaultTitle"),
				text: t("deleteVaultText"),
				type: t("typeVaultName", { name: account.username }),
			}
		: {
				title: t("deleteAccount"),
				row: t("deleteAccountRow"),
				question: t("deleteAccountTitle"),
				text: t("deleteAccountText"),
				type: t("typeUsername", { username: account.username }),
			};

	return group(
		t("dangerZone"),
		"danger",
		row({
			icon: "trash",
			tone: "danger",
			title: t("deleteAllPasswords"),
			description: t("deleteAllRow"),
			action: small(
				t("delete"),
				() =>
					withPassword({
						title: t("deleteAllTitle"),
						text: t("deleteAllText", {
							count: passwordCount(account.entries.length),
						}),
						confirm: t("deleteAllPasswords"),
						danger: true,
						icon: "trash",
						onConfirm: (password) => account.removeAll(password),
					}),
				{
					name: t("deleteAllPasswords"),
					disabled: account.entries.length === 0,
				},
			),
		}),
		row({
			icon: "exclamation-triangle",
			tone: "danger",
			title: texts.title,
			description: texts.row,
			action: small(
				t("delete"),
				() => {
					const confirmation = textField({
						label: texts.type,
						name: "confirm-username",
					});
					// The copy that the vault syncs with stays unless the person asks for it to go too.
					const place = account instanceof LocalAccount ? account.syncPlace : null;
					const storedCopy = place ? checkbox({ label: t(isFolder(place) ? "syncDeleteAlsoFolder" : "syncDeleteAlso"), name: "delete-stored-copy" }) : null;
					withPassword({
						title: texts.question,
						text: texts.text,
						confirm: texts.title,
						danger: true,
						icon: "exclamation-triangle",
						extra: storedCopy
							? h(
									"div",
									{ class: "space-y-3" },
									confirmation.root,
									storedCopy.root,
									h("p", { class: "text-sm text-gray-600 dark:text-gray-400" }, t("syncDeleteAlsoHint")),
								)
							: confirmation.root,
						canConfirm: () => {
							const matches = confirmation.value().trim().toLowerCase() === account.username.toLowerCase();
							confirmation.setError(matches ? null : texts.type);
							return matches;
						},
						onConfirm: async (password) => {
							if (account instanceof LocalAccount) await account.deleteAccount(context.pins, password, { storedCopy: storedCopy?.input.checked === true });
							else await account.deleteAccount(context.pins, password);
							await context.updateSettings({ username: "" });
							context.setAccount(null);
							context.show({ name: "sign-in" });
						},
					});
				},
				{ variant: "danger", name: texts.title },
			),
		}),
	);
}

export function settingsView(context: Context): HTMLElement {
	const root = h("div", { class: "mx-auto max-w-2xl space-y-6 p-4 sm:p-8" });

	const render = () => {
		const scroller = root.closest("main");
		const top = scroller?.scrollTop ?? 0;
		replace(
			root,
			pageHeader(t("settings")),
			accountCard(context),
			securitySection(context, render),
			vaultFileSection(context, render),
			syncSection(context, render),
			vaultSection(context),
			securityCheckSection(context),
			autofillSection(context),
			sessionsSection(context),
			agentSection(context),
			appearanceSection(context),
			accountSection(context, render),
			updatesSection(context),
			dangerSection(context),
			metaLine([t("appName"), t("version", { version: context.version })], "justify-center text-xs text-gray-400 dark:text-gray-500"),
			h(
				"div",
				{ class: "-mt-2 flex justify-center gap-4" },
				(
					[
						["TermsOfService", "termsOfService"],
						["PrivacyPolicy", "privacyPolicy"],
					] as const
				).map(([page, label]) =>
					h(
						"button",
						{
							class: "text-xs text-gray-400 underline-offset-2 hover:underline dark:text-gray-500",
							attrs: { type: "button" },
							on: { click: () => openLegal(context, page) },
						},
						t(label),
					),
				),
			),
		);
		if (scroller) scroller.scrollTop = top;
	};
	render();

	return root;
}
