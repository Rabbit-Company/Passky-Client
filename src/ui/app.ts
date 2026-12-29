import { SecretClipboard } from "../core/clipboard.ts";
import { sessionEnded, sessionRevoked, type Account, type SignInChallenge } from "../core/account.ts";
import { restore } from "../core/connect.ts";
import { LocalAccount } from "../core/local-account.ts";
import { s3Opener } from "../core/vault-storage.ts";
import { RestAccount } from "../core/rest-account.ts";
import { recordError, shareErrors, watchErrors } from "../core/error-log.ts";
import { readKeyData } from "../core/items.ts";
import type { AccountSnapshot } from "../core/snapshot.ts";
import { IdleTimer } from "../core/idle.ts";
import { KdfPins } from "../core/kdf-pins.ts";
import { VaultAnchors } from "../core/vault-anchors.ts";
import { loadSettings, saveSettings } from "../core/settings.ts";
import { RETURN_CHECK_AFTER, STORAGE_CHECK_EVERY, checkOnReturn, nextPollDelay } from "../core/poll.ts";
import type { Platform } from "../platform/platform.ts";
import { clearBackLayers, closeTopLayer } from "./back.ts";
import { autofillPicker } from "./views/autofill-picker.ts";
import { credentialIdentitiesOf } from "./credential-identities.ts";
import { applySignalQueue } from "../core/passkey-signals.ts";
import { passkeyApproval } from "./views/passkey-approval.ts";
import { savePasswordView } from "./views/save-password.ts";
import { showAgentPrompt } from "./components/agent-prompt.ts";
import { titleBar } from "./components/title-bar.ts";
import { blockContextMenu } from "./context-menu.ts";
import { formMode, measureModes, narrowQuery, neededHeight, readForm, restoreForm, type FormState } from "./compact.ts";
import { toast } from "./components/toast.ts";
import { watchForUpdates } from "./components/update-prompt.ts";
import type { Context, Screen, Section } from "./context.ts";
import { setDateFormat, setTimeFormat } from "./dates.ts";
import { replace } from "./dom.ts";
import { resolveLanguage, setLanguage, t } from "./i18n.ts";
import { storageAccess } from "./views/local-vault.ts";
import { lockedView, registerView, renewView, signInView } from "./views/auth.ts";
import { forgetCopiedPasswords, generatorView } from "./views/generator.ts";
import { settingsView, upgradeSecurity } from "./views/settings.ts";
import { sharingView } from "./views/sharing.ts";
import { shell } from "./views/shell.ts";
import { transferView } from "./views/transfer.ts";
import { editCard } from "./views/note-card.ts";
import { editKeyItem } from "./views/key-item.ts";
import { editEntry, vaultView } from "./views/vault.ts";
import { editSso } from "./views/sso-item.ts";
import type { CardOffer } from "../extension/card-broker.ts";
import type { SsoOffer } from "../extension/sso-save.ts";

type AuthScreen = Exclude<Screen["name"], "main">;

/** The second factor the server asks for to renew an expired session, shown by the `renew` screen. */
let renewal: SignInChallenge | null = null;

const authViews: Record<AuthScreen, (context: Context) => HTMLElement> = {
	"sign-in": signInView,
	register: registerView,
	locked: lockedView,
	renew: (context) => renewView(context, renewal!),
};

const sections: Record<Section, (context: Context) => HTMLElement> = {
	vault: vaultView,
	sharing: sharingView,
	generator: generatorView,
	transfer: transferView,
	settings: settingsView,
};

const offeredUpgrade = new WeakSet<Account>();

export interface AppOptions {
	mainView?: (context: Context) => HTMLElement;
	initialSection?: Section;
	ssoOffer?: SsoOffer;
	cardOffer?: CardOffer;
	loginOffer?: { website: string; username: string; email?: string; password: string; entryId?: number };
	newSshKey?: boolean;
}

export async function startApp(root: HTMLElement, platform: Platform, version: string, options: AppOptions = {}): Promise<Context> {
	if (platform.storageSend || platform.vaultFolders) LocalAccount.storage = s3Opener(platform.storageSend, platform.vaultFolders?.open);
	// A page reaches a storage only when the bucket lets its address in, and an extension only with a permission.
	storageAccess.note = () => (platform.name === "web" ? t("syncCorsHint", { origin: location.origin }) : null);
	storageAccess.allow = platform.allowStorage ?? (async () => true);
	watchErrors();
	shareErrors(platform.errorStore);
	const settings = await loadSettings(platform.store);
	setLanguage(resolveLanguage(settings.language));
	setDateFormat(settings.dateFormat);
	setTimeFormat(settings.timeFormat);
	const darkScheme = window.matchMedia("(prefers-color-scheme: dark)");
	let idle: IdleTimer | null = null;

	const applyTheme = () => {
		const dark = context.settings.theme === "dark" || (context.settings.theme === "system" && darkScheme.matches);
		document.documentElement.classList.toggle("dark", dark);
		void platform.setWindowTheme?.(context.settings.theme === "system" ? null : context.settings.theme).catch(() => undefined);
	};

	let current: Screen = { name: "sign-in" };
	let stopWatchingSync: (() => void) | null = null;
	let initialSection =
		options.mainView || options.ssoOffer || options.loginOffer || options.cardOffer || options.newSshKey ? undefined : options.initialSection;
	let pendingSso = options.ssoOffer ?? null;
	let pendingLogin = options.loginOffer ?? null;
	let pendingCard = options.cardOffer ?? null;
	let pendingSshKey = options.newSshKey ?? false;
	const autofillRequest = (await platform.autofill?.request().catch(() => null)) ?? null;
	const passkeyChannel = (await platform.passkeyRequest?.().catch(() => null)) ?? null;
	const saveChannel = (await platform.autofill?.savePassword?.().catch(() => null)) ?? null;
	const narrow = window.matchMedia(narrowQuery);
	const availableHeight = () => root.clientHeight || window.innerHeight;
	const fullHeights = new Map<AuthScreen, Map<string, number>>();
	const tooTall = (name: AuthScreen) => Math.max(0, ...(fullHeights.get(name)?.values() ?? [])) > availableHeight();
	const alwaysCompact = () => platform.compactOnly || narrow.matches;
	let restoring: FormState | null = null;

	let relayoutFrame = 0;
	const scheduleRelayout = () => {
		cancelAnimationFrame(relayoutFrame);
		relayoutFrame = requestAnimationFrame(() => relayout());
	};
	const contentWatch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleRelayout);

	const renderAuth = (name: AuthScreen, form: FormState | null = null) => {
		contentWatch?.disconnect();
		const draw = (compact: boolean) => {
			context.compact = compact;
			replace(root, authViews[name](context));
			if (form) restoreForm(root, form);
		};

		draw(alwaysCompact() || tooTall(name));
		if (context.compact) return;

		fullHeights.set(name, measureModes(root));
		if (tooTall(name)) return draw(true);

		const content = root.querySelector("[data-auth-content]");
		if (content) contentWatch?.observe(content);
	};
	let savedAt = 0;
	// The saved session is shared by every window of the extension, so only a window that held the account may clear it.
	let ownsSession = false;
	let reportedForeignClear = false;
	let agentKeys = "[]";

	let passkeySites = "";
	const syncPasskeySites = () => {
		const provider = platform.passkeyProvider;
		const account = context.account;
		if (!provider || (account && account.locked)) return;

		const sites = account ? [...new Set(account.entries.filter((entry) => entry.kind === "passkey").map((entry) => entry.website))].sort() : [];
		const signature = sites.join("\n");
		if (signature === passkeySites) return;
		passkeySites = signature;
		void provider.remember(sites).catch(() => undefined);
	};

	// Website updates about passkeys that the phone noted while the vault was closed.
	let applyingSignals = false;
	const syncSignals = () => {
		const take = platform.passkeySignals;
		const account = context.account;
		if (!take || !account || account.locked || applyingSignals) return;
		applyingSignals = true;
		void applySignalQueue(account, take)
			// The vault on screen shows the changed passkeys.
			.then((changed) => {
				if (changed > 0 && context.account === account && current.name === "main") context.show(current);
			})
			.catch((caught) => recordError(caught, { where: "Applying website updates about passkeys" }))
			.finally(() => (applyingSignals = false));
	};

	// The system keeps this list while Passky is locked, so it can still suggest Passky. Signing out empties it.
	let identities = "";
	const syncIdentities = () => {
		const store = platform.credentialIdentities;
		const account = context.account;
		if (!store || (account && account.locked)) return;

		const list = account ? credentialIdentitiesOf(account.entries) : [];
		const signature = JSON.stringify(list);
		if (signature === identities) return;
		identities = signature;
		void store.replace(list).catch(() => {
			identities = "";
		});
	};

	const syncAgent = () => {
		const agent = platform.sshAgent;
		if (!agent) return;

		const account = context.account;
		const keys =
			account && !account.locked
				? account.entries
						.filter((entry) => entry.kind === "ssh-key")
						.map((entry) => ({
							id: entry.id,
							name: entry.website,
							privateKey: readKeyData(entry.data).privateKey,
							passphrase: entry.password,
						}))
						.filter((key) => key.privateKey)
				: [];

		const signature = JSON.stringify(keys);
		if (signature === agentKeys) return;
		agentKeys = signature;
		void agent.setKeys(keys).catch(() => undefined);
	};

	const persist = () => {
		const store = platform.session;
		if (!store) return;

		savedAt = Date.now();
		const account = context.account;
		if (!account) {
			if (ownsSession) {
				ownsSession = false;
				return void store.clear().catch(() => undefined);
			}
			if (!reportedForeignClear) {
				const screen = current.name;
				void store
					.load()
					.then((saved) => {
						if (!saved || reportedForeignClear) return;
						reportedForeignClear = true;
						recordError(new Error(`A window without an account (${location.search || "popup"}, ${screen}) left another window's saved session alone`), {
							where: "Saving the session",
						});
					})
					.catch(() => undefined);
			}
			return;
		}
		ownsSession = true;
		void store.save(account.snapshot(), Date.now() + context.settings.autoLockMinutes * 60_000).catch(() => undefined);
	};

	const persistOnActivity = () => {
		if (Date.now() - savedAt > 10_000) persist();
	};

	const lockForInactivity = () => {
		if (!context.account || context.account.locked) return;
		context.account.lock();
		persist();
		syncAgent();
		syncPasskeySites();
		syncIdentities();
		void context.clipboard.clear();
		context.show({ name: "locked" });
	};

	const clientKind = () => {
		if (platform.name === "web") return "web";
		if (platform.name === "extension")
			return process.env.PASSKY_TARGET === "safari" ? "safari-extension" : /firefox/i.test(navigator.userAgent) ? "firefox-extension" : "chromium-extension";
		if (/android/i.test(navigator.userAgent)) return "android";
		// An iPad asks for desktop pages and says it is a Mac, but a Mac has no touch screen.
		if (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1)) return "ios";
		if (/win/i.test(navigator.platform)) return "windows";
		if (/mac/i.test(navigator.platform)) return "macos";
		return "linux";
	};

	const context: Context = {
		platform,
		pins: new KdfPins(platform.store),
		anchors: new VaultAnchors(platform.store),
		clipboard: new SecretClipboard(platform),
		settings,
		account: null,
		version,
		compact: platform.compactOnly,

		async updateSettings(changes) {
			const languageChanged = changes.language !== undefined && changes.language !== context.settings.language;
			const formatChanged =
				(changes.dateFormat !== undefined && changes.dateFormat !== context.settings.dateFormat) ||
				(changes.timeFormat !== undefined && changes.timeFormat !== context.settings.timeFormat);
			const focusedName = document.activeElement?.getAttribute("name");
			const formatFocused = formatChanged && (focusedName === "dateFormat" || focusedName === "timeFormat") ? focusedName : null;
			const scrollTop = formatChanged ? root.querySelector("main")?.scrollTop : undefined;
			Object.assign(context.settings, changes);
			await saveSettings(platform.store, context.settings);
			applyTheme();
			if (languageChanged) setLanguage(resolveLanguage(context.settings.language));
			if (formatChanged) {
				setDateFormat(context.settings.dateFormat);
				setTimeFormat(context.settings.timeFormat);
			}
			if (languageChanged || formatChanged) {
				context.show(current);
				if (formatChanged) {
					const main = root.querySelector("main");
					if (main && scrollTop !== undefined) main.scrollTop = scrollTop;
					if (formatFocused) root.querySelector<HTMLElement>(`select[name="${formatFocused}"]`)?.focus();
				}
			}
			idle?.setMinutes(context.settings.autoLockMinutes);
		},

		setAccount(account) {
			if (context.account !== account) void context.account?.signOut().catch(() => undefined);
			if (context.account) context.account.onEntriesChanged = null;
			stopWatchingSync?.();
			// What a local vault takes in from its storage is shown as soon as it is there.
			stopWatchingSync =
				account instanceof LocalAccount
					? account.watchSync(() => {
							const status = account.syncStatus;
							if (status.state !== "synced" || !status.pulled || context.account !== account) return;
							if (current.name === "main" && !document.querySelector("dialog[open]")) context.show(current);
						})
					: null;
			context.account = account;
			// Saved right away, because the browser extension suggests logins from the saved copy and a popup can close at any moment.
			if (account)
				account.onEntriesChanged = () => {
					if (context.account !== account || account.locked) return;
					persist();
					syncPasskeySites();
					syncIdentities();
				};
			if (account instanceof RestAccount && !account.locked) void account.reportClient(clientKind(), version).catch(() => undefined);
			idle?.stop();
			idle = account ? new IdleTimer(context.settings.autoLockMinutes, lockForInactivity) : null;
			if (!account) void context.clipboard.clear();
			persist();
			syncAgent();
			syncPasskeySites();
			syncIdentities();
		},

		show(screen: Screen) {
			for (const dialog of document.querySelectorAll("dialog[open]")) (dialog as HTMLDialogElement).close();
			document.querySelector("[data-menu]")?.remove();
			clearBackLayers();

			const account = context.account;
			if ((screen.name === "main" || screen.name === "locked" || screen.name === "renew") && !account) return context.show({ name: "sign-in" });
			if (screen.name === "renew" && account?.locked) return context.show({ name: "locked" });
			if (screen.name === "renew" && !renewal) return context.show({ name: "main", section: "vault" });
			if (screen.name === "main" && account?.locked) return context.show({ name: "locked" });
			if (screen.name === "main" && screen.section === "transfer" && platform.openInTab) {
				void (async () => {
					await platform.session?.save(account!.snapshot(), Date.now() + context.settings.autoLockMinutes * 60_000);
					await platform.openInTab!("transfer");
				})().catch((caught) => {
					recordError(caught, { where: "Opening the transfer tab" });
					toast(t("errorGeneric"), "error");
				});
				return;
			}
			if (screen.name === "main" && screen.section === "vault" && initialSection) {
				screen = { name: "main", section: initialSection };
				initialSection = undefined;
			}

			current = screen;
			if (screen.name !== "renew") renewal = null;
			if (screen.name !== "main") forgetCopiedPasswords();
			if (account) persist();
			syncAgent();
			syncPasskeySites();
			syncIdentities();
			if (screen.name === "main") syncSignals();

			if (screen.name === "main")
				replace(
					root,
					options.mainView
						? options.mainView(context)
						: saveChannel
							? savePasswordView(context, saveChannel)
							: passkeyChannel
								? passkeyApproval(context, passkeyChannel)
								: autofillRequest
									? autofillPicker(context, autofillRequest)
									: shell(context, screen.section, sections[screen.section](context)),
				);
			else renderAuth(screen.name, restoring);
			if (screen.name === "main" && screen.section === "vault" && pendingSso && account && !account.locked) {
				const offer = pendingSso;
				pendingSso = null;
				queueMicrotask(() => editSso(context, null, () => context.show({ name: "main", section: "vault" }), "", undefined, offer));
			}
			if (screen.name === "main" && screen.section === "vault" && pendingCard && account && !account.locked) {
				const offer = pendingCard;
				pendingCard = null;
				void (async () => {
					const saved = () => account.entries.find((entry) => entry.kind === "card" && entry.id === offer.entryId) ?? null;
					if (offer.entryId !== undefined && !saved()) await account.refresh().catch(() => undefined);
					if (context.account !== account || account.locked) return;
					await editCard(context, saved(), () => context.show({ name: "main", section: "vault" }), "", false, undefined, offer);
				})();
			}
			if (screen.name === "main" && screen.section === "vault" && pendingLogin && account && !account.locked) {
				const offer = pendingLogin;
				pendingLogin = null;
				void (async () => {
					const saved = () => account.entries.find((entry) => entry.kind === "login" && entry.id === offer.entryId) ?? null;
					if (offer.entryId !== undefined && !saved()) await account.refresh().catch(() => undefined);
					if (context.account !== account || account.locked) return;
					editEntry(context, saved(), () => context.show({ name: "main", section: "vault" }), undefined, "", undefined, offer);
				})();
			}
			if (screen.name === "main" && screen.section === "vault" && pendingSshKey && account && !account.locked) {
				pendingSshKey = false;
				queueMicrotask(() => editKeyItem(context, "ssh-key", null, () => context.show({ name: "main", section: "vault" })));
			}
		},

		unlocked(method) {
			const account = context.account;
			if (!account) return;
			if (account instanceof RestAccount) void account.reportClient(clientKind(), version).catch(() => undefined);

			if (method === "password") void platform.biometrics?.renew(account.snapshot()).catch(() => undefined);
			const openingSso = pendingSso !== null || pendingLogin !== null || pendingCard !== null || pendingSshKey;
			context.show({ name: "main", section: "vault" });
			refreshInBackground(account);
			if (method === "password" && !openingSso) context.offerSecurityUpgrade();
		},

		offerSecurityUpgrade() {
			const account = context.account;
			if (!account?.canUpgradeSecurity || passkeyChannel || saveChannel || autofillRequest || options.mainView || offeredUpgrade.has(account)) return;

			offeredUpgrade.add(account);
			upgradeSecurity(context, true);
		},

		async copySecret(text, field) {
			try {
				await context.clipboard.copy(text, context.settings.clipboardClearSeconds);
				toast(
					t("copied", {
						field,
						seconds: context.settings.clipboardClearSeconds,
					}),
				);
				return true;
			} catch {
				toast(t("errorGeneric"), "error");
				return false;
			}
		},
	};

	const signInAgain = (message: string) => {
		context.setAccount(null);
		context.show({ name: "sign-in" });
		toast(message, "error", 6000);
	};

	const renewInBackground = async (account: Account, ended: unknown) => {
		// AutoFill keeps showing the vault it has. The app signs in again the next time it opens.
		if (platform.autofill?.keepsSession) return;
		// A revoked session was ended on purpose, so it takes the master password and second factor again.
		if (sessionRevoked(ended)) return signInAgain(t("sessionRevokedElsewhere"));
		let challenge: SignInChallenge | null;
		try {
			challenge = await account.renewSession();
		} catch {
			if (context.account !== account) return;
			return signInAgain(t("sessionEnded"));
		}
		if (context.account !== account) return;
		if (challenge) {
			renewal = challenge;
			return context.show({ name: "renew" });
		}
		if (current.name === "main" && !document.querySelector("dialog[open]")) context.show(current);
	};

	const refreshInBackground = (account: Account) => {
		void account.refresh().then(
			() => {
				if (context.account === account && current.name === "main" && !document.querySelector("dialog[open]")) context.show(current);
			},
			(caught) => {
				if (context.account === account && sessionEnded(caught)) void renewInBackground(account, caught);
			},
		);
	};

	let checking = false;
	let lastCheck = 0;
	const checkForChanges = async () => {
		const account = context.account;
		// A hidden window checks again when it comes back, which saves battery and data on phones.
		if (checking || document.visibilityState === "hidden" || !(account instanceof RestAccount) || account.locked || current.name !== "main") return;
		checking = true;
		lastCheck = Date.now();
		try {
			const changed = await account.checkForChanges();
			if (changed && context.account === account && current.name === "main" && !document.querySelector("dialog[open]")) context.show(current);
		} catch (caught) {
			if (context.account === account && sessionEnded(caught)) void renewInBackground(account, caught);
		} finally {
			checking = false;
		}
	};
	let lastStorageCheck = 0;
	/**
	 * Brings a local vault up to date, unless it was in the last `after` milliseconds: with its file, which another
	 * window or AutoFill may have changed, and with the storage it syncs with.
	 */
	const checkStorage = (after: number) => {
		const account = context.account;
		if (!(account instanceof LocalAccount) || account.locked || document.visibilityState === "hidden") return;
		if (Date.now() - lastStorageCheck < after) return;
		lastStorageCheck = Date.now();
		void account
			.catchUp()
			.then((changed) => {
				if (changed && context.account === account && current.name === "main" && !document.querySelector("dialog[open]")) context.show(current);
			})
			.catch(() => undefined)
			.then(() => {
				const state = account.syncStatus.state;
				if (state !== "off" && state !== "syncing") void account.syncQuietly();
			});
	};
	const pollLater = () =>
		setTimeout(() => {
			checkStorage(STORAGE_CHECK_EVERY);
			void checkForChanges().finally(pollLater);
		}, nextPollDelay());
	// Desktop windows stay visible behind other windows, so focus counts as coming back too.
	const checkWhenBack = () => {
		if (document.visibilityState !== "visible") return;
		checkStorage(RETURN_CHECK_AFTER);
		if (checkOnReturn(lastCheck)) void checkForChanges();
	};

	const relayout = () => {
		if (current.name === "main" || platform.compactOnly) return;
		const name = current.name;

		if (!context.compact) {
			const needed = neededHeight(root);
			if (needed !== null) fullHeights.set(name, new Map(fullHeights.get(name)).set(formMode(root), needed));
		}
		if ((alwaysCompact() || tooTall(name)) === context.compact) return;
		if (root.querySelector("[data-second-factor], [type=submit][aria-busy=true]") || document.querySelector("dialog[open]")) return;

		restoring = readForm(root);
		try {
			context.show(current);
		} finally {
			restoring = null;
		}
	};

	window.addEventListener("resize", scheduleRelayout);
	document.addEventListener("contextmenu", blockContextMenu);
	if (platform.windowControls && !document.querySelector("[data-title-bar]")) {
		document.documentElement.classList.add("has-title-bar");
		root.before(titleBar(platform.windowControls));
	}
	if (platform.name === "app") {
		document.addEventListener("keydown", (event) => {
			if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || document.querySelector("dialog[open]")) return;
			const key = event.key.toLowerCase();
			if (key === "l" && context.account && !context.account.locked) {
				event.preventDefault();
				lockForInactivity();
			} else if (key === "n" && current.name === "main") {
				event.preventDefault();
				if (current.section !== "vault") context.show({ name: "main", section: "vault" });
				root.querySelector<HTMLButtonElement>("[data-add-item]")?.click();
			}
		});
	}
	darkScheme.addEventListener("change", applyTheme);
	applyTheme();

	const restored = await restoreSession(platform);
	if (!restored) {
		context.show({ name: "sign-in" });
	} else {
		context.setAccount(restored);
		context.show(restored.locked ? { name: "locked" } : { name: "main", section: "vault" });
		if (!restored.locked) refreshInBackground(restored);
	}

	if (platform.sshAgent) {
		const agent = platform.sshAgent;
		void agent.attach((prompt) => showAgentPrompt(agent, prompt)).catch(() => undefined);
		setInterval(syncAgent, 3_000);
	}

	if (platform.session) {
		for (const event of ["pointerdown", "keydown"]) window.addEventListener(event, persistOnActivity, { passive: true });
		document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && persist());
		setInterval(persist, 15_000);
	}
	document.addEventListener("visibilitychange", checkWhenBack);
	window.addEventListener("focus", checkWhenBack);
	pollLater();

	watchForUpdates(platform, context.settings);

	platform.backButton?.(() => {
		if (closeTopLayer()) return true;
		if (current.name === "main" && current.section !== "vault") return (context.show({ name: "main", section: "vault" }), true);
		if (current.name === "register") return (context.show({ name: "sign-in" }), true);
		return false;
	});

	return context;
}

async function restoreSession(platform: Platform) {
	const stored = await platform.session?.load().catch((caught: unknown) => (recordError(caught, { where: "Loading the saved session" }), null));
	if (!stored) return null;

	try {
		const account = await restore(stored.snapshot as AccountSnapshot, platform.securityKeys, new VaultAnchors(platform.store), platform.vaults);
		if (stored.lockAt <= Date.now()) account.lock();
		return account;
	} catch (caught) {
		recordError(caught, { where: "Restoring the saved session" });
		await platform.session?.clear().catch(() => undefined);
		return null;
	}
}
