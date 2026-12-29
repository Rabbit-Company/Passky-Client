import packageJson from "../package.json";
import { readCardOffer } from "./extension/card-broker.ts";
import { createLoginChannel } from "./extension/create-login.ts";
import { passkeyWindowChannel } from "./extension/passkey-window.ts";
import { readSsoOffer } from "./extension/sso-save.ts";
import { readLoginOffer } from "./extension/login-broker.ts";
import { extensionApi } from "./platform/extension-api.ts";
import { extensionPlatform } from "./platform/extension.ts";
import { createLoginView } from "./ui/views/create-login.ts";
import { passkeyApproval } from "./ui/views/passkey-approval.ts";
import type { Platform } from "./platform/platform.ts";
import { iosAutofillBridge, iosAutofillPlatform } from "./platform/ios-autofill.ts";
import { isTauri, tauriPlatform } from "./platform/tauri.ts";
import { webPlatform } from "./platform/web.ts";
import { startApp } from "./ui/app.ts";

const target = process.env.PASSKY_TARGET;
const extension = target === "chromium" || target === "firefox" || target === "safari";
const parameters = new URLSearchParams(location.search);
const view = (["tab", "passkey", "create"] as const).find((name) => name === parameters.get("view")) ?? "popup";
if (extension && view !== "popup") document.documentElement.classList.remove("popup");
const autofillBridge = extension ? null : iosAutofillBridge();
const platform: Platform = extension
	? extensionPlatform(undefined, view)
	: autofillBridge
		? await iosAutofillPlatform(autofillBridge)
		: isTauri()
			? await tauriPlatform()
			: webPlatform();
const passkeyRequest = extension && view === "passkey" ? parameters.get("request") : null;
const createRequest = extension && view === "create" ? (parameters.get("request") ?? "") : null;
const ssoOffer = extension && view === "tab" && parameters.get("sso") ? await readSsoOffer(extensionApi(), parameters.get("sso")!).catch(() => null) : null;
const loginOffer =
	extension && view === "tab" && parameters.get("login") ? await readLoginOffer(extensionApi(), parameters.get("login")!).catch(() => null) : null;
const cardOffer = extension && view === "tab" && parameters.get("card") ? await readCardOffer(extensionApi(), parameters.get("card")!).catch(() => null) : null;

void startApp(document.getElementById("app")!, platform, packageJson.version, {
	...(passkeyRequest ? { mainView: approvalFor(passkeyRequest) } : {}),
	...(createRequest !== null ? { mainView: createLoginView(createLoginChannel(extensionApi(), createRequest)) } : {}),
	...(ssoOffer ? { ssoOffer } : {}),
	...(loginOffer ? { loginOffer } : {}),
	...(cardOffer ? { cardOffer } : {}),
	...(extension && view === "tab" && parameters.get("new") === "ssh-key" ? { newSshKey: true } : {}),
	...(extension && view === "tab" && parameters.get("section") === "transfer" ? { initialSection: "transfer" as const } : {}),
});

function approvalFor(id: string) {
	const channel = passkeyWindowChannel(extensionApi(), id);
	return (context: Parameters<typeof passkeyApproval>[0]) => passkeyApproval(context, channel);
}
