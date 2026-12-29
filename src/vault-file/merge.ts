// Merging two copies of one vault that were changed apart, as two devices do when they meet again.

import { itemHash, type StoredEncryptedEntry } from "@rabbit-company/passky-api";

import { MAX_VAULT_ITEMS, MAX_VAULT_SETTINGS, VaultFileError, type DeletedItem, type VaultContent, type VaultSetting } from "./format.ts";

/** What a copy of the vault says about one ID: the item, that it was deleted, or nothing. */
type State = { item: StoredEncryptedEntry; hash: string } | { deletedAt: string } | undefined;

/** An item that both copies changed in different ways. One version was kept, the other is handed back here. */
export interface MergeConflict {
	id: number;
	/** The version in the merged vault, or null when the deletion was kept. */
	kept: StoredEncryptedEntry | null;
	/** The version that lost, or null when it was a deletion. Its content is in no copy of the vault any more. */
	dropped: StoredEncryptedEntry | null;
}

export interface MergeResult {
	content: VaultContent;
	/** Whether the merged vault differs from the first copy. */
	changed: boolean;
	/** Whether the merged vault differs from the second copy, which then needs it. */
	ahead: boolean;
	conflicts: MergeConflict[];
}

function states(content: VaultContent): Map<number, State> {
	const result = new Map<number, State>();
	for (const item of content.items) result.set(item.id, { item, hash: itemHash(item) });
	for (const { id, deletedAt } of content.deleted) result.set(id, { deletedAt });
	return result;
}

function same(a: State, b: State): boolean {
	if (a === undefined || b === undefined) return a === b;
	if ("item" in a) return "item" in b && a.hash === b.hash;
	return "deletedAt" in b;
}

const time = (state: Exclude<State, undefined>): number => Date.parse("item" in state ? (state.item.updatedAt ?? "") : state.deletedAt) || 0;

/**
 * The later of two different states. On the same instant an item wins over a deletion, so nothing is lost, and of
 * two items the one with the larger hash, so both devices pick the same one.
 */
function later(a: Exclude<State, undefined>, b: Exclude<State, undefined>): Exclude<State, undefined> {
	const difference = time(a) - time(b);
	if (difference !== 0) return difference > 0 ? a : b;
	if ("item" in a && "item" in b) return a.hash > b.hash ? a : b;
	if ("item" in a) return a;
	if ("item" in b) return b;
	return a.deletedAt >= b.deletedAt ? a : b;
}

const sameSetting = (a: VaultSetting, b: VaultSetting): boolean => a.value === b.value && a.changedAt === b.changedAt;

/** The later of two versions of a setting. On the same instant the larger value, so both devices pick the same one. */
function laterSetting(a: VaultSetting, b: VaultSetting): VaultSetting {
	const difference = (Date.parse(a.changedAt) || 0) - (Date.parse(b.changedAt) || 0);
	if (difference !== 0) return difference > 0 ? a : b;
	return a.value >= b.value ? a : b;
}

const itemOf = (state: State): StoredEncryptedEntry | null => (state !== undefined && "item" in state ? state.item : null);

/**
 * Whether `changed` can be a change of `kept`. Every change of an item, and every deletion, is given a later time
 * than what it replaces, so a state with an earlier time is an older one and never a change.
 */
const follows = (changed: Exclude<State, undefined>, kept: Exclude<State, undefined>): boolean => time(changed) >= time(kept);

/**
 * Merges two copies of a vault. Both must be encrypted with the same vault key.
 *
 * With `base`, the content both copies were made from (what the two last agreed on), a change on one side simply
 * wins over no change on the other, and only an ID that both sides changed differently is a conflict. Without it
 * every difference is one. A conflict goes to the later change, and the version that lost is handed back, so the
 * caller can keep what matters of it. An item that one side changed after the other deleted it is kept.
 *
 * `base` is only a hint. A copy that was not made from it, such as one a device wrote while the storage claimed to
 * be empty, may hold older states of what the other side has as in `base`. Those are not changes: a state only
 * wins as a change when it is not older than the one it would replace. So nothing ever goes back to an older state,
 * whatever `base` is.
 *
 * The result is the same whichever copy is given first.
 */
export function mergeContents(mine: VaultContent, theirs: VaultContent, base: VaultContent | null = null): MergeResult {
	const [own, other, origin] = [states(mine), states(theirs), base ? states(base) : null];
	const merged = new Map<number, Exclude<State, undefined>>();
	const conflicts: MergeConflict[] = [];
	let changed = false;
	let ahead = false;

	for (const id of new Set([...own.keys(), ...other.keys()])) {
		const [a, b] = [own.get(id), other.get(id)];
		let result: Exclude<State, undefined>;

		if (a === undefined || b === undefined) {
			// Only one copy knows this ID. A deletion always leaves its mark, so the other copy never had the item.
			result = (a ?? b)!;
		} else if (same(a, b)) {
			result = "deletedAt" in a && "deletedAt" in b ? later(a, b) : a;
		} else if (origin && same(a, origin.get(id)) && follows(b, a)) {
			result = b;
		} else if (origin && same(b, origin.get(id)) && follows(a, b)) {
			result = a;
		} else {
			result = later(a, b);
			conflicts.push({ id, kept: itemOf(result), dropped: itemOf(result === a ? b : a) });
		}

		merged.set(id, result);
		changed ||= !same(result, a);
		ahead ||= !same(result, b);
	}

	const items: StoredEncryptedEntry[] = [];
	const deleted: DeletedItem[] = [];
	for (const [id, state] of [...merged].sort(([first], [second]) => first - second)) {
		if ("item" in state) items.push(state.item);
		else deleted.push({ id, deletedAt: state.deletedAt });
	}
	if (items.length > MAX_VAULT_ITEMS || deleted.length > MAX_VAULT_ITEMS) throw new VaultFileError("full");

	// A setting is one value, so the later change of it simply wins. Neither version is handed back.
	const settings: Record<string, VaultSetting> = {};
	for (const name of new Set([...Object.keys(mine.settings), ...Object.keys(theirs.settings)])) {
		// A name such as `constructor` must not find what every object has.
		const own = (settings: Record<string, VaultSetting>) => (Object.hasOwn(settings, name) ? settings[name] : undefined);
		const [a, b] = [own(mine.settings), own(theirs.settings)];
		const result = a === undefined || b === undefined ? (a ?? b)! : laterSetting(a, b);
		settings[name] = result;
		changed ||= a === undefined || !sameSetting(result, a);
		ahead ||= b === undefined || !sameSetting(result, b);
	}
	if (Object.keys(settings).length > MAX_VAULT_SETTINGS) throw new VaultFileError("full");

	const newest = mine.revision >= theirs.revision ? mine : theirs;
	// Both copies have the same vault key, and with it the same earlier keys.
	const content = { revision: newest.revision, savedAt: newest.savedAt, items, deleted, settings, earlierKeys: [...mine.earlierKeys] };
	return { content, changed, ahead, conflicts };
}
