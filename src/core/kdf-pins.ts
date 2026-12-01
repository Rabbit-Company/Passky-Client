import { parseKdf } from "@rabbit-company/passky-api";

import type { KeyValueStore } from "../platform/storage.ts";

export class KdfPins {
  constructor(private readonly store: KeyValueStore) {}

  async get(server: string, username: string): Promise<string | null> {
    const kdf = await this.store.get(this.key(server, username));

    return kdf !== null && parseKdf(kdf) ? kdf : null;
  }

  async set(server: string, username: string, kdf: string): Promise<void> {
    await this.store.set(this.key(server, username), kdf);
  }

  async forget(server: string, username: string): Promise<void> {
    await this.store.remove(this.key(server, username));
  }

  private key(server: string, username: string): string {
    return `kdf:${server.replace(/\/+$/, "").toLowerCase()}:${username.toLowerCase()}`;
  }
}
