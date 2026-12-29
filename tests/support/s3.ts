import { signRequest } from "../../src/vault-sync/s3.ts";

export interface FakeS3 {
	endpoint: string;
	settings: { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string };
	/** The objects of the bucket by name. */
	objects: Map<string, string>;
	/** Every request it got, as `METHOD name status`. */
	requests: string[];
	/** Answers every write as if no condition had been sent, as storage without conditional writes does. */
	ignoreConditions: boolean;
	stop(): void;
}

const etagOf = (text: string) => `"${new Bun.CryptoHasher("md5").update(text).digest("hex")}"`;
const failure = (status: number, code: string) =>
	new Response(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`, {
		status,
		headers: { "content-type": "application/xml" },
	});

/**
 * A small S3 on this computer for tests: one bucket, path style addresses, signatures checked against the secret,
 * and conditional reads and writes as Amazon S3 and Cloudflare R2 answer them.
 */
export function fakeS3(options: { /** The website whose pages the bucket lets in, as its CORS rules would. */ cors?: string } = {}): FakeS3 {
	const shared = (response: Response): Response => {
		if (!options.cors) return response;
		response.headers.set("access-control-allow-origin", options.cors);
		response.headers.set("access-control-expose-headers", "ETag");
		return response;
	};

	const objects = new Map<string, string>();
	const requests: string[] = [];
	const secret = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";

	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(request) {
			// What a browser asks before it sends a request of a page to another address.
			if (request.method === "OPTIONS" && options.cors)
				return shared(
					new Response(null, {
						status: 204,
						headers: {
							"access-control-allow-methods": "GET, PUT, DELETE",
							"access-control-allow-headers": request.headers.get("access-control-request-headers") ?? "*",
						},
					}),
				);
			const url = new URL(request.url);
			const [bucket = "", ...parts] = url.pathname.slice(1).split("/").map(decodeURIComponent);
			const name = parts.join("/");
			const body = await request.text();
			const answer = (response: Response) => {
				requests.push(`${request.method} ${name} ${response.status}`);
				return shared(response);
			};

			const authorization = request.headers.get("authorization") ?? "";
			const signed = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(
				authorization,
			);
			if (!signed) return answer(failure(403, "AccessDenied"));
			const [, accessKeyId, , region, names] = signed;
			if (accessKeyId !== fake.settings.accessKeyId) return answer(failure(403, "InvalidAccessKeyId"));

			// The signature must cover the request as it arrived: its headers, its address and its body.
			const time = request.headers.get("x-amz-date") ?? "";
			const at = new Date(time.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, "$1-$2-$3T$4:$5:$6Z"));
			const headers = Object.fromEntries(
				names!
					.split(";")
					.filter((header) => !["host", "x-amz-date", "x-amz-content-sha256"].includes(header))
					.map((header) => [header, request.headers.get(header) ?? ""]),
			);
			const expected = await signRequest(
				{ method: request.method, url, headers, body },
				{ region: region!, accessKeyId: accessKeyId!, secretAccessKey: secret },
				at,
			);
			if (expected.authorization !== authorization || expected["x-amz-content-sha256"] !== request.headers.get("x-amz-content-sha256"))
				return answer(failure(403, "SignatureDoesNotMatch"));
			for (const header of ["if-match", "if-none-match", "content-type"])
				if (request.headers.has(header) && !names!.split(";").includes(header)) return answer(failure(403, "SignatureDoesNotMatch"));

			if (bucket !== fake.settings.bucket) return answer(failure(404, "NoSuchBucket"));
			const current = objects.get(name);

			if (request.method === "GET") {
				if (current === undefined) return answer(failure(404, "NoSuchKey"));
				if (request.headers.get("if-none-match") === etagOf(current)) return answer(new Response(null, { status: 304, headers: { etag: etagOf(current) } }));
				return answer(new Response(current, { headers: { etag: etagOf(current) } }));
			}
			if (request.method === "PUT") {
				if (!fake.ignoreConditions) {
					if (request.headers.get("if-none-match") === "*" && current !== undefined) return answer(failure(412, "PreconditionFailed"));
					const match = request.headers.get("if-match");
					if (match !== null && (current === undefined || match !== etagOf(current))) return answer(failure(412, "PreconditionFailed"));
				}
				objects.set(name, body);
				return answer(new Response(null, { headers: { etag: etagOf(body) } }));
			}
			if (request.method === "DELETE") {
				objects.delete(name);
				return answer(new Response(null, { status: 204 }));
			}
			return answer(failure(405, "MethodNotAllowed"));
		},
	});

	const endpoint = `http://127.0.0.1:${server.port}`;
	const fake: FakeS3 = {
		endpoint,
		settings: { endpoint, region: "auto", bucket: "vaults", accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: secret },
		objects,
		requests,
		ignoreConditions: false,
		stop: () => void server.stop(true),
	};
	return fake;
}
