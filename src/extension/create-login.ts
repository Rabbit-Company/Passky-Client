import { siteDomain } from "../core/site-domain.ts";
import type { Page } from "../core/site-match.ts";
import type { ExtensionApi } from "../platform/extension-api.ts";
import { fillSignup, type SignupFillOutcome } from "../platform/fill-signup.ts";

const REQUEST_PREFIX = "passky-create-request-";
const CREATED_PREFIX = "passky-created-login-";
const MAX_AGE = 15 * 60_000;

/** What the sign-up page told about the new account. It never holds a password. */
export interface CreateLoginRequest {
	id: string;
	host: string;
	website: string;
	username: string;
	email: string;
	/** Which of the two the form asks for. Empty when Passky could not tell. */
	asks: ("username" | "email")[];
	/** The longest password the website accepts. */
	maxLength: number;
	at: number;
	windowId?: number;
}

type CreatedLogin = { entryId: number; site: string; at: number };

export interface CreateLoginChannel {
	load(): Promise<CreateLoginRequest | null>;
	/** Remembers which login belongs to this sign-up, so a change made on the website updates it. */
	saved(entryId: number): Promise<void>;
	fill(username: string, email: string, password: string): Promise<SignupFillOutcome | "failed">;
	close(): void;
}

const fresh = (at: unknown): boolean => typeof at === "number" && at <= Date.now() && Date.now() - at < MAX_AGE;

export async function openCreateLogin(
	api: ExtensionApi,
	tabId: number,
	page: Page,
	form: Pick<CreateLoginRequest, "username" | "email" | "asks" | "maxLength">,
): Promise<boolean> {
	const key = `${REQUEST_PREFIX}${tabId}`;
	const earlier = (await api.storage.session.get(key))[key] as Partial<CreateLoginRequest> | undefined;
	if (typeof earlier?.windowId === "number") await api.windows.remove(earlier.windowId).catch(() => undefined);

	const request: CreateLoginRequest = { id: crypto.randomUUID(), host: page.host, website: siteDomain(page.host), ...form, at: Date.now() };
	await api.storage.session.set({ [key]: request });
	const opened = await api.windows
		.create({ url: api.runtime.getURL(`index.html?view=create&request=${tabId}.${request.id}`), type: "popup", width: 480, height: 680, focused: true })
		.catch(() => null);
	if (opened?.id === undefined) {
		await api.storage.session.remove(key);
		return false;
	}
	const current = (await api.storage.session.get(key))[key] as Partial<CreateLoginRequest> | undefined;
	if (current?.id === request.id) await api.storage.session.set({ [key]: { ...request, windowId: opened.id } });
	return true;
}

export function createLoginChannel(api: ExtensionApi, reference: string, close: () => void = () => window.close()): CreateLoginChannel {
	const [, tab = "", id = ""] = /^(\d+)\.([\da-f-]{36})$/i.exec(reference) ?? [];
	const tabId = Number(tab);
	const key = `${REQUEST_PREFIX}${tabId}`;
	let request: CreateLoginRequest | null = null;
	const current = async () => {
		const stored = id ? ((await api.storage.session.get(key))[key] as CreateLoginRequest | undefined) : undefined;
		return stored?.id === id ? stored : null;
	};

	return {
		async load() {
			const stored = await current();
			return (request = stored && fresh(stored.at) ? stored : null);
		},
		async saved(entryId) {
			if (request) await api.storage.session.set({ [`${CREATED_PREFIX}${tabId}`]: { entryId, site: request.website, at: Date.now() } satisfies CreatedLogin });
		},
		async fill(username, email, password) {
			if (!request) return "failed";
			const [result] = await api.scripting
				.executeScript({ target: { tabId }, func: fillSignup as never, args: [username, password, request.host, email] })
				.catch(() => []);
			return (result?.result as SignupFillOutcome | undefined) ?? "failed";
		},
		close() {
			void current()
				.then((stored) => (stored ? api.storage.session.remove(key) : undefined))
				.catch(() => undefined)
				.finally(close);
		},
	};
}

/** The login that Passky created in this tab for this website, or null. */
export async function createdLogin(api: ExtensionApi, tabId: number, site: string): Promise<number | null> {
	const key = `${CREATED_PREFIX}${tabId}`;
	const stored = (await api.storage.session.get(key))[key] as Partial<CreatedLogin> | undefined;
	return stored?.site === site && fresh(stored.at) && Number.isSafeInteger(stored.entryId) ? stored.entryId! : null;
}

export async function forgetCreatedLogin(api: ExtensionApi, tabId: number): Promise<void> {
	await api.storage.session.remove(`${CREATED_PREFIX}${tabId}`);
}
