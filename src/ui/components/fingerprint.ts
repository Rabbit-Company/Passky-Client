import type { Account } from "../../core/account.ts";
import { BiometricError, type BiometricMethod, type BiometricProgress, type BiometricPurpose, type Biometrics } from "../../platform/platform.ts";
import { h } from "../dom.ts";
import { t, type MessageKey } from "../i18n.ts";
import { button, setBusy } from "./button.ts";
import { confirmDialog } from "./dialog.ts";
import { passwordField } from "./fields.ts";

const helloTexts: Partial<Record<MessageKey, MessageKey>> = {
	fingerprintUnlock: "helloUnlock",
	fingerprintConfirm: "helloConfirm",
	fingerprintUnlockText: "helloUnlockText",
	fingerprintEnableText: "helloEnableText",
	fingerprintTouch: "helloTouch",
	fingerprintWaiting: "helloWaiting",
	fingerprintNoMatch: "helloNoMatch",
	fingerprintBusy: "helloBusy",
	fingerprintNoneEnrolled: "helloNoneEnrolled",
	fingerprintFailed: "helloFailed",
	fingerprintChanged: "helloChanged",
	fingerprintEnabled: "helloEnabled",
	fingerprintDisabled: "helloDisabled",
};

const touchIdTexts: Partial<Record<MessageKey, MessageKey>> = {
	fingerprintUnlock: "touchIdUnlock",
	fingerprintConfirm: "touchIdConfirm",
	fingerprintUnlockText: "touchIdUnlockText",
	fingerprintEnableText: "touchIdEnableText",
	fingerprintTouch: "touchIdTouch",
	fingerprintWaiting: "touchIdWaiting",
	fingerprintNoMatch: "touchIdNoMatch",
	fingerprintBusy: "touchIdBusy",
	fingerprintNoneEnrolled: "touchIdNoneEnrolled",
	fingerprintFailed: "touchIdFailed",
	fingerprintChanged: "touchIdChanged",
	fingerprintEnabled: "touchIdEnabled",
	fingerprintDisabled: "touchIdDisabled",
};

const faceIdTexts: Partial<Record<MessageKey, MessageKey>> = {
	fingerprintUnlock: "faceIdUnlock",
	fingerprintConfirm: "faceIdConfirm",
	fingerprintUnlockText: "faceIdUnlockText",
	fingerprintEnableText: "faceIdEnableText",
	fingerprintTouch: "faceIdTouch",
	fingerprintWaiting: "faceIdWaiting",
	fingerprintNoMatch: "faceIdNoMatch",
	fingerprintBusy: "faceIdBusy",
	fingerprintNoneEnrolled: "faceIdNoneEnrolled",
	fingerprintFailed: "faceIdFailed",
	fingerprintChanged: "faceIdChanged",
	fingerprintEnabled: "faceIdEnabled",
	fingerprintDisabled: "faceIdDisabled",
	fingerprintTimedOut: "faceIdTimedOut",
};

/** Touch ID on an iPhone or iPad, where no Touch ID keyboard is involved. */
const iosTouchIdTexts: Partial<Record<MessageKey, MessageKey>> = {
	...touchIdTexts,
	fingerprintNoneEnrolled: "iosTouchIdNoneEnrolled",
	fingerprintChanged: "iosTouchIdChanged",
};

/** On Linux the unlock keys live only in memory, so Passky asks for the master password once after every start. */
const linuxTexts: Partial<Record<MessageKey, MessageKey>> = {
	fingerprintUnlockText: "linuxUnlockText",
	fingerprintExpired: "linuxExpired",
};

const methodTexts: Partial<Record<BiometricMethod, Partial<Record<MessageKey, MessageKey>>>> = {
	fingerprint: linuxTexts,
	"windows-hello": helloTexts,
	"touch-id": touchIdTexts,
	"face-id": faceIdTexts,
	"ios-touch-id": iosTouchIdTexts,
};

/** Phones show their own prompt over the app, so Passky opens it as soon as the app is in view. */
const phonePrompt = (method: BiometricMethod) => method === "android" || method === "face-id" || method === "ios-touch-id";

export function say(method: BiometricMethod, key: MessageKey): string {
	return t(methodTexts[method]?.[key] ?? key);
}

export function reasonOf(error: unknown): string {
	return error instanceof BiometricError ? error.reason : "failed";
}

export function progressMessage(progress: BiometricProgress, method: BiometricMethod): string {
	if (progress.kind === "retry") return say(method, "fingerprintRetry");
	if (progress.kind === "no-match") return progress.attemptsLeft === 1 ? say(method, "fingerprintLastAttempt") : say(method, "fingerprintNoMatchRetry");
	return say(method, "fingerprintTouch");
}

export function fingerprintMessage(reason: string, method: BiometricMethod): string {
	const messages: Record<string, string> = {
		"no-match": say(method, "fingerprintNoMatch"),
		"timed-out": say(method, "fingerprintTimedOut"),
		busy: say(method, "fingerprintBusy"),
		expired: say(method, "fingerprintExpired"),
		invalidated: say(method, "fingerprintChanged"),
		"no-fingerprints": say(method, "fingerprintNoneEnrolled"),
		keyring: say(method, "fingerprintKeyring"),
		cancelled: "",
	};
	return messages[reason] ?? say(method, "fingerprintFailed");
}

let activeScan: { stop(): void; done: Promise<void> } | null = null;

function divider(): HTMLElement {
	return h(
		"div",
		{ class: "flex items-center gap-3 text-xs text-gray-400" },
		h("span", { class: "h-px flex-1 bg-gray-200 dark:bg-white/10" }),
		t("or"),
		h("span", { class: "h-px flex-1 bg-gray-200 dark:bg-white/10" }),
	);
}

/** The fingerprint button above a master password field. It stays hidden while fingerprint unlock is off or can not be used. */
export function fingerprintPrompt(options: {
	biometrics: Biometrics;
	purpose: BiometricPurpose;
	compact: boolean;
	/** Checks the vault keys that the fingerprint opened. */
	accept: (keys: unknown) => Promise<boolean>;
	onAccepted: () => void;
	/** The fingerprint is not offered or did not work, so the master password is next. */
	onPasswordNeeded?: () => void;
}): {
	root: HTMLElement;
	stop(): void;
} {
	const { biometrics, purpose } = options;
	const method = biometrics.method;
	const confirming = purpose === "confirm";
	const label = say(method, confirming ? "fingerprintConfirm" : "fingerprintUnlock");
	const sensorInApp = method === "fingerprint";
	const startsByItself = confirming || sensorInApp || phonePrompt(method);
	const status = h("p", {
		class: "min-h-5 text-center text-sm text-gray-500 dark:text-gray-400",
		attrs: { "aria-live": "polite" },
	});
	const start = button({
		label,
		icon: "finger-print",
		variant: "secondary",
		full: true,
		size: options.compact ? "md" : "lg",
		onClick: () => void scan(),
	});
	const root = h("div", { class: "space-y-3" }, start, status, divider());
	root.hidden = true;
	let scanning = false;
	let stopped = false;
	let mayStart = true;

	const stop = () => {
		mayStart = false;
		if (!scanning) return;
		stopped = true;
		void biometrics.cancel().catch(() => undefined);
	};

	const scan = async () => {
		if (scanning) return;
		scanning = true;
		stopped = false;
		status.textContent = say(method, "fingerprintTouch");
		setBusy(start, true, say(method, "fingerprintWaiting"));
		if (sensorInApp) window.addEventListener("blur", stop);

		const previous = activeScan;
		let finished = () => undefined as void;
		const done = new Promise<void>((resolve) => (finished = resolve));
		activeScan = { stop, done };

		try {
			if (previous) {
				previous.stop();
				await previous.done;
			}
			if (stopped) throw new BiometricError("cancelled");
			const keys = await biometrics.unlock((progress) => (status.textContent = progressMessage(progress, method)), purpose);
			if (await options.accept(keys)) return options.onAccepted();
			status.textContent = say(method, "fingerprintOutdated");
			start.hidden = true;
			options.onPasswordNeeded?.();
		} catch (caught) {
			const reason = reasonOf(caught);
			status.textContent = fingerprintMessage(reason, method);
			if (reason === "expired" || reason === "not-enabled" || reason === "invalidated") start.hidden = true;
			options.onPasswordNeeded?.();
		} finally {
			finished();
			if (activeScan?.done === done) activeScan = null;
			window.removeEventListener("blur", stop);
			scanning = false;
			setBusy(start, false, label);
		}
	};

	void biometrics
		.status()
		.then((state) => {
			if (!state.enabled || !state.enrolled) return options.onPasswordNeeded?.();
			root.hidden = false;
			if (!state.unlockable) {
				start.hidden = true;
				status.textContent = say(method, "fingerprintExpired");
				options.onPasswordNeeded?.();
			} else if (mayStart && startsByItself && (phonePrompt(method) ? document.visibilityState === "visible" : document.hasFocus())) void scan();
		})
		.catch(() => options.onPasswordNeeded?.());

	return { root, stop };
}

export function enableFingerprint(account: Account, biometrics: Biometrics): Promise<boolean> {
	const method = biometrics.method;
	const password = passwordField({
		label: t("masterPassword"),
		name: "password",
		autocomplete: "current-password",
	});
	const status = h("p", {
		class: "min-h-5 text-sm text-gray-500 dark:text-gray-400",
		attrs: { "aria-live": "polite" },
	});

	return new Promise((resolve) => {
		let enabled = false;
		const dialog = confirmDialog({
			title: say(method, "fingerprintUnlock"),
			text: say(method, "fingerprintEnableText"),
			confirm: t("continue"),
			icon: "finger-print",
			extra: h("div", { class: "space-y-3" }, password.root, status),
			onConfirm: async () => {
				if (!(await account.verifyMasterPassword(password.value()))) throw new Error(t("wrongPassword"));

				status.textContent = say(method, "fingerprintTouch");
				try {
					await biometrics.enable(account.snapshot(), (progress) => (status.textContent = progressMessage(progress, method)));
				} catch (caught) {
					status.textContent = "";
					throw new Error(fingerprintMessage(reasonOf(caught), method) || say(method, "fingerprintFailed"));
				}
				enabled = true;
			},
		});
		dialog.element.addEventListener("close", () => {
			if (!enabled) void biometrics.cancel().catch(() => undefined);
			resolve(enabled);
		});
		queueMicrotask(() => password.input.focus());
	});
}
