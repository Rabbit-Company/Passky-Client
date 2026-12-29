import type { S3Send } from "../vault-sync/index.ts";

/** A request of a sync as the app sends it from outside the window (src-tauri/src/storage_request.rs). */
export interface StorageRequest {
	url: string;
	method: string;
	headers: Record<string, string>;
	body: string | null;
}

/** What the storage answered: the status, the name it gave the content, and the content or its error. */
export interface StorageAnswer {
	status: number;
	etag: string | null;
	body: string;
}

/** The statuses that come without content, which a `Response` does not take any for. */
const EMPTY = [204, 205, 304];

/**
 * Sends the requests of a sync through `call` instead of the `fetch` of the page, so the storage needs no setup that
 * lets a page in (CORS). The answer is handed on as the response `fetch` would have given.
 */
export function storageSender(call: (request: StorageRequest) => Promise<StorageAnswer>): S3Send {
	return async (url, request) => {
		const answer = await call({ url, method: request.method, headers: request.headers, body: request.body ?? null });
		if (!Number.isInteger(answer.status) || answer.status < 200 || answer.status > 599) throw new Error("The storage gave no answer.");

		return new Response(EMPTY.includes(answer.status) ? null : answer.body, {
			status: answer.status,
			headers: answer.etag ? { etag: answer.etag } : {},
		});
	};
}
