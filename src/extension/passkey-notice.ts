import type { ExtensionApi } from "../platform/extension-api.ts";
import { brandMark } from "./brand-mark.ts";
import { SSO_THEME_KEY } from "./sso-capture.ts";

const SHOWN_FOR = 8_000;

const styles =
	":host{all:initial;color-scheme:light;--surface:#fff;--text:#111827;--muted:#64748b;--border:#e2e8f0;--hover:#f1f5f9;--shadow:#0f172a24;--primary:#4f46e5}:host([data-theme=dark]){color-scheme:dark;--surface:#171f2d;--text:#f8fafc;--muted:#a5b1c2;--border:#354153;--hover:#263244;--shadow:#0008;--primary:#a5b4fc}article{box-sizing:border-box;display:flex;align-items:center;gap:12px;width:min(360px,calc(100vw - 32px));padding:14px 14px 14px 16px;border:1px solid var(--border);border-radius:16px;background:var(--surface);color:var(--text);box-shadow:0 18px 48px var(--shadow);font:14px/1.45 system-ui,-apple-system,sans-serif}.mark{display:grid;width:30px;height:30px;flex:none;place-items:center;border-radius:9px;background:#e8edff}.mark svg{display:block;width:100%;height:100%}.copy{min-width:0;flex:1}h2{margin:0;font-size:14px;font-weight:650;overflow-wrap:anywhere}p{margin:2px 0 0;color:var(--muted);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}button{flex:none;min-height:32px;padding:6px 10px;border:0;border-radius:8px;background:transparent;color:var(--muted);font:500 12px system-ui,-apple-system,sans-serif;cursor:pointer}button:hover{background:var(--hover);color:var(--text)}button:focus-visible{outline:2px solid var(--primary);outline-offset:2px}";

const message = (api: ExtensionApi, key: string, fallback: string) => {
	try {
		return api.i18n?.getMessage(key) || fallback;
	} catch {
		return fallback;
	}
};

/** Tells the person that Passky saved a passkey the website asked for after a password sign-in. */
export async function showPasskeyNotice(api: ExtensionApi, account: string, scope: Window & typeof globalThis = window): Promise<void> {
	const document = scope.document;
	if (!document.documentElement) return;
	let theme: unknown;
	try {
		theme = (await api.storage.local.get(SSO_THEME_KEY))[SSO_THEME_KEY];
	} catch {
		theme = undefined;
	}
	const dark = theme === "dark" || (theme !== "light" && scope.matchMedia?.("(prefers-color-scheme: dark)").matches === true);

	const element = document.createElement("div");
	element.dataset.theme = dark ? "dark" : "light";
	for (const [name, value] of [
		["position", "fixed"],
		["right", "16px"],
		["bottom", "16px"],
		["z-index", "2147483647"],
	])
		element.style.setProperty(name!, value!, "important");
	const shadow = element.attachShadow({ mode: "closed" });
	const style = document.createElement("style");
	style.textContent = styles;
	const card = document.createElement("article");
	card.setAttribute("role", "status");
	const mark = document.createElement("span");
	mark.className = "mark";
	mark.append(brandMark());
	const copy = document.createElement("div");
	copy.className = "copy";
	const title = document.createElement("h2");
	title.textContent = message(api, "passkeyUpgraded", "Passkey saved in Passky");
	const detail = document.createElement("p");
	detail.textContent = account ? `${account}, ${scope.location.hostname}` : scope.location.hostname;
	copy.append(title, detail);
	const close = document.createElement("button");
	close.type = "button";
	close.textContent = message(api, "noticeClose", "Close");
	close.addEventListener("click", () => element.remove());
	card.append(mark, copy, close);
	shadow.append(style, card);
	document.documentElement.append(element);
	scope.setTimeout(() => element.remove(), SHOWN_FOR);
}
