// Talks to S3 compatible storage, such as Amazon S3, Cloudflare R2 or MinIO: reads, writes and deletes one object
// at a time. Every request is signed with AWS Signature Version 4, so the storage takes it only from the holder of
// the access key, and only as it was sent.

export interface S3Settings {
	/** Where the storage answers, such as https://<account>.r2.cloudflarestorage.com or https://s3.eu-central-1.amazonaws.com. */
	endpoint: string;
	/** The region the storage signs for. Cloudflare R2 takes `auto`. */
	region: string;
	bucket: string;
	accessKeyId: string;
	secretAccessKey: string;
}

export type S3Reason =
	/** The storage could not be reached. */
	| "unreachable"
	/** The storage refused the access key, or the key may not do this. */
	| "denied"
	/** The bucket does not exist. */
	| "no-bucket"
	/** The object is not the one the write named, or is there when it should not be. */
	| "changed"
	/** The settings are not ones Passky talks to, such as an address without encryption. */
	| "invalid-settings"
	/** The object is larger than the caller takes. */
	| "too-large"
	/** The storage does not refuse a write it should refuse, so two devices could write over each other there. */
	| "unconditional"
	| "failed";

export class S3Error extends Error {
	constructor(
		readonly reason: S3Reason,
		/** The HTTP status, or 0 when there was no answer. */
		readonly status = 0,
		/** The error code the storage gave, such as `NoSuchBucket`. */
		readonly code = "",
	) {
		super(`The storage request failed (${reason}${status ? `, ${status}` : ""}${code ? `, ${code}` : ""}).`);
		this.name = "S3Error";
	}
}

export interface S3Object {
	text: string;
	/** Names exactly this content of the object, as the storage gave it. */
	etag: string;
}

/** Sends one request. The `fetch` of a page fits, and so does anything that sends from elsewhere, as an app does. */
export type S3Send = (
	url: string,
	request: { method: string; headers: Record<string, string>; body?: string; cache: "no-store"; redirect: "error" },
) => Promise<Response>;

export interface S3Options {
	/** Sends the request. The default is the `fetch` of the page. */
	fetch?: S3Send;
	/** The clock. Tests set it. */
	now?: () => Date;
	/** The most bytes a read takes. */
	maxSize?: number;
}

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer | Uint8Array): string => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

async function sha256(text: string): Promise<string> {
	return hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

async function hmac(key: Uint8Array | ArrayBuffer, text: string): Promise<ArrayBuffer> {
	const imported = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	return crypto.subtle.sign("HMAC", imported, encoder.encode(text));
}

/** Percent encoding as the signature wants it: everything but letters, digits, `-`, `.`, `_` and `~`. */
function encode(text: string): string {
	return encodeURIComponent(text).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

export interface SignedRequest {
	method: string;
	/** The whole address, already encoded as it is sent. */
	url: URL;
	/** The headers to send and to sign. `host`, `x-amz-date` and `x-amz-content-sha256` are added. */
	headers?: Record<string, string>;
	body?: string;
}

/**
 * The headers of a request with its AWS Signature Version 4, for the `s3` service. Every header that is given is
 * signed, so none can be changed or dropped on the way without the storage noticing.
 */
export async function signRequest(
	request: SignedRequest,
	settings: Pick<S3Settings, "region" | "accessKeyId" | "secretAccessKey">,
	now: Date,
): Promise<Record<string, string>> {
	const time = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
	const day = time.slice(0, 8);
	const headers: Record<string, string> = {};
	for (const [name, value] of Object.entries(request.headers ?? {})) headers[name.toLowerCase()] = value.trim().replace(/\s+/g, " ");
	headers.host = request.url.host;
	headers["x-amz-content-sha256"] = await sha256(request.body ?? "");
	headers["x-amz-date"] = time;

	const names = Object.keys(headers).sort();
	const query = [...request.url.searchParams]
		.map(([name, value]) => [encode(name), encode(value)] as const)
		.sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
		.map(([name, value]) => `${name}=${value}`)
		.join("&");
	const canonical = [
		request.method,
		request.url.pathname,
		query,
		...names.map((name) => `${name}:${headers[name]}`),
		"",
		names.join(";"),
		headers["x-amz-content-sha256"],
	].join("\n");

	const scope = `${day}/${settings.region}/s3/aws4_request`;
	const toSign = ["AWS4-HMAC-SHA256", time, scope, await sha256(canonical)].join("\n");
	let key = await hmac(encoder.encode(`AWS4${settings.secretAccessKey}`), day);
	for (const part of [settings.region, "s3", "aws4_request"]) key = await hmac(key, part);
	const signature = hex(await hmac(key, toSign));

	const { host: _, ...sent } = headers;
	return {
		...sent,
		authorization: `AWS4-HMAC-SHA256 Credential=${settings.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
	};
}

/** The address of the storage, or null when it is not one Passky talks to: only encrypted, or on this computer. */
export function storageEndpoint(endpoint: string): URL | null {
	let url: URL;
	try {
		url = new URL(endpoint.trim());
	} catch {
		return null;
	}
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
	if (url.username || url.password || url.search || url.hash) return null;
	return url;
}

/** Whether these are settings a client can be made from. */
export function validS3Settings(settings: S3Settings): boolean {
	return (
		storageEndpoint(settings.endpoint) !== null &&
		/^[a-z0-9-]{1,32}$/.test(settings.region) &&
		/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(settings.bucket) &&
		/^[\x21-\x7e]{1,128}$/.test(settings.accessKeyId) &&
		/^[\x21-\x7e]{1,256}$/.test(settings.secretAccessKey)
	);
}

/** The error code in the XML that S3 answers a failed request with. */
function errorCode(body: string): string {
	return /<Code>([A-Za-z0-9.]{1,64})<\/Code>/.exec(body)?.[1] ?? "";
}

function reasonOf(status: number, code: string): S3Reason {
	if (code === "NoSuchBucket") return "no-bucket";
	if (status === 412 || status === 409 || code === "PreconditionFailed" || code === "ConditionalRequestConflict") return "changed";
	if (status === 401 || status === 403) return "denied";
	return "failed";
}

export class S3Client {
	private readonly base: URL;
	private readonly send: S3Send;
	private readonly now: () => Date;
	private readonly maxSize: number;

	constructor(
		private readonly settings: S3Settings,
		options: S3Options = {},
	) {
		const base = validS3Settings(settings) ? storageEndpoint(settings.endpoint) : null;
		if (!base) throw new S3Error("invalid-settings");
		this.base = base;
		this.send = options.fetch ?? ((url, request) => fetch(url, request));
		this.now = options.now ?? (() => new Date());
		this.maxSize = options.maxSize ?? 256 * 1024 * 1024;
	}

	/**
	 * Reads an object, or gives null when there is none. With `known`, the ETag of a copy the caller has, the answer
	 * is `"unchanged"` when the storage still holds that copy, and nothing is downloaded.
	 */
	async get(key: string, known?: string): Promise<S3Object | "unchanged" | null> {
		const response = await this.request("GET", key, known ? { "if-none-match": known } : {});
		if (response.status === 304) return "unchanged";
		if (response.status === 404) {
			if (errorCode(await response.text()) === "NoSuchBucket") throw new S3Error("no-bucket", 404, "NoSuchBucket");
			return null;
		}
		if (!response.ok) throw await this.failure(response);

		const etag = response.headers.get("etag");
		if (!etag) throw new S3Error("failed", response.status, "MissingETag");
		if (Number(response.headers.get("content-length") ?? 0) > this.maxSize) throw new S3Error("too-large", response.status);
		const text = await response.text();
		if (text.length > this.maxSize) throw new S3Error("too-large", response.status);
		return { text, etag };
	}

	/**
	 * Writes an object and returns its new ETag. `replaces` is the ETag of the copy this takes the place of, or null
	 * when there must be no object yet. The storage refuses the write with `changed` when that does not hold, so two
	 * devices never write over each other.
	 */
	async put(key: string, text: string, replaces: string | null): Promise<string> {
		const condition: Record<string, string> = replaces === null ? { "if-none-match": "*" } : { "if-match": replaces };
		const response = await this.request("PUT", key, { "content-type": "application/octet-stream", ...condition }, text);
		if (!response.ok) throw await this.failure(response);

		const etag = response.headers.get("etag");
		if (!etag) throw new S3Error("failed", response.status, "MissingETag");
		return etag;
	}

	async delete(key: string): Promise<void> {
		const response = await this.request("DELETE", key, {});
		if (!response.ok && response.status !== 404) throw await this.failure(response);
	}

	private async failure(response: Response): Promise<S3Error> {
		const code = errorCode(await response.text().catch(() => ""));
		return new S3Error(reasonOf(response.status, code), response.status, code);
	}

	private async request(method: string, key: string, headers: Record<string, string>, body?: string): Promise<Response> {
		// The bucket is part of the path, which every S3 compatible storage takes.
		const path = [this.settings.bucket, ...key.split("/")].map(encode).join("/");
		const url = new URL(`${this.base.pathname.replace(/\/+$/, "")}/${path}`, this.base);
		const signed = await signRequest({ method, url, headers, ...(body === undefined ? {} : { body }) }, this.settings, this.now());

		try {
			// Never from a cache, and never following a redirect to somewhere the signature was not made for.
			return await this.send(url.toString(), { method, headers: signed, cache: "no-store", redirect: "error", ...(body === undefined ? {} : { body }) });
		} catch {
			throw new S3Error("unreachable");
		}
	}
}
