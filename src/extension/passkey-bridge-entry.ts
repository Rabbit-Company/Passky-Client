import { extensionApi } from "../platform/extension-api.ts";
import { installPasskeyBridge } from "./passkey-bridge.ts";

installPasskeyBridge(extensionApi());
