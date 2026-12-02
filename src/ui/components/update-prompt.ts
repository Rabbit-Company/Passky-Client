import type { AppUpdate, Platform, UpdateProgress } from "../../platform/platform.ts";
import type { Settings } from "../../core/settings.ts";
import { h } from "../dom.ts";
import { t } from "../i18n.ts";
import { button } from "./button.ts";
import { confirmDialog } from "./dialog.ts";

export const releasesPage = "https://github.com/Rabbit-Company/Passky-Client/releases/latest";

const checkEvery = 12 * 60 * 60_000;
const waitForDialogs = 2_000;

function progressText(progress: UpdateProgress): string {
	if (!progress.total) return t("updateDownloadingStarted");
	const percent = Math.min(100, Math.floor((progress.downloaded / progress.total) * 100));
	return percent >= 100 ? t("updateInstalling") : t("updateDownloading", { percent });
}

export function showUpdate(platform: Platform, update: AppUpdate): void {
	const updater = platform.updater;
	if (!updater) return;

	const statusClass = "text-sm text-gray-600 dark:text-gray-300";
	const status = h("p", { class: statusClass, attrs: { "aria-live": "polite" } });
	status.hidden = true;
	const download = button({
		label: t("updateOpenDownloads"),
		variant: "secondary",
		size: "sm",
		icon: "arrow-top-right-on-square",
		onClick: () => void platform.openUrl(releasesPage).catch(() => undefined),
	});
	download.hidden = true;
	const notes = update.notes
		? h(
				"div",
				{
					class: "relative max-h-48 overflow-y-auto rounded-lg bg-gray-50 p-3 text-xs whitespace-pre-line text-gray-600 dark:bg-white/5 dark:text-gray-300",
					attrs: { "aria-label": t("updateNotes") },
				},
				update.notes,
			)
		: null;

	const intro = t("updateAvailableText", { version: update.version, current: update.current });
	confirmDialog({
		title: t("updateAvailableTitle"),
		text: `${intro} ${update.installable ? t("updateRestartNote") : t("updateDownloadText")}`,
		confirm: update.installable ? t("updateInstall") : t("updateDownload"),
		cancel: t("updateLater"),
		icon: "arrow-down-tray",
		extra: h("div", { class: "space-y-3" }, notes, status, download),
		onConfirm: update.installable
			? async () => {
					status.hidden = false;
					status.className = statusClass;
					download.hidden = true;
					status.textContent = t("updateDownloadingStarted");
					try {
						await updater.install((progress) => (status.textContent = progressText(progress)));
					} catch (caught) {
						status.textContent = caught instanceof Error ? caught.message : String(caught);
						status.className = "font-mono text-xs break-words text-gray-500 dark:text-gray-400";
						download.hidden = false;
						throw new Error(t("updateInstallFailed"));
					}
				}
			: () => platform.openUrl(releasesPage),
	});
}

/** Checks now and twice a day, and offers each new version once while Passky runs. */
export function watchForUpdates(platform: Platform, settings: Settings): void {
	const updater = platform.updater;
	if (!updater) return;

	let offered = "";
	const offer = (update: AppUpdate) => {
		if (update.version === offered) return;
		if (document.querySelector("dialog[open]")) return void setTimeout(() => offer(update), waitForDialogs);
		offered = update.version;
		showUpdate(platform, update);
	};
	const check = () => {
		if (!settings.checkForUpdates) return;
		void updater.check().then(
			(update) => update && offer(update),
			() => undefined,
		);
	};

	check();
	setInterval(check, checkEvery);
}
