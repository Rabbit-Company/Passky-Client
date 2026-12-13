import { brandMark } from "./brand-mark.ts";

let shown: HTMLElement | null = null;

/** Whether an offer is on the page already, because they all use the same corner. */
export const offerShown = (): boolean => shown?.isConnected === true;

export function saveOffer(options: { theme: "light" | "dark"; title: string; detail: string; save: string; dismiss: string; never: string }): {
	element: HTMLElement;
	save: HTMLButtonElement;
	dismiss: HTMLButtonElement;
	never: HTMLButtonElement;
} {
	const element = document.createElement("div");
	element.dataset.theme = options.theme;
	element.style.setProperty("position", "fixed");
	element.style.setProperty("right", "16px");
	element.style.setProperty("bottom", "16px");
	element.style.setProperty("z-index", "2147483647");
	const shadow = element.attachShadow({ mode: "closed" });
	const style = document.createElement("style");
	style.textContent =
		":host{all:initial;color-scheme:light;--surface:#fff;--text:#111827;--muted:#64748b;--border:#e2e8f0;--hover:#f1f5f9;--shadow:#0f172a24;--primary:#4f46e5;--primary-hover:#4338ca}:host([data-theme=dark]){color-scheme:dark;--surface:#171f2d;--text:#f8fafc;--muted:#a5b1c2;--border:#354153;--hover:#263244;--shadow:#0008;--primary:#6366f1;--primary-hover:#818cf8}article{box-sizing:border-box;width:min(360px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;padding:20px;border:1px solid var(--border);border-radius:16px;background:var(--surface);color:var(--text);box-shadow:0 18px 48px var(--shadow);font:14px/1.5 system-ui,-apple-system,sans-serif}header{display:flex;align-items:center;gap:9px;margin-bottom:16px}.mark{display:grid;width:30px;height:30px;flex:none;place-items:center;border-radius:9px;background:var(--primary);color:#fff;font-size:17px;font-weight:750;line-height:1}.brand{color:var(--muted);font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase}h2{margin:0;color:var(--text);font-size:17px;font-weight:650;line-height:1.35;letter-spacing:-.02em;overflow-wrap:anywhere}p{margin:8px 0 0;color:var(--muted);font-size:13px;line-height:1.5;overflow-wrap:anywhere}.primary{display:block;width:100%;min-height:42px;margin-top:20px;padding:9px 14px;border:1px solid var(--primary);border-radius:10px;background:var(--primary);color:#fff;font:600 14px system-ui,-apple-system,sans-serif;cursor:pointer;transition:background .15s ease}.primary:hover{background:var(--primary-hover);border-color:var(--primary-hover)}.choices{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:7px}.choices button{min-height:34px;padding:6px 8px;border:0;border-radius:8px;background:transparent;color:var(--muted);font:500 12px system-ui,-apple-system,sans-serif;cursor:pointer;text-align:center}.choices button:hover{background:var(--hover);color:var(--text)}button:focus-visible{outline:2px solid var(--primary);outline-offset:2px}button:disabled{opacity:.55;cursor:wait}@media(prefers-reduced-motion:reduce){.primary{transition:none}}";
	style.textContent += ".mark{background:#e8edff}.mark svg{display:block;width:100%;height:100%}";
	const card = document.createElement("article");
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-label", options.title);
	const header = document.createElement("header");
	const mark = document.createElement("span");
	mark.className = "mark";
	mark.append(brandMark());
	const brand = document.createElement("span");
	brand.className = "brand";
	brand.textContent = "Passky";
	header.append(mark, brand);
	const title = document.createElement("h2");
	title.textContent = options.title;
	const detail = document.createElement("p");
	detail.textContent = options.detail;
	const save = document.createElement("button");
	save.type = "button";
	save.className = "primary";
	save.textContent = options.save;
	const choices = document.createElement("div");
	choices.className = "choices";
	const dismiss = document.createElement("button");
	dismiss.type = "button";
	dismiss.textContent = options.dismiss;
	const never = document.createElement("button");
	never.type = "button";
	never.textContent = options.never;
	choices.append(dismiss, never);
	card.append(header, title, detail, save, choices);
	shadow.append(style, card);
	shown = element;
	return { element, save, dismiss, never };
}
