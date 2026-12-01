import { beforeEach, describe, expect, test } from "bun:test";
import { PasskyApiError } from "@rabbit-company/passky-api";

import {
  keyError,
  nativeSecurityKeys,
  type KeyStatus,
  type NativeSecurityKeys,
  type StatusChannel,
} from "../../src/platform/native-keys.ts";
import { promptedSecurityKeys } from "../../src/ui/components/security-key-prompt.ts";
import { describeError } from "../../src/ui/i18n.ts";

const creation = {
  rp: { id: "passky.org", name: "Passky" },
  user: { id: "AAEC", name: "alice", displayName: "alice" },
  challenge: "q5H5JhBmn0Zk3SWS0vKpE-aRWQJbWaGUoS7eKkt5L9s",
  pubKeyCredParams: [{ type: "public-key" as const, alg: -7 }],
  timeout: 60_000,
  excludeCredentials: [],
  authenticatorSelection: {
    userVerification: "discouraged" as const,
    residentKey: "discouraged" as const,
    requireResidentKey: false,
  },
  attestation: "none" as const,
};
const request = {
  rpId: "passky.org",
  challenge: "q5H5JhBmn0Zk3SWS0vKpE-aRWQJbWaGUoS7eKkt5L9s",
  timeout: 60_000,
  allowCredentials: [],
  userVerification: "discouraged" as const,
};
const response = { id: "AQID", rawId: "AQID", type: "public-key" } as never;

const dialog = () => document.querySelector<HTMLDialogElement>("dialog[open]");
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

interface Scripted extends NativeSecurityKeys {
  pins: string[];
  cancelled: number;
  status(status: KeyStatus): void;
  resolve(value: unknown): void;
  reject(error: unknown): void;
  calls: { server: string; options: unknown }[];
}

function scripted(): Scripted {
  let onStatus: (status: KeyStatus) => void = () => undefined;
  let settle: { resolve(value: unknown): void; reject(error: unknown): void } =
    { resolve: () => undefined, reject: () => undefined };
  const native: Scripted = {
    pins: [],
    cancelled: 0,
    calls: [],
    status: (status) => onStatus(status),
    resolve: (value) => settle.resolve(value),
    reject: (error) => settle.reject(error),
    register: (server, options, report) => {
      native.calls.push({ server, options });
      onStatus = report;
      return new Promise(
        (resolve, reject) => (settle = { resolve: resolve as never, reject }),
      );
    },
    authenticate: (server, options, report) => {
      native.calls.push({ server, options });
      onStatus = report;
      return new Promise(
        (resolve, reject) => (settle = { resolve: resolve as never, reject }),
      );
    },
    pin: async (pin) => void native.pins.push(pin),
    cancel: async () => {
      native.cancelled += 1;
      native.reject(keyError("cancelled"));
    },
  };

  return native;
}

beforeEach(() => {
  for (const element of document.querySelectorAll("dialog")) element.remove();
});

describe("the security key prompt", () => {
  test("follows the key from insert to touch and closes when done", async () => {
    const native = scripted();
    const pending = promptedSecurityKeys(native).authenticate(
      request,
      "https://eu.passky.org",
    );
    await tick();

    expect(dialog()!.textContent).toContain("Insert your security key");
    native.status({ kind: "touch" });
    expect(dialog()!.textContent).toContain("Touch your security key.");
    native.status({ kind: "select" });
    expect(dialog()!.textContent).toContain("Several security keys");

    native.resolve(response);
    expect(await pending).toBe(response);
    expect(dialog()).toBeNull();
    expect(native.calls).toEqual([
      { server: "https://eu.passky.org", options: request },
    ]);
    expect(native.cancelled).toBe(0);
  });

  test("asks for the PIN, reports wrong PINs and sends it only to the key", async () => {
    const native = scripted();
    const pending = promptedSecurityKeys(native).register(
      creation,
      "https://eu.passky.org",
    );
    await tick();

    const form = () => dialog()!.querySelector<HTMLFormElement>("form")!;
    expect(form().hidden).toBe(true);

    native.status({ kind: "pin", attempts: null, retry: false });
    expect(form().hidden).toBe(false);
    form().requestSubmit();
    await tick();
    expect(dialog()!.textContent).toContain("Enter the PIN.");
    expect(native.pins).toEqual([]);

    const input = dialog()!.querySelector<HTMLInputElement>(
      "input[name=key-pin]",
    )!;
    input.value = "1234";
    form().requestSubmit();
    await tick();
    expect(native.pins).toEqual(["1234"]);
    expect(input.value).toBe("");
    expect(form().hidden).toBe(true);

    native.status({ kind: "pin", attempts: 6, retry: true });
    expect(dialog()!.textContent).toContain("6 attempts left");

    native.resolve(response);
    await pending;
    expect(document.body.innerHTML).not.toContain("1234");
  });

  test("cancels the key when the dialog is closed", async () => {
    const native = scripted();
    const pending = promptedSecurityKeys(native).authenticate(
      request,
      "https://eu.passky.org",
    );
    await tick();

    dialog()!.close();
    const error = await pending.then(
      () => null,
      (caught) => caught,
    );

    expect(native.cancelled).toBe(1);
    expect(describeError(error)).toBe(
      "The security key request was cancelled.",
    );
  });

  test("closes and reports errors from the key", async () => {
    const native = scripted();
    const pending = promptedSecurityKeys(native).register(
      creation,
      "https://eu.passky.org",
    );
    await tick();

    native.reject(keyError("already-registered"));
    const error = await pending.then(
      () => null,
      (caught) => caught,
    );

    expect(dialog()).toBeNull();
    expect(native.cancelled).toBe(0);
    expect(describeError(error)).toBe("This security key is already added.");
  });
});

describe("the native bridge", () => {
  function bridge(
    answer: (command: string, args?: Record<string, unknown>) => unknown,
  ) {
    const calls: { command: string; args?: Record<string, unknown> }[] = [];
    const channels: StatusChannel<unknown>[] = [];
    const native = nativeSecurityKeys(
      async (command, args) => {
        calls.push({ command, args });
        return answer(command, args);
      },
      <T>() => {
        const channel = {
          onmessage: (_message: T) => undefined,
        } as StatusChannel<T>;
        channels.push(channel as StatusChannel<unknown>);
        return channel;
      },
    );

    return { native, calls, channels };
  }

  test("passes the server and options to Rust and streams the status", async () => {
    const seen: KeyStatus[] = [];
    const { native, calls, channels } = bridge((_command, args) => {
      (args!.status as StatusChannel<KeyStatus>).onmessage({ kind: "touch" });
      return response;
    });

    expect(
      await native.authenticate("https://eu.passky.org", request, (status) =>
        seen.push(status),
      ),
    ).toBe(response);
    expect(calls).toEqual([
      {
        command: "security_key_authenticate",
        args: {
          server: "https://eu.passky.org",
          options: request,
          status: channels[0],
        },
      },
    ]);
    expect(seen).toEqual([{ kind: "touch" }]);
  });

  test("turns Rust errors into readable errors", async () => {
    const failing = (code: unknown) =>
      bridge(() => {
        throw code;
      })
        .native.register("https://eu.passky.org", creation, () => undefined)
        .then(
          () => null,
          (caught) => caught,
        );

    expect(await failing("cancelled")).toBeInstanceOf(DOMException);
    expect(((await failing("wrong-server")) as PasskyApiError).code).toBe(
      "SECURITY_KEY_WRONG_SERVER",
    );
    expect(((await failing("pin-blocked")) as PasskyApiError).code).toBe(
      "SECURITY_KEY_PIN_BLOCKED",
    );
    expect(((await failing("<img src=x>")) as PasskyApiError).code).toBe(
      "SECURITY_KEY_DEVICE",
    );
    expect(((await failing({ weird: true })) as PasskyApiError).code).toBe(
      "SECURITY_KEY_DEVICE",
    );
    expect(describeError(await failing("wrong-server"))).toContain(
      "another website",
    );
  });

  test("sends the PIN and cancels through Rust", async () => {
    const { native, calls } = bridge(() => undefined);
    await native.pin("4321");
    await native.cancel();

    expect(calls).toEqual([
      { command: "security_key_pin", args: { pin: "4321" } },
      { command: "security_key_cancel", args: undefined },
    ]);
  });
});
