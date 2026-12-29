import { afterAll, beforeEach, describe, expect, test } from "bun:test";

import { storageSender, type StorageAnswer, type StorageRequest } from "../src/platform/storage-send.ts";
import { S3Client, S3Error } from "../src/vault-sync/index.ts";
import { fakeS3 } from "./support/s3.ts";

const s3 = fakeS3();
afterAll(() => s3.stop());
beforeEach(() => {
	s3.objects.clear();
	s3.requests.length = 0;
});

const sent: StorageRequest[] = [];
/** Does what the app does outside the window: sends the request as it is and hands back three things of the answer. */
async function outside(request: StorageRequest): Promise<StorageAnswer> {
	sent.push(request);
	const response = await fetch(request.url, { method: request.method, headers: request.headers, ...(request.body === null ? {} : { body: request.body }) });
	return { status: response.status, etag: response.headers.get("etag"), body: await response.text() };
}

async function reason(work: Promise<unknown>): Promise<string> {
	try {
		await work;
	} catch (caught) {
		if (caught instanceof S3Error) return caught.reason;
		throw caught;
	}
	return "no error";
}

describe("requests that the app sends for the window", () => {
	const client = (call = outside) => new S3Client(s3.settings, { fetch: storageSender(call) });

	test("read, write and delete as the page's own would", async () => {
		sent.length = 0;
		expect(await client().get("Personal.passky")).toBeNull();
		const etag = await client().put("Personal.passky", "first", null);
		expect(await client().get("Personal.passky")).toEqual({ text: "first", etag });
		// The answers without content: nothing new to read, and a deleted object.
		expect(await client().get("Personal.passky", etag)).toBe("unchanged");
		expect(await reason(client().put("Personal.passky", "second", null))).toBe("changed");
		const next = await client().put("Personal.passky", "second", etag);
		expect(next).not.toBe(etag);
		await client().delete("Personal.passky");
		expect(s3.objects.size).toBe(0);
		expect(s3.requests.map((request) => request.split(" ")[2])).toEqual(["404", "200", "200", "304", "412", "200", "204"]);

		// Only what was signed goes out, and a read carries no content.
		expect(sent.every((request) => Object.keys(request.headers).every((name) => name === name.toLowerCase()))).toBe(true);
		expect(sent[0]).toMatchObject({ method: "GET", body: null, url: `${s3.endpoint}/vaults/Personal.passky` });
		expect(sent[1]).toMatchObject({ method: "PUT", body: "first" });
		expect(Object.keys(sent[1]!.headers).sort()).toEqual(["authorization", "content-type", "if-none-match", "x-amz-content-sha256", "x-amz-date"]);
	});

	test("say what the storage refused", async () => {
		const wrong = new S3Client({ ...s3.settings, secretAccessKey: "wrong" }, { fetch: storageSender(outside) });
		expect(await reason(wrong.get("Personal.passky"))).toBe("denied");
		const elsewhere = new S3Client({ ...s3.settings, bucket: "no-such-bucket" }, { fetch: storageSender(outside) });
		expect(await reason(elsewhere.get("Personal.passky"))).toBe("no-bucket");
	});

	test("count as unreachable when the app could not send them or got no real answer", async () => {
		expect(await reason(client(() => Promise.reject("unreachable")).get("Personal.passky"))).toBe("unreachable");
		expect(await reason(client(() => Promise.reject("address")).put("Personal.passky", "first", null))).toBe("unreachable");
		for (const status of [0, 101, 199, 600, 200.5, Number.NaN])
			expect(await reason(client(async () => ({ status, etag: null, body: "" })).get("Personal.passky"))).toBe("unreachable");
		// A redirect is an answer, and one the sync does not follow.
		expect(await reason(client(async () => ({ status: 307, etag: null, body: "" })).get("Personal.passky"))).toBe("failed");
		// So is an answer that names no content.
		expect(await reason(client(async () => ({ status: 200, etag: null, body: "vault" })).get("Personal.passky"))).toBe("failed");
	});
});
