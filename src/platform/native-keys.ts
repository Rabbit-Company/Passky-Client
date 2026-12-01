import { PasskyApiError } from "@rabbit-company/passky-api";
import type {
  AuthenticationResponseJSON,
  CreationOptionsJSON,
  RegistrationResponseJSON,
  RequestOptionsJSON,
} from "@rabbit-company/webauthn";

export type KeyStatus =
  | { kind: "waiting" }
  | { kind: "touch" }
  | { kind: "select" }
  | { kind: "pin"; attempts: number | null; retry: boolean }
  | { kind: "pin-length" };

export interface StatusChannel<T> {
  onmessage: (message: T) => void;
}

export type Invoke = (
  command: string,
  args?: Record<string, unknown>,
) => Promise<unknown>;

export interface NativeSecurityKeys {
  register(
    server: string,
    options: CreationOptionsJSON,
    onStatus: (status: KeyStatus) => void,
  ): Promise<RegistrationResponseJSON>;
  authenticate(
    server: string,
    options: RequestOptionsJSON,
    onStatus: (status: KeyStatus) => void,
  ): Promise<AuthenticationResponseJSON>;
  pin(pin: string): Promise<void>;
  cancel(): Promise<void>;
}

export function keyError(code: unknown): Error {
  if (code === "cancelled")
    return new DOMException(
      "The security key request was cancelled.",
      "NotAllowedError",
    );

  const name =
    typeof code === "string" && /^[a-z-]{1,40}$/.test(code) ? code : "device";
  return new PasskyApiError(
    `SECURITY_KEY_${name.toUpperCase().replaceAll("-", "_")}`,
    "The security key request failed.",
  );
}

export function nativeSecurityKeys(
  invoke: Invoke,
  channel: <T>() => StatusChannel<T>,
): NativeSecurityKeys {
  const run = async <T>(
    command: string,
    server: string,
    options: unknown,
    onStatus: (status: KeyStatus) => void,
  ): Promise<T> => {
    const status = channel<KeyStatus>();
    status.onmessage = onStatus;

    try {
      return (await invoke(command, { server, options, status })) as T;
    } catch (caught) {
      throw keyError(caught);
    }
  };

  return {
    register: (server, options, onStatus) =>
      run("security_key_register", server, options, onStatus),
    authenticate: (server, options, onStatus) =>
      run("security_key_authenticate", server, options, onStatus),
    pin: async (pin) => {
      try {
        await invoke("security_key_pin", { pin });
      } catch (caught) {
        throw keyError(caught);
      }
    },
    cancel: async () =>
      void (await invoke("security_key_cancel").catch(() => undefined)),
  };
}
