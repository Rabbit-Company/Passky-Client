import type { ExtensionApi } from "../platform/extension-api.ts";
import { showPasskeyNotice } from "./passkey-notice.ts";
import { BRIDGE_SOURCE, PAGE_SOURCE, REQUEST_PORT, type PasskeyAnswer } from "./passkey-messages.ts";

const KEEP_ALIVE = 20_000;

export function installPasskeyBridge(api: ExtensionApi, scope: Window & typeof globalThis = window): void {
	const open = new Map<string, () => void>();

	scope.addEventListener("message", (event: MessageEvent) => {
		if (event.source !== scope || event.data?.source !== PAGE_SOURCE) return;
		if (typeof event.data.cancel === "string") return open.get(event.data.cancel)?.();
		if (typeof event.data.id !== "string") return;

		const id = event.data.id as string;
		let answered = false;
		const reply = (answer: PasskeyAnswer) => {
			if (answered) return;
			answered = true;
			scope.postMessage({ source: BRIDGE_SOURCE, id, answer }, scope.location.origin);
		};

		const port = api.runtime.connect({ name: REQUEST_PORT });
		const keepAlive = setInterval(() => port.postMessage({ ping: true }), KEEP_ALIVE);
		const close = () => {
			clearInterval(keepAlive);
			open.delete(id);
			port.disconnect();
		};
		open.set(id, close);
		const request = event.data.request as { kind?: unknown; conditional?: unknown; options?: { user?: { name?: unknown } } } | undefined;
		const upgrade = request?.kind === "create" && request.conditional === true;
		port.onMessage.addListener((answer) => {
			reply(answer as PasskeyAnswer);
			close();
			if (upgrade && (answer as PasskeyAnswer | null)?.status === "ok") {
				const name = request.options?.user?.name;
				void showPasskeyNotice(api, typeof name === "string" ? name.slice(0, 100) : "", scope).catch(() => undefined);
			}
		});
		port.onDisconnect.addListener(() => {
			clearInterval(keepAlive);
			open.delete(id);
			reply({ status: "fallback" });
		});
		port.postMessage({
			request: event.data.request,
			origin: scope.location.origin,
		});
	});
}
