import { describe, expect, test } from "bun:test";

import { developerIdConfig, storeConfig, storeSigning, withTeam } from "../scripts/macos.ts";

describe("the Mac App Store build", () => {
	test("names the team and the app in the entitlements", () => {
		expect(withTeam({ "com.apple.security.app-sandbox": true }, "ABCDE12345", "com.rabbitcompany.passky")).toEqual({
			"com.apple.security.app-sandbox": true,
			"com.apple.application-identifier": "ABCDE12345.com.rabbitcompany.passky",
			"com.apple.developer.team-identifier": "ABCDE12345",
		});
		expect(() => withTeam({}, "abc", "com.rabbitcompany.passky")).toThrow("APPLE_TEAM_ID");
	});

	test("embeds the profile only in a store build", () => {
		const local = storeConfig({ identity: "-", entitlements: "a.entitlements", build: "10.6.0", profile: null });
		expect(local).toEqual({ bundle: { macOS: { signingIdentity: "-", entitlements: "a.entitlements", bundleVersion: "10.6.0" } } });
		const store = storeConfig({ identity: "Apple Distribution: X", entitlements: "a.entitlements", build: "7", profile: "/p/app.provisionprofile" });
		expect((store.bundle as { macOS: { files: unknown } }).macOS.files).toEqual({ "embedded.provisionprofile": "/p/app.provisionprofile" });
	});

	test("asks for every signing setting before it starts", () => {
		expect(() => storeSigning({ APPLE_TEAM_ID: "ABCDE12345" })).toThrow(
			"APPLE_APP_IDENTITY, APPLE_INSTALLER_IDENTITY, APPLE_APP_PROFILE, APPLE_SAFARI_PROFILE",
		);
		const profile = import.meta.path;
		const signing = storeSigning({
			APPLE_TEAM_ID: "ABCDE12345",
			APPLE_APP_IDENTITY: "Apple Distribution: X",
			APPLE_INSTALLER_IDENTITY: "3rd Party Mac Developer Installer: X",
			APPLE_APP_PROFILE: profile,
			APPLE_SAFARI_PROFILE: profile,
			APPLE_BUILD_NUMBER: "12",
		});
		expect(signing.build).toBe("12");
		expect(() =>
			storeSigning({
				...signing,
				APPLE_TEAM_ID: "ABCDE12345",
				APPLE_APP_IDENTITY: "x",
				APPLE_INSTALLER_IDENTITY: "y",
				APPLE_APP_PROFILE: "/missing",
				APPLE_SAFARI_PROFILE: profile,
			}),
		).toThrow("does not exist");
	});
});

describe("the Developer ID download", () => {
	test("puts the Safari extension in the app and signs both with the same identity", () => {
		const identity = "Developer ID Application: Example (ABCDE12345)";
		expect(developerIdConfig(identity, "/t/PasskySafari.appex")).toEqual({
			bundle: { macOS: { signingIdentity: identity, files: { "PlugIns/PasskySafari.appex": "/t/PasskySafari.appex" } } },
		});
	});

	test("refuses an identity that cannot be notarized", () => {
		expect(() => developerIdConfig("", "/t/PasskySafari.appex")).toThrow("Developer ID Application");
		expect(() => developerIdConfig("Apple Distribution: Example (ABCDE12345)", "/t/PasskySafari.appex")).toThrow("Developer ID Application");
	});
});
