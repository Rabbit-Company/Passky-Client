use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
	if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
		touch_id();
	}
	tauri_build::build()
}

/// CryptoKit's Secure Enclave keys need macOS 10.15, which Tauri 2 needs too.
const MINIMUM_MACOS: (u32, u32) = (10, 15);

fn macos_version() -> String {
	let wanted = env::var("MACOSX_DEPLOYMENT_TARGET")
		.ok()
		.and_then(|version| {
			let mut parts = version.split('.').map(|part| part.parse::<u32>().ok());
			Some((parts.next()??, parts.next().flatten().unwrap_or(0)))
		});
	let (major, minor) = wanted.map_or(MINIMUM_MACOS, |wanted| wanted.max(MINIMUM_MACOS));
	format!("{major}.{minor}")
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

/// Compiles macos/TouchId.swift for the Rust target (each half of a universal
/// build gets its own architecture) and links it with the Swift runtime.
fn touch_id() {
	let source = "macos/TouchId.swift";
	println!("cargo:rerun-if-changed={source}");
	println!("cargo:rerun-if-env-changed=MACOSX_DEPLOYMENT_TARGET");

	let arch = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
		"aarch64" => "arm64".to_string(),
		other => other.to_string(),
	};
	let target = format!("{arch}-apple-macosx{}", macos_version());
	let out = PathBuf::from(env::var("OUT_DIR").unwrap());
	let library = out.join("libpassky_touch_id.a");
	let sdk = xcrun(&["--sdk", "macosx", "--show-sdk-path"]);
	let release = env::var("PROFILE").as_deref() == Ok("release");

	let mut compile = Command::new("xcrun");
	compile.args([
		"--sdk", "macosx", "swiftc", "-target", &target, "-sdk", &sdk,
	]);
	compile.args([
		"-swift-version",
		"5",
		"-parse-as-library",
		"-emit-library",
		"-static",
	]);
	compile.args(["-module-name", "PasskyTouchId"]);
	compile.args(if release {
		["-O", "-whole-module-optimization"]
	} else {
		["-Onone", "-g"]
	});
	compile.arg("-o").arg(&library).arg(source);
	output(&mut compile);

	let info: serde_json::Value = serde_json::from_str(&xcrun(&[
		"--sdk",
		"macosx",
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

	let clang = xcrun(&["--sdk", "macosx", "clang", "--print-resource-dir"]);
	println!("cargo:rustc-link-search=native={clang}/lib/darwin");
	println!("cargo:rustc-link-lib=clang_rt.osx");

	println!("cargo:rustc-link-search=native={}", out.display());
	println!("cargo:rustc-link-lib=static=passky_touch_id");
	for framework in ["Foundation", "Security", "LocalAuthentication", "CryptoKit"] {
		println!("cargo:rustc-link-lib=framework={framework}");
	}
}
