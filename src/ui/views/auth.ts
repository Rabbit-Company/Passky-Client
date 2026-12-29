import { ErrorCode, Validate } from "@rabbit-company/passky-api";

import { AccountError, type Account, type SignInChallenge } from "../../core/account.ts";
import { register, remindUsername, signIn } from "../../core/connect.ts";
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

const servers = [
	{ label: "serverEurope", url: "https://eu.passky.org" },
	{ label: "serverAmerica", url: "https://us.passky.org" },
] as const;

const minimumMasterPasswordBits = 75;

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
): { root: HTMLElement; subtitle(text: string): void } {
	const { compact } = context;
	const { title, subtitle } = options;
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
				h(
					"header",
					{ class: "mb-4 flex items-center gap-3" },
					logo(context, "size-8"),
					h("div", { class: "min-w-0" }, h("h1", { class: "text-base font-bold tracking-tight" }, title), caption),
				),
				...content,
			),
			version,
		);
		return { root, subtitle: (text) => void (caption.textContent = text) };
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
			h("div", { class: "mb-6 text-center" }, logo(context, "mx-auto size-12"), h("h1", { class: "mt-3 text-2xl font-bold tracking-tight" }, title), caption),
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

	return { root, subtitle: (text) => void (caption.textContent = text) };
}

function unencrypted(address: string): boolean {
	const url = Validate.serverUrl(address.trim());
	return url !== null && url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

function serverPicker(current: string, compact = false, onChange?: (selected: string) => void): { root: HTMLElement; value(): string; validate(): boolean } {
	const known = servers.find((server) => server.url === current);
	let selected: string = known ? known.url : "custom";
	const custom = textField({
		label: t("serverAddress"),
		name: "server",
		type: "url",
		value: known ? "" : current,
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
				class: "flex gap-1 rounded-lg bg-gray-100 p-1 dark:bg-white/5",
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
	const server = serverPicker(context.settings.server, compact);
	const username = textField({
		compact,
		label: t("username"),
		name: "username",
		value: context.settings.username,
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
		password.root,
		h("div", { class: "flex justify-end" }, forgot),
		error.root,
		submit,
	);

	queueMicrotask(() => (context.settings.username ? password.input : username.input).focus());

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
	// The terms cover the official servers. Whoever runs another server sets their own.
	const server = serverPicker(context.settings.server, compact, (selected) => {
		terms.root.hidden = !servers.some((official) => official.url === selected);
	});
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
		const checks: [boolean, () => void][] = [
			[Validate.masterUsername(username.value().trim()), () => username.setError(t("usernameHint"))],
			[Validate.email(email.value().trim()), () => email.setError(describeError(new AccountError(ErrorCode.INVALID_EMAIL)))],
			[strengthOf(password.value()).bits >= minimumMasterPasswordBits, () => password.setError(t("passwordTooWeak"))],
			[password.value() === confirm.value(), () => confirm.setError(t("passwordsDoNotMatch"))],
		];

		for (const field of [username, email, password, confirm]) field.setError(null);
		const failed = checks.filter(([valid]) => !valid);
		failed.forEach(([, report]) => report());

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

					setBusy(submit, true, t("creatingAccount"));
					try {
						await enter(
							context,
							await register(server.value(), username.value(), email.value(), password.value(), {
								pins: context.pins,
								securityKeys: context.platform.securityKeys,
								anchors: context.anchors,
							}),
						);
					} catch (caught) {
						error.show(describeError(caught));
						setBusy(submit, false, t("createAccount"));
					}
				},
			},
		},
		server.root,
		username.root,
		email.root,
		h("div", { class: "space-y-2" }, password.root, meter.root),
		confirm.root,
		terms.root,
		error.root,
		submit,
	);

	return layout(
		context,
		{ title: t("createAccountTitle"), subtitle: t("tagline"), version: true },
		form,
		switchLink(t("haveAccount"), t("signIn"), () => context.show({ name: "sign-in" }), compact),
	).root;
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
			subtitle: t("lockedSubtitle", {
				username: account.username,
				server: new URL(account.server).host,
			}),
		},
		form,
	).root;
}
