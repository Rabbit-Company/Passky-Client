const elementKey = "element-6066-11e4-a52e-4f735466cecf";

export class WebDriver {
	private constructor(
		private readonly endpoint: string,
		private readonly session: string,
	) {}

	static async connect(endpoint: string, application: string): Promise<WebDriver> {
		const response = await fetch(`${endpoint}/session`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				capabilities: {
					alwaysMatch: { browserName: "wry", "tauri:options": { application } },
				},
			}),
		});
		const body = (await response.json()) as {
			value: { sessionId: string; message?: string };
		};
		if (!body.value.sessionId) throw new Error(`WebDriver session failed: ${body.value.message}`);

		return new WebDriver(endpoint, body.value.sessionId);
	}

	private async command<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
		const response = await fetch(`${this.endpoint}/session/${this.session}${path}`, {
			method,
			headers: { "content-type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const result = (await response.json()) as {
			value: T & { error?: string; message?: string };
		};
		if (result.value && typeof result.value === "object" && "error" in result.value && result.value.error)
			throw new Error(`${path}: ${result.value.error} ${result.value.message}`);

		return result.value;
	}

	async setWindowSize(width: number, height: number): Promise<void> {
		await this.command("POST", "/window/rect", { width, height });
	}

	execute<T>(script: string, ...args: unknown[]): Promise<T> {
		return this.command("POST", "/execute/sync", { script, args });
	}

	async find(selector: string): Promise<string> {
		const element = await this.command<Record<string, string>>("POST", "/element", { using: "css selector", value: selector });

		return element[elementKey]!;
	}

	async click(selector: string): Promise<void> {
		const element = await this.find(selector);
		await this.execute("arguments[0].scrollIntoView({ block: 'center' }); return true", { [elementKey]: element });
		await this.command("POST", `/element/${element}/click`, {});
	}

	async type(selector: string, text: string): Promise<void> {
		const element = await this.find(selector);
		await this.command("POST", `/element/${element}/clear`, {});
		await this.command("POST", `/element/${element}/value`, { text });
	}

	text(selector: string): Promise<string> {
		return this.execute("return document.querySelector(arguments[0])?.textContent ?? null", selector);
	}

	async waitFor(script: string, timeout = 20_000): Promise<void> {
		const started = Date.now();
		while (Date.now() - started < timeout) {
			if (await this.execute<boolean>(script).catch(() => false)) return;
			await Bun.sleep(100);
		}
		throw new Error(`Timed out waiting for ${script}`);
	}

	/** Moves the mouse to a point in the page, so nothing shows a hover state. */
	async moveMouse(x: number, y: number): Promise<void> {
		await this.command("POST", "/actions", {
			actions: [{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions: [{ type: "pointerMove", duration: 0, x, y }] }],
		});
	}

	async screenshot(path: string): Promise<void> {
		await Bun.write(path, Buffer.from(await this.command<string>("GET", "/screenshot"), "base64"));
	}

	async close(): Promise<void> {
		await this.command("DELETE", "").catch(() => undefined);
	}
}
