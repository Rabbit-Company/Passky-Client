import type { PasskeyAssertion, PasskeyRegistration } from "../core/passkey.ts";
import { BRIDGE_SOURCE, PAGE_SOURCE, type PageRequest, type PasskeyAnswer, type PasskeyRequest, type PasskeySignalRequest } from "./passkey-messages.ts";

type Binary = ArrayBuffer | ArrayBufferView;

function bytesOf(value: Binary): Uint8Array {
	return value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}

export function encode(value: Binary): string {
	let binary = "";
	for (const byte of bytesOf(value)) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decode(text: string): ArrayBuffer {
	const padded = text
		.replace(/-/g, "+")
		.replace(/_/g, "/")
		.padEnd(Math.ceil(text.length / 4) * 4, "=");
	return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0)).buffer;
}

export function creationRequest(options: PublicKeyCredentialCreationOptions, conditional = false): PasskeyRequest {
	return {
		kind: "create",
		...(conditional ? { conditional: true } : {}),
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
			excludeCredentials: (options.excludeCredentials ?? []).map((descriptor) => ({ id: encode(descriptor.id) })),
		},
	};
}

export function assertionRequest(options: PublicKeyCredentialRequestOptions, conditional = false): PasskeyRequest {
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

function withPrototype<T extends object>(prototype: object | undefined, values: T): T {
	const target = Object.create(prototype ?? Object.prototype) as T;
	for (const [key, value] of Object.entries(values)) Object.defineProperty(target, key, { value, enumerable: true });
	return target;
}

export function credentialFrom(answer: PasskeyRegistration | PasskeyAssertion, scope: Window & typeof globalThis = window): Credential {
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
		const response = withPrototype(scope.AuthenticatorAttestationResponse?.prototype, {
			clientDataJSON: decode(registration.clientDataJSON),
			attestationObject: decode(registration.attestationObject),
			getTransports: () => [...registration.transports],
			getAuthenticatorData: () => decode(registration.authenticatorData),
			getPublicKey: () => decode(registration.publicKey),
			getPublicKeyAlgorithm: () => registration.publicKeyAlgorithm,
		});
		return withPrototype(scope.PublicKeyCredential?.prototype, {
			...common,
			response,
		}) as unknown as Credential;
	}

	const assertion = answer.response as PasskeyAssertion["response"];
	const response = withPrototype(scope.AuthenticatorAssertionResponse?.prototype, {
		clientDataJSON: decode(assertion.clientDataJSON),
		authenticatorData: decode(assertion.authenticatorData),
		signature: decode(assertion.signature),
		userHandle: assertion.userHandle ? decode(assertion.userHandle) : null,
	});
	return withPrototype(scope.PublicKeyCredential?.prototype, {
		...common,
		response,
	}) as unknown as Credential;
}

type SignalMethods = {
	signalUnknownCredential?: (options: { rpId: string; credentialId: string }) => Promise<void>;
	signalAllAcceptedCredentials?: (options: { rpId: string; userId: string; allAcceptedCredentialIds: string[] }) => Promise<void>;
	signalCurrentUserDetails?: (options: { rpId: string; userId: string; name: string; displayName: string }) => Promise<void>;
};

const BASE64URL = /^[A-Za-z0-9_-]*$/;

/**
 * Passes the updates a website gives about its passkeys to Passky as well as to the browser. Where the browser has no
 * such methods, Passky adds them, so websites send their updates there too. Passky checks every update again in the
 * background, so these checks only give websites the errors that browsers give.
 */
function installSignals(scope: Window & typeof globalThis, send: (request: PasskeySignalRequest) => void): void {
	const target = scope.PublicKeyCredential as (typeof PublicKeyCredential & SignalMethods) | undefined;
	if (!target) return;
	const check = (options: Record<string, unknown> | undefined, ids: string[], texts: string[], lists: string[] = []) => {
		if (!options || typeof options.rpId !== "string") throw new TypeError("The rpId is required.");
		for (const key of texts) if (typeof options[key] !== "string") throw new TypeError(`The ${key} is required.`);
		for (const key of ids) if (typeof options[key] !== "string" || !BASE64URL.test(options[key])) throw new TypeError(`The ${key} is not base64url.`);
		for (const key of lists) {
			const list = options[key];
			if (!Array.isArray(list) || !list.every((id) => typeof id === "string" && BASE64URL.test(id))) throw new TypeError(`The ${key} are not base64url.`);
		}
		return options as Record<string, unknown> & { rpId: string };
	};
	const wrap = <K extends keyof SignalMethods>(name: K, read: (options: Record<string, unknown>) => PasskeySignalRequest) => {
		const original = target[name]?.bind(target) as ((options: unknown) => Promise<void>) | undefined;
		(target as SignalMethods)[name] = ((options: unknown) => {
			const browser = original ? original(options) : null;
			try {
				send(read(options as Record<string, unknown>));
			} catch (error) {
				if (!browser) return Promise.reject(error);
			}
			return browser ?? Promise.resolve();
		}) as SignalMethods[K];
	};
	wrap("signalUnknownCredential", (options) => {
		const checked = check(options, ["credentialId"], []);
		return { kind: "signal", rpId: checked.rpId, signal: { type: "unknown", credentialId: checked.credentialId as string } };
	});
	wrap("signalAllAcceptedCredentials", (options) => {
		const checked = check(options, ["userId"], [], ["allAcceptedCredentialIds"]);
		const credentialIds = [...(checked.allAcceptedCredentialIds as string[])];
		return { kind: "signal", rpId: checked.rpId, signal: { type: "accepted", userId: checked.userId as string, credentialIds } };
	});
	wrap("signalCurrentUserDetails", (options) => {
		const checked = check(options, ["userId"], ["name", "displayName"]);
		const signal = { type: "user", userId: checked.userId as string, name: checked.name as string, displayName: checked.displayName as string } as const;
		return { kind: "signal", rpId: checked.rpId, signal };
	});
}

export function installPasskeyHook(scope: Window & typeof globalThis = window): void {
	const credentials = scope.navigator?.credentials;
	if (!credentials) return;

	const original = {
		create: credentials.create.bind(credentials),
		get: credentials.get.bind(credentials),
	};
	let next = 0;

	const ask = (request: PageRequest, signal?: AbortSignal | null, id = `${Date.now()}-${(next += 1)}`) =>
		new Promise<PasskeyAnswer>((resolve, reject) => {
			const listen = (event: MessageEvent) => {
				if (event.source !== scope || event.data?.source !== BRIDGE_SOURCE || event.data.id !== id) return;
				scope.removeEventListener("message", listen);
				resolve(event.data.answer as PasskeyAnswer);
			};
			if (signal?.aborted) return reject(new DOMException("The operation was aborted.", "AbortError"));
			signal?.addEventListener("abort", () => {
				scope.removeEventListener("message", listen);
				reject(new DOMException("The operation was aborted.", "AbortError"));
			});
			scope.addEventListener("message", listen);
			scope.postMessage({ source: PAGE_SOURCE, id, request }, scope.location.origin);
		});

	const handle = async (request: PasskeyRequest, signal: AbortSignal | null | undefined, fallback: () => Promise<Credential | null>) => {
		const answer = await ask(request, signal);
		if (answer.status === "fallback") return fallback();
		if (answer.status === "error") throw new DOMException(answer.message, answer.name);
		return credentialFrom(answer.response, scope);
	};

	credentials.create = function (options?: CredentialCreationOptions) {
		if (!options?.publicKey) return original.create(options);
		let request: PasskeyRequest;
		try {
			request = creationRequest(options.publicKey, (options as { mediation?: string }).mediation === "conditional");
		} catch {
			return original.create(options);
		}
		return handle(request, options.signal, () => original.create(options));
	};

	// Websites only ask for a passkey after a password sign-in when the browser says that it can make one.
	const publicKeyCredential = scope.PublicKeyCredential as
		(typeof PublicKeyCredential & { getClientCapabilities?: () => Promise<Record<string, boolean>> }) | undefined;
	const capabilities = publicKeyCredential?.getClientCapabilities?.bind(publicKeyCredential);
	if (publicKeyCredential && capabilities)
		publicKeyCredential.getClientCapabilities = async () => ({ ...(await capabilities()), conditionalCreate: true, conditionalGet: true });

	installSignals(scope, (request) => void ask(request).catch(() => undefined));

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
		options.signal?.addEventListener("abort", () => browser.abort(options.signal!.reason));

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
						scope.postMessage({ source: PAGE_SOURCE, cancel: id }, scope.location.origin);
						resolve(credential);
					}),
				(error) => {
					browserFailure = error;
					if (!passkyWaiting || options.signal?.aborted) settle(() => reject(error));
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
		if (!options?.publicKey || options.mediation === "conditional") return original.get(options);
		let request: PasskeyRequest;
		try {
			request = assertionRequest(options.publicKey);
		} catch {
			return original.get(options);
		}
		return handle(request, options.signal, () => original.get(options));
	};
}
