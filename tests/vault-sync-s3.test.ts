import { describe, expect, test } from "bun:test";

import { signRequest } from "../src/vault-sync/s3.ts";

// The examples Amazon publishes for Signature Version 4 with S3 ("Signature Calculations for the Authorization
// Header: Transferring Payload in a Single Chunk"). A signer that gives these signatures signs as S3 expects.
const example = { region: "us-east-1", accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" };
const at = new Date("2013-05-24T00:00:00.000Z");
const signature = (headers: Record<string, string>) => /Signature=([0-9a-f]{64})$/.exec(headers.authorization!)?.[1];

describe("the signature of a storage request", () => {
	test("matches Amazon's example of reading an object", async () => {
		const headers = await signRequest(
			{ method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"), headers: { Range: "bytes=0-9" } },
			example,
			at,
		);
		expect(headers.authorization).toStartWith(
			"AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=",
		);
		expect(signature(headers)).toBe("f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
		expect(headers["x-amz-content-sha256"]).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
		expect(headers["x-amz-date"]).toBe("20130524T000000Z");
		expect("host" in headers).toBe(false);
	});

	test("matches Amazon's example of writing an object", async () => {
		const headers = await signRequest(
			{
				method: "PUT",
				url: new URL("https://examplebucket.s3.amazonaws.com/test%24file.text"),
				headers: { Date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
				body: "Welcome to Amazon S3.",
			},
			example,
			at,
		);
		expect(headers["x-amz-content-sha256"]).toBe("44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072");
		expect(signature(headers)).toBe("98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
	});

	test("matches Amazon's examples with a query", async () => {
		const lifecycle = await signRequest({ method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/?lifecycle") }, example, at);
		expect(signature(lifecycle)).toBe("fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543");

		const list = await signRequest({ method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J") }, example, at);
		expect(signature(list)).toBe("34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
	});
});
