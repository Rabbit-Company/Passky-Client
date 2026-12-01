import type {
  ExtensionApi,
  ExtensionPort,
  ExtensionTab,
} from "../../src/platform/extension-api.ts";

type Listener<T> = (value: T) => void;

function listeners<T>() {
  const list: Listener<T>[] = [];
  return {
    list,
    addListener: (listener: Listener<T>) => void list.push(listener),
    fire: (value: T) => list.forEach((listener) => listener(value)),
  };
}

export function portPair(
  name: string,
  sender: ExtensionPort["sender"],
): [ExtensionPort, ExtensionPort] {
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
  const end = (
    mine: typeof near,
    theirs: typeof near,
    portSender?: ExtensionPort["sender"],
  ): ExtensionPort => ({
    name,
    sender: portSender,
    postMessage: (message) => {
      if (!theirs.connected)
        throw new Error("Attempting to use a disconnected port object");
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

export function fakeExtension(
  tab: ExtensionTab | null = { id: 7, url: "https://github.com/login" },
) {
  const session = new Map<string, unknown>();
  const alarms = new Map<string, number>();
  const alarmListeners = listeners<{ name: string }>();
  const connect = listeners<ExtensionPort>();
  const windowRemoved = listeners<number>();
  const messageListeners: Parameters<
    ExtensionApi["runtime"]["onMessage"]["addListener"]
  >[0][] = [];
  const offscreen = { open: false, created: 0 };
  const injected: {
    target: { tabId: number };
    func: unknown;
    args: unknown[];
  }[] = [];
  const opened: string[] = [];
  const windows = new Map<number, string>();
  const scripts = new Map<
    string,
    { id: string; js: string[]; matches: string[]; world?: string }
  >();
  const granted = new Set<string>();
  let grant = true;
  let nextWindow = 100;
  let sender: ExtensionPort["sender"] = {
    url: "chrome-extension://passky-id/index.html",
    id: "passky-id",
  };

  const api: ExtensionApi = {
    storage: {
      session: {
        get: async (key) =>
          session.has(key) ? { [key]: structuredClone(session.get(key)) } : {},
        set: async (items) =>
          void Object.entries(items).forEach(([key, value]) =>
            session.set(key, structuredClone(value)),
          ),
        remove: async (key) => void session.delete(key),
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
            .map((listener) =>
              listener(structuredClone(message), { id: "passky-id" }, resolve),
            )
            .some((answer) => answer === true);
          if (!waiting) resolve(undefined);
        }),
      onMessage: {
        addListener: (listener) => void messageListeners.push(listener),
      },
    },
    offscreen: {
      createDocument: async () => {
        if (offscreen.open)
          throw new Error("Only a single offscreen document may be created.");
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
        if (grant)
          [...origins, ...permissions].forEach((name) => granted.add(name));
        return grant;
      },
      remove: async ({ origins = [], permissions = [] }) => {
        [...origins, ...permissions].forEach((name) => granted.delete(name));
        return true;
      },
      contains: async ({ origins = [], permissions = [] }) =>
        [...origins, ...permissions].every((name) => granted.has(name)),
    },
    scripting: {
      registerContentScripts: async (list) => {
        for (const script of list) {
          if (scripts.has(script.id))
            throw new Error(`Duplicate script ID '${script.id}'`);
          scripts.set(script.id, script);
        }
      },
      unregisterContentScripts: async ({ ids }) =>
        void ids.forEach((id) => scripts.delete(id)),
      getRegisteredContentScripts: async ({ ids }) =>
        ids.filter((id) => scripts.has(id)).map((id) => ({ id })),
      executeScript: async (injection) => {
        injected.push(injection);
        return [{ result: "filled" }];
      },
    },
  };

  return {
    api,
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
    connectFrom: (name: string, from: ExtensionPort["sender"]) => {
      const [near, far] = portPair(name, from);
      connect.fire(far);
      return near;
    },
    setSender: (next: ExtensionPort["sender"]) => void (sender = next),
    fire: async (name: string) =>
      Promise.all(alarmListeners.list.map((listener) => listener({ name }))),
  };
}
