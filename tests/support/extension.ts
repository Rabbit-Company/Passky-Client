import type { ExtensionApi, ExtensionPermissions, ExtensionPort, ExtensionTab } from "../../src/platform/extension-api.ts";

type Listener<T> = (value: T) => void;

function listeners<T>() {
	const list: Listener<T>[] = [];
	return {
		list,
		addListener: (listener: Listener<T>) => void list.push(listener),
		fire: (value: T) => list.forEach((listener) => listener(value)),
	};
}

export function portPair(name: string, sender: ExtensionPort["sender"]): [ExtensionPort, ExtensionPort] {
	const near = {
		message: listeners<unknown>(),
		disconnect: listeners<void>(),
		connected: true,
	};
	const far = {
		message: listeners<unknown>(),
		disconnect: listeners<void>(),
		connected: true,
	};
	const end = (mine: typeof near, theirs: typeof near, portSender?: ExtensionPort["sender"]): ExtensionPort => ({
		name,
		sender: portSender,
		postMessage: (message) => {
			if (!theirs.connected) throw new Error("Attempting to use a disconnected port object");
			queueMicrotask(() => theirs.message.fire(structuredClone(message)));
		},
		disconnect: () => {
			if (!mine.connected) return;
			mine.connected = false;
			theirs.connected = false;
			queueMicrotask(() => theirs.disconnect.fire());
		},
		onMessage: { addListener: mine.message.addListener },
		onDisconnect: { addListener: mine.disconnect.addListener },
	});
	return [end(near, far), end(far, near, sender)];
}

export function fakeExtension(tab: ExtensionTab | null = { id: 7, url: "https://burrowgate.org/login" }) {
	const local = new Map<string, unknown>();
	const session = new Map<string, unknown>();
	const storageListeners: Parameters<ExtensionApi["storage"]["onChanged"]["addListener"]>[0][] = [];
	const changed = (area: string, changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => {
		queueMicrotask(() => storageListeners.forEach((listener) => listener(changes, area)));
	};
	const setStored = (area: string, values: Map<string, unknown>, items: Record<string, unknown>) => {
		const changes = Object.fromEntries(
			Object.entries(items).map(([key, value]) => {
				const oldValue = values.has(key) ? structuredClone(values.get(key)) : undefined;
				const newValue = structuredClone(value);
				values.set(key, newValue);
				return [key, { oldValue, newValue }];
			}),
		);
		changed(area, changes);
	};
	const removeStored = (area: string, values: Map<string, unknown>, key: string) => {
		if (!values.has(key)) return;
		const oldValue = structuredClone(values.get(key));
		values.delete(key);
		changed(area, { [key]: { oldValue } });
	};
	const alarms = new Map<string, number>();
	const alarmListeners = listeners<{ name: string }>();
	const connect = listeners<ExtensionPort>();
	const windowRemoved = listeners<number>();
	const messageListeners: Parameters<ExtensionApi["runtime"]["onMessage"]["addListener"]>[0][] = [];
	const offscreen = { open: false, created: 0 };
	const injected: {
		target: { tabId: number };
		func: unknown;
		args: unknown[];
	}[] = [];
	const opened: string[] = [];
	const windows = new Map<number, string>();
	const scripts = new Map<string, { id: string; js: string[]; matches: string[]; world?: string }>();
	const granted = new Set<string>();
	const permissionsAdded = listeners<ExtensionPermissions>();
	let grant = true;
	// Chrome closes the popup while it asks, so the popup never hears the answer.
	let popupCloses = false;
	let nextWindow = 100;
	let sender: ExtensionPort["sender"] = {
		url: "chrome-extension://passky-id/index.html",
		id: "passky-id",
	};

	const api: ExtensionApi = {
		storage: {
			onChanged: { addListener: (listener) => void storageListeners.push(listener) },
			local: {
				get: async (key) =>
					Object.fromEntries((Array.isArray(key) ? key : [key]).filter((name) => local.has(name)).map((name) => [name, structuredClone(local.get(name))])),
				set: async (items) => void setStored("local", local, items),
				remove: async (key) => void removeStored("local", local, key),
			},
			session: {
				get: async (key) =>
					key === null
						? Object.fromEntries([...session].map(([name, value]) => [name, structuredClone(value)]))
						: session.has(key)
							? { [key]: structuredClone(session.get(key)) }
							: {},
				set: async (items) => void setStored("session", session, items),
				remove: async (key) => void removeStored("session", session, key),
			},
		},
		alarms: {
			create: (name, info) => void alarms.set(name, info.when),
			clear: async (name) => alarms.delete(name),
			onAlarm: { addListener: alarmListeners.addListener },
		},
		tabs: {
			query: async () => (tab ? [tab] : []),
			create: async ({ url }) => void opened.push(url),
		},
		runtime: {
			getURL: (path) => `chrome-extension://passky-id/${path}`,
			connect: ({ name }) => {
				const [near, far] = portPair(name, sender);
				queueMicrotask(() => connect.fire(far));
				return near;
			},
			onConnect: { addListener: connect.addListener },
			sendMessage: (message) =>
				new Promise((resolve) => {
					const waiting = messageListeners
						.map((listener) => listener(structuredClone(message), { id: "passky-id", url: sender?.url, tab: sender?.tab }, resolve))
						.some((answer) => answer === true);
					if (!waiting) resolve(undefined);
				}),
			onMessage: {
				addListener: (listener) => void messageListeners.push(listener),
			},
		},
		offscreen: {
			createDocument: async () => {
				if (offscreen.open) throw new Error("Only a single offscreen document may be created.");
				offscreen.open = true;
				offscreen.created += 1;
			},
			closeDocument: async () => void (offscreen.open = false),
		},
		windows: {
			create: async ({ url }) => {
				nextWindow += 1;
				windows.set(nextWindow, url);
				return { id: nextWindow };
			},
			remove: async (id) => {
				if (!windows.delete(id)) throw new Error("No window");
				queueMicrotask(() => windowRemoved.fire(id));
			},
			onRemoved: { addListener: windowRemoved.addListener },
		},
		permissions: {
			request: async ({ origins = [], permissions = [] }) => {
				if (grant) {
					[...origins, ...permissions].forEach((name) => granted.add(name));
					queueMicrotask(() => permissionsAdded.fire({ origins, permissions }));
				}
				if (popupCloses) return new Promise<boolean>(() => undefined);
				return grant;
			},
			remove: async ({ origins = [], permissions = [] }) => {
				[...origins, ...permissions].forEach((name) => granted.delete(name));
				return true;
			},
			contains: async ({ origins = [], permissions = [] }) => [...origins, ...permissions].every((name) => granted.has(name)),
			onAdded: { addListener: permissionsAdded.addListener },
		},
		scripting: {
			registerContentScripts: async (list) => {
				for (const script of list) {
					if (scripts.has(script.id)) throw new Error(`Duplicate script ID '${script.id}'`);
					scripts.set(script.id, script);
				}
			},
			unregisterContentScripts: async ({ ids }) => void ids.forEach((id) => scripts.delete(id)),
			getRegisteredContentScripts: async ({ ids }) => ids.filter((id) => scripts.has(id)).map((id) => ({ id })),
			executeScript: async (injection) => {
				injected.push(injection);
				return [{ result: "filled" }];
			},
		},
	};

	return {
		api,
		local,
		session,
		alarms,
		listeners: alarmListeners.list,
		injected,
		opened,
		windows,
		scripts,
		granted,
		offscreen,
		denyPermissions: () => void (grant = false),
		closePopupOnPrompt: () => void (popupCloses = true),
		connectFrom: (name: string, from: ExtensionPort["sender"]) => {
			const [near, far] = portPair(name, from);
			connect.fire(far);
			return near;
		},
		setSender: (next: ExtensionPort["sender"]) => void (sender = next),
		fire: async (name: string) => Promise.all(alarmListeners.list.map((listener) => listener({ name }))),
	};
}
