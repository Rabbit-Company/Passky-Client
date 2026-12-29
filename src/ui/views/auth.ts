import { ErrorCode, Validate } from "@rabbit-company/passky-api";

import { AccountError, type Account, type SignInChallenge } from "../../core/account.ts";
import { register, remindUsername, signIn } from "../../core/connect.ts";
import { LocalAccount } from "../../core/local-account.ts";
import { LOCAL_SERVER, validVaultName, vaultName } from "../../core/vault-files.ts";
import { button, setBusy } from "../components/button.ts";
import { confirmDialog } from "../components/dialog.ts";
import { onRepeatedClicks, openDiagnostics } from "../components/diagnostics.ts";
import { fingerprintPrompt } from "../components/fingerprint.ts";
import { checkbox, formError, passwordField, textField } from "../components/fields.ts";
import { toast } from "../components/toast.ts";
import { strengthMeter, strengthOf } from "../components/visuals.ts";
import type { Context } from "../context.ts";
import { cx, h, type Child } from "../dom.ts";
import { describeError, t } from "../i18n.ts";
import { icon } from "../icons.ts";
import { legalLink, withNodes } from "../legal.ts";
import { accountPlace, forgetVaultChoice, storageChoice, vaultChooser, vaultNameField, vaultWarning } from "./local-vault.ts";

const servers = [
	{ label: "serverEurope", url: "https://eu.passky.org" },
	{ label: "serverAmerica", url: "https://us.passky.org" },
] as const;

/** How strong a new master password has to be, in bits. */
export const minimumMasterPasswordBits = 75;

function busyBar(): HTMLElement {
	return h(
		"div",
		{
			class: "absolute inset-x-0 top-0 h-0.5 overflow-hidden",
			attrs: { "data-busy-bar": "", "aria-hidden": "true" },
		},
		h("div", { class: "h-full w-1/3 animate-busy rounded-full bg-indigo-500" }),
	);
}

function logo(context: Context, className: string): HTMLImageElement {
	const image = h("img", { src: "assets/logo.svg", alt: "", class: className });
	onRepeatedClicks(image, 5, () => openDiagnostics(context));
	return image;
}

function versionLabel(context: Context): HTMLElement {
	return h(
		"p",
		{
			class: "pointer-events-none absolute bottom-2 left-3 text-xs text-gray-400 select-text dark:text-gray-500",
			attrs: { "data-version": "" },
		},
		t("version", { version: context.version }),
	);
}

function layout(
	context: Context,
	options: { title: string; subtitle: string; version?: boolean },
	...content: Child[]
): { root: HTMLElement; title(text: string): void; subtitle(text: string): void } {
	const { compact } = context;
	const { subtitle } = options;
	const title = h("h1", { class: compact ? "text-base font-bold tracking-tight" : "mt-3 text-2xl font-bold tracking-tight" }, options.title);
	const setters = {
		title: (text: string) => void (title.textContent = text),
		subtitle: (text: string) => void (caption.textContent = text),
	};
	const version = options.version ? versionLabel(context) : null;
	const caption = h(
		"p",
		{
			class: compact ? "text-xs text-gray-500 dark:text-gray-400" : "mt-2 text-sm text-gray-600 dark:text-gray-400",
		},
		subtitle,
	);

	if (compact) {
		const root = h(
			"main",
			{
				class: cx("relative flex min-h-full flex-col justify-center bg-white px-5 pt-4 dark:bg-gray-950", version ? "pb-8" : "pb-4"),
				attrs: { "data-auth-card": "" },
			},
			busyBar(),
			h(
				"div",
				{ class: "mx-auto w-full max-w-sm" },
				h("header", { class: "mb-4 flex items-center gap-3" }, logo(context, "size-8"), h("div", { class: "min-w-0" }, title, caption)),
				...content,
			),
			version,
		);
		return { root, ...setters };
	}

	const root = h(
		"main",
		{
			class: cx(
				"relative flex min-h-full items-center justify-center bg-linear-to-b from-indigo-50 to-gray-50 px-4 pt-6 dark:from-indigo-950/40 dark:to-gray-950",
				version ? "pb-9" : "pb-6",
			),
		},
		h(
			"div",
			{ class: "w-full max-w-md", attrs: { "data-auth-content": "" } },
			h("div", { class: "mb-6 text-center" }, logo(context, "mx-auto size-12"), title, caption),
			h(
				"div",
				{
					class: "relative overflow-hidden rounded-2xl bg-white p-6 shadow-sm ring-1 ring-gray-900/10 dark:bg-gray-900 dark:ring-white/10",
					attrs: { "data-auth-card": "" },
				},
				busyBar(),
				...content,
			),
		),
		version,
	);

	return { root, ...setters };
}

function unencrypted(address: string): boolean {
	const url = Validate.serverUrl(address.trim());
	return url !== null && url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

/**
 * Chooses where the vault is kept: one of the official servers, another server, or with `local` a local vault on
 * this device, which gives {@link LOCAL_SERVER}.
 */
function serverPicker(
	current: string,
	compact = false,
	onChange?: (selected: string) => void,
	local = false,
): { root: HTMLElement; value(): string; validate(): boolean } {
	const known = servers.find((server) => server.url === current);
	const wasLocal = current === LOCAL_SERVER;
	let selected: string = known ? known.url : wasLocal ? (local ? LOCAL_SERVER : servers[0].url) : "custom";
	const custom = textField({
		label: t("serverAddress"),
		name: "server",
		type: "url",
		value: known || wasLocal ? "" : current,
		placeholder: "https://passky.example.com",
		inputMode: "url",
		required: false,
		showOptional: false,
		compact,
	});
	const warning = h(
		"p",
		{
			id: `${custom.input.id}-warning`,
			title: t("unencryptedServer"),
			class: "flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400",
			attrs: { role: "note", "aria-label": t("unencryptedServer") },
		},
		icon("exclamation-triangle", "size-4 shrink-0"),
		h("span", { class: "truncate" }, t("unencryptedServerShort")),
	);
	custom.input.setAttribute("aria-describedby", `${custom.input.getAttribute("aria-describedby") ?? ""} ${warning.id}`.trim());
	const updateWarning = () => (warning.hidden = selected !== "custom" || !unencrypted(custom.value()));
	custom.input.addEventListener("input", updateWarning);
	const choices = [
		...servers.map((server) => ({
			value: server.url as string,
			label: t(server.label),
		})),
		{
			value: "custom",
			label: compact ? t("serverCustomShort") : t("serverCustom"),
		},
		...(local ? [{ value: LOCAL_SERVER, label: compact ? t("serverLocalShort") : t("serverLocal") }] : []),
	];

	const buttons = choices.map((choice) =>
		h(
			"button",
			{
				type: "button",
				class: "flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
				on: { click: () => select(choice.value) },
				attrs: { role: "radio" },
			},
			choice.label,
		),
	);

	const select = (value: string) => {
		selected = value;
		buttons.forEach((element, index) => {
			const active = choices[index]!.value === value;
			element.setAttribute("aria-checked", String(active));
			element.className = cx(
				"flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
				active
					? "bg-white text-gray-900 shadow-sm dark:bg-white/10 dark:text-white"
					: "text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white",
			);
		});
		custom.root.hidden = value !== "custom";
		updateWarning();
		onChange?.(value);
	};
	select(selected);

	const root = h(
		"fieldset",
		{ class: cx("min-w-0", compact ? "space-y-2" : "space-y-3") },
		h("legend", { class: "sr-only" }, t("server")),
		h(
			"div",
			{
				// Four choices take two rows, so their names fit in every language.
				class: cx(local ? "grid grid-cols-2" : "flex", "gap-1 rounded-lg bg-gray-100 p-1 dark:bg-white/5"),
				attrs: { role: "radiogroup", "aria-label": t("server") },
			},
			buttons,
		),
		custom.root,
		warning,
	);

	return {
		root,
		value: () => (selected === "custom" ? custom.value().trim().replace(/\/+$/, "") : selected),
		validate() {
			if (selected !== "custom" || Validate.serverUrl(custom.value().trim())) return (custom.setError(null), true);
			custom.setError(t("serverAddress"));
			return false;
		},
	};
}

function switchLink(question: string, label: string, onClick: () => void, compact = false): HTMLElement {
	return h(
		"p",
		{
			class: cx(compact ? "mt-3" : "mt-5", "text-center text-sm text-gray-600 dark:text-gray-400"),
		},
		`${question} `,
		h(
			"button",
			{
				type: "button",
				class: "font-semibold text-indigo-600 hover:text-indigo-500 dark:text-indigo-400",
				on: { click: onClick },
			},
			label,
		),
	);
}

function enter(context: Context, account: Account): Promise<void> {
	if (context.platform.vaults) forgetVaultChoice(context.platform.vaults);
	return context.updateSettings({ server: account.server, username: account.username }).then(() => {
		context.setAccount(account);
		context.show({ name: "main", section: "vault" });
		context.offerSecurityUpgrade();
	});
}

function secondFactorStep(
	context: Context,
	challenge: SignInChallenge,
	back: () => void,
	done: (account: Account) => Promise<void> | void = (account) => enter(context, account),
): HTMLElement {
	const compact = context.compact;
	const { methods } = challenge;
	let mode: "code" | "backup" = methods.code ? "code" : "backup";
	const otp = textField({
		compact,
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
	const backup = textField({
		compact,
		label: t("backupCode"),
		name: "backup-code",
		hint: t("backupCodePrompt"),
		autocomplete: "off",
		monospace: true,
		maxLength: 20,
		required: false,
		showOptional: false,
	});
	const field = () => (mode === "code" ? otp : backup);
	const error = formError();
	const verify = button({
		label: t("verify"),
		type: "submit",
		full: true,
		size: compact ? "md" : "lg",
	});
	const securityKey = button({
		label: t("useSecurityKey"),
		icon: "finger-print",
		full: true,
		size: compact ? "md" : "lg",
		variant: methods.code || methods.backupCode ? "secondary" : "primary",
	});
	const switcher = h("button", {
		type: "button",
		class: "text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400",
	});

	const finish = async (work: () => Promise<Account>, busy: HTMLButtonElement, label: string) => {
		error.show(null);
		setBusy(busy, true);
		try {
			await done(await work());
		} catch (caught) {
			error.show(describeError(caught));
			setBusy(busy, false, label);
			if (busy === verify) field().input.select();
		}
	};

	const setMode = (next: "code" | "backup", focus = true) => {
		mode = next;
		otp.root.hidden = next !== "code";
		backup.root.hidden = next !== "backup";
		for (const each of [otp, backup]) each.setError(null);
		switcher.textContent = next === "code" ? t("useBackupCode") : t("useAuthenticatorCode");
		switcher.hidden = !(methods.code && methods.backupCode);
		if (focus) field().input.focus();
	};

	switcher.addEventListener("click", () => setMode(mode === "code" ? "backup" : "code"));
	securityKey.addEventListener("click", () => void finish(() => challenge.securityKey(), securityKey, t("useSecurityKey")));

	const showCodeForm = methods.code || methods.backupCode;
	const form = h(
		"form",
		{
			class: compact ? "space-y-3" : "space-y-4",
			attrs: { "data-second-factor": "" },
			on: {
				submit: (event) => {
					event.preventDefault();
					const value = field().value().replace(/\s/g, "");
					if (!value) return field().setError(t("enterCode"));
					void finish(() => (mode === "code" ? challenge.code(value) : challenge.backupCode(value)), verify, t("verify"));
				},
			},
		},
		methods.securityKeyHere ? securityKey : null,
		methods.securityKey && !methods.securityKeyHere
			? h(
					"p",
					{
						class: "rounded-lg bg-gray-50 p-3 text-sm text-gray-600 dark:bg-white/5 dark:text-gray-300",
					},
					t("securityKeyNotHere"),
				)
			: null,
		methods.securityKeyHere && showCodeForm
			? h(
					"div",
					{ class: "flex items-center gap-3 text-xs text-gray-400" },
					h("span", { class: "h-px flex-1 bg-gray-200 dark:bg-white/10" }),
					t("or"),
					h("span", { class: "h-px flex-1 bg-gray-200 dark:bg-white/10" }),
				)
			: null,
		showCodeForm ? otp.root : null,
		showCodeForm ? backup.root : null,
		showCodeForm ? h("div", { class: "flex justify-end" }, switcher) : null,
		error.root,
		showCodeForm ? verify : null,
		button({
			label: t("back"),
			variant: "ghost",
			full: true,
			icon: "arrow-left",
			onClick: back,
		}),
	);

	setMode(mode, false);
	queueMicrotask(() => (methods.securityKeyHere ? securityKey : field().input).focus());

	return form;
}

/** Whether this device asks for sessions that keep working on other networks. The web app never does. */
export function followsNetwork(context: Context): boolean {
	return context.platform.name !== "web" && context.settings.stayOnNetworkChange;
}

export function signInView(context: Context): HTMLElement {
	const compact = context.compact;
	const vaults = context.platform.vaults;
	// For a local vault the settings remember its name where a server account has its username.
	const lastLocal = context.settings.server === LOCAL_SERVER;
	let applyMode = (): void => undefined;
	const server = serverPicker(context.settings.server, compact, () => applyMode(), vaults !== null);
	const local = () => vaults !== null && server.value() === LOCAL_SERVER;
	// A browser keeps a vault only as a copy of the one in a storage, so a file alone is not opened there.
	const chooser = vaults ? vaultChooser(vaults, lastLocal ? context.settings.username : "", compact, { file: !vaults.needsStorage, keep: true }) : null;
	const username = textField({
		compact,
		label: t("username"),
		name: "username",
		value: lastLocal ? "" : context.settings.username,
		autocomplete: "off",
		maxLength: 30,
	});
	const password = passwordField({
		compact,
		label: t("masterPassword"),
		name: "password",
		autocomplete: "off",
	});
	const error = formError();
	const submit = button({
		label: t("signIn"),
		type: "submit",
		full: true,
		size: compact ? "md" : "lg",
	});

	const forgot = h(
		"button",
		{
			type: "button",
			class: "text-sm font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400",
			on: { click: () => forgotUsername(server.value()) },
		},
		t("forgotUsername"),
	);
	const forgotRow = h("div", { class: "flex justify-end" }, forgot);

	const form = h(
		"form",
		{
			autocomplete: "off",
			class: compact ? "space-y-3" : "space-y-4",
			on: {
				submit: async (event) => {
					event.preventDefault();
					if (!server.validate()) return;

					error.show(null);
					if (vaults && chooser && local()) {
						const choice = chooser.value();
						if (!choice) return error.show(t("localVaultChoose"));

						setBusy(submit, true, t("unlocking"));
						try {
							// A vault from elsewhere is kept on this device only once the master password opened it.
							const account =
								"storage" in choice
									? await LocalAccount.download(vaults, choice.storage, password.value())
									: "text" in choice
										? choice.folder
											? // The vault stays in sync with the file it came from.
												await LocalAccount.download(vaults, { path: choice.folder }, password.value(), choice.name)
											: await LocalAccount.adopt(vaults, choice.name, choice.text, password.value())
										: await LocalAccount.open(vaults, choice.name, password.value());
							return await enter(context, account);
						} catch (caught) {
							error.show(describeError(caught));
							setBusy(submit, false, t("unlock"));
							password.input.select();
						}
						return;
					}

					setBusy(submit, true, t("signingIn"));

					try {
						const result = await signIn(server.value(), username.value(), password.value(), {
							pins: context.pins,
							securityKeys: context.platform.securityKeys,
							anchors: context.anchors,
							ipBound: !followsNetwork(context),
						});
						if (result.account) return await enter(context, result.account);

						const step = secondFactorStep(context, result.challenge, () => {
							step.replaceWith(form);
							card.subtitle(t("tagline"));
							setBusy(submit, false, t("signIn"));
							password.input.focus();
						});
						card.subtitle(t("twoFactorTitle"));
						form.replaceWith(step);
					} catch (caught) {
						error.show(describeError(caught));
						setBusy(submit, false, t("signIn"));
					}
				},
			},
		},
		server.root,
		username.root,
		chooser?.root ?? null,
		password.root,
		forgotRow,
		error.root,
		submit,
	);

	applyMode = () => {
		const vault = local();
		// A field that is hidden must not ask to be filled in, or the form would never send.
		username.root.hidden = username.input.disabled = vault;
		forgotRow.hidden = vault;
		if (chooser) chooser.root.hidden = !vault;
		error.show(null);
		if (submit.getAttribute("aria-busy") !== "true") setBusy(submit, false, vault ? t("unlock") : t("signIn"));
	};
	applyMode();

	queueMicrotask(() => (local() || context.settings.username ? password.input : username.input).focus());

	const card = layout(
		context,
		{ title: t("signInTitle"), subtitle: t("tagline"), version: true },
		form,
		switchLink(t("noAccount"), t("createAccount"), () => context.show({ name: "register" }), compact),
	);
	return card.root;
}

function forgotUsername(serverUrl: string): void {
	const email = textField({
		label: t("email"),
		name: "email",
		type: "email",
		autocomplete: "email",
		inputMode: "email",
	});

	confirmDialog({
		title: t("forgotUsername"),
		text: t("forgotUsernameText"),
		confirm: t("sendUsernames"),
		icon: "user",
		extra: email.root,
		canConfirm: () => {
			const valid = Validate.email(email.value().trim());
			email.setError(valid ? null : describeError(new AccountError(ErrorCode.INVALID_EMAIL)));
			return valid;
		},
		onConfirm: async () => {
			try {
				await remindUsername(serverUrl, email.value());
			} catch (caught) {
				throw new Error(describeError(caught));
			}
			toast(t("usernamesSent"));
		},
	});
}

export function registerView(context: Context): HTMLElement {
	const compact = context.compact;
	const terms = checkbox({
		label: withNodes(t("acceptTerms"), {
			terms: legalLink(context, "TermsOfService", t("termsLink")),
			privacy: legalLink(context, "PrivacyPolicy", t("privacyLink")),
		}),
		name: "terms",
	});
	const vaults = context.platform.vaults;
	let applyMode = (): void => undefined;
	// The terms cover the official servers. Whoever runs another server sets their own, and a local vault has none.
	const server = serverPicker(
		context.settings.server,
		compact,
		(selected) => {
			terms.root.hidden = !servers.some((official) => official.url === selected);
			applyMode();
		},
		vaults !== null,
	);
	const local = () => vaults !== null && server.value() === LOCAL_SERVER;
	const name = vaults ? vaultNameField(vaults, compact) : null;
	const warning = vaults ? vaultWarning(compact, vaults.needsStorage === true) : null;
	const place = vaults?.needsStorage ? storageChoice(compact, () => name?.value() ?? "") : null;
	const username = textField({
		compact,
		hintOnFocus: true,
		label: t("username"),
		name: "username",
		hint: t("usernameHint"),
		autocomplete: "username",
		maxLength: 30,
	});
	const email = textField({
		compact,
		hintOnFocus: true,
		label: t("email"),
		name: "email",
		type: "email",
		hint: t("emailHint"),
		autocomplete: "email",
		inputMode: "email",
	});
	const meter = strengthMeter({ hints: true });
	const password = passwordField({
		compact,
		hintOnFocus: true,
		label: t("masterPassword"),
		name: "password",
		hint: t("masterPasswordHint"),
		autocomplete: "new-password",
		onInput: meter.update,
	});
	const confirm = passwordField({
		compact,
		label: t("confirmMasterPassword"),
		name: "confirm",
		autocomplete: "new-password",
	});
	const error = formError();
	const submit = button({
		label: t("createAccount"),
		type: "submit",
		full: true,
		size: compact ? "md" : "lg",
	});

	const validate = (): boolean => {
		const account: [boolean, () => void][] = local()
			? [[validVaultName(vaultName(name!.value())), () => name!.setError(t("vaultErrorName"))]]
			: [
					[Validate.masterUsername(username.value().trim()), () => username.setError(t("usernameHint"))],
					[Validate.email(email.value().trim()), () => email.setError(describeError(new AccountError(ErrorCode.INVALID_EMAIL)))],
				];
		const checks: [boolean, () => void][] = [
			...account,
			[strengthOf(password.value()).bits >= minimumMasterPasswordBits, () => password.setError(t("passwordTooWeak"))],
			[password.value() === confirm.value(), () => confirm.setError(t("passwordsDoNotMatch"))],
		];

		for (const field of [username, email, password, confirm, ...(name ? [name] : [])]) field.setError(null);
		const failed = checks.filter(([valid]) => !valid);
		failed.forEach(([, report]) => report());

		if (local() && failed.length === 0 && place && !place.value()) {
			error.show(t("localVaultStorageRequired"));
			return false;
		}

		if (local() && failed.length === 0 && !warning!.confirmed()) {
			error.show(t("localVaultUnderstandRequired"));
			return false;
		}

		if (!terms.root.hidden && !terms.input.checked) {
			error.show(t("termsRequired"));
			return false;
		}

		return failed.length === 0 && server.validate();
	};

	const form = h(
		"form",
		{
			class: compact ? "space-y-3" : "space-y-4",
			on: {
				submit: async (event) => {
					event.preventDefault();
					error.show(null);
					if (!validate()) return;

					const vault = local();
					setBusy(submit, true, vault ? t("creatingVault") : t("creatingAccount"));
					try {
						await enter(
							context,
							vault
								? place
									? await LocalAccount.createSynced(vaults!, name!.value(), password.value(), place.value()!)
									: await LocalAccount.create(vaults!, name!.value(), password.value())
								: await register(server.value(), username.value(), email.value(), password.value(), {
										pins: context.pins,
										securityKeys: context.platform.securityKeys,
										anchors: context.anchors,
									}),
						);
					} catch (caught) {
						error.show(describeError(caught));
						setBusy(submit, false, vault ? t("createVault") : t("createAccount"));
					}
				},
			},
		},
		server.root,
		username.root,
		email.root,
		name?.root ?? null,
		place?.root ?? null,
		h("div", { class: "space-y-2" }, password.root, meter.root),
		confirm.root,
		terms.root,
		warning?.root ?? null,
		error.root,
		submit,
	);

	const card = layout(
		context,
		{ title: t("createAccountTitle"), subtitle: t("tagline"), version: true },
		form,
		switchLink(t("haveAccount"), t("signIn"), () => context.show({ name: "sign-in" }), compact),
	);

	applyMode = () => {
		const vault = local();
		// A field that is hidden must not ask to be filled in, or the form would never send.
		for (const field of [username, email]) field.root.hidden = field.input.disabled = vault;
		if (name) name.root.hidden = name.input.disabled = !vault;
		if (warning) warning.root.hidden = !vault;
		if (place) place.root.hidden = !vault;
		error.show(null);
		card.title(vault ? t("createVaultTitle") : t("createAccountTitle"));
		if (submit.getAttribute("aria-busy") !== "true") setBusy(submit, false, vault ? t("createVault") : t("createAccount"));
	};
	applyMode();

	return card.root;
}

/**
 * Shown when the server session expired while the vault stayed unlocked on this device, and the account asks for a
 * second factor to start a new one. Only the second factor is needed, not the master password again.
 */
export function renewView(context: Context, challenge: SignInChallenge): HTMLElement {
	const signOut = () => {
		context.setAccount(null);
		context.show({ name: "sign-in" });
	};
	const step = secondFactorStep(context, challenge, signOut, () => context.unlocked("password"));

	return layout(
		context,
		{
			title: t("twoFactorTitle"),
			subtitle: t("sessionExpired"),
		},
		step,
	).root;
}

export function lockedView(context: Context): HTMLElement {
	const compact = context.compact;
	const account = context.account!;
	const password = passwordField({
		compact,
		label: t("masterPassword"),
		name: "password",
		autocomplete: "current-password",
	});
	const error = formError();
	const submit = button({
		label: t("unlock"),
		type: "submit",
		full: true,
		size: compact ? "md" : "lg",
		icon: "lock-open",
	});
	const biometrics = context.platform.biometrics;
	const fingerprint = biometrics
		? fingerprintPrompt({
				biometrics,
				purpose: "unlock",
				compact,
				accept: (keys) => account.unlockWith(keys),
				onAccepted: () => context.unlocked("fingerprint"),
			})
		: null;

	const form = h(
		"form",
		{
			class: compact ? "space-y-3" : "space-y-4",
			on: {
				submit: async (event) => {
					event.preventDefault();
					error.show(null);
					fingerprint?.stop();
					setBusy(submit, true, t("unlocking"));

					try {
						if (await account.unlock(password.value())) return context.unlocked("password");
						error.show(t("wrongPassword"));
						password.input.select();
					} catch (caught) {
						error.show(describeError(caught));
					}
					setBusy(submit, false, t("unlock"));
				},
			},
		},
		h("input", {
			type: "text",
			name: "username",
			value: account.username,
			autocomplete: "username",
			hidden: true,
			readOnly: true,
		}),
		fingerprint?.root ?? null,
		password.root,
		error.root,
		submit,
		button({
			label: t("signOut"),
			variant: "ghost",
			full: true,
			onClick: () => {
				fingerprint?.stop();
				context.setAccount(null);
				context.show({ name: "sign-in" });
			},
		}),
	);

	queueMicrotask(() => password.input.focus());

	return layout(
		context,
		{
			title: t("lockedTitle"),
			subtitle: account.local
				? t("lockedSubtitleLocal", { name: account.username })
				: t("lockedSubtitle", { username: account.username, server: accountPlace(account) }),
		},
		form,
	).root;
}
