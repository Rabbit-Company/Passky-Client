import type { PasskeyAssertion, PasskeyRegistration } from "../core/passkey.ts";
import {
  BRIDGE_SOURCE,
  PAGE_SOURCE,
  type PasskeyAnswer,
  type PasskeyRequest,
} from "./passkey-messages.ts";

type Binary = ArrayBuffer | ArrayBufferView;

function bytesOf(value: Binary): Uint8Array {
  return value instanceof ArrayBuffer
    ? new Uint8Array(value)
    : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}

export function encode(value: Binary): string {
  let binary = "";
  for (const byte of bytesOf(value)) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function decode(text: string): ArrayBuffer {
  const padded = text
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(text.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0))
    .buffer;
}

export function creationRequest(
  options: PublicKeyCredentialCreationOptions,
): PasskeyRequest {
  return {
    kind: "create",
    options: {
      rp: { id: options.rp.id, name: options.rp.name },
      user: {
        id: encode(options.user.id),
        name: options.user.name,
        displayName: options.user.displayName,
      },
      challenge: encode(options.challenge),
      pubKeyCredParams: options.pubKeyCredParams.map((parameter) => ({
        type: parameter.type,
        alg: parameter.alg,
      })),
      excludeCredentials: (options.excludeCredentials ?? []).map(
        (descriptor) => ({ id: encode(descriptor.id) }),
      ),
    },
  };
}

export function assertionRequest(
  options: PublicKeyCredentialRequestOptions,
  conditional = false,
): PasskeyRequest {
  return {
    kind: "get",
    ...(conditional ? { conditional: true } : {}),
    options: {
      rpId: options.rpId,
      challenge: encode(options.challenge),
      allowCredentials: (options.allowCredentials ?? []).map((descriptor) => ({
        id: encode(descriptor.id),
      })),
    },
  };
}

function withPrototype<T extends object>(
  prototype: object | undefined,
  values: T,
): T {
  const target = Object.create(prototype ?? Object.prototype) as T;
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(target, key, { value, enumerable: true });
  return target;
}

export function credentialFrom(
  answer: PasskeyRegistration | PasskeyAssertion,
  scope: Window & typeof globalThis = window,
): Credential {
  const common = {
    id: answer.id,
    rawId: decode(answer.rawId),
    type: "public-key",
    authenticatorAttachment: answer.authenticatorAttachment,
    getClientExtensionResults: () => ({}),
    toJSON: () => answer,
  };

  if ("attestationObject" in answer.response) {
    const registration = answer.response;
    const response = withPrototype(
      scope.AuthenticatorAttestationResponse?.prototype,
      {
        clientDataJSON: decode(registration.clientDataJSON),
        attestationObject: decode(registration.attestationObject),
        getTransports: () => [...registration.transports],
        getAuthenticatorData: () => decode(registration.authenticatorData),
        getPublicKey: () => decode(registration.publicKey),
        getPublicKeyAlgorithm: () => registration.publicKeyAlgorithm,
      },
    );
    return withPrototype(scope.PublicKeyCredential?.prototype, {
      ...common,
      response,
    }) as unknown as Credential;
  }

  const assertion = answer.response as PasskeyAssertion["response"];
  const response = withPrototype(
    scope.AuthenticatorAssertionResponse?.prototype,
    {
      clientDataJSON: decode(assertion.clientDataJSON),
      authenticatorData: decode(assertion.authenticatorData),
      signature: decode(assertion.signature),
      userHandle: assertion.userHandle ? decode(assertion.userHandle) : null,
    },
  );
  return withPrototype(scope.PublicKeyCredential?.prototype, {
    ...common,
    response,
  }) as unknown as Credential;
}

export function installPasskeyHook(
  scope: Window & typeof globalThis = window,
): void {
  const credentials = scope.navigator?.credentials;
  if (!credentials) return;

  const original = {
    create: credentials.create.bind(credentials),
    get: credentials.get.bind(credentials),
  };
  let next = 0;

  const ask = (
    request: PasskeyRequest,
    signal?: AbortSignal | null,
    id = `${Date.now()}-${(next += 1)}`,
  ) =>
    new Promise<PasskeyAnswer>((resolve, reject) => {
      const listen = (event: MessageEvent) => {
        if (
          event.source !== scope ||
          event.data?.source !== BRIDGE_SOURCE ||
          event.data.id !== id
        )
          return;
        scope.removeEventListener("message", listen);
        resolve(event.data.answer as PasskeyAnswer);
      };
      if (signal?.aborted)
        return reject(
          new DOMException("The operation was aborted.", "AbortError"),
        );
      signal?.addEventListener("abort", () => {
        scope.removeEventListener("message", listen);
        reject(new DOMException("The operation was aborted.", "AbortError"));
      });
      scope.addEventListener("message", listen);
      scope.postMessage(
        { source: PAGE_SOURCE, id, request },
        scope.location.origin,
      );
    });

  const handle = async (
    request: PasskeyRequest,
    signal: AbortSignal | null | undefined,
    fallback: () => Promise<Credential | null>,
  ) => {
    const answer = await ask(request, signal);
    if (answer.status === "fallback") return fallback();
    if (answer.status === "error")
      throw new DOMException(answer.message, answer.name);
    return credentialFrom(answer.response, scope);
  };

  credentials.create = function (options?: CredentialCreationOptions) {
    if (!options?.publicKey) return original.create(options);
    let request: PasskeyRequest;
    try {
      request = creationRequest(options.publicKey);
    } catch {
      return original.create(options);
    }
    return handle(request, options.signal, () => original.create(options));
  };

  const conditional = (
    options: CredentialRequestOptions & {
      publicKey: PublicKeyCredentialRequestOptions;
    },
  ) => {
    let request: PasskeyRequest;
    try {
      request = assertionRequest(options.publicKey, true);
    } catch {
      return original.get(options);
    }

    const id = `${Date.now()}-${(next += 1)}`;
    const browser = new AbortController();
    options.signal?.addEventListener("abort", () =>
      browser.abort(options.signal!.reason),
    );

    return new Promise<Credential | null>((resolve, reject) => {
      let settled = false;
      let passkyWaiting = true;
      let browserFailure: unknown = null;
      const settle = (finish: () => void) => {
        if (settled) return;
        settled = true;
        finish();
      };

      original.get({ ...options, signal: browser.signal }).then(
        (credential) =>
          settle(() => {
            scope.postMessage(
              { source: PAGE_SOURCE, cancel: id },
              scope.location.origin,
            );
            resolve(credential);
          }),
        (error) => {
          browserFailure = error;
          if (!passkyWaiting || options.signal?.aborted)
            settle(() => reject(error));
        },
      );

      ask(request, options.signal, id).then(
        (answer) => {
          passkyWaiting = false;
          if (answer.status === "ok")
            return settle(() => {
              browser.abort();
              resolve(credentialFrom(answer.response, scope));
            });
          if (browserFailure !== null) settle(() => reject(browserFailure));
        },
        (error) => settle(() => reject(error)),
      );
    });
  };

  credentials.get = function (options?: CredentialRequestOptions) {
    if (options?.publicKey && options.mediation === "conditional")
      return conditional(
        options as CredentialRequestOptions & {
          publicKey: PublicKeyCredentialRequestOptions;
        },
      );
    if (!options?.publicKey || options.mediation === "conditional")
      return original.get(options);
    let request: PasskeyRequest;
    try {
      request = assertionRequest(options.publicKey);
    } catch {
      return original.get(options);
    }
    return handle(request, options.signal, () => original.get(options));
  };
}
