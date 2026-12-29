import { emptyEntry, validateEntry } from "@rabbit-company/passky-api";

import { accountOf, LOGIN_EMAIL_MAX, loginEmail, withLoginAccount } from "../../core/login-email.ts";
import { recordError } from "../../core/error-log.ts";
import { generateForLimit } from "../../core/generator.ts";
import type { CreateLoginChannel, CreateLoginRequest } from "../../extension/create-login.ts";
import { button, setBusy } from "../components/button.ts";
import { errorLogLogo } from "../components/error-log.ts";
import { formError, passwordField, textField } from "../components/fields.ts";
import { generatorControls } from "../components/generator-controls.ts";
import { strengthMeter } from "../components/visuals.ts";
import type { Context } from "../context.ts";
import { h, replace } from "../dom.ts";
import { describeError, t } from "../i18n.ts";
import { siteCard } from "./passkey-approval.ts";

const USERNAME_MAX = 100;
const PASSWORD_MAX = 100;

function createForm(context: Context, request: CreateLoginRequest, channel: CreateLoginChannel, body: HTMLElement): HTMLElement {
	const account = context.account!;
	const maxLength = Math.min(PASSWORD_MAX, request.maxLength);
	const meter = strengthMeter();
	const given = accountOf(request.username, request.email);
	// Without item types the server keeps one name, which then can be either.
	const both = account.capabilities.itemTypes;
	const shows = (field: "username" | "email") => both && (request.asks.length === 0 || request.asks.includes(field) || given[field] !== "");
	const username = textField({
		label: t("username"),
		name: "entry-username",
		value: both ? given.username : request.username || request.email,
		autocomplete: "off",
		required: !shows("email"),
		showOptional: false,
		maxLength: USERNAME_MAX,
	});
	const email = textField({
		label: t("email"),
		name: "entry-email",
		value: given.email,
		autocomplete: "off",
		inputMode: "email",
		required: !shows("username"),
		showOptional: false,
		maxLength: LOGIN_EMAIL_MAX,
	});
	const password = passwordField({ label: t("password"), name: "entry-password", autocomplete: "new-password", maxLength, onInput: meter.update });
	const error = formError();
	const save = button({ label: t("saveAndFill"), type: "submit", full: true });

	// The choices here are for what this website accepts, so they do not become the usual generator settings.
	const options = { ...context.settings.generator, length: Math.min(context.settings.generator.length, maxLength) };
	const tooLong = h("p", { class: "text-xs text-gray-500 dark:text-gray-400", hidden: true }, t("passphraseTooLong", { max: maxLength }));
	const generate = (next = options) => {
		const generated = generateForLimit(next, maxLength);
		password.input.value = generated.value;
		password.reveal(true);
		meter.update(generated.value, generated.strength);
		tooLong.hidden = !generated.passwordInstead;
	};
	const controls = generatorControls(options, generate, maxLength);
	generate();

	const finish = async (name: string, address: string, value: string) => {
		if ((await channel.fill(name, address, value)) === "filled") return channel.close();
		replace(
			body,
			h("h1", { class: "text-lg font-bold tracking-tight" }, t("createLoginSaved")),
			h("p", { class: "text-sm text-gray-600 dark:text-gray-300" }, t("createLoginNotFilled")),
			button({ label: t("copyPassword"), icon: "clipboard-document", full: true, onClick: () => void context.copySecret(value, t("password")) }),
			button({ label: t("done"), variant: "secondary", full: true, onClick: () => channel.close() }),
		);
	};

	return h(
		"form",
		{
			class: "space-y-5",
			on: {
				submit: async (event) => {
					event.preventDefault();
					error.show(null);
					const login = withLoginAccount("", { username: username.value().trim(), email: shows("email") ? email.value() : "" });
					const entry = emptyEntry({ website: request.website, ...login, password: password.value() });
					if (!entry.username) return error.show(t("loginNeedsAccount"));
					const invalid = validateEntry(entry);
					if (invalid !== null) return error.show(describeError({ code: invalid }));

					setBusy(save, true, t("saving"));
					try {
						await account.add(entry);
					} catch (caught) {
						error.show(describeError(caught));
						return setBusy(save, false, t("saveAndFill"));
					}
					try {
						const saved = account.entries
							.filter((item) => item.kind === "login" && item.website === entry.website && item.username === entry.username && item.password === entry.password)
							.map((item) => item.id);
						if (saved.length > 0) await channel.saved(Math.max(...saved));
						await context.platform.session?.save(account.snapshot(), Date.now() + context.settings.autoLockMinutes * 60_000);
					} catch (caught) {
						recordError(caught, { where: "Remembering a created login" });
					}
					await finish(entry.username, loginEmail(entry), entry.password);
				},
			},
		},
		h(
			"div",
			{ class: "space-y-1" },
			h("h1", { class: "text-lg font-bold tracking-tight" }, t("createLoginTitle")),
			h("p", { class: "text-sm text-gray-600 dark:text-gray-300" }, t("createLoginText")),
		),
		siteCard(request.website, request.host),
		shows("username") || !both ? username.root : null,
		shows("email") ? email.root : null,
		h("div", { class: "space-y-3" }, password.root, meter.root, tooLong, controls.root),
		error.root,
		h("div", { class: "space-y-2" }, save, button({ label: t("cancel"), variant: "secondary", full: true, onClick: () => channel.close() })),
	);
}

/** The window that saves a new login first and then fills the sign-up form. The app may ask for the view again, which must keep what was typed. */
export function createLoginView(channel: CreateLoginChannel): (context: Context) => HTMLElement {
	let shown: { root: HTMLElement; account: Context["account"] } | null = null;

	return (context) => {
		if (shown && shown.account === context.account) {
			const focused = shown.root.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
			if (focused) queueMicrotask(() => focused.focus());
			return shown.root;
		}

		const body = h("div", { class: "space-y-4" });
		const root = h(
			"main",
			{ class: "flex min-h-full flex-col bg-white px-6 py-5 dark:bg-gray-950" },
			h(
				"header",
				{ class: "flex items-center gap-2" },
				errorLogLogo(context, "size-5"),
				h("span", { class: "text-sm font-semibold text-gray-700 dark:text-gray-300" }, t("appName")),
			),
			h("div", { class: "flex flex-1 items-center py-6" }, h("div", { class: "mx-auto w-full max-w-sm" }, body)),
		);
		shown = { root, account: context.account };
		void channel
			.load()
			.catch(() => null)
			.then((request) => {
				if (!request) return replace(body, h("p", { class: "text-sm text-gray-600 dark:text-gray-300" }, t("passkeyGone")));
				replace(body, createForm(context, request, channel, body));
				body.querySelector<HTMLElement>(request.username || request.email ? "[type=submit]" : "[name=entry-username], [name=entry-email]")?.focus();
			});
		return root;
	};
}
