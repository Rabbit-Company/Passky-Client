use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
	match env::var("CARGO_CFG_TARGET_OS").as_deref() {
		Ok("macos") => swift(&Apple::Mac),
		Ok("ios") => swift(&Apple::Phone),
		_ => {}
	}
	tauri_build::build()
}

/// CryptoKit's Secure Enclave keys need macOS 10.15, which Tauri 2 needs too.
const MINIMUM_MACOS: (u32, u32) = (10, 15);
/// The iOS project that Tauri makes starts at iOS 15.
const MINIMUM_IOS: (u32, u32) = (15, 0);

enum Apple {
	Mac,
	Phone,
}

impl Apple {
	fn version_variable(&self) -> &'static str {
		match self {
			Apple::Mac => "MACOSX_DEPLOYMENT_TARGET",
			Apple::Phone => "IPHONEOS_DEPLOYMENT_TARGET",
		}
	}

	fn minimum(&self) -> (u32, u32) {
		match self {
			Apple::Mac => MINIMUM_MACOS,
			Apple::Phone => MINIMUM_IOS,
		}
	}

	fn simulator(&self) -> bool {
		matches!(self, Apple::Phone)
			&& (env::var("CARGO_CFG_TARGET_ABI").as_deref() == Ok("sim")
				|| env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("x86_64"))
	}

	fn sdk(&self) -> &'static str {
		match self {
			Apple::Mac => "macosx",
			Apple::Phone if self.simulator() => "iphonesimulator",
			Apple::Phone => "iphoneos",
		}
	}

	fn target(&self, arch: &str) -> String {
		let (major, minor) = self.version();
		match self {
			Apple::Mac => format!("{arch}-apple-macosx{major}.{minor}"),
			Apple::Phone if self.simulator() => format!("{arch}-apple-ios{major}.{minor}-simulator"),
			Apple::Phone => format!("{arch}-apple-ios{major}.{minor}"),
		}
	}

	fn clang_runtime(&self) -> &'static str {
		match self {
			Apple::Mac => "clang_rt.osx",
			Apple::Phone if self.simulator() => "clang_rt.iossim",
			Apple::Phone => "clang_rt.ios",
		}
	}

	/// The Swift files for this system. Touch ID on the Mac and Face ID or
	/// Touch ID on iOS share one file, because both use the Secure Enclave the
	/// same way.
	fn sources(&self) -> &'static [&'static str] {
		match self {
			Apple::Mac => &["macos/TouchId.swift"],
			Apple::Phone => &[
				"macos/TouchId.swift",
				"ios/Passky.swift",
				"ios/CredentialIdentities.swift",
			],
		}
	}

	fn frameworks(&self) -> &'static [&'static str] {
		match self {
			Apple::Mac => &["Foundation", "Security", "LocalAuthentication", "CryptoKit"],
			Apple::Phone => &[
				"Foundation",
				"Security",
				"LocalAuthentication",
				"CryptoKit",
				"UIKit",
				"WebKit",
				"AuthenticationServices",
			],
		}
	}

	fn version(&self) -> (u32, u32) {
		let wanted = env::var(self.version_variable()).ok().and_then(|version| {
			let mut parts = version.split('.').map(|part| part.parse::<u32>().ok());
			Some((parts.next()??, parts.next().flatten().unwrap_or(0)))
		});
		wanted.map_or(self.minimum(), |wanted| wanted.max(self.minimum()))
	}
}

fn output(command: &mut Command) -> String {
	let result = command
		.output()
		.unwrap_or_else(|error| panic!("could not run {command:?}: {error}"));
	if !result.status.success() {
		panic!(
			"{command:?} failed:\n{}",
			String::from_utf8_lossy(&result.stderr)
		);
	}
	String::from_utf8(result.stdout)
		.expect("tool output is UTF-8")
		.trim()
		.to_string()
}

fn xcrun(arguments: &[&str]) -> String {
	output(Command::new("xcrun").args(arguments))
}

/// Compiles the Swift files for the Rust target (each half of a universal
/// build gets its own architecture) and links them with the Swift runtime.
fn swift(apple: &Apple) {
	for source in apple.sources() {
		println!("cargo:rerun-if-changed={source}");
	}
	println!("cargo:rerun-if-env-changed={}", apple.version_variable());

	let arch = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
		"aarch64" => "arm64".to_string(),
		other => other.to_string(),
	};
	let target = apple.target(&arch);
	let sdk_name = apple.sdk();
	let out = PathBuf::from(env::var("OUT_DIR").unwrap());
	let library = out.join("libpassky_native.a");
	let sdk = xcrun(&["--sdk", sdk_name, "--show-sdk-path"]);
	let release = env::var("PROFILE").as_deref() == Ok("release");

	let mut compile = Command::new("xcrun");
	compile.args([
		"--sdk", sdk_name, "swiftc", "-target", &target, "-sdk", &sdk,
	]);
	compile.args([
		"-swift-version",
		"5",
		"-parse-as-library",
		"-emit-library",
		"-static",
	]);
	compile.args(["-module-name", "PasskyNative"]);
	compile.args(if release {
		["-O", "-whole-module-optimization"]
	} else {
		["-Onone", "-g"]
	});
	compile.arg("-o").arg(&library).args(apple.sources());
	output(&mut compile);

	let info: serde_json::Value = serde_json::from_str(&xcrun(&[
		"--sdk",
		sdk_name,
		"swiftc",
		"-target",
		&target,
		"-print-target-info",
	]))
	.expect("swiftc prints its target info as JSON");
	for path in info["paths"]["runtimeLibraryPaths"]
		.as_array()
		.into_iter()
		.flatten()
		.filter_map(|path| path.as_str())
	{
		println!("cargo:rustc-link-search=native={path}");
	}

	let clang = xcrun(&["--sdk", sdk_name, "clang", "--print-resource-dir"]);
	println!("cargo:rustc-link-search=native={clang}/lib/darwin");
	println!("cargo:rustc-link-lib={}", apple.clang_runtime());

	println!("cargo:rustc-link-search=native={}", out.display());
	println!("cargo:rustc-link-lib=static=passky_native");
	for framework in apple.frameworks() {
		println!("cargo:rustc-link-lib=framework={framework}");
	}
}
