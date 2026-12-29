import { emptyEntry, validateEntry, type StoredEntry } from "@rabbit-company/passky-api";

import type { Account } from "../../core/account.ts";
import { recordError } from "../../core/error-log.ts";
import { accountNamesOf, accountOf, withLoginAccount } from "../../core/login-email.ts";
import { matchesPage, readPage } from "../../core/site-match.ts";
import { button, setBusy } from "../components/button.ts";
import { errorLogLogo } from "../components/error-log.ts";
import type { Context } from "../context.ts";
import { h, replace } from "../dom.ts";
import { describeError, t } from "../i18n.ts";
import { siteCard } from "./passkey-approval.ts";

/** A login the system offers to keep in Passky, after someone signed in or made an account. */
export interface SavePasswordRequest {
	domain: string;
	username: string;
	password: string;
}

export interface SavePasswordChannel {
	request: SavePasswordRequest;
	/** Runs after the login is in the vault, so the platform can keep its own copy of the vault current. */
	saved?(account: Account): Promise<void>;
	/** The login is in Passky, or already was. */
	done(): void;
	cancel(): void;
}

export type SaveChoice = { kind: "saved" } | { kind: "update"; entry: StoredEntry } | { kind: "new" };

/** What Passky should offer for the login: nothing when it has it already, to update a login with an old password, or to save a new one. */
export function saveChoice(entries: readonly StoredEntry[], request: SavePasswordRequest): SaveChoice {
	const page = readPage(`https://${request.domain}/`);
	const name = request.username.trim().toLowerCase();
	const same = entries.filter(
		(entry) =>
			entry.kind === "login" && page !== null && matchesPage(entry.website, page) && accountNamesOf(entry).some((known) => known.trim().toLowerCase() === name),
	);
	if (same.some((entry) => entry.password === request.password)) return { kind: "saved" };
	return same[0] ? { kind: "update", entry: same[0] } : { kind: "new" };
}

const finished = new WeakSet<SavePasswordChannel>();

export function savePasswordView(context: Context, channel: SavePasswordChannel): HTMLElement {
	const account = context.account!;
	const { request } = channel;
	const choice = saveChoice(account.entries, request);
	const body = h("div", { class: "space-y-4" });
	const problem = h("p", { class: "text-sm text-red-600 dark:text-red-400", attrs: { role: "alert" } });
	problem.hidden = true;

	const finish = async () => {
		// The app may draw the view again, and the system takes one answer.
		if (finished.has(channel)) return;
		finished.add(channel);
		await channel.saved?.(account).catch((caught: unknown) => recordError(caught, { where: "Keeping the vault after saving a login" }));
		channel.done();
	};

	if (choice.kind === "saved") queueMicrotask(() => void finish());

	const label = choice.kind === "update" ? t("savePasswordUpdate") : t("savePasswordSave");
	const save = button({
		label,
		icon: "key",
		full: true,
		onClick: async () => {
			problem.hidden = true;
			const entry =
				choice.kind === "update"
					? { ...choice.entry, password: request.password }
					: emptyEntry({ website: request.domain, ...withLoginAccount("", accountOf(request.username)), password: request.password });
			const invalid = validateEntry(entry);
			if (invalid !== null) {
				problem.textContent = describeError({ code: invalid });
				problem.hidden = false;
				return;
			}

			setBusy(save, true, t("saving"));
			try {
				if (choice.kind === "update") await account.update(choice.entry.id, entry);
				else await account.add(entry);
			} catch (caught) {
				recordError(caught, { where: "Saving a login from AutoFill" });
				problem.textContent = describeError(caught);
				problem.hidden = false;
				return setBusy(save, false, label);
			}
			await finish();
		},
	});

	if (choice.kind !== "saved")
		replace(
			body,
			h("h1", { class: "text-lg font-bold tracking-tight" }, t(choice.kind === "update" ? "updatePasswordTitle" : "savePasswordTitle")),
			h(
				"p",
				{ class: "text-sm text-gray-600 dark:text-gray-300" },
				t(choice.kind === "update" ? "updatePasswordText" : "savePasswordText", { site: request.domain, user: request.username }),
			),
			siteCard(request.domain, request.username),
			problem,
			h("div", { class: "space-y-2" }, save, button({ label: t("notNow"), variant: "secondary", full: true, onClick: () => channel.cancel() })),
		);

	return h(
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
}
