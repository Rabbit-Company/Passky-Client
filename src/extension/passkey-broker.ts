import { rpIdFor, type PasskeyCreationOptions } from "../core/passkey.ts";
import { readSignal, type PasskeySignal } from "../core/passkey-signals.ts";
import type { ExtensionApi, ExtensionPort } from "../platform/extension-api.ts";
import { PASSKEY_SITES_KEY, POPUP_PORT, REQUEST_PORT, WINDOW_PORT, type PageRequest, type PasskeyAnswer, type PasskeyRequest } from "./passkey-messages.ts";

interface Pending {
	port: ExtensionPort;
	request: PasskeyRequest;
	origin: string;
	tabId?: number;
	windowId?: number;
	window?: ExtensionPort;
}

const FALLBACK: PasskeyAnswer = { status: "fallback" };

const isText = (value: unknown): value is string => typeof value === "string";
const descriptors = (value: unknown) => value === undefined || (Array.isArray(value) && value.every((item) => item && isText(item.id)));

/** A passkey request or an update from a website about its passkeys, as the page sends them. */
export function validPageRequest(value: unknown): value is PageRequest {
	const request = value as { kind?: unknown; rpId?: unknown; signal?: unknown } | null;
	if (request?.kind === "signal") return isText(request.rpId) && request.rpId.length <= 253 && readSignal(request.signal) !== null;
	return validRequest(value);
}

export function validRequest(value: unknown): value is PasskeyRequest {
	const request = value as {
		kind?: unknown;
		conditional?: unknown;
		options?: Record<string, unknown>;
	} | null;
	const options = request?.options;
	if (!options || !isText(options.challenge)) return false;

	if (request.kind === "get")
		return (
			(options.rpId === undefined || isText(options.rpId)) &&
			descriptors(options.allowCredentials) &&
			(request.conditional === undefined || typeof request.conditional === "boolean")
		);
	if (request.kind !== "create") return false;

	if (request.conditional !== undefined && typeof request.conditional !== "boolean") return false;
	const rp = options.rp as { id?: unknown } | undefined;
	const user = options.user as { id?: unknown; name?: unknown } | undefined;
	return (
		!!rp &&
		(rp.id === undefined || isText(rp.id)) &&
		!!user &&
		isText(user.id) &&
		isText(user.name) &&
		descriptors(options.excludeCredentials) &&
		Array.isArray(options.pubKeyCredParams ?? [])
	);
}

function originOf(url: string | undefined): string | null {
	try {
		return url ? new URL(url).origin : null;
	} catch {
		return null;
	}
}

function validAnswer(value: unknown): PasskeyAnswer {
	const answer = value as {
		status?: unknown;
		name?: unknown;
		message?: unknown;
		response?: unknown;
	} | null;
	if (answer?.status === "ok" && answer.response && typeof answer.response === "object") return answer as PasskeyAnswer;
	if (answer?.status === "error" && isText(answer.name) && isText(answer.message)) return { status: "error", name: answer.name, message: answer.message };
	return FALLBACK;
}

/** Answers a conditional create without a window, see passkey-upgrade.ts. */
export type PasskeyUpgrade = (options: PasskeyCreationOptions, origin: string, rpId: string, tabId: number | undefined) => Promise<PasskeyAnswer>;

/** Takes in an update a website gave about its own passkeys, see passkey-signals.ts. */
export type PasskeySignals = (rpId: string, signal: PasskeySignal) => Promise<void>;

export function passkeyBroker(api: ExtensionApi, upgrade?: PasskeyUpgrade, signals?: PasskeySignals): void {
	const pending = new Map<string, Pending>();
	const waiting = new Map<number, string>();
	const extensionOrigin = api.runtime.getURL("");
	let counter = 0;

	const finish = (id: string, answer: PasskeyAnswer) => {
		const item = pending.get(id);
		if (!item) return;
		pending.delete(id);
		if (item.tabId !== undefined && waiting.get(item.tabId) === id) waiting.delete(item.tabId);
		try {
			item.port.postMessage(answer);
		} catch {
			return;
		}
		if (item.windowId !== undefined) void api.windows.remove(item.windowId).catch(() => undefined);
	};

	const accept = async (port: ExtensionPort, message: unknown) => {
		const { request, origin } = (message ?? {}) as {
			request?: unknown;
			origin?: unknown;
		};
		const sender = originOf(port.sender?.url);
		if (!sender || origin !== sender || port.sender?.frameId !== 0 || !validPageRequest(request)) return port.postMessage(FALLBACK);

		let rpId: string;
		try {
			rpId = rpIdFor(sender, request.kind === "signal" ? request.rpId : request.kind === "get" ? request.options.rpId : request.options.rp.id);
		} catch {
			return port.postMessage(FALLBACK);
		}

		if (request.kind === "signal") {
			// The page needs no answer, and gets it before Passky saves anything.
			port.postMessage(FALLBACK);
			if (signals && rpId === request.rpId) await signals(rpId, readSignal(request.signal)!).catch(() => undefined);
			return;
		}

		if (request.kind === "create" && request.conditional) {
			const answer = upgrade ? await upgrade(request.options, sender, rpId, port.sender?.tab?.id).catch(() => FALLBACK) : FALLBACK;
			try {
				port.postMessage(answer);
			} catch {
				// The page went away meanwhile.
			}
			return;
		}

		if (request.kind === "get") {
			const sites = (await api.storage.session.get(PASSKEY_SITES_KEY))[PASSKEY_SITES_KEY];
			if (!Array.isArray(sites) || !sites.includes(rpId)) return port.postMessage(FALLBACK);
		}

		counter += 1;
		const id = `${Date.now()}-${counter}`;
		const item: Pending = {
			port,
			request,
			origin: sender,
			tabId: port.sender?.tab?.id,
		};
		pending.set(id, item);
		port.onDisconnect.addListener(() => {
			if (!pending.has(id)) return;
			pending.delete(id);
			if (item.tabId !== undefined && waiting.get(item.tabId) === id) waiting.delete(item.tabId);
			if (item.windowId !== undefined) void api.windows.remove(item.windowId).catch(() => undefined);
		});

		if (request.kind === "get" && request.conditional) {
			if (item.tabId === undefined) return finish(id, FALLBACK);
			waiting.set(item.tabId, id);
			return;
		}

		for (const [other, earlier] of pending)
			if (other !== id && item.tabId !== undefined && earlier.tabId === item.tabId && waiting.get(item.tabId) !== other) finish(other, FALLBACK);

		const opened = await api.windows
			.create({
				url: api.runtime.getURL(`index.html?view=passkey&request=${id}`),
				type: "popup",
				width: 480,
				height: 640,
				focused: true,
			})
			.catch(() => null);
		if (!opened?.id) return finish(id, FALLBACK);
		if (!pending.has(id)) return void api.windows.remove(opened.id).catch(() => undefined);
		item.windowId = opened.id;
	};

	const serveWindow = (port: ExtensionPort) => {
		if (!port.sender?.url?.startsWith(extensionOrigin)) return port.disconnect();

		port.onMessage.addListener((message) => {
			const { type, id, answer } = (message ?? {}) as {
				type?: unknown;
				id?: unknown;
				answer?: unknown;
			};
			if (!isText(id)) return;
			const item = pending.get(id);
			if (type === "hello") {
				if (!item) return port.postMessage({ type: "gone" });
				item.window = port;
				port.postMessage({
					type: "request",
					request: item.request,
					origin: item.origin,
				});
			} else if (type === "answer" && item?.window === port) {
				finish(id, validAnswer(answer));
			}
		});
		port.onDisconnect.addListener(() => {
			for (const [id, item] of pending) if (item.window === port) finish(id, FALLBACK);
		});
	};

	const servePopup = (port: ExtensionPort) => {
		if (!port.sender?.url?.startsWith(extensionOrigin) || port.sender.tab) return port.disconnect();

		port.onMessage.addListener((message) => {
			const { type, tabId, id, answer } = (message ?? {}) as {
				type?: unknown;
				tabId?: unknown;
				id?: unknown;
				answer?: unknown;
			};
			if (type === "waiting" && typeof tabId === "number") {
				const waitingId = waiting.get(tabId);
				const item = waitingId ? pending.get(waitingId) : undefined;
				port.postMessage({
					type: "waiting",
					waiting: item ? { id: waitingId, request: item.request, origin: item.origin } : null,
				});
			} else if (type === "answer" && isText(id) && [...waiting.values()].includes(id)) {
				finish(id, validAnswer(answer));
			}
		});
	};

	api.runtime.onConnect.addListener((port) => {
		if (port.name === REQUEST_PORT) {
			let received = false;
			port.onMessage.addListener((message) => {
				if (received) return;
				received = true;
				void accept(port, message);
			});
		} else if (port.name === WINDOW_PORT) serveWindow(port);
		else if (port.name === POPUP_PORT) servePopup(port);
	});

	api.windows.onRemoved.addListener((windowId) => {
		for (const [id, item] of pending) if (item.windowId === windowId) finish(id, FALLBACK);
	});
}
