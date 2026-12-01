import type {
  PasskeyAssertion,
  PasskeyCreationOptions,
  PasskeyRegistration,
  PasskeyRequestOptions,
} from "../core/passkey.ts";

export type PasskeyRequest =
  | { kind: "create"; options: PasskeyCreationOptions }
  | { kind: "get"; options: PasskeyRequestOptions; conditional?: boolean };

export type PasskeyAnswer =
  | { status: "ok"; response: PasskeyRegistration | PasskeyAssertion }
  | { status: "fallback" }
  | { status: "error"; name: string; message: string };

export const PAGE_SOURCE = "passky-passkey-page";
export const BRIDGE_SOURCE = "passky-passkey-bridge";
export const REQUEST_PORT = "passky-passkey-request";
export const WINDOW_PORT = "passky-passkey-window";
export const POPUP_PORT = "passky-passkey-popup";
export const PASSKEY_SITES_KEY = "passky-passkey-sites";
export const PASSKEY_SCRIPTS = [
  "passky-passkey-page",
  "passky-passkey-bridge",
] as const;
export const PASSKEY_ORIGINS = ["https://*/*", "http://localhost/*"];
