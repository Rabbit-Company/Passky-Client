//! Sends the requests of a local vault's sync to its storage (src/vault-sync) from outside the window.
//!
//! A page may only talk to a storage that was set up to let that page in (CORS), which would be one more thing to
//! get right in every bucket. The app has no such limit, so the request is made here and the window gets the answer.
//!
//! The window signs the request and says where it goes, so through this it reaches addresses a page could not. It is
//! therefore kept to what a sync needs:
//!
//! - Only https, and http to this computer for a storage that runs on it. No name and password in the address.
//! - Only reading, writing and deleting an object, with the headers a signed S3 request has and no others.
//! - A redirect is never followed, as the signature was made for one address.
//! - No cookies and nothing kept between requests. An answer is cut off at the size a vault may have.
//!
//! The computers and iOS send this way. Android keeps no local vaults yet.

#[cfg(not(target_os = "android"))]
mod request {
	use std::collections::BTreeMap;
	use std::sync::OnceLock;
	use std::time::Duration;

	use serde::Serialize;

	/// The most bytes a vault file may have, see `MAX_VAULT_FILE` in src/vault-file/format.ts.
	const MAX_BODY: usize = 256 * 1024 * 1024;
	/// What a storage says about a request it refused is short.
	const MAX_ERROR_BODY: usize = 64 * 1024;
	const HEADERS: [&str; 6] = [
		"authorization",
		"content-type",
		"if-match",
		"if-none-match",
		"x-amz-content-sha256",
		"x-amz-date",
	];

	#[derive(Serialize, Debug, PartialEq)]
	pub struct Answer {
		status: u16,
		/// The name the storage gave this content of the object.
		etag: Option<String>,
		body: String,
	}

	/// The address when a sync may send `method` to it with these headers, and why not otherwise.
	pub(super) fn allowed(
		address: &str,
		method: &str,
		headers: &BTreeMap<String, String>,
		body: Option<&str>,
	) -> Result<url::Url, &'static str> {
		let url = url::Url::parse(address).map_err(|_| "address")?;
		let local = matches!(
			url.host(),
			Some(url::Host::Domain("localhost"))
				| Some(url::Host::Ipv4(std::net::Ipv4Addr::LOCALHOST))
				| Some(url::Host::Ipv6(std::net::Ipv6Addr::LOCALHOST))
		);
		if url.scheme() != "https" && !(url.scheme() == "http" && local) {
			return Err("address");
		}
		if url.host().is_none()
			|| !url.username().is_empty()
			|| url.password().is_some()
			|| url.query().is_some()
			|| url.fragment().is_some()
		{
			return Err("address");
		}
		if !matches!(method, "GET" | "PUT" | "DELETE") {
			return Err("method");
		}
		if headers.keys().any(|name| !HEADERS.contains(&name.as_str())) {
			return Err("header");
		}
		match body {
			Some(_) if method != "PUT" => Err("body"),
			Some(text) if text.len() > MAX_BODY => Err("body"),
			_ => Ok(url),
		}
	}

	fn client() -> Result<&'static reqwest::Client, String> {
		static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
		if let Some(client) = CLIENT.get() {
			return Ok(client);
		}
		// The updater may have picked the same one already. Either way there is one before a client is made.
		// rustls marks ring as deprecated because it has no post-quantum key exchange. The other provider needs a C
		// toolchain in every build, and what travels here is a vault that is already encrypted.
		if rustls::crypto::CryptoProvider::get_default().is_none() {
			#[allow(deprecated)]
			let _ = rustls::crypto::ring::default_provider().install_default();
		}
		let client = reqwest::Client::builder()
			.redirect(reqwest::redirect::Policy::none())
			.connect_timeout(Duration::from_secs(20))
			.timeout(Duration::from_secs(300))
			.user_agent(concat!("Passky/", env!("CARGO_PKG_VERSION")))
			.build()
			.map_err(|error| error.to_string())?;
		Ok(CLIENT.get_or_init(|| client))
	}

	pub(super) async fn send(
		address: &str,
		method: &str,
		headers: &BTreeMap<String, String>,
		body: Option<String>,
	) -> Result<Answer, String> {
		let url = allowed(address, method, headers, body.as_deref()).map_err(str::to_owned)?;
		let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| "method")?;

		let mut request = client()?.request(method, url);
		for (name, value) in headers {
			request = request.header(name.as_str(), value.as_str());
		}
		if let Some(text) = body {
			request = request.body(text);
		}
		let mut response = request.send().await.map_err(|_| "unreachable")?;

		let status = response.status();
		let etag = response
			.headers()
			.get(reqwest::header::ETAG)
			.and_then(|value| value.to_str().ok())
			.map(str::to_owned);
		let most = if status.is_success() {
			MAX_BODY
		} else {
			MAX_ERROR_BODY
		};
		if response
			.content_length()
			.is_some_and(|length| status.is_success() && length > most as u64)
		{
			return Err("too-large".into());
		}

		let mut bytes = Vec::new();
		while let Some(chunk) = response.chunk().await.map_err(|_| "unreachable")? {
			if bytes.len() + chunk.len() > most {
				// A long answer to a refused request is cut off. A vault that is too large is not half read.
				if status.is_success() {
					return Err("too-large".into());
				}
				bytes.extend_from_slice(&chunk[..most - bytes.len()]);
				break;
			}
			bytes.extend_from_slice(&chunk);
		}

		Ok(Answer {
			status: status.as_u16(),
			etag,
			body: String::from_utf8_lossy(&bytes).into_owned(),
		})
	}

	#[tauri::command]
	pub async fn storage_request(
		url: String,
		method: String,
		headers: BTreeMap<String, String>,
		body: Option<String>,
	) -> Result<Answer, String> {
		send(&url, &method, &headers, body).await
	}
}

#[cfg(not(target_os = "android"))]
pub use request::*;

#[cfg(target_os = "android")]
mod unavailable {
	#[tauri::command]
	pub async fn storage_request() -> Result<(), String> {
		Err("unavailable".into())
	}
}

#[cfg(target_os = "android")]
pub use unavailable::*;

#[cfg(all(test, desktop))]
mod tests {
	use std::collections::BTreeMap;
	use std::io::{Read, Write};
	use std::net::TcpListener;

	use super::request::{allowed, send};

	fn headers(names: &[&str]) -> BTreeMap<String, String> {
		names
			.iter()
			.map(|name| (name.to_string(), "value".to_string()))
			.collect()
	}

	#[test]
	fn only_safe_addresses_are_reached() {
		let none = BTreeMap::new();
		for address in [
			"https://account.r2.cloudflarestorage.com/vaults/Personal.passky",
			"https://s3.eu-central-1.amazonaws.com/vaults/my%20vaults/Work.passky",
			"https://192.168.1.20:9000/vaults/Personal.passky",
			"http://localhost:9000/vaults/Personal.passky",
			"http://127.0.0.1:9000/vaults/Personal.passky",
			"http://[::1]:9000/vaults/Personal.passky",
		] {
			assert!(allowed(address, "GET", &none, None).is_ok(), "{address}");
		}
		for address in [
			"http://storage.example/vaults/Personal.passky",
			"http://192.168.1.20:9000/vaults/Personal.passky",
			"http://localhost.example/vaults/Personal.passky",
			"http://127.0.0.2/vaults/Personal.passky",
			"https://user:secret@storage.example/vaults/Personal.passky",
			"https://storage.example/vaults/Personal.passky?versionId=1",
			"https://storage.example/vaults/Personal.passky#part",
			"file:///etc/passwd",
			"ftp://storage.example/vaults",
			"storage.example/vaults",
			"",
		] {
			assert_eq!(
				allowed(address, "GET", &none, None),
				Err("address"),
				"{address}"
			);
		}
	}

	#[test]
	fn only_what_a_sync_sends_goes_out() {
		let address = "https://storage.example/vaults/Personal.passky";
		let signed = headers(&[
			"authorization",
			"content-type",
			"if-match",
			"if-none-match",
			"x-amz-content-sha256",
			"x-amz-date",
		]);
		assert!(allowed(address, "PUT", &signed, Some("vault")).is_ok());
		assert!(allowed(address, "DELETE", &signed, None).is_ok());

		for method in ["POST", "HEAD", "PATCH", "get", "CONNECT", ""] {
			assert_eq!(
				allowed(address, method, &signed, None),
				Err("method"),
				"{method}"
			);
		}
		for name in [
			"cookie",
			"host",
			"Authorization",
			"x-amz-copy-source",
			"range",
		] {
			assert_eq!(
				allowed(address, "GET", &headers(&[name]), None),
				Err("header"),
				"{name}"
			);
		}
		assert_eq!(allowed(address, "GET", &signed, Some("x")), Err("body"));
		assert_eq!(allowed(address, "DELETE", &signed, Some("x")), Err("body"));
	}

	/// A storage on this computer that answers one request with `answer` and hands back what it was sent.
	fn storage(answer: &'static str) -> (String, std::thread::JoinHandle<String>) {
		let listener = TcpListener::bind("127.0.0.1:0").unwrap();
		let address = format!(
			"http://{}/vaults/Personal.passky",
			listener.local_addr().unwrap()
		);
		let served = std::thread::spawn(move || {
			let (mut stream, _) = listener.accept().unwrap();
			let mut got = Vec::new();
			let mut buffer = [0u8; 4096];
			loop {
				let read = stream.read(&mut buffer).unwrap();
				got.extend_from_slice(&buffer[..read]);
				let text = String::from_utf8_lossy(&got).to_string();
				let Some(end) = text.find("\r\n\r\n") else {
					if read == 0 {
						break;
					}
					continue;
				};
				let length = text
					.lines()
					.find_map(|line| {
						line
							.to_ascii_lowercase()
							.strip_prefix("content-length:")
							.map(str::to_owned)
					})
					.and_then(|value| value.trim().parse::<usize>().ok())
					.unwrap_or(0);
				if got.len() >= end + 4 + length || read == 0 {
					break;
				}
			}
			stream.write_all(answer.as_bytes()).unwrap();
			String::from_utf8_lossy(&got).to_string()
		});
		(address, served)
	}

	#[tokio::test]
	async fn a_request_is_sent_as_it_was_signed_and_the_answer_comes_back() {
		let (address, served) = storage(
			"HTTP/1.1 200 OK\r\nETag: \"abc123\"\r\nContent-Length: 5\r\nConnection: close\r\n\r\nvault",
		);
		let mut signed = headers(&["authorization", "x-amz-date"]);
		signed.insert("if-match".into(), "\"before\"".into());

		let answer = send(&address, "PUT", &signed, Some("new vault".into()))
			.await
			.unwrap();
		assert_eq!(
			serde_json::to_value(&answer).unwrap(),
			serde_json::json!({ "status": 200, "etag": "\"abc123\"", "body": "vault" })
		);

		let got = served.join().unwrap().to_ascii_lowercase();
		assert!(
			got.starts_with("put /vaults/personal.passky http/1.1\r\n"),
			"{got}"
		);
		assert!(got.contains("\r\nif-match: \"before\"\r\n"), "{got}");
		assert!(got.contains("\r\nauthorization: value\r\n"), "{got}");
		assert!(got.ends_with("\r\n\r\nnew vault"), "{got}");
		assert!(!got.contains("cookie"), "{got}");
	}

	#[tokio::test]
	async fn a_redirect_is_handed_back_and_not_followed() {
		let (address, served) = storage(
			"HTTP/1.1 307 Temporary Redirect\r\nLocation: http://127.0.0.1:1/elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
		);
		let answer = send(&address, "GET", &BTreeMap::new(), None).await.unwrap();
		assert_eq!(
			serde_json::to_value(&answer).unwrap(),
			serde_json::json!({ "status": 307, "etag": null, "body": "" })
		);
		served.join().unwrap();
	}

	#[tokio::test]
	async fn a_storage_that_is_not_there_and_an_address_that_is_refused_fail() {
		let none = BTreeMap::new();
		assert_eq!(
			send(
				"http://127.0.0.1:1/vaults/Personal.passky",
				"GET",
				&none,
				None
			)
			.await,
			Err("unreachable".into())
		);
		assert_eq!(
			send(
				"http://storage.example/vaults/Personal.passky",
				"GET",
				&none,
				None
			)
			.await,
			Err("address".into())
		);
	}
}
