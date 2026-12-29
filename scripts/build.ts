import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { watch } from "node:fs";

import { PASSKEY_ORIGINS } from "../src/extension/passkey-messages.ts";

const targets = ["app", "web", "chromium", "firefox", "safari"] as const;
type Target = (typeof targets)[number];

const args = new Set(process.argv.slice(2));
const selected = targets.filter((name) => args.has(`--${name}`));
if (args.has("--all") && (selected.length > 0 || args.has("--source"))) throw new Error("--all cannot be combined with a target or --source");
if (selected.length > 1) throw new Error("Select one build target or use --all");
const buildTargets: readonly Target[] = args.has("--all") ? targets : [selected[0] ?? "app"];
const development = args.has("--watch") || args.has("--dev");
const argon2id = join("node_modules", "@rabbit-company", "argon2id", "module");

export const contentSecurityPolicy = [
	"default-src 'self'",
	"script-src 'self' 'wasm-unsafe-eval'",
	"style-src 'self'",
	"img-src 'self' data: https://icons.duckduckgo.com",
	"connect-src 'self' https: http: ipc: http://ipc.localhost",
	"worker-src 'self'",
	"object-src 'none'",
	"base-uri 'none'",
	"form-action 'none'",
].join("; ");

const extensionTargets = new Set<Target>(["chromium", "firefox", "safari"]);
type Browser = "chromium" | "firefox" | "safari";

const viewport = '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />';

/**
 * The index.html of a build target. The app build turns off pinch zoom, so Passky behaves like other native apps on
 * iOS and Android and the phone does not zoom in when an input gets focus. People who need bigger text use the text
 * size of the system instead. The web vault keeps zoom, because browsers rely on it for accessibility.
 */
export function pageHtml(target: Target, template: string): string {
	if (!template.includes(viewport)) throw new Error("index.html has no viewport tag in the expected form");
	let html = template.replace("%CONTENT_SECURITY_POLICY%", contentSecurityPolicy);
	if (target === "app") html = html.replace(viewport, viewport.replace("initial-scale=1,", "initial-scale=1, maximum-scale=1, user-scalable=no,"));
	if (extensionTargets.has(target)) html = html.replace('<html lang="en">', '<html lang="en" class="popup">');
	return html;
}

/**
 * The _headers file of the web vault, read by Cloudflare Pages and Netlify. It sends the Content Security Policy as a
 * header too, because browsers ignore frame-ancestors in the meta tag, and that is what stops other sites from framing
 * the vault.
 */
export function webHeaders(): string {
	return [
		"/*",
		`  Content-Security-Policy: ${contentSecurityPolicy}; frame-ancestors 'none'`,
		"  X-Frame-Options: DENY",
		"  X-Content-Type-Options: nosniff",
		"  Referrer-Policy: no-referrer",
		"  Strict-Transport-Security: max-age=31536000; includeSubDomains",
		"  Cross-Origin-Opener-Policy: same-origin",
		"  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), publickey-credentials-create=(self), publickey-credentials-get=(self)",
		"",
	].join("\n");
}

/**
 * The manifest.json of a browser extension. Safari takes the Chromium manifest without what Safari does not have:
 * offscreen documents (clearing the clipboard falls back to the popup) and reading the clipboard.
 */
export function manifest(browser: Browser, version: string): Record<string, unknown> {
	const icons = {
		16: "icons/logo16.png",
		32: "icons/logo32.png",
		48: "icons/logo48.png",
		128: "icons/logo128.png",
	};

	return {
		manifest_version: 3,
		name: "__MSG_name__",
		short_name: "Passky",
		description: "__MSG_description__",
		default_locale: "en",
		version,
		homepage_url: "https://passky.org",
		permissions: ["storage", "alarms", "activeTab", "scripting", "clipboardWrite", ...(browser === "chromium" ? ["offscreen"] : [])],
		optional_host_permissions: PASSKEY_ORIGINS,
		...(browser === "safari" ? {} : { optional_permissions: browser === "firefox" ? ["clipboardRead", ...PASSKEY_ORIGINS] : ["clipboardRead"] }),
		action: {
			default_popup: "index.html",
			default_title: "Passky",
			default_icon: icons,
		},
		icons,
		commands: {
			"fill-login": {
				// Chrome on a Mac does not give Command+Shift+L to extensions, and leaves the shortcut unset. Control+Shift+L
				// keeps the letter of the other systems and types no character, as Option+Shift+L would.
				suggested_key: { default: "Ctrl+Shift+L", mac: "MacCtrl+Shift+L" },
				description: "__MSG_commandFillLogin__",
			},
		},
		background:
			browser === "chromium"
				? { service_worker: "background.js", type: "module" }
				: browser === "safari"
					? { service_worker: "background.js" }
					: { scripts: ["background.js"], type: "module" },
		content_security_policy: {
			extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
		},
		...(browser === "firefox"
			? {
					browser_specific_settings: {
						gecko: {
							id: "{c27461c5-20e7-47b4-9e82-9f48e8d5e005}",
							strict_min_version: "128.0",
						},
					},
				}
			: browser === "chromium"
				? { minimum_chrome_version: "116" }
				: {}),
	};
}

async function run(command: string[]): Promise<void> {
	const child = Bun.spawn(command, { stdout: "inherit", stderr: "inherit" });
	if ((await child.exited) !== 0) throw new Error(`${command.join(" ")} failed`);
}

async function build(target: Target): Promise<void> {
	const started = performance.now();
	const output = join("dist", target);

	await rm(output, { recursive: true, force: true });
	await mkdir(output, { recursive: true });

	const bundle = await Bun.build({
		entrypoints: ["src/main.ts"],
		outdir: output,
		naming: "app.js",
		target: "browser",
		format: "esm",
		minify: !development,
		sourcemap: development ? "linked" : "none",
		define: { "process.env.PASSKY_TARGET": JSON.stringify(target) },
	});

	if (!bundle.success) {
		for (const log of bundle.logs) console.error(log);
		throw new Error("Bundling failed");
	}

	await run([process.execPath, "x", "@tailwindcss/cli", "-i", "src/styles/app.css", "-o", join(output, "app.css"), ...(development ? [] : ["--minify"])]);

	await Bun.write(join(output, "index.html"), pageHtml(target, await Bun.file("src/index.html").text()));
	await cp("src/assets", join(output, "assets"), { recursive: true });
	await cp(join(argon2id, "argon2id_worker.js"), join(output, "argon2id_worker.js"));
	await cp(join(argon2id, "argon2id_wasm_bg.wasm"), join(output, "argon2id_wasm_bg.wasm"));

	if (target === "web") await Bun.write(join(output, "_headers"), webHeaders());
	if (extensionTargets.has(target)) await buildExtension(target as Browser, output);

	console.log(`Built ${target} in ${Math.round(performance.now() - started)} ms`);
}

/**
 * Extension scripts run as plain scripts, where Safari refuses import.meta. The crypto libraries use import.meta.url
 * only to find their files next to the script, and the address of the running script says the same.
 */
export function classicScript(code: string): string {
	return code.replaceAll("import.meta.url", "self.location.href");
}

async function buildExtension(browser: Browser, output: string): Promise<void> {
	for (const [entry, name] of [
		["src/extension/background.ts", "background.js"],
		["src/extension/passkey-page-entry.ts", "passkey-page.js"],
		["src/extension/passkey-bridge-entry.ts", "passkey-bridge.js"],
		["src/extension/sso-capture-entry.ts", "sso-capture.js"],
		...(browser === "chromium" ? ([["src/extension/offscreen-entry.ts", "offscreen.js"]] as const) : []),
	]) {
		const script = await Bun.build({
			entrypoints: [entry],
			outdir: output,
			naming: name,
			target: "browser",
			format: "iife",
			minify: !development,
		});
		if (!script.success) {
			for (const log of script.logs) console.error(log);
			throw new Error(`Bundling ${name} failed`);
		}
		const file = join(output, name);
		const code = await Bun.file(file).text();
		if (code.includes("import.meta")) await Bun.write(file, classicScript(code));
	}

	const { version } = (await Bun.file("package.json").json()) as {
		version: string;
	};
	await Bun.write(join(output, "manifest.json"), `${JSON.stringify(manifest(browser, version), null, "\t")}\n`);
	await cp("src/extension/icons", join(output, "icons"), { recursive: true });
	await cp("src/extension/_locales", join(output, "_locales"), { recursive: true });
	if (browser === "chromium")
		await Bun.write(
			join(output, "offscreen.html"),
			'<!DOCTYPE html>\n<html lang="en">\n<head><meta charset="utf-8"><script src="offscreen.js"></script></head>\n</html>\n',
		);
}

/** Regenerates shared sources once, then builds each requested client target. */
async function buildSelected(): Promise<void> {
	await run([process.execPath, "scripts/icons.ts"]);
	await run([process.execPath, "scripts/suffixes.ts"]);
	for (const target of buildTargets) await build(target);
}

/**
 * Writes dist/Passky_<version>_source.zip for store reviewers (Firefox Add-ons asks for it because the bundles are
 * minified). It is git archive of the v<version> tag, the commit the release workflow builds, or of HEAD when the tag
 * does not exist yet. Only committed files go in, so a HEAD archive refuses a working tree with uncommitted changes.
 */
async function buildSource(): Promise<void> {
	const { version } = (await Bun.file("package.json").json()) as { version: string };
	const tag = `v${version}`;
	const tagged = Bun.spawnSync(["git", "rev-parse", "--verify", "--quiet", `${tag}^{commit}`]).exitCode === 0;

	if (!tagged) {
		const status = Bun.spawnSync(["git", "status", "--porcelain"]).stdout.toString().trim();
		if (status) throw new Error(`No ${tag} tag and the working tree has uncommitted changes. Commit them or tag the release first.`);
	}

	const ref = tagged ? tag : "HEAD";
	const file = join("dist", `Passky_${version}_source.zip`);
	await mkdir("dist", { recursive: true });
	await run(["git", "archive", "--format=zip", `--prefix=Passky-Client-${version}/`, `--output=${file}`, ref]);
	console.log(`Wrote ${file} from ${ref}`);
}

if (import.meta.main && args.has("--source")) {
	await buildSource();
} else if (import.meta.main) {
	await buildSelected();

	if (args.has("--watch")) {
		let pending: ReturnType<typeof setTimeout> | undefined;
		watch("src", { recursive: true }, (_event, file) => {
			if (file?.includes("icons.generated")) return;
			clearTimeout(pending);
			pending = setTimeout(() => buildSelected().catch((error) => console.error(error)), 100);
		});
	}
}
