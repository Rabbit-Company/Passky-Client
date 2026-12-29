import { cx, h } from "../dom.ts";
import { currentLanguage, t } from "../i18n.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** From here on the note stands out, as the vault may miss changes made on other devices. */
export const STALE_AFTER = DAY;

/** How long ago, in words of the current language, such as "5 minutes ago" or "yesterday". */
export function timeAgo(at: number, now = Date.now()): string {
	const elapsed = Math.max(0, now - at);
	const format = new Intl.RelativeTimeFormat(currentLanguage(), { numeric: "auto" });
	if (elapsed < HOUR) return format.format(-Math.floor(elapsed / MINUTE), "minute");
	if (elapsed < DAY) return format.format(-Math.floor(elapsed / HOUR), "hour");
	return format.format(-Math.floor(elapsed / DAY), "day");
}

/** `storage` says that the vault syncs with a storage of its owner and not with a server. */
export function syncText(syncedAt: number, now = Date.now(), storage = false): string {
	if (storage) return now - syncedAt < MINUTE ? t("syncSyncedNow") : t("syncSyncedAgo", { time: timeAgo(syncedAt, now) });
	return now - syncedAt < MINUTE ? t("syncedNow") : t("syncedAgo", { time: timeAgo(syncedAt, now) });
}

/**
 * When the vault on this device last matched the server, or the storage a local vault syncs with. It keeps itself
 * current while it is shown, and stays hidden until the vault was loaded from there once.
 */
export function syncNote(syncedAt: () => number | null, className = "", storage: () => boolean = () => false): HTMLElement {
	const note = h("p", { class: cx("text-center text-xs", className) });

	const update = () => {
		const at = syncedAt();
		note.hidden = at === null;
		if (at === null) return;
		const stale = Date.now() - at >= STALE_AFTER;
		note.textContent = syncText(at, Date.now(), storage());
		note.classList.toggle("text-amber-700", stale);
		note.classList.toggle("dark:text-amber-400", stale);
		note.classList.toggle("text-gray-500", !stale);
		note.classList.toggle("dark:text-gray-400", !stale);
	};

	let started = false;
	const timer = setInterval(() => {
		if (started && !note.isConnected) return clearInterval(timer);
		started = true;
		update();
	}, 15_000);
	update();

	return note;
}
