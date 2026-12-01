import { validRequest } from "../extension/passkey-broker.ts";
import type {
  PasskeyAnswer,
  PasskeyRequest,
} from "../extension/passkey-messages.ts";
import type { PasskeyChannel } from "../ui/views/passkey-approval.ts";

export interface AndroidPasskeyRequest {
  kind?: string;
  requestJson?: string;
  origin?: string;
  rpId?: string;
  clientDataHash?: string | null;
  app?: string;
}

export interface AndroidPasskeyBridge {
  request(): Promise<AndroidPasskeyRequest | null>;
  finish(json: string): Promise<void>;
  cancel(name: string): Promise<void>;
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
const ids = (value: unknown) =>
  Array.isArray(value)
    ? value.map((item) => ({ id: object(item).id as string }))
    : [];

export function passkeyRequestFrom(
  kind: string | undefined,
  requestJson: string | undefined,
): PasskeyRequest | null {
  let options: Json;
  try {
    options = object(JSON.parse(requestJson ?? ""));
  } catch {
    return null;
  }

  const request =
    kind === "create"
      ? {
          kind: "create",
          options: {
            rp: { id: object(options.rp).id, name: object(options.rp).name },
            user: {
              id: object(options.user).id,
              name: object(options.user).name,
              displayName: object(options.user).displayName,
            },
            challenge: options.challenge,
            pubKeyCredParams: Array.isArray(options.pubKeyCredParams)
              ? options.pubKeyCredParams.map((parameter) => ({
                  type: object(parameter).type,
                  alg: object(parameter).alg,
                }))
              : [],
            excludeCredentials: ids(options.excludeCredentials),
          },
        }
      : kind === "get"
        ? {
            kind: "get",
            options: {
              rpId: options.rpId,
              challenge: options.challenge,
              allowCredentials: ids(options.allowCredentials),
            },
          }
        : null;

  return validRequest(request) ? request : null;
}

export async function androidPasskeyChannel(
  bridge: AndroidPasskeyBridge,
): Promise<PasskeyChannel | null> {
  const found = await bridge
    .request()
    .catch(() => ({ kind: "invalid" }) as AndroidPasskeyRequest);
  if (!found?.kind) return null;

  const request = passkeyRequestFrom(found.kind, found.requestJson);
  if (!request || !found.origin) {
    await bridge.cancel("NotAllowedError").catch(() => undefined);
    return null;
  }

  return {
    load: async () => ({
      request,
      origin: found.origin!,
      rpId: found.rpId,
      clientDataHash: found.clientDataHash ?? undefined,
      app: found.app,
    }),
    answer(answer: PasskeyAnswer) {
      if (answer.status === "ok")
        void bridge.finish(JSON.stringify(answer.response));
      else
        void bridge.cancel(
          answer.status === "error" ? answer.name : "NotAllowedError",
        );
    },
  };
}
