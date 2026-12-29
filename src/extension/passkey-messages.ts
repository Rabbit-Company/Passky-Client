import type { PasskeyAssertion, PasskeyCreationOptions, PasskeyRegistration, PasskeyRequestOptions } from "../core/passkey.ts";
import type { PasskeySignal } from "../core/passkey-signals.ts";

/** A conditional create is the passkey a website asks for right after a password sign-in. */
export type PasskeyRequest =
	{ kind: "create"; options: PasskeyCreationOptions; conditional?: boolean } | { kind: "get"; options: PasskeyRequestOptions; conditional?: boolean };

/** An update a website gives about its own passkeys. It needs no answer. */
export type PasskeySignalRequest = { kind: "signal"; rpId: string; signal: PasskeySignal };

/** What the page sends to Passky. */
export type PageRequest = PasskeyRequest | PasskeySignalRequest;

export type PasskeyAnswer =
	{ status: "ok"; response: PasskeyRegistration | PasskeyAssertion } | { status: "fallback" } | { status: "error"; name: string; message: string };

export const PAGE_SOURCE = "passky-passkey-page";
export const BRIDGE_SOURCE = "passky-passkey-bridge";
export const REQUEST_PORT = "passky-passkey-request";
export const WINDOW_PORT = "passky-passkey-window";
export const POPUP_PORT = "passky-passkey-popup";
export const PASSKEY_SITES_KEY = "passky-passkey-sites";
export const PASSKEY_SCRIPTS = ["passky-passkey-page", "passky-passkey-bridge"] as const;
export const PASSKEY_ORIGINS = ["https://*/*", "http://localhost/*"];
