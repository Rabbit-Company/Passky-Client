import { emptyEntry, knownEntryKind, validateEntry, type Entry, type StoredEntry } from "@rabbit-company/passky-api";

import type { Account, VaultProblem } from "../../core/account.ts";
import { generatedStrength, generateSecret } from "../../core/generator.ts";
import { filterEntries, olderThan, passwordHealth, type HealthCheck, searchEntries, type VaultFilter } from "../../core/search.ts";
import { breachCheckOn, breachScanRunning, scanBreaches, watchBreaches } from "../breaches.ts";
import { imageFrom, readQrImage } from "../../core/qr-image.ts";
import { otpCode, otpSuggestion, parseOtp } from "../../core/totp.ts";
import { websiteUrl } from "../../core/website.ts";
import { loginApps, withLoginApps } from "../../core/login-apps.ts";
import { accountOf, LOGIN_EMAIL_MAX, loginAccount, withLoginAccount } from "../../core/login-email.ts";
import { entryTitle, LOGIN_NAME_MAX, loginName, withLoginName } from "../../core/login-name.ts";
import { passkeyLinks } from "../../core/login-passkeys.ts";
import { daysLeft, deletedAt, passwordHistory, removedForGoodAt } from "../../core/item-history.ts";
import { keepPasskey } from "../../core/passkey-signals.ts";
import { readPasskey } from "../../core/passkey.ts";
import { backLayer } from "../back.ts";
import { button, setBusy } from "../components/button.ts";
import { confirmDialog, openDialog } from "../components/dialog.ts";
import { formError, generateButton, inputClass, passwordField, selectField, textField, toggle } from "../components/fields.ts";
import { scrollRow } from "../components/scroll-row.ts";
import { metaLine } from "../components/meta.ts";
import { readCard } from "../../core/cards.ts";
import { customFields } from "../../core/custom-fields.ts";
import { customFieldsEditor } from "../components/custom-fields.ts";
import { identityAvatar, identityDetail, identityFillBlock, identityLine, editIdentity, unknownAvatar, unknownDetail } from "./identity-item.ts";
import { cardAvatar, cardDetail, cardSummary, editCard, editNote, noteAvatar, noteDetail } from "./note-card.ts";
import { passkeyOffer } from "./passkey-approval.ts";
import { passkeyAvatar, passkeyDetail } from "./passkey-item.ts";
import { toast } from "../components/toast.ts";
import { generatorControls } from "../components/generator-controls.ts";
import { avatar, strengthMeter } from "../components/visuals.ts";
import type { Context } from "../context.ts";
import { formatDate, formatDateTime } from "../dates.ts";
import { cx, h, replace } from "../dom.ts";
import { describeError, passwordCount, t } from "../i18n.ts";
import { icon } from "../icons.ts";
import { syncNote } from "../components/sync-note.ts";
import { cardFillBlock, currentPage, fillButton, suggestionBlock, suggestions, type CurrentPage } from "./autofill.ts";
import { editKeyItem, keyAvatar, keyDetail, keyLabel, sshPublicKeyFillBlock } from "./key-item.ts";
import { shareEntry } from "./share-item.ts";
import { openMenu, type MenuItem } from "../components/menu.ts";
import { readKeyData, type KeyKind } from "../../core/items.ts";
import { isSsoEntry, ssoProvider } from "../../core/sso.ts";
import { editSso, ssoDetail } from "./sso-item.ts";

type FormField = "name" | "website" | "username" | "email" | "password" | "message" | "folder" | "otp";

const entryType = "application/x-passky-entry";

const entryErrors: Record<number, FormField> = {
	1003: "website",
	1004: "username",
	1005: "password",
	1006: "message",
	1012: "folder",
	1013: "otp",
	1015: "name",
	300: "website",
	301: "username",
	302: "password",
	303: "message",
	304: "folder",
	306: "otp",
};

export function vaultView(context: Context): HTMLElement {
	const account = context.account!;
	let query = "";
	let filter: VaultFilter = { kind: "all" };
	let selectedId: number | null = null;
	let current: CurrentPage | null = null;

	const search = h("input", {
		type: "search",
		placeholder: t("search"),
		class: cx(inputClass, "pl-10"),
		attrs: {
			"aria-label": t("search"),
			autocomplete: "off",
			spellcheck: "false",
			enterkeyhint: "search",
		},
		on: {
			input: () => {
				query = search.value;
				renderList();
			},
			keydown: (event) => {
				if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
					event.preventDefault();
					step(event.key === "ArrowDown" ? 1 : -1);
				}
				if (event.key === "Enter") {
					const first = visible()[0];
					if (first) select(first.id);
				}
				if (event.key === "Escape") {
					search.value = "";
					query = "";
					renderList();
				}
			},
		},
	});

	const list = h("ul", {
		class: "divide-y divide-gray-200 dark:divide-white/5",
		attrs: { role: "list" },
	});
	const suggested = h("div");
	const offer = h("div");
	const cardOffer = h("div");
	const identityOffer = h("div");
	const sshOffer = h("div");
	const banner = h("div");
	const filters = h("div", {
		class: "-mx-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
		attrs: { role: "tablist", "aria-label": t("folder") },
	});
	const updateFilterFade = scrollRow(filters);
	const folderActions = h("div", {
		class: "flex items-center justify-between gap-2",
	});
	const count = h("p", {
		class: "text-xs font-medium text-gray-500 dark:text-gray-400",
	});
	const folderForNew = () => (filter.kind === "folder" ? filter.name : "");
	const addButton = button({
		label: t("addPassword"),
		icon: "plus",
		iconOnly: true,
		size: "lg",
		variant: "soft",
		onClick: () => {
			if (!account.capabilities.itemTypes) return editEntry(context, null, refresh, undefined, folderForNew());
			openMenu(addButton, t("newItem"), newItemChoices(context, refresh, folderForNew()));
		},
	});
	if (account.capabilities.itemTypes) addButton.setAttribute("aria-haspopup", "menu");
	addButton.dataset.addItem = "";
	const listPane = h(
		"div",
		{
			class: "flex min-h-0 w-full flex-col border-gray-200 bg-white lg:w-[26rem] lg:border-r dark:border-white/10 dark:bg-transparent",
		},
		h(
			"div",
			{ class: "space-y-3 border-b border-gray-200 p-4 dark:border-white/10" },
			h(
				"div",
				{ class: "flex items-center gap-2" },
				h(
					"div",
					{ class: "relative flex-1" },
					h(
						"div",
						{
							class: "pointer-events-none absolute inset-y-0 left-3 flex items-center text-gray-400",
						},
						icon("magnifying-glass"),
					),
					search,
				),
				addButton,
			),
			filters,
			folderActions,
		),
		banner,
		h(
			"div",
			{ class: "relative min-h-0 flex-1 overflow-y-auto" },
			offer,
			cardOffer,
			identityOffer,
			sshOffer,
			suggested,
			list,
			syncNote(
				() => context.account?.syncedAt ?? null,
				"px-4 py-3",
				() => context.account?.local ?? false,
			),
		),
	);
	const detailPane = h("div", {
		class: "relative min-h-0 flex-1 overflow-y-auto",
	});
	const root = h("div", { class: "flex h-full" }, listPane, detailPane);

	const wide = window.matchMedia("(min-width: 960px)");
	let mounted = false;

	/** The items the current filter picks from: the ones in Recently deleted, or the ones in use. */
	const pool = () => (filter.kind === "deleted" ? account.deletedEntries : account.entries);
	const visible = () => searchEntries(filterEntries(pool(), filter, account.breaches), query);

	const layout = () => {
		if (mounted && !root.isConnected) return wide.removeEventListener("change", layout);
		listPane.hidden = !wide.matches && selectedId !== null;
		detailPane.classList.toggle("hidden", !wide.matches && selectedId === null);
	};

	let releaseDetail: (() => void) | null = null;
	const select = (id: number | null) => {
		if (id !== null && releaseDetail === null && !wide.matches) {
			releaseDetail = backLayer(() => {
				releaseDetail = null;
				select(null);
			});
		} else if (id === null && releaseDetail) {
			releaseDetail();
			releaseDetail = null;
		}
		selectedId = id;
		renderList();
		renderDetail();
		layout();
	};
	wide.addEventListener("change", layout);

	const refresh = () => {
		if (filter.kind === "folder" && !account.folders.some((folder) => folder.name === (filter as { name: string }).name)) filter = { kind: "all" };
		if (filter.kind === "favorites" && !account.entries.some((entry) => entry.favorite)) filter = { kind: "all" };
		if (filter.kind === "type" && filterEntries(account.entries, filter).length === 0) filter = { kind: "all" };
		if (filter.kind === "deleted" && account.deletedEntries.length === 0) filter = { kind: "all" };
		// A restored item stays open, now among the items in use.
		const gone = selectedId !== null && !pool().some((entry) => entry.id === selectedId);
		// An item that is gone, such as one just deleted, closes its detail like the back button, so a narrow window
		// shows the list again instead of the empty detail pane.
		if (gone) return select(null);
		renderList();
		renderDetail();
		scanBreaches(context);
	};

	const setFilter = (next: VaultFilter) => {
		filter = next;
		const label = filter.kind === "folder" ? t("addToFolder", { folder: filter.name }) : t("addPassword");
		addButton.title = label;
		addButton.setAttribute("aria-label", label);
		renderList();
	};

	const dropEntry = async (id: number, target: VaultFilter) => {
		try {
			if (target.kind === "favorites") await account.setFavorite(id, true);
			else await account.moveToFolder(id, target.kind === "folder" ? target.name : "");
			toast(target.kind === "folder" ? t("moved", { folder: target.name }) : target.kind === "favorites" ? t("addFavorite") : t("movedOut"));
			refresh();
		} catch (caught) {
			toast(describeError(caught), "error");
		}
	};

	function renderFilters(): void {
		const chip = (
			label: string,
			amount: number,
			active: boolean,
			next: VaultFilter,
			iconName?:
				| "star"
				| "folder"
				| "command-line"
				| "envelope"
				| "exclamation-triangle"
				| "finger-print"
				| "document-text"
				| "credit-card"
				| "identification"
				| "trash",
		) =>
			h(
				"button",
				{
					type: "button",
					class: cx(
						"inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-sm font-medium transition-colors",
						active
							? "bg-indigo-600 text-white dark:bg-indigo-500"
							: "bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-white/5 dark:text-gray-300 dark:hover:bg-white/10",
					),
					attrs: { role: "tab", "aria-selected": String(active) },
					on: {
						click: () => setFilter(next),
						dragover: (event) => {
							if (next.kind === "type" || next.kind === "deleted" || !event.dataTransfer?.types.includes(entryType)) return;
							event.preventDefault();
							event.dataTransfer.dropEffect = "move";
							(event.currentTarget as HTMLElement).classList.add("ring-2", "ring-indigo-500");
						},
						dragleave: (event) => (event.currentTarget as HTMLElement).classList.remove("ring-2", "ring-indigo-500"),
						drop: (event) => {
							(event.currentTarget as HTMLElement).classList.remove("ring-2", "ring-indigo-500");
							const id = Number(event.dataTransfer?.getData(entryType));
							if (next.kind === "type" || next.kind === "deleted" || !Number.isSafeInteger(id) || id < 1) return;
							event.preventDefault();
							void dropEntry(id, next);
						},
					},
				},
				iconName ? icon(iconName, "size-4") : null,
				label,
				h(
					"span",
					{
						class: active ? "text-indigo-100" : "text-gray-400 dark:text-gray-500",
					},
					String(amount),
				),
			);

		const folders = account.folders;
		const favorites = account.entries.filter((entry) => entry.favorite).length;
		const unfiled = account.entries.filter((entry) => !entry.folder).length;
		const sshKeys = account.entries.filter((entry) => entry.kind === "ssh-key").length;
		const pgpKeys = account.entries.filter((entry) => entry.kind === "pgp-key").length;
		const passkeys = account.entries.filter((entry) => entry.kind === "passkey").length;
		const notes = account.entries.filter((entry) => entry.kind === "note" && !isSsoEntry(entry)).length;
		const cards = account.entries.filter((entry) => entry.kind === "card").length;
		const identities = account.entries.filter((entry) => entry.kind === "identity").length;
		const deleted = account.deletedEntries.length;
		const show = account.supportsEntryFields && (account.entries.length > 0 || deleted > 0);

		filters.hidden = !show;
		if (!show) return replace(filters);

		const newFolder = h(
			"button",
			{
				type: "button",
				class:
					"inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-sm font-medium text-indigo-600 ring-1 ring-indigo-200 ring-inset hover:bg-indigo-50 dark:text-indigo-400 dark:ring-indigo-500/30 dark:hover:bg-indigo-500/10",
				on: {
					click: () => createFolder(context, (name) => setFilter({ kind: "folder", name })),
				},
			},
			icon("plus", "size-4"),
			t("newFolder"),
		);

		replace(
			filters,
			chip(t("allPasswords"), account.entries.length, filter.kind === "all", {
				kind: "all",
			}),
			favorites > 0 ? chip(t("favorites"), favorites, filter.kind === "favorites", { kind: "favorites" }, "star") : null,
			sshKeys > 0 ? chip(t("sshKeys"), sshKeys, filter.kind === "type" && filter.type === "ssh-key", { kind: "type", type: "ssh-key" }, "command-line") : null,
			pgpKeys > 0 ? chip(t("pgpKeys"), pgpKeys, filter.kind === "type" && filter.type === "pgp-key", { kind: "type", type: "pgp-key" }, "envelope") : null,
			passkeys > 0
				? chip(t("passkeys"), passkeys, filter.kind === "type" && filter.type === "passkey", { kind: "type", type: "passkey" }, "finger-print")
				: null,
			notes > 0 ? chip(t("secureNotes"), notes, filter.kind === "type" && filter.type === "note", { kind: "type", type: "note" }, "document-text") : null,
			cards > 0 ? chip(t("paymentCards"), cards, filter.kind === "type" && filter.type === "card", { kind: "type", type: "card" }, "credit-card") : null,
			identities > 0
				? chip(t("identities"), identities, filter.kind === "type" && filter.type === "identity", { kind: "type", type: "identity" }, "identification")
				: null,
			filter.kind === "check"
				? chip(t(healthLabels[filter.check]), filterEntries(account.entries, filter, account.breaches).length, true, filter, "exclamation-triangle")
				: null,
			folders.map((folder) =>
				chip(folder.name, folder.count, filter.kind === "folder" && filter.name === folder.name, { kind: "folder", name: folder.name }, "folder"),
			),
			folders.length > 0 && unfiled > 0
				? chip(t("unfiled"), unfiled, filter.kind === "unfiled", {
						kind: "unfiled",
					})
				: null,
			deleted > 0 ? chip(t("recentlyDeleted"), deleted, filter.kind === "deleted", { kind: "deleted" }, "trash") : null,
			newFolder,
		);
		filters.querySelector("[aria-selected=true]")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
		requestAnimationFrame(updateFilterFade);
	}

	function renderFolderActions(): void {
		const current = filter;
		const shown = visible().length;

		replace(
			folderActions,
			count,
			current.kind === "folder"
				? h(
						"div",
						{ class: "flex gap-1" },
						button({
							label: t("renameFolder"),
							icon: "pencil-square",
							variant: "ghost",
							size: "sm",
							iconOnly: true,
							onClick: () => renameFolder(context, current.name, (name) => (setFilter({ kind: "folder", name }), refresh())),
						}),
						button({
							label: t("removeFolder"),
							icon: "trash",
							variant: "ghost",
							size: "sm",
							iconOnly: true,
							onClick: () => removeFolder(context, current.name, refresh),
						}),
					)
				: current.kind === "deleted"
					? button({
							label: t("emptyDeleted"),
							icon: "trash",
							variant: "danger-ghost",
							size: "sm",
							onClick: () => emptyDeleted(context, refresh),
						})
					: null,
		);
		count.textContent = passwordCount(filter.kind === "all" && !query ? account.entries.length : shown);
	}

	function renderList(): void {
		const results = visible();
		renderFilters();
		renderFolderActions();

		const matches = filter.kind === "all" && !query ? suggestions(account.entries, current) : [];
		replace(suggested, current && matches.length > 0 ? suggestionBlock(context, current, matches, select) : null);

		replace(
			banner,
			vaultProblemNotice(account, refresh),
			fullWithDeleted(context, refresh),
			account.damaged.length > 0
				? h(
						"div",
						{
							class: "m-4 flex gap-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300",
						},
						icon("exclamation-triangle", "size-5 shrink-0"),
						t("damagedEntries", { count: account.damaged.length }),
					)
				: null,
		);

		if (filter.kind !== "deleted" && account.entries.length === 0) return replace(list, emptyState(context, refresh));
		if (results.length === 0) {
			const clear = () => {
				search.value = "";
				query = "";
				setFilter({ kind: "all" });
				search.focus();
			};
			return replace(
				list,
				query
					? noResults(t("noResultsTitle", { query: query.trim() }), t("noResultsText"), "magnifying-glass", t("clearSearch"), clear)
					: noResults(t("emptyFilterTitle"), t("emptyFilterText"), "folder", t("showAll"), clear),
			);
		}

		const links = passkeyLinks(account.entries);
		replace(
			list,
			results.map((entry) =>
				filter.kind === "deleted"
					? entryRow(context, entry, entry.id === selectedId, () => select(entry.id), false, true)
					: entryRow(context, entry, entry.id === selectedId, () => select(entry.id), links.passkeysOf(entry.id).length > 0),
			),
		);
	}

	function renderDetail(): void {
		const entry = account.entries.find((candidate) => candidate.id === selectedId);
		const deleted = filter.kind === "deleted" ? account.deletedEntries.find((candidate) => candidate.id === selectedId) : undefined;
		if (deleted) {
			return replace(
				detailPane,
				deletedDetail(context, deleted, {
					back: () => select(null),
					restore: () => void restoreEntry(context, deleted, refresh),
					remove: () => removeForGood(context, deleted, refresh),
				}),
			);
		}

		replace(
			detailPane,
			entry
				? entryDetail(context, entry, current, {
						back: () => select(null),
						edit: () => editEntry(context, entry, refresh),
						remove: () => removeEntry(context, entry, refresh),
						favorite: async () => {
							try {
								await account.setFavorite(entry.id, !entry.favorite);
								refresh();
							} catch (caught) {
								toast(describeError(caught), "error");
							}
						},
						forgetApp: async (app) => {
							const value = emptyEntry({
								...entry,
								data: withLoginApps(
									entry.data,
									loginApps(entry.data).filter((known) => known !== app),
								),
							});
							delete (value as Partial<StoredEntry>).id;
							try {
								await account.update(entry.id, value);
								refresh();
							} catch (caught) {
								toast(describeError(caught), "error");
							}
						},
						openFolder: (name) => setFilter({ kind: "folder", name }),
						openEntry: (id) => select(id),
						move: () => chooseFolder(context, entry, refresh),
						clearHistory: () => clearHistory(context, entry, refresh),
						keepPasskey: async () => {
							try {
								await account.update(entry.id, { ...entry, data: keepPasskey(entry.data) });
								refresh();
							} catch (caught) {
								toast(describeError(caught), "error");
							}
						},
						share: account.supportsSharing && entry.kind !== "passkey" ? () => void shareEntry(context, entry) : undefined,
					})
				: securityOverview(context, account.entries, context.settings.passwordAgeMonths, (check) =>
						setFilter({
							kind: "check",
							check,
							months: context.settings.passwordAgeMonths,
						}),
					),
		);
	}

	const step = (direction: 1 | -1) => {
		const entries = visible();
		if (entries.length === 0) return;
		const index = entries.findIndex((entry) => entry.id === selectedId);
		const next = index === -1 ? (direction === 1 ? 0 : entries.length - 1) : Math.min(Math.max(index + direction, 0), entries.length - 1);
		if (next === index) return;
		select(entries[next]!.id);
		list.querySelector("[aria-current=true]")?.scrollIntoView?.({ block: "nearest" });
	};

	const shortcut = (event: KeyboardEvent) => {
		if (!root.isConnected) return document.removeEventListener("keydown", shortcut);
		const typing =
			event.target instanceof HTMLInputElement ||
			event.target instanceof HTMLTextAreaElement ||
			event.target instanceof HTMLSelectElement ||
			(event.target instanceof HTMLElement && event.target.isContentEditable);
		const arrow = event.key === "ArrowDown" || event.key === "ArrowUp";
		if (arrow && !typing && !event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
			if (document.querySelector("dialog[open], [data-menu]")) return;
			event.preventDefault();
			return step(event.key === "ArrowDown" ? 1 : -1);
		}
		if ((event.key === "k" && (event.ctrlKey || event.metaKey)) || (event.key === "/" && !typing)) {
			event.preventDefault();
			search.focus();
			search.select();
		}
	};
	document.addEventListener("keydown", shortcut);

	// Breach results come in one by one, so only the parts that show them are drawn again.
	let shownBreach = -1;
	const selectedBreach = () => {
		const entry = account.entries.find((candidate) => candidate.id === selectedId);
		return entry?.password ? (account.breaches.get(entry.password) ?? 0) : 0;
	};
	const stopWatching = watchBreaches(account, () => {
		if (mounted && !root.isConnected) return stopWatching();
		if (filter.kind === "check" && filter.check === "breached") renderList();
		const seen = selectedBreach();
		if (selectedId === null || seen !== shownBreach) renderDetail();
		shownBreach = seen;
	});
	// The first refresh also starts the check, so the vault listens before it.
	refresh();
	layout();

	void account
		.removeExpired()
		.then((removed) => {
			if (removed > 0 && root.isConnected) refresh();
		})
		.catch(() => undefined);
	void context.platform
		.waitingPasskey?.()
		.then((waiting) => {
			if (waiting && root.isConnected) replace(offer, passkeyOffer(context, waiting));
		})
		.catch(() => undefined);
	void currentPage(context).then((page) => {
		current = page;
		const cards = account.entries.filter((entry) => entry.kind === "card");
		if (page?.tab.hasCardFields && cards.length > 0) {
			void page.tab
				.hasCardFields()
				.then((found) => {
					if (found && root.isConnected) replace(cardOffer, cardFillBlock(context, page, cards, select));
				})
				.catch(() => undefined);
		}
		const identities = account.entries.filter((entry) => entry.kind === "identity");
		if (page?.tab.hasIdentityFields && identities.length > 0) {
			void page.tab
				.hasIdentityFields()
				.then((found) => {
					if (found && root.isConnected) replace(identityOffer, identityFillBlock(page, identities, select));
				})
				.catch(() => undefined);
		}
		const sshKeys = account.entries.filter((entry) => entry.kind === "ssh-key" && readKeyData(entry.data).publicKey.trim());
		if (page?.tab.hasSshPublicKeyField && sshKeys.length > 0) {
			void page.tab
				.hasSshPublicKeyField()
				.then((found) => {
					if (found && root.isConnected) replace(sshOffer, sshPublicKeyFillBlock(page, sshKeys, select));
				})
				.catch(() => undefined);
		}
		if (page && root.isConnected) refresh();
	});
	queueMicrotask(() => {
		mounted = true;
		if (wide.matches) search.focus();
	});

	return root;
}

function noResults(title: string, text: string, iconName: "magnifying-glass" | "folder", action: string, onAction: () => void): HTMLElement {
	return h(
		"li",
		{ class: "flex flex-col items-center px-6 py-14 text-center" },
		h(
			"div",
			{
				class: "flex size-12 items-center justify-center rounded-2xl bg-gray-100 text-gray-500 dark:bg-white/5 dark:text-gray-400",
			},
			icon(iconName, "size-6"),
		),
		h("h2", { class: "mt-4 max-w-full truncate text-sm font-semibold" }, title),
		h("p", { class: "mt-1 max-w-xs text-sm text-gray-500 dark:text-gray-400" }, text),
		h(
			"div",
			{ class: "mt-5" },
			button({
				label: action,
				variant: "secondary",
				size: "sm",
				onClick: onAction,
			}),
		),
	);
}

const healthLabels = {
	weak: "weakPasswords",
	reused: "reusedPasswords",
	old: "oldPasswords",
	breached: "breachedPasswords",
} as const satisfies Record<HealthCheck, string>;

function securityOverview(context: Context, entries: readonly StoredEntry[], ageMonths: number, open: (check: HealthCheck) => void): HTMLElement {
	const account = context.account!;
	const health = passwordHealth(entries, ageMonths, Date.now(), account.breaches);
	const logins = entries.filter((entry) => entry.kind === "login" && entry.password).length;
	const breachCheck = breachCheckOn(context);
	const checking = breachCheck && breachScanRunning(account);
	const healthy = health.weak.size === 0 && health.reused.size === 0 && health.old.size === 0 && health.breached.size === 0;

	const line = (check: HealthCheck, label: string, amount: number) =>
		h(
			"button",
			{
				type: "button",
				disabled: amount === 0,
				class:
					"flex w-full items-center gap-3 px-4 py-3 text-left transition-colors enabled:hover:bg-gray-50 disabled:cursor-default dark:enabled:hover:bg-white/5",
				on: { click: () => open(check) },
			},
			amount === 0 ? icon("check-circle", "size-5 shrink-0 text-emerald-500") : icon("exclamation-triangle", "size-5 shrink-0 text-amber-500"),
			h("span", { class: "flex-1 text-sm font-medium" }, label),
			h(
				"span",
				{
					class: cx("text-sm font-semibold tabular-nums", amount === 0 ? "text-gray-400 dark:text-gray-500" : "text-amber-600 dark:text-amber-400"),
				},
				String(amount),
			),
			amount === 0 ? null : icon("chevron-right", "size-4 text-gray-400"),
		);

	return h(
		"div",
		{ class: "flex h-full flex-col items-center justify-center gap-6 p-8" },
		h(
			"section",
			{
				class: "w-full max-w-sm overflow-hidden rounded-2xl bg-white shadow-xs ring-1 ring-gray-900/10 dark:bg-gray-900 dark:ring-white/10",
				attrs: { "aria-label": t("securityCheck") },
			},
			h(
				"div",
				{
					class: "flex items-center gap-3 border-b border-gray-200 px-4 py-3 dark:border-white/5",
				},
				h(
					"div",
					{
						class: cx(
							"flex size-9 items-center justify-center rounded-lg",
							healthy
								? "bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-400"
								: "bg-amber-50 text-amber-600 dark:bg-amber-500/10 dark:text-amber-400",
						),
					},
					icon("shield-check", "size-5"),
				),
				h(
					"div",
					{ class: "min-w-0" },
					h("h2", { class: "text-sm font-semibold" }, t("securityCheck")),
					h("p", { class: "text-xs text-gray-500 dark:text-gray-400" }, healthy ? t("securityHealthy") : t("securityChecked", { count: logins })),
				),
			),
			h(
				"div",
				{ class: "divide-y divide-gray-200 dark:divide-white/5" },
				line("weak", t("weakPasswords"), health.weak.size),
				line("reused", t("reusedPasswords"), health.reused.size),
				ageMonths > 0 ? line("old", t("oldPasswords"), health.old.size) : null,
				breachCheck ? line("breached", t("breachedPasswords"), health.breached.size) : null,
			),
			checking
				? h(
						"p",
						{ class: "border-t border-gray-200 px-4 py-2 text-xs text-gray-500 dark:border-white/5 dark:text-gray-400", attrs: { role: "status" } },
						t("breachChecking"),
					)
				: null,
		),
		h("p", { class: "text-sm text-gray-400 dark:text-gray-500" }, t("selectEntry")),
	);
}

/** Says that the password of a login was seen in data breaches. */
function breachNotice(context: Context, entry: StoredEntry): HTMLElement | null {
	const seen = breachCheckOn(context) && entry.password ? (context.account?.breaches.get(entry.password) ?? 0) : 0;
	if (seen === 0) return null;
	return h(
		"div",
		{ class: "flex gap-3 rounded-xl bg-red-50 p-3 text-sm text-red-800 dark:bg-red-500/10 dark:text-red-300", attrs: { "data-breached": "" } },
		icon("exclamation-triangle", "size-5 shrink-0"),
		t("passwordBreached", { count: seen.toLocaleString() }),
	);
}

function emptyState(context: Context, refresh: () => void): HTMLElement {
	return h(
		"li",
		{ class: "flex flex-col items-center px-6 py-16 text-center" },
		h(
			"div",
			{
				class: "flex size-14 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-400",
			},
			icon("shield-check", "size-7"),
		),
		h("h2", { class: "mt-4 text-base font-semibold" }, t("emptyVaultTitle")),
		h("p", { class: "mt-1 max-w-xs text-sm text-gray-500 dark:text-gray-400" }, t("emptyVaultText")),
		h(
			"div",
			{ class: "mt-6 flex flex-wrap justify-center gap-3" },
			button({ label: t("addPassword"), icon: "plus", onClick: () => editEntry(context, null, refresh) }),
			button({
				label: t("transfer"),
				icon: "arrow-down-tray",
				variant: "secondary",
				onClick: () => context.show({ name: "main", section: "transfer" }),
			}),
		),
	);
}

const isKeyItem = (kind: string): kind is KeyKind => kind === "ssh-key" || kind === "pgp-key";

export function itemAvatar(context: Context, entry: Entry, size = "size-10"): HTMLElement {
	if (entry.kind === "passkey") return passkeyAvatar(size);
	if (isSsoEntry(entry)) return avatar(entry.website, context.settings.websiteIcons, size);
	if (entry.kind === "note") return noteAvatar(size);
	if (entry.kind === "card") return cardAvatar(size);
	if (entry.kind === "identity") return identityAvatar(size);
	if (!knownEntryKind(entry.kind)) return unknownAvatar(size);
	if (isKeyItem(entry.kind)) return keyAvatar(entry.kind, size);
	return avatar(entry.website, context.settings.websiteIcons, size, loginName(entry));
}

export function itemSubtitle(entry: Entry): string {
	if (entry.kind === "passkey") return `${t("passkey")} ${entry.username}`.trim();
	if (isSsoEntry(entry)) return t("signInWith", { provider: ssoProvider(entry.data) });
	if (entry.kind === "note") return t("secureNote");
	if (entry.kind === "card") return cardSummary(readCard(entry.data));
	if (entry.kind === "identity") return identityLine(entry).join(", ");
	if (!knownEntryKind(entry.kind)) return t("unknownItem");
	if (isKeyItem(entry.kind)) return keyLabel(entry.kind);
	return entry.username;
}

/** The line under an item's title. A named login shows its website there, so the address is never hidden. */
export function itemSubline(entry: Entry, className: string): HTMLElement {
	if (entry.kind === "passkey") return metaLine([t("passkey"), entry.username], cx("flex-nowrap", className));
	if (entry.kind === "identity") return metaLine(identityLine(entry), cx("flex-nowrap", className));
	if (loginName(entry)) return metaLine([entry.website, entry.username], cx("flex-nowrap", className));
	return h("p", { class: cx("truncate", className) }, itemSubtitle(entry));
}

function entryRow(context: Context, entry: StoredEntry, selected: boolean, onSelect: () => void, hasPasskey = false, deleted = false): HTMLElement {
	const passkey = entry.kind === "passkey";
	const keyItem = isKeyItem(entry.kind);
	const title = entryTitle(entry);
	const publicKey = keyItem ? readKeyData(entry.data).publicKey.trim() : "";
	const quick = (label: string, iconName: "user" | "key" | "clipboard-document", value: string, field: string) =>
		h(
			"button",
			{
				type: "button",
				title: label,
				class: "rounded-md p-2 text-gray-500 hover:bg-gray-200 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-white",
				attrs: { "aria-label": `${label} ${title}` },
				on: {
					click: (event) => {
						event.stopPropagation();
						void context.copySecret(value, field);
					},
				},
			},
			icon(iconName, "size-4"),
		);

	return h(
		"li",
		{
			class: cx("group flex items-center gap-1 pr-2", selected ? "bg-indigo-50 dark:bg-indigo-500/10" : "hover:bg-gray-50 dark:hover:bg-white/5"),
			draggable: context.account!.supportsEntryFields && !deleted,
			on: {
				dragstart: (event) => {
					event.dataTransfer?.setData(entryType, String(entry.id));
					if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
				},
			},
		},
		h(
			"button",
			{
				type: "button",
				class: "flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left",
				attrs: { "aria-current": selected ? "true" : undefined },
				on: { click: onSelect },
			},
			itemAvatar(context, entry),
			h(
				"div",
				{ class: "min-w-0" },
				h(
					"p",
					{ class: "flex items-center gap-1.5 text-sm font-semibold" },
					h("span", { class: "truncate" }, title),
					entry.favorite ? icon("star", "size-3.5 shrink-0 fill-amber-400 text-amber-400") : null,
					entry.otp ? icon("clock", "size-3.5 shrink-0 text-gray-400") : null,
					hasPasskey ? icon("finger-print", "size-3.5 shrink-0 text-gray-400") : null,
					passkey && readPasskey(entry.data)?.siteRemovedAt
						? h(
								"span",
								{ title: t("passkeySiteRemovedShort"), attrs: { "aria-label": t("passkeySiteRemovedShort") } },
								icon("exclamation-triangle", "size-3.5 shrink-0 text-amber-500"),
							)
						: null,
				),
				deleted
					? h(
							"p",
							{ class: "truncate text-sm text-gray-500 dark:text-gray-400" },
							t("deletedDaysLeft", { count: daysLeft(deletedAt(entry.data) ?? Date.now()) }),
						)
					: itemSubline(entry, "text-sm text-gray-500 dark:text-gray-400"),
			),
		),
		h(
			"div",
			{
				class: "flex shrink-0 opacity-100 transition-opacity lg:opacity-0 lg:group-focus-within:opacity-100 lg:group-hover:opacity-100",
			},
			deleted || ["note", "card", "identity"].includes(entry.kind) || !knownEntryKind(entry.kind)
				? null
				: passkey
					? entry.username
						? quick(t("copyUsername"), "user", entry.username, t("username"))
						: null
					: keyItem
						? publicKey
							? quick(t("copyPublicKey"), "clipboard-document", publicKey, t("publicKey"))
							: null
						: [quick(t("copyUsername"), "user", entry.username, t("username")), quick(t("copyPassword"), "key", entry.password, t("password"))],
		),
	);
}

export function copyButton(context: Context, label: string, value: () => string): HTMLButtonElement {
	let restore = 0;
	const copy: HTMLButtonElement = h(
		"button",
		{
			type: "button",
			title: t("copy"),
			class: "rounded-md p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-900 dark:hover:bg-white/10 dark:hover:text-white",
			attrs: { "aria-label": `${t("copy")} ${label}` },
			on: {
				click: async () => {
					if (!(await context.copySecret(value(), label))) return;
					clearTimeout(restore);
					replace(copy, icon("check", "size-4 text-emerald-500"));
					restore = window.setTimeout(() => replace(copy, icon("clipboard-document", "size-4")), 1500);
				},
			},
		},
		icon("clipboard-document", "size-4"),
	);
	return copy;
}

/** The fields people added to an item themselves. */
export function customFieldRows(context: Context, entry: Pick<Entry, "data">): HTMLElement[] {
	return customFields(entry.data)
		.filter(({ value }) => value)
		.map(({ name, value, hidden, type }) =>
			detailField(context, name, type === "date" ? formatDate(value) : value, {
				secret: hidden,
				...(type === "multiline" ? { multiline: true, copy: value } : {}),
			}),
		);
}

export function detailField(
	context: Context,
	label: string,
	value: string,
	options: { secret?: boolean; multiline?: boolean; copy?: string } = {},
): HTMLElement {
	let revealed = !options.secret;
	const text = h("p", {
		class: cx("min-w-0 flex-1 text-sm break-all", options.secret && "font-mono", options.multiline && "whitespace-pre-wrap break-words select-text"),
	});
	const reveal = options.secret
		? h("button", {
				type: "button",
				class: "rounded-md p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-900 dark:hover:bg-white/10 dark:hover:text-white",
			})
		: null;

	const render = () => {
		text.textContent = revealed ? value : "•".repeat(Math.min(Math.max(value.length, 8), 24));
		if (!reveal) return;
		reveal.title = revealed ? t("hide") : t("show");
		reveal.setAttribute("aria-label", reveal.title);
		replace(reveal, icon(revealed ? "eye-slash" : "eye", "size-4"));
	};
	reveal?.addEventListener("click", () => {
		revealed = !revealed;
		render();
	});
	render();

	return h(
		"div",
		{ class: "rounded-xl bg-white px-4 py-3 shadow-xs ring-1 ring-gray-900/10 ring-inset dark:bg-white/5 dark:shadow-none dark:ring-0" },
		h("p", { class: "text-xs font-medium text-gray-500 dark:text-gray-400" }, label),
		h(
			"div",
			{ class: "mt-1 flex items-center gap-1" },
			text,
			reveal,
			options.multiline && options.copy === undefined ? null : copyButton(context, label, () => options.copy ?? value),
		),
	);
}

function otpPanel(context: Context, secret: string): HTMLElement | null {
	const settings = parseOtp(secret);
	if (!settings) return null;

	const code = h("p", {
		class: "min-w-0 flex-1 font-mono text-2xl font-semibold tracking-widest tabular-nums",
	});
	const bar = h("div", {
		class: "h-full rounded-full bg-indigo-500 transition-[width] duration-1000 ease-linear",
	});
	const remaining = h("p", {
		class: "mt-1 text-xs text-gray-500 dark:text-gray-400",
	});
	let current = "";

	const root = h(
		"div",
		{ class: "rounded-xl bg-white px-4 py-3 shadow-xs ring-1 ring-gray-900/10 ring-inset dark:bg-white/5 dark:shadow-none dark:ring-0" },
		h("p", { class: "text-xs font-medium text-gray-500 dark:text-gray-400" }, t("oneTimeCode")),
		h(
			"div",
			{ class: "mt-1 flex items-center gap-1" },
			code,
			copyButton(context, t("oneTimeCode"), () => current),
		),
		h(
			"div",
			{
				class: "mt-2 h-1 overflow-hidden rounded-full bg-gray-200 dark:bg-white/10",
			},
			bar,
		),
		remaining,
	);

	let started = false;
	const tick = async () => {
		if (started && !root.isConnected) return clearInterval(timer);
		started = true;

		const next = await otpCode(settings);
		current = next.code;
		code.textContent = next.code.length === 6 ? `${next.code.slice(0, 3)} ${next.code.slice(3)}` : next.code;
		bar.style.width = `${(next.remaining / settings.period) * 100}%`;
		bar.classList.toggle("bg-red-500", next.remaining <= 5);
		bar.classList.toggle("bg-indigo-500", next.remaining > 5);
		remaining.textContent = t("codeExpires", { seconds: next.remaining });
	};
	const timer = setInterval(() => void tick(), 1000);
	void tick();

	return root;
}

export interface DetailActions {
	back: () => void;
	edit?: () => void;
	remove?: () => void;
	favorite?: () => void;
	forgetApp?: (app: string) => void;
	openFolder?: (name: string) => void;
	/** Opens another item, such as the passkey of a login. */
	openEntry?: (id: number) => void;
	move?: () => void;
	share?: () => void;
	/** Forgets the earlier passwords of a login, after asking. */
	clearHistory?: () => void;
	/** Takes away the mark of a passkey the website said it no longer accepts. */
	keepPasskey?: () => void;
	standalone?: boolean;
}

export function detailBack(actions: DetailActions): HTMLElement {
	return h(
		"div",
		{ class: actions.standalone ? "mb-4" : "mb-4 lg:hidden" },
		button({
			label: t("back"),
			icon: "arrow-left",
			variant: "ghost",
			size: "sm",
			onClick: actions.back,
		}),
	);
}

/** The passkeys of a login, or the logins of a passkey, each as a row that opens it. */
export function linkedItems(context: Context, entry: StoredEntry, actions: DetailActions): HTMLElement | null {
	const open = actions.openEntry;
	if (!open || (entry.kind !== "login" && entry.kind !== "passkey")) return null;
	const entries = context.account!.entries;
	const links = passkeyLinks(entries);
	const ids = entry.kind === "login" ? links.passkeysOf(entry.id) : links.loginsOf(entry.id);
	const items = ids.map((id) => entries.find((candidate) => candidate.id === id)).filter((item): item is StoredEntry => item !== undefined);
	if (items.length === 0) return null;

	return h(
		"div",
		{ class: "rounded-xl bg-white px-4 py-3 shadow-xs ring-1 ring-gray-900/10 ring-inset dark:bg-white/5 dark:shadow-none dark:ring-0" },
		h("p", { class: "text-xs font-medium text-gray-500 dark:text-gray-400" }, t(entry.kind === "login" ? "linkedPasskey" : "linkedLogin")),
		h(
			"ul",
			{ class: "mt-1 space-y-1" },
			items.map((item) =>
				h(
					"li",
					{},
					h(
						"button",
						{
							type: "button",
							class: "-mx-2 flex w-[calc(100%+1rem)] min-w-0 items-center gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-gray-50 dark:hover:bg-white/5",
							on: { click: () => open(item.id) },
						},
						itemAvatar(context, item),
						h(
							"div",
							{ class: "min-w-0 flex-1" },
							h("p", { class: "truncate text-sm font-semibold" }, entryTitle(item)),
							itemSubline(item, "text-xs text-gray-500 dark:text-gray-400"),
						),
						icon("chevron-right", "size-4 shrink-0 text-gray-400"),
					),
				),
			),
		),
	);
}

export function folderLink(entry: Entry, actions: DetailActions, className: string): HTMLElement | null {
	const open = actions.openFolder;
	if (!entry.folder || !open) return null;
	return h(
		"button",
		{
			type: "button",
			class: className,
			on: { click: () => open(entry.folder) },
		},
		icon("folder", "size-4"),
		entry.folder,
	);
}

export function detailActions(context: Context, entry: StoredEntry, current: CurrentPage | null, actions: DetailActions): HTMLElement {
	const fields = context.account!.supportsEntryFields;

	return h(
		"div",
		{ class: "flex gap-2" },
		current && current.page.secure && entry.kind === "login" && suggestions([entry], current).length > 0 ? fillButton(current, entry, { size: "md" }) : null,
		fields && actions.favorite
			? h(
					"button",
					{
						type: "button",
						title: entry.favorite ? t("removeFavorite") : t("addFavorite"),
						class: "rounded-lg p-2 text-gray-400 ring-1 ring-gray-300 ring-inset hover:bg-gray-50 dark:ring-white/10 dark:hover:bg-white/10",
						attrs: {
							"aria-label": entry.favorite ? t("removeFavorite") : t("addFavorite"),
							"aria-pressed": String(entry.favorite),
						},
						on: { click: actions.favorite },
					},
					icon("star", cx("size-4", entry.favorite && "fill-amber-400 text-amber-400")),
				)
			: null,
		actions.share
			? button({
					label: t("shareItem"),
					icon: "user-group",
					variant: "secondary",
					iconOnly: true,
					onClick: actions.share,
				})
			: null,
		fields && actions.move
			? button({
					label: t("moveToFolder"),
					icon: "folder",
					variant: "secondary",
					iconOnly: true,
					onClick: actions.move,
				})
			: null,
		entry.kind === "passkey" || !knownEntryKind(entry.kind) || !actions.edit
			? null
			: button({
					label: isSsoEntry(entry) ? t("editSso") : entry.kind === "login" ? t("editPassword") : t("editItem"),
					icon: "pencil-square",
					variant: "secondary",
					iconOnly: true,
					onClick: actions.edit,
				}),
		actions.remove
			? button({
					label: t("delete"),
					icon: "trash",
					variant: "secondary",
					iconOnly: true,
					onClick: actions.remove,
				})
			: null,
	);
}

export function entryDetail(context: Context, entry: StoredEntry, current: CurrentPage | null, actions: DetailActions): HTMLElement {
	if (entry.kind === "passkey") return passkeyDetail(context, entry, actions);
	if (isSsoEntry(entry)) return ssoDetail(context, entry, actions);
	if (entry.kind === "note") return noteDetail(context, entry, actions);
	if (entry.kind === "card") return cardDetail(context, entry, actions);
	if (entry.kind === "identity") return identityDetail(context, entry, actions);
	if (!knownEntryKind(entry.kind)) return unknownDetail(context, entry, actions);
	if (entry.kind !== "login") return keyDetail(context, entry, actions);

	const url = websiteUrl(entry.website);
	const name = loginName(entry);
	const { username, email } = loginAccount(entry);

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
				avatar(entry.website, context.settings.websiteIcons, "size-14", name),
				h(
					"div",
					{ class: "min-w-0 flex-1 [&>:not(h2)]:w-0 [&>:not(h2)]:min-w-full" },
					h("h2", { class: "truncate text-xl font-bold tracking-tight" }, name || entry.website),
					h(
						"div",
						{
							class: "mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm",
						},
						url
							? h(
									"button",
									{
										type: "button",
										class: "inline-flex items-center gap-1 whitespace-nowrap text-indigo-600 hover:underline dark:text-indigo-400",
										on: { click: () => void context.platform.openUrl(url) },
									},
									t("openWebsite"),
									icon("arrow-top-right-on-square", "size-3.5"),
								)
							: null,
						folderLink(entry, actions, "inline-flex items-center gap-1 text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white"),
					),
				),
			),
			detailActions(context, entry, current, actions),
		),
		h(
			"div",
			{ class: "mt-8 space-y-3" },
			breachNotice(context, entry),
			olderThan(entry.passwordChangedAt, context.settings.passwordAgeMonths)
				? h(
						"div",
						{
							class: "flex gap-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300",
						},
						icon("clock", "size-5 shrink-0"),
						t("passwordOld", { date: formatDate(entry.passwordChangedAt!) }),
					)
				: null,
			name ? detailField(context, t("website"), entry.website) : null,
			username ? detailField(context, t("username"), username) : null,
			email ? detailField(context, t("email"), email) : null,
			detailField(context, t("password"), entry.password, { secret: true }),
			passwordHistoryPanel(context, entry, actions),
			entry.otp ? otpPanel(context, entry.otp) : null,
			linkedItems(context, entry, actions),
			customFieldRows(context, entry),
			entry.message ? detailField(context, t("note"), entry.message, { multiline: true }) : null,
			appsField(entry, actions),
			itemTimes(entry),
		),
	);
}

function appsField(entry: StoredEntry, actions: DetailActions): HTMLElement | null {
	const apps = loginApps(entry.data);
	if (apps.length === 0) return null;

	return h(
		"div",
		{ class: "rounded-xl bg-white px-4 py-3 shadow-xs ring-1 ring-gray-900/10 ring-inset dark:bg-white/5 dark:shadow-none dark:ring-0" },
		h("p", { class: "text-xs font-medium text-gray-500 dark:text-gray-400" }, t("androidApps")),
		h(
			"ul",
			{ class: "mt-1 space-y-1" },
			apps.map((app) =>
				h(
					"li",
					{ class: "flex items-center gap-2" },
					h("p", { class: "min-w-0 flex-1 truncate font-mono text-sm" }, app),
					actions.forgetApp
						? button({
								label: t("forgetApp", { app }),
								icon: "x-mark",
								iconOnly: true,
								variant: "ghost",
								size: "sm",
								onClick: () => actions.forgetApp!(app),
							})
						: null,
				),
			),
		),
	);
}

/** When the item was created and changed, as labelled values in one card like the other fields. */
export function itemTimes(entry: StoredEntry): HTMLElement | null {
	const times = [
		entry.createdAt ? [t("itemCreated"), entry.createdAt] : null,
		entry.updatedAt && entry.updatedAt !== entry.createdAt ? [t("itemUpdated"), entry.updatedAt] : null,
		entry.kind === "login" && entry.passwordChangedAt && entry.passwordChangedAt !== entry.createdAt
			? [t("itemPasswordChanged"), entry.passwordChangedAt]
			: null,
	].filter((time): time is [string, string] => time !== null);
	if (times.length === 0) return null;

	// The card's own width decides the layout, because the detail pane is narrow next to the list even in a
	// wide window: a row per time with the value on the right, or three columns once they fit on one line each.
	return h(
		"dl",
		{
			class: "@container rounded-xl bg-white px-4 py-3 shadow-xs ring-1 ring-gray-900/10 ring-inset dark:bg-white/5 dark:shadow-none dark:ring-0",
		},
		h(
			"div",
			{ class: "grid gap-y-2 @lg:grid-cols-3 @lg:gap-x-6" },
			times.map(([label, time]) =>
				h(
					"div",
					{ class: "flex min-w-0 items-baseline justify-between gap-4 @lg:block" },
					h("dt", { class: "text-xs font-medium text-gray-500 dark:text-gray-400" }, label),
					h("dd", { class: "text-right text-sm @lg:mt-1 @lg:text-left" }, formatDateTime(time)),
				),
			),
		),
	);
}

export function newItemChoices(context: Context, done: () => void, initialFolder = "", target?: ItemTarget): MenuItem[] {
	return [
		{
			label: t("login"),
			icon: "key",
			onSelect: () => editEntry(context, null, done, undefined, initialFolder, target),
		},
		{
			label: t("ssoLogin"),
			icon: "globe-alt",
			onSelect: () => editSso(context, null, done, initialFolder, target),
		},
		{
			label: t("sshKey"),
			icon: "command-line",
			onSelect: () => editKeyItem(context, "ssh-key", null, done, initialFolder, target),
		},
		{
			label: t("pgpKey"),
			icon: "envelope",
			onSelect: () => editKeyItem(context, "pgp-key", null, done, initialFolder, target),
		},
		{
			label: t("secureNote"),
			icon: "document-text",
			onSelect: () => editNote(context, null, done, initialFolder, target),
		},
		{
			label: t("paymentCard"),
			icon: "credit-card",
			onSelect: () => void editCard(context, null, done, initialFolder, false, target),
		},
		{
			label: t("identity"),
			icon: "identification",
			onSelect: () => editIdentity(context, null, done, initialFolder, target),
		},
	];
}

export interface ItemTarget {
	personal: boolean;
	save(value: Entry): Promise<unknown>;
}

export function vaultTarget(context: Context, entry: StoredEntry | null): ItemTarget {
	const account = context.account!;
	return {
		personal: true,
		save: (value) => (entry ? account.update(entry.id, value) : account.add(value)),
	};
}

export function editEntry(
	context: Context,
	entry: StoredEntry | null,
	done: () => void,
	initialPassword?: string,
	initialFolder = "",
	target = vaultTarget(context, entry),
	offer?: { website: string; username: string; email?: string; password: string },
): void {
	if (entry && (entry.kind === "passkey" || !knownEntryKind(entry.kind))) return;
	if (entry && isSsoEntry(entry)) return editSso(context, entry, done, initialFolder, target);
	if (entry?.kind === "note") return editNote(context, entry, done, initialFolder, target);
	if (entry?.kind === "card") return void editCard(context, entry, done, initialFolder, false, target);
	if (entry?.kind === "identity") return editIdentity(context, entry, done, initialFolder, target);
	if (entry && isKeyItem(entry.kind)) return editKeyItem(context, entry.kind, entry, done, initialFolder, target);

	const account = context.account!;
	const extended = account.supportsEntryFields;
	const personal = extended && target.personal;
	const meter = strengthMeter();
	const named = account.capabilities.itemTypes;
	const name = textField({
		label: t("loginName"),
		name: "login-name",
		value: entry ? loginName(entry) : "",
		hint: t("loginNameHint"),
		required: false,
		maxLength: LOGIN_NAME_MAX,
	});
	const website = textField({
		label: t("website"),
		name: "website",
		value: entry?.website ?? offer?.website ?? "",
		placeholder: "passky.org",
		inputMode: "url",
		maxLength: 100,
	});
	if (!entry && !offer && context.platform.name === "extension")
		void currentPage(context).then((current) => {
			if (current?.page.secure && !website.value().trim()) website.input.value = current.page.host;
		});
	// Servers without item types have no place for a second name, so there the one field takes either.
	const saved = offer ? accountOf(offer.username, offer.email) : entry ? loginAccount(entry) : { username: "", email: "" };
	const username = textField({
		label: t("username"),
		name: "entry-username",
		value: named ? saved.username : saved.username || saved.email,
		autocomplete: "off",
		required: !named,
		showOptional: false,
		maxLength: 100,
	});
	const email = textField({
		label: t("email"),
		name: "entry-email",
		value: saved.email,
		autocomplete: "off",
		inputMode: "email",
		required: false,
		showOptional: false,
		maxLength: LOGIN_EMAIL_MAX,
	});
	const generate = generateButton();
	const password = passwordField({
		label: t("password"),
		name: "entry-password",
		value: offer?.password ?? entry?.password ?? initialPassword ?? "",
		autocomplete: "new-password",
		onInput: meter.update,
		extra: generate,
		maxLength: 100,
	});
	const folder = folderPicker(account, entry?.folder ?? initialFolder);
	const otp = textField({
		label: t("authenticatorKey"),
		name: "otp",
		value: entry?.otp ?? "",
		hint: t("qrHint"),
		required: false,
		showOptional: false,
		monospace: true,
		maxLength: 256,
	});
	const qrInput = h("input", {
		type: "file",
		accept: "image/*",
		hidden: true,
		name: "qr-image",
	});
	const qrButton = button({
		label: t("readQrCode"),
		icon: "qr-code",
		variant: "secondary",
		size: "sm",
		onClick: () => qrInput.click(),
	});

	const applyQr = async (image: Blob | null) => {
		if (!image) return;
		otp.setError(null);
		const text = await readQrImage(image).catch(() => null);
		if (!text) return otp.setError(t("qrNotFound"));

		const settings = parseOtp(text);
		if (!settings) return otp.setError(t("qrNotTotp"));

		otp.input.value = text;
		const suggestion = otpSuggestion(settings);
		if (!website.value().trim() && suggestion.website) website.input.value = suggestion.website.slice(0, 100);
		if (!username.value() && !email.value() && suggestion.username) {
			const account = accountOf(suggestion.username.slice(0, 100));
			username.input.value = named ? account.username : suggestion.username.slice(0, 100);
			if (named) email.input.value = account.email;
		}
		toast(t("qrRead"));
	};

	qrInput.addEventListener("change", () => {
		void applyQr(qrInput.files?.[0] ?? null);
		qrInput.value = "";
	});
	otp.root.querySelector("label")?.append(qrButton);
	otp.root.append(qrInput);
	const message = textField({
		label: t("note"),
		name: "message",
		value: entry?.message ?? "",
		multiline: true,
		required: false,
		maxLength: 5000,
	});
	let favorite = entry?.favorite ?? false;
	const favoriteToggle = toggle({
		label: t("favorite"),
		checked: favorite,
		onChange: (checked) => (favorite = checked),
	});
	const extra = named ? customFieldsEditor(entry?.data ?? "") : null;
	const error = formError();
	const save = button({ label: t("save"), type: "submit" });
	const fields: Record<FormField, { setError(message: string | null): void }> = { name, website, username, email, password, message, folder, otp };
	let dialog: ReturnType<typeof openDialog>;

	let generatorOptions = { ...context.settings.generator };
	const applyGenerated = () => {
		password.input.value = generateSecret(generatorOptions);
		password.reveal(true);
		meter.update(password.input.value, generatedStrength(generatorOptions));
	};
	const controls = generatorControls(generatorOptions, (next) => {
		generatorOptions = next;
		applyGenerated();
		void context.updateSettings({ generator: next });
	});
	const generatorPanel = h(
		"div",
		{
			class: "rounded-lg bg-gray-50 p-3 ring-1 ring-gray-900/10 dark:bg-white/5 dark:ring-white/10",
			hidden: true,
			attrs: { role: "group", "aria-label": t("generatorOptions") },
		},
		h(
			"div",
			{ class: "mb-2 flex items-center justify-between" },
			h("p", { class: "text-xs font-semibold text-gray-500 dark:text-gray-400" }, t("generatorOptions")),
			button({
				label: t("closeGeneratorOptions"),
				icon: "x-mark",
				iconOnly: true,
				variant: "ghost",
				size: "sm",
				onClick: () => (generatorPanel.hidden = true),
			}),
		),
		controls.root,
	);

	generate.addEventListener("click", () => {
		applyGenerated();
		generatorPanel.hidden = false;
	});
	meter.update(password.input.value);

	const form = h(
		"form",
		{
			class: "space-y-5",
			on: {
				submit: async (event) => {
					event.preventDefault();
					const login = named
						? withLoginAccount(withLoginName(entry?.data ?? "", name.value()), { username: username.value(), email: email.value() })
						: { username: username.value(), data: entry?.data ?? "" };
					const value: Entry = emptyEntry({
						...(entry ?? {}),
						website: website.value().trim(),
						username: login.username,
						password: password.value(),
						message: message.value(),
						folder: extended ? folder.value().trim() : (entry?.folder ?? ""),
						favorite: extended ? favorite : (entry?.favorite ?? false),
						otp: extended ? otp.value().trim() : (entry?.otp ?? ""),
						data: extra ? extra.apply(login.data) : login.data,
					});
					delete (value as Partial<StoredEntry>).id;
					Object.values(fields).forEach((field) => field.setError(null));
					error.show(null);

					const invalid = validateEntry(value);
					if (named && !value.username && (invalid === null || entryErrors[invalid] === "username")) return username.setError(t("loginNeedsAccount"));
					if (invalid !== null) return fields[entryErrors[invalid]!].setError(describeError({ code: invalid }));
					if (value.otp && !parseOtp(value.otp)) return otp.setError(t("invalidAuthenticator"));

					setBusy(save, true, t("saving"));
					try {
						await target.save(value);
						dialog.close();
						done();
					} catch (caught) {
						const code = (caught as { code?: number }).code;
						if (code !== undefined && entryErrors[code]) fields[entryErrors[code]!].setError(describeError(caught));
						else error.show(describeError(caught));
						setBusy(save, false, t("save"));
					}
				},
			},
		},
		named ? name.root : null,
		website.root,
		username.root,
		named ? email.root : null,
		h("div", { class: "space-y-2" }, password.root, meter.root, generatorPanel),
		personal ? folder.root : null,
		extended ? otp.root : null,
		extra?.root ?? null,
		message.root,
		personal ? favoriteToggle : null,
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
		title: entry ? t("editPassword") : t("addPassword"),
		content: form,
	});

	if (extended) {
		dialog.element.addEventListener("paste", (event) => {
			const image = imageFrom(event.clipboardData);
			if (!image) return;
			event.preventDefault();
			void applyQr(image);
		});
		dialog.element.addEventListener("dragover", (event) => {
			if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
		});
		dialog.element.addEventListener("drop", (event) => {
			const image = imageFrom(event.dataTransfer);
			if (!image) return;
			event.preventDefault();
			void applyQr(image);
		});
	}

	(entry ? password.input : website.input).focus();
}

export function folderPicker(
	account: Account,
	value: string,
): {
	root: HTMLElement;
	value(): string;
	setError(message: string | null): void;
} {
	const custom = "\u0000new";
	const names = account.folders.map((folder) => folder.name);
	if (value && !names.includes(value)) names.push(value);

	let selected = value;
	const name = textField({
		label: t("folderName"),
		name: "folder",
		maxLength: 64,
		required: false,
		showOptional: false,
	});
	name.root.hidden = true;

	const picker = selectField<string>({
		label: t("folder"),
		name: "folder-choice",
		value,
		choices: [
			{ value: "", label: t("unfiled") },
			...names.map((folder) => ({ value: folder, label: folder })),
			{ value: custom, label: `${t("newFolder")}...` },
		],
		onChange: (choice) => {
			selected = choice;
			name.root.hidden = choice !== custom;
			if (choice === custom) queueMicrotask(() => name.input.focus());
		},
	});

	return {
		root: h("div", { class: "space-y-3" }, picker, name.root),
		value: () => (selected === custom ? name.value().trim() : selected),
		setError: (message) => {
			if (selected === custom) name.setError(message);
			else if (message) {
				name.root.hidden = false;
				name.setError(message);
			} else name.setError(null);
		},
	};
}

function createFolder(context: Context, done: (name: string) => void): void {
	const name = textField({
		label: t("folderName"),
		name: "new-folder",
		maxLength: 64,
	});

	confirmDialog({
		title: t("newFolder"),
		text: t("folderHint"),
		confirm: t("newFolder"),
		icon: "folder",
		extra: name.root,
		canConfirm: () => {
			try {
				context.account!.createFolder(name.value());
				return true;
			} catch (caught) {
				name.setError(describeError(caught));
				return false;
			}
		},
		onConfirm: async () => done(name.value().trim()),
	});
	queueMicrotask(() => name.input.focus());
}

function chooseFolder(context: Context, entry: StoredEntry, done: () => void): void {
	const account = context.account!;
	const picker = folderPicker(account, entry.folder);

	confirmDialog({
		title: t("moveToFolder"),
		text: entryTitle(entry),
		confirm: t("moveToFolder"),
		icon: "folder",
		extra: picker.root,
		canConfirm: () => {
			const valid = account.supportsEntryFields && picker.value().length <= 64 && !/[\u0000-\u001f]/.test(picker.value());
			picker.setError(valid ? null : describeError({ code: 1012 }));
			return valid;
		},
		onConfirm: async () => {
			const folder = picker.value();
			try {
				await account.moveToFolder(entry.id, folder);
			} catch (caught) {
				throw new Error(describeError(caught));
			}
			toast(folder ? t("moved", { folder }) : t("movedOut"));
			done();
		},
	});
}

function renameFolder(context: Context, current: string, done: (name: string) => void): void {
	const name = textField({
		label: t("newFolderName"),
		name: "folder-name",
		value: current,
		maxLength: 64,
	});

	confirmDialog({
		title: t("renameFolder"),
		text: current,
		confirm: t("save"),
		icon: "folder",
		extra: name.root,
		canConfirm: () => {
			const valid = name.value().trim().length > 0 && name.value().trim().length <= 64;
			name.setError(valid ? null : describeError({ code: 1012 }));
			return valid;
		},
		onConfirm: async () => {
			const next = name.value().trim();
			try {
				if (next !== current) await context.account!.renameFolder(current, next);
			} catch (caught) {
				throw new Error(describeError(caught));
			}
			toast(t("folderRenamed"));
			done(next);
		},
	});
	queueMicrotask(() => name.input.select());
}

function removeFolder(context: Context, folder: string, done: () => void): void {
	const count = context.account!.entries.filter((entry) => entry.folder === folder).length;

	confirmDialog({
		title: t("removeFolder"),
		text: t("removeFolderText", { count, folder }),
		confirm: t("removeFolder"),
		danger: true,
		icon: "folder",
		onConfirm: async () => {
			try {
				await context.account!.renameFolder(folder, "");
			} catch (caught) {
				throw new Error(describeError(caught));
			}
			done();
		},
	});
}

/**
 * Moves the item to Recently deleted, with Undo in the message. Where it can not wait there, it asks first and deletes
 * it for good.
 */
function removeEntry(context: Context, entry: StoredEntry, done: () => void): void {
	const account = context.account!;
	if (!account.canMoveToDeleted(entry)) return removeForGood(context, entry, done);

	void (async () => {
		try {
			await account.moveToDeleted(entry.id);
		} catch (caught) {
			return toast(describeError(caught), "error");
		}
		done();
		toast(t("movedToDeleted"), "success", 6000, { label: t("undo"), run: () => void restoreEntry(context, entry, done) });
	})();
}

/** Asks first, then deletes the item for good. */
function removeForGood(context: Context, entry: StoredEntry, done: () => void): void {
	const waiting = deletedAt(entry.data) !== null;
	confirmDialog({
		title: waiting ? t("deleteForGoodTitle") : t(isSsoEntry(entry) ? "deleteSsoTitle" : "deleteEntryTitle"),
		text: t(waiting ? "deleteForGoodText" : "deleteEntryText", { website: entryTitle(entry) }),
		confirm: t("delete"),
		danger: true,
		icon: "trash",
		onConfirm: async () => {
			try {
				await context.account!.remove(entry.id);
			} catch (caught) {
				throw new Error(describeError(caught));
			}
			done();
		},
	});
}

function clearHistory(context: Context, entry: StoredEntry, done: () => void): void {
	confirmDialog({
		title: t("clearHistoryTitle"),
		text: t("clearHistoryText", { website: entryTitle(entry) }),
		confirm: t("clearHistory"),
		danger: true,
		icon: "clock",
		onConfirm: async () => {
			try {
				await context.account!.clearPasswordHistory(entry.id);
			} catch (caught) {
				throw new Error(describeError(caught));
			}
			done();
			toast(t("historyCleared"));
		},
	});
}

async function restoreEntry(context: Context, entry: StoredEntry, done: () => void): Promise<void> {
	try {
		await context.account!.restoreDeleted(entry.id);
	} catch (caught) {
		return toast(describeError(caught), "error");
	}
	done();
	toast(t("restored"));
}

function emptyDeleted(context: Context, done: () => void): void {
	confirmDialog({
		title: t("emptyDeletedTitle"),
		text: t("emptyDeletedText", { count: context.account!.deletedEntries.length }),
		confirm: t("emptyDeleted"),
		danger: true,
		icon: "trash",
		onConfirm: async () => {
			try {
				await context.account!.emptyDeleted();
			} catch (caught) {
				throw new Error(describeError(caught));
			}
			done();
			toast(t("deletedEmptied"));
		},
	});
}

/** Shown when the plan's limit is reached while items wait in Recently deleted, since those still count. */
function fullWithDeleted(context: Context, done: () => void): HTMLElement | null {
	const account = context.account!;
	const limit = account.profile.maxPasswords;
	if (limit === null || account.deletedEntries.length === 0 || account.storedCount < limit) return null;

	return h(
		"div",
		{ class: "m-4 flex gap-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300" },
		icon("exclamation-triangle", "size-5 shrink-0"),
		h(
			"div",
			{ class: "min-w-0 flex-1" },
			h("p", {}, t("vaultFullDeleted", { count: account.deletedEntries.length })),
			h(
				"div",
				{ class: "mt-2" },
				button({ label: t("emptyDeleted"), icon: "trash", variant: "secondary", size: "sm", onClick: () => emptyDeleted(context, done) }),
			),
		),
	);
}

/** An item in Recently deleted. It shows only what tells the items apart, and offers to restore it or delete it now. */
function deletedDetail(context: Context, entry: StoredEntry, actions: { back: () => void; restore: () => void; remove: () => void }): HTMLElement {
	const at = deletedAt(entry.data) ?? Date.now();

	return h(
		"article",
		{ class: "mx-auto max-w-2xl p-4 sm:p-8" },
		detailBack(actions),
		h(
			"header",
			{ class: "flex min-w-0 items-center gap-4" },
			itemAvatar(context, entry, "size-14"),
			h(
				"div",
				{ class: "min-w-0 flex-1" },
				h("h2", { class: "truncate text-xl font-bold tracking-tight" }, entryTitle(entry)),
				itemSubline(entry, "mt-0.5 text-sm text-gray-500 dark:text-gray-400"),
			),
		),
		h(
			"div",
			{ class: "mt-8 space-y-3" },
			h(
				"div",
				{
					class: "flex gap-3 rounded-xl bg-gray-50 p-4 text-sm text-gray-700 ring-1 ring-gray-900/5 ring-inset dark:bg-white/5 dark:text-gray-300 dark:ring-0",
				},
				icon("trash", "size-5 shrink-0 text-gray-400"),
				h(
					"div",
					{ class: "space-y-1" },
					h("p", { class: "font-medium text-gray-900 dark:text-white" }, t("deletedOn", { date: formatDateTime(new Date(at).toISOString()) })),
					h("p", {}, t("deletedInfo", { date: formatDate(new Date(removedForGoodAt(at)).toISOString()) })),
				),
			),
			h(
				"div",
				{ class: "flex flex-wrap gap-2" },
				button({ label: t("restore"), icon: "arrow-uturn-left", variant: "primary", onClick: actions.restore }),
				button({ label: t("deleteNow"), icon: "trash", variant: "danger-ghost", onClick: actions.remove }),
			),
		),
	);
}

/** The earlier passwords of a login, folded away until asked for. */
function passwordHistoryPanel(context: Context, entry: StoredEntry, actions: DetailActions): HTMLElement | null {
	const history = passwordHistory(entry.data);
	if (history.length === 0) return null;

	const rows = history.map((old) => {
		let revealed = false;
		const text = h("p", { class: "min-w-0 truncate font-mono text-sm" });
		const reveal = h("button", {
			type: "button",
			class: "rounded-md p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-900 dark:hover:bg-white/10 dark:hover:text-white",
			on: {
				click: () => {
					revealed = !revealed;
					render();
				},
			},
		});
		const render = () => {
			text.textContent = revealed ? old.password : "•".repeat(Math.min(Math.max(old.password.length, 8), 24));
			reveal.title = revealed ? t("hide") : t("show");
			reveal.setAttribute("aria-label", reveal.title);
			replace(reveal, icon(revealed ? "eye-slash" : "eye", "size-4"));
		};
		render();

		return h(
			"li",
			{ class: "flex items-center gap-1 py-1.5" },
			h(
				"div",
				{ class: "min-w-0 flex-1" },
				text,
				h("p", { class: "text-xs text-gray-500 dark:text-gray-400" }, t("passwordReplaced", { date: formatDateTime(old.replacedAt) })),
			),
			reveal,
			copyButton(context, t("oldPassword"), () => old.password),
		);
	});

	return h(
		"details",
		{
			class: "group rounded-xl bg-white px-4 py-3 shadow-xs ring-1 ring-gray-900/10 ring-inset dark:bg-white/5 dark:shadow-none dark:ring-0",
			attrs: { "data-password-history": "" },
		},
		h(
			"summary",
			{ class: "flex cursor-pointer list-none items-center gap-2 text-xs font-medium text-gray-500 dark:text-gray-400 [&::-webkit-details-marker]:hidden" },
			h("span", { class: "flex-1" }, t("passwordHistory", { count: history.length })),
			icon("chevron-down", "size-4 transition-transform group-open:rotate-180"),
		),
		h("ul", { class: "mt-1 divide-y divide-gray-100 dark:divide-white/5" }, rows),
		actions.clearHistory
			? h("div", { class: "mt-2 flex justify-end" }, button({ label: t("clearHistory"), variant: "danger-ghost", size: "sm", onClick: actions.clearHistory }))
			: null,
	);
}

/** What the check of the vault found, in the words shown to the person. */
function vaultProblemLines(problem: VaultProblem): string[] {
	const lines: string[] = [];
	if (problem.older) lines.push(t("vaultOlder"));
	if (problem.damaged) lines.push(t("vaultIndexDamaged"));
	if (problem.missing > 0) lines.push(t("vaultMissing", { count: problem.missing }));
	if (problem.unexpected > 0) lines.push(t("vaultUnexpected", { count: problem.unexpected }));
	return lines;
}

/**
 * Shown while the vault on the server does not match the encrypted index this device trusts. The person decides
 * whether to keep the server's version or to save the items this device still has.
 */
function vaultProblemNotice(account: Account, refresh: () => void): HTMLElement | null {
	const problem = account.vaultProblem;
	if (!problem) return null;

	const decide = (title: string, text: string, confirm: string, work: () => Promise<void>, danger: boolean) =>
		confirmDialog({
			title,
			text,
			confirm,
			danger,
			icon: "exclamation-triangle",
			onConfirm: async () => {
				try {
					await work();
				} catch (caught) {
					throw new Error(describeError(caught));
				}
				refresh();
				toast(t("vaultResolved"));
			},
		});

	const actions = h(
		"div",
		{ class: "mt-3 flex flex-wrap gap-2" },
		problem.restorable > 0
			? button({
					label: t("vaultRestore", { count: problem.restorable }),
					size: "sm",
					onClick: () =>
						decide(
							t("vaultRestoreTitle"),
							t("vaultRestoreText", { count: problem.restorable }),
							t("vaultRestore", { count: problem.restorable }),
							() => account.restoreFromDevice(),
							false,
						),
				})
			: null,
		button({
			label: t("vaultKeepServer"),
			size: "sm",
			variant: problem.restorable > 0 ? "secondary" : "primary",
			onClick: () => decide(t("vaultKeepServerTitle"), t("vaultKeepServerText"), t("vaultKeepServer"), () => account.keepServerVault(), problem.restorable > 0),
		}),
	);
	const notice = h(
		"div",
		{
			class: "m-4 flex gap-3 rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-500/10 dark:text-red-300",
			attrs: { role: "alert" },
		},
		icon("exclamation-triangle", "size-5 shrink-0"),
		h(
			"div",
			{ class: "min-w-0 flex-1" },
			h("p", { class: "font-semibold" }, t("vaultProblemTitle")),
			...vaultProblemLines(problem).map((line) => h("p", { class: "mt-1" }, line)),
			h("p", { class: "mt-1" }, t("vaultProblemWait")),
			actions,
		),
	);
	notice.dataset.vaultProblem = "";
	return notice;
}
