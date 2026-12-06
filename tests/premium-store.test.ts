import { describe, expect, test } from "bun:test";
import { premiumStoreUrl } from "../src/core/premium-store.ts";

describe("premium store", () => {
	test("sends each official server to the product whose keys work there", () => {
		expect(premiumStoreUrl("https://eu.passky.org")).toBe("https://store.rabbitpay.net/embed/passky-premium-eu");
		expect(premiumStoreUrl("https://US.passky.org/ ")).toBe("https://store.rabbitpay.net/embed/passky-premium-us");
	});

	test("offers nothing to buy on a self-hosted server", () => {
		expect(premiumStoreUrl("https://passky.example.com")).toBeNull();
		expect(premiumStoreUrl("http://eu.passky.org")).toBeNull();
	});
});
