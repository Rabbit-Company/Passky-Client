import packageJson from "../package.json";
import { passkeyWindowChannel } from "./extension/passkey-window.ts";
import { readSsoOffer } from "./extension/sso-save.ts";
import { readLoginOffer } from "./extension/login-broker.ts";
import { extensionApi } from "./platform/extension-api.ts";
import { extensionPlatform } from "./platform/extension.ts";
import { passkeyApproval } from "./ui/views/passkey-approval.ts";
import type { Platform } from "./platform/platform.ts";
import { isTauri, tauriPlatform } from "./platform/tauri.ts";
import { webPlatform } from "./platform/web.ts";
import { startApp } from "./ui/app.ts";

const target = process.env.PASSKY_TARGET;
const extension = target === "chromium" || target === "firefox";
const parameters = new URLSearchParams(location.search);
const view = parameters.get("view") === "tab" ? "tab" : parameters.get("view") === "passkey" ? "passkey" : "popup";
if (extension && view !== "popup") document.documentElement.classList.remove("popup");
const platform: Platform = extension ? extensionPlatform(undefined, view) : isTauri() ? await tauriPlatform() : webPlatform();
const passkeyRequest = extension && view === "passkey" ? parameters.get("request") : null;
const ssoOffer = extension && view === "tab" && parameters.get("sso") ? await readSsoOffer(extensionApi(), parameters.get("sso")!).catch(() => null) : null;
const loginOffer =
	extension && view === "tab" && parameters.get("login") ? await readLoginOffer(extensionApi(), parameters.get("login")!).catch(() => null) : null;

void startApp(document.getElementById("app")!, platform, packageJson.version, {
	...(passkeyRequest ? { mainView: approvalFor(passkeyRequest) } : {}),
	...(ssoOffer ? { ssoOffer } : {}),
	...(loginOffer ? { loginOffer } : {}),
});

function approvalFor(id: string) {
	const channel = passkeyWindowChannel(extensionApi(), id);
	return (context: Parameters<typeof passkeyApproval>[0]) => passkeyApproval(context, channel);
}
