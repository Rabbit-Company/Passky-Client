const PREMIUM_STORE = "https://store.rabbitpay.net/embed";

/** License keys only work on the server whose database created them, so each official server sells its own. */
const PREMIUM_PRODUCTS: Record<string, string> = {
	"https://eu.passky.org": "passky-premium-eu",
	"https://us.passky.org": "passky-premium-us",
};

/** Where to buy Premium for an account on this server, or null for a self-hosted server whose admin issues its own keys. */
export function premiumStoreUrl(server: string): string | null {
	const product = PREMIUM_PRODUCTS[server.trim().replace(/\/+$/, "").toLowerCase()];
	return product ? `${PREMIUM_STORE}/${product}` : null;
}
