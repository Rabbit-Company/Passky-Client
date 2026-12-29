import type { SavePasswordChannel } from "../ui/views/save-password.ts";
import type { ErrorStore } from "../core/error-log.ts";
import type { PasskeyChannel } from "../ui/views/passkey-approval.ts";
import type { SecurityKeys } from "../core/account.ts";
import type { ExportFile } from "../core/exporters.ts";
import type { PasskeyAnswer, PasskeyRequest } from "../extension/passkey-messages.ts";
import type { FillOutcome } from "./fill.ts";
import type { BrowserHelp, BrowserHelpAction } from "../extension/browser-help.ts";
import type { CardFill } from "./fill-card.ts";
import type { IdentityFill, IdentityFillOutcome } from "./fill-identity.ts";
import type { KeyValueStore } from "./storage.ts";
import type { BreachLookup } from "../core/breach.ts";
import type { VaultFiles } from "../core/vault-files.ts";
import type { VaultFolders } from "../core/vault-storage.ts";
import type { S3Send } from "../vault-sync/index.ts";

export interface SessionStore {
	load(): Promise<{ snapshot: unknown; lockAt: number } | null>;
	save(snapshot: unknown, lockAt: number): Promise<void>;
	clear(): Promise<void>;
}

export interface BrowserTab {
	url: string;
	fill(username: string, password: string, expectedHost: string, code?: string, email?: string): Promise<FillOutcome>;
	hasCardFields?(): Promise<boolean>;
	fillCard?(card: CardFill, expectedHost: string): Promise<FillOutcome>;
	hasIdentityFields?(): Promise<boolean>;
	fillIdentity?(identity: IdentityFill, expectedHost: string): Promise<IdentityFillOutcome>;
	hasSshPublicKeyField?(): Promise<boolean>;
	fillSshPublicKey?(publicKey: string, expectedHost: string): Promise<"filled" | "no-fields" | "wrong-page">;
}

export interface SshAgentStatus {
	available: boolean;
	running: boolean;
	socket: string | null;
	configured: boolean;
	needsConfig: boolean;
	pageant: "running" | "in-use" | "failed" | null;
	sandboxed: boolean;
	keys: number;
	error: string | null;
	configLine: string | null;
}

export interface SshAgentPrompt {
	id: number;
	key: string;
	fingerprint: string;
	program: string | null;
}

export interface SshAgentKey {
	id: number;
	name: string;
	privateKey: string;
	passphrase: string;
}

export interface SshAgent {
	status(): Promise<SshAgentStatus>;
	setKeys(keys: SshAgentKey[]): Promise<number[]>;
	attach(onPrompt: (prompt: SshAgentPrompt) => void): Promise<void>;
	answer(id: number, allow: boolean, remember: boolean): Promise<void>;
	setup(enable: boolean): Promise<SshAgentStatus>;
}

export type BiometricMethod = "fingerprint" | "windows-hello" | "touch-id" | "android" | "face-id" | "ios-touch-id";

export interface BiometricStatus {
	available: boolean;
	enrolled: boolean;
	method: BiometricMethod;
	enabled: boolean;
	unlockable: boolean;
	expiresAt: number | null;
}

export interface BiometricProgress {
	kind: "touch" | "retry" | "no-match";
	attemptsLeft: number;
}

export class BiometricError extends Error {
	constructor(readonly reason: string) {
		super(reason);
		this.name = "BiometricError";
	}
}

/** What the system prompt says the fingerprint is for: opening the vault, or showing something sensitive in an open one. */
export type BiometricPurpose = "unlock" | "confirm";

export interface Biometrics {
	method: BiometricMethod;
	status(): Promise<BiometricStatus>;
	enable(snapshot: unknown, onProgress: (progress: BiometricProgress) => void): Promise<void>;
	unlock(onProgress: (progress: BiometricProgress) => void, purpose: BiometricPurpose): Promise<unknown>;
	renew(snapshot: unknown): Promise<void>;
	cancel(): Promise<void>;
	disable(): Promise<void>;
}

export interface WaitingPasskey {
	origin: string;
	request: Extract<PasskeyRequest, { kind: "get" }>;
	answer(answer: PasskeyAnswer): void;
}

export interface PermissionToggle {
	enabled(): Promise<boolean>;
	enable(): Promise<boolean>;
	disable(): Promise<void>;
}

export interface SsoDetection extends PermissionToggle {
	ignoredSites(): Promise<string[]>;
	forgetSite(site: string): Promise<void>;
	/** What Passky may do on websites while the help is on. */
	actions(): Promise<BrowserHelp>;
	setAction(action: BrowserHelpAction, on: boolean): Promise<void>;
}

export interface PasskeyProvider extends PermissionToggle {
	remember(sites: string[]): Promise<void>;
}

/** A login or passkey the system lists for its website, so it can suggest Passky before Passky opens. */
export interface CredentialIdentity {
	kind: "password" | "passkey";
	/** The entry it comes from. */
	id: string;
	domain: string;
	userName: string;
	credentialId?: string;
	userHandle?: string;
}

export interface CredentialIdentities {
	replace(identities: CredentialIdentity[]): Promise<void>;
}

export interface BackgroundClipboard extends PermissionToggle {
	schedule(text: string, seconds: number): Promise<void>;
}

export interface WindowControls {
	minimize(): Promise<void>;
	toggleMaximize(): Promise<void>;
	close(): Promise<void>;
	isMaximized(): Promise<boolean>;
}

export interface AutofillRequest {
	package: string | null;
	label?: string | null;
	domain: string | null;
	/** The account field takes an email and not a username. */
	asksEmail?: boolean;
	/** iOS asks for a verification code (TOTP) and not for a login. */
	oneTimeCode?: boolean;
	/** The login the person tapped among the suggestions above the keyboard, by entry id. */
	entryId?: string | null;
}

export interface AppAutofill {
	request(): Promise<AutofillRequest | null>;
	fill(username: string, password: string): Promise<void>;
	/** Fills a verification code, where the system can take one. */
	fillCode?(code: string): Promise<void>;
	/** A login the system offers to keep in Passky. */
	savePassword?(): Promise<SavePasswordChannel | null>;
	/** Uses the session the app saved as it is: never starts a new one and never signs out. */
	keepsSession?: boolean;
	enabled(): Promise<boolean>;
	setup(): Promise<void>;
}

export interface AppUpdate {
	version: string;
	current: string;
	notes: string | null;
	installable: boolean;
}

export interface UpdateProgress {
	downloaded: number;
	total: number | null;
}

export interface Updater {
	check(): Promise<AppUpdate | null>;
	install(onProgress: (progress: UpdateProgress) => void): Promise<void>;
}

export interface Platform {
	name: "app" | "web" | "extension";
	store: KeyValueStore;
	/**
	 * Copies text. With `clearAfterSeconds` the text is a secret that Passky clears again: where the system can, it is
	 * kept out of clipboard history and off other devices, and leaves the clipboard by itself after that time.
	 */
	copy(text: string, clearAfterSeconds?: number): Promise<void>;
	clearClipboard(expected: string): Promise<void>;
	backgroundClipboard: BackgroundClipboard | null;
	openUrl(url: string): Promise<void>;
	saveFile(file: ExportFile): Promise<void>;
	securityKeys: SecurityKeys | null;
	session: SessionStore | null;
	/**
	 * The local vaults of this device, or null where Passky keeps none. A browser keeps them only as copies of what
	 * a storage holds, see `VaultFiles.needsStorage`.
	 */
	vaults: VaultFiles | null;
	/**
	 * Sends the requests of a local vault's sync to its storage, or null where the `fetch` of the page does. The app
	 * sends them itself, so a bucket needs no setup that lets a page in.
	 */
	storageSend: S3Send | null;
	/**
	 * The folders a local vault can sync through, with a program such as Dropbox or Syncthing carrying the file to
	 * the other devices. Null where Passky can not keep hold of a file outside its own folder: in browsers, on
	 * phones and in the sandboxes of the Mac App Store, Flatpak and Snap.
	 */
	vaultFolders: VaultFolders | null;
	/**
	 * Asks the browser to let Passky reach the storage at this address, and tells whether it may. Has to be called
	 * while the person clicks. Null where nothing has to be asked.
	 */
	allowStorage: ((endpoint: string) => Promise<boolean>) | null;
	currentTab(): Promise<BrowserTab | null>;
	sshAgent: SshAgent | null;
	biometrics: Biometrics | null;
	compactOnly: boolean;
	openInTab: ((section?: "transfer") => Promise<void>) | null;
	setWindowTheme: ((theme: "light" | "dark" | null) => Promise<void>) | null;
	backButton: ((handler: () => boolean) => void) | null;
	autofill: AppAutofill | null;
	passkeyRequest: (() => Promise<PasskeyChannel | null>) | null;
	windowControls: WindowControls | null;
	passkeyProvider: PasskeyProvider | null;
	credentialIdentities: CredentialIdentities | null;
	/**
	 * Takes the website updates about passkeys that the phone noted while the vault was closed, as the text the phone
	 * wrote, and removes them. See src/core/passkey-signals.ts.
	 */
	passkeySignals: (() => Promise<string | null>) | null;
	/** Asks Have I Been Pwned about passwords seen in data breaches, or null where the vault does not check them. */
	breachLookup: BreachLookup | null;
	ssoDetection: SsoDetection | null;
	waitingPasskey: (() => Promise<WaitingPasskey | null>) | null;
	updater: Updater | null;
	/** Memory shared by every window, so the error log shows errors from all of them. */
	errorStore: ErrorStore | null;
	/**
	 * Whether this build may sell Premium and redeem license keys. Apple allows neither in apps from the App Store, so
	 * the iOS app, the Mac App Store app and the Safari extension only show the plan the account has.
	 */
	premiumSales: boolean;
}
