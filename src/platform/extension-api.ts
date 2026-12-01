export interface ExtensionTab {
  id?: number;
  url?: string;
}

export interface ExtensionPort {
  name: string;
  sender?: {
    url?: string;
    tab?: { id?: number };
    frameId?: number;
    id?: string;
  };
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: unknown) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
}

export interface ExtensionPermissions {
  origins?: string[];
  permissions?: string[];
}

export interface ExtensionApi {
  storage: {
    session: {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(key: string): Promise<void>;
    };
  };
  alarms: {
    create(name: string, info: { when: number }): void | Promise<void>;
    clear(name: string): Promise<boolean>;
    onAlarm: { addListener(listener: (alarm: { name: string }) => void): void };
  };
  tabs: {
    query(query: {
      active: boolean;
      currentWindow: boolean;
    }): Promise<ExtensionTab[]>;
    create(properties: { url: string }): Promise<unknown>;
  };
  runtime: {
    getURL(path: string): string;
    connect(info: { name: string }): ExtensionPort;
    onConnect: { addListener(listener: (port: ExtensionPort) => void): void };
    sendMessage(message: unknown): Promise<unknown>;
    onMessage: {
      addListener(
        listener: (
          message: unknown,
          sender: { id?: string; tab?: unknown },
          respond: (answer: unknown) => void,
        ) => boolean | void,
      ): void;
    };
  };
  offscreen?: {
    createDocument(parameters: {
      url: string;
      reasons: string[];
      justification: string;
    }): Promise<void>;
    closeDocument(): Promise<void>;
  };
  windows: {
    create(info: {
      url: string;
      type: "popup";
      width: number;
      height: number;
      focused: boolean;
    }): Promise<{ id?: number }>;
    remove(id: number): Promise<void>;
    onRemoved: { addListener(listener: (id: number) => void): void };
  };
  permissions: {
    request(permissions: ExtensionPermissions): Promise<boolean>;
    remove(permissions: ExtensionPermissions): Promise<boolean>;
    contains(permissions: ExtensionPermissions): Promise<boolean>;
  };
  scripting: {
    registerContentScripts(
      scripts: {
        id: string;
        js: string[];
        matches: string[];
        runAt: "document_start";
        world?: "MAIN" | "ISOLATED";
        allFrames?: boolean;
        persistAcrossSessions?: boolean;
      }[],
    ): Promise<void>;
    unregisterContentScripts(filter: { ids: string[] }): Promise<void>;
    getRegisteredContentScripts(filter: {
      ids: string[];
    }): Promise<{ id: string }[]>;
    executeScript(injection: {
      target: { tabId: number };
      func: (...args: never[]) => unknown;
      args: unknown[];
    }): Promise<{ result?: unknown }[]>;
  };
}

export function extensionApi(): ExtensionApi {
  const scope = globalThis as unknown as {
    browser?: ExtensionApi;
    chrome?: ExtensionApi;
  };
  return (scope.browser ?? scope.chrome)!;
}

export const SESSION_KEY = "passky-session";
export const LOCK_ALARM = "passky-lock";
export const CLIPBOARD_KEY = "passky-clipboard";
export const CLIPBOARD_ALARM = "passky-clipboard";
export const CLIPBOARD_PERMISSION = { permissions: ["clipboardRead"] };
