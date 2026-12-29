<h1 align="center">🔒 Passky 🔒</h1>

[![GitHub release](https://img.shields.io/github/v/release/Rabbit-Company/Passky-Client?include_prereleases&color=blue&style=for-the-badge)](https://github.com/Rabbit-Company/Passky-Client/releases)
[![GitHub issues](https://img.shields.io/github/issues/Rabbit-Company/Passky-Client?color=blue&style=for-the-badge)](https://github.com/Rabbit-Company/Passky-Client/issues)
[![GitHub stars](https://img.shields.io/github/stars/Rabbit-Company/Passky-Client?style=for-the-badge)](https://github.com/Rabbit-Company/Passky-Client/stargazers)
[![GitHub license](https://img.shields.io/github/license/Rabbit-Company/Passky-Client?color=blue&style=for-the-badge)](https://github.com/Rabbit-Company/Passky-Client/blob/main/LICENSE)

Passky is a simple, modern, open source and secure password manager. This is the Passky app for Windows, macOS, Linux, Android, Chrome, Firefox and the web.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/vault-dark.png">
  <img src="docs/images/vault-light.png" alt="The Passky vault with a list of logins, an SSH key, a payment card and a secure note, and the details of a login with its two factor code">
</picture>

## Download

Get the newest version from the [releases page](https://github.com/Rabbit-Company/Passky-Client/releases), or use Passky in any browser at [vault.passky.org](https://vault.passky.org).

| Platform        | File                                                                                                      |
| --------------- | --------------------------------------------------------------------------------------------------------- |
| Windows         | `.exe` installer or `.msi`, or `x64-portable.zip` to run Passky without installing it                     |
| macOS           | `.dmg`, one app for Apple Silicon and Intel                                                               |
| Linux           | `.AppImage`, `.deb`, `.rpm` or `.flatpak`                                                                 |
| Android         | `.apk`                                                                                                    |
| Chrome and Edge | `chromium.zip`                                                                                            |
| Firefox         | `firefox.zip`                                                                                             |
| Self-hosting    | `web.zip`, the web vault to serve from your own domain, or the `rabbitcompany/passky-client` Docker image |

Passky works with the official servers in Europe and America, or with your own [Passky Server](https://github.com/Rabbit-Company/Passky-Server).

### Portable Windows app

Unzip `x64-portable.zip` anywhere, for example on a USB drive, and start `Passky.exe`. It needs no installer. The `portable.txt` file beside it makes Passky keep everything it stores in a `data` folder beside itself and not on the computer, so your settings travel with the folder.

- Only use it on computers you trust. A computer you do not control can record your master password as you type it.
- Windows Hello belongs to one computer, so the portable app is unlocked with the master password.
- Passky tells you about new versions. To update, replace `Passky.exe` with the one from the new zip and keep the `data` folder.
- It needs WebView2, which Windows 11 and an up to date Windows 10 already have.

### Installing test builds

Test builds are not signed yet, so your system asks for confirmation the first time:

- **Windows:** when SmartScreen warns, select "More info" and then "Run anyway".
- **macOS:** move Passky to Applications. If macOS says the app is damaged, run `xattr -cr /Applications/Passky.app` once in Terminal.
- **Linux:** make the AppImage executable with `chmod +x`, or install the Flatpak with `flatpak install --user` and the file name.
- **Android:** allow your browser or file manager to install unknown apps when asked.
- **Chrome and Edge:** unzip `chromium.zip`, open `chrome://extensions`, turn on developer mode and select "Load unpacked".
- **Firefox:** open `about:debugging`, select "This Firefox", then "Load Temporary Add-on" and choose `firefox.zip`. Firefox removes it again when it restarts.

### Self-hosting the web vault with Docker

The web vault is published on Docker Hub as [`rabbitcompany/passky-client`](https://hub.docker.com/r/rabbitcompany/passky-client), for amd64 and arm64.

```sh
mkdir passky-client && cd passky-client
curl -O https://raw.githubusercontent.com/Rabbit-Company/Passky-Client/main/docker-compose.yml
docker compose up -d
```

The vault is now at `http://localhost:8081`. To change the port, edit `8081` in `docker-compose.yml`.

Over plain HTTP the vault works, but browsers allow SSH keys, PGP key generation, passkeys and clearing the clipboard only on HTTPS pages and on `localhost`. To use the vault from other devices, put it behind a reverse proxy with HTTPS, such as BurrowGate, Caddy, nginx or Cloudflare Tunnel. Your Passky Server needs HTTPS too, because an HTTPS page can not talk to an HTTP server.

To update:

```sh
docker compose pull
docker compose up -d
```

The `latest` tag follows the main branch. To stay on releases, use a version tag such as `rabbitcompany/passky-client:10`, which follows every Passky 10 release, or `rabbitcompany/passky-client:10.0.3`.

## Features

- **One vault for everything:** logins, passkeys, SSH keys, PGP keys, secure notes, payment cards and identities, all encrypted on your device.
- **Passkeys:** create and sign in with passkeys in Chrome, Firefox and on Android.
- **Autofill:** fill logins, two factor codes and payment cards with the browser extension, and logins in Android apps and browsers. Website help puts a Passky button into login fields when you have a saved login for the site, and into fields for an SSH public key. Click it or press the down arrow to choose one. In Settings you choose which of its actions are on, such as filling or copying two factor codes, and whether the menu opens without the button.
- **Identities:** keep your name, contact details and addresses, and let the browser extension fill them into checkout and contact forms, from the Passky button in the field or from its popup. It also knows separate fields for the house number and the country code of a phone number. Tax, national ID, passport and driving licence numbers can be kept too, but are never filled into websites.
- **Custom fields:** add your own fields to logins, cards, identities, notes and keys, such as a member number or a door code. A field can be a single line, several lines or a date. The values of hidden ones are shown as dots and are not searched. They come along when you import from other password managers, and are never filled into websites.
- **Username and email:** a login can keep both, and Passky fills the one that the website asks for.
- **New accounts:** let the browser extension create a strong password when you register. Passky saves the login first and fills the website after that, so the password is never lost. When you sign in with a changed password, it offers to update the saved login.
- **Saving cards:** when you pay on a website, the browser extension offers to save the card, or to update the saved one when its expiry date is new. Payment fields that belong to another company inside the page, such as Stripe, are not supported.
- **SSO reminders:** save which provider you use for a site without storing a fake password. Website help offers to save provider sign-ins, password sign-ins and new accounts, with a choice to stop offers for a site. You can remove ignored sites in Settings.
- **Built-in authenticator:** keep the two factor codes of your logins next to their passwords.
- **SSH agent:** use your SSH keys from Passky with ssh and Git on Windows, macOS and Linux, and with PuTTY, WinSCP and MobaXterm on Windows, with an approval for every use.
- **Unlock with biometrics:** fingerprint on Android and Linux, Windows Hello on Windows, Touch ID on macOS.
- **Strong account protection:** sign in with a second factor from an authenticator app, a YubiKey or a security key, with backup codes for emergencies.
- **IP bound sessions:** new REST sessions on a current Passky Server use a keyed IP fingerprint. Settings shows active sessions and lets you revoke them.
- **Verified sharing:** share folders with people you verified by a contact code or QR code, with post-quantum encryption and roles for who can edit.
- **Password health:** find weak, reused and old passwords.
- **Easy switching:** import from Bitwarden, Proton Pass, Apple Passwords, 1Password, LastPass, Dashlane, NordPass, Enpass, Keeper, Kaspersky, RoboForm, KeePass, KeePassXC, Chrome, Edge, Brave, Firefox and most other managers that export CSV, and export at any time. Imports keep the names you gave your logins and skip items you already have.

<table>
  <tr>
    <td width="70%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/sharing-dark.png">
        <img src="docs/images/sharing-light.png" alt="A shared Rabbit Company folder with three members, their roles and three shared items">
      </picture>
    </td>
    <td width="30%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/compact-dark.png">
        <img src="docs/images/compact-light.png" alt="The vault in the narrow layout of the browser extension and phones">
      </picture>
    </td>
  </tr>
</table>

## Security

Passky is built on zero-knowledge encryption. Your master password and your data never leave your device unencrypted, so neither Passky nor anyone with access to the server can read your vault. Keys are made from your master password with Argon2id, every item is encrypted with XChaCha20-Poly1305, and shared folders are protected with X25519 and ML-KEM-768. The [Passky Server README](https://github.com/Rabbit-Company/Passky-Server#how-it-works) explains the design step by step.

## Translations

Passky is available in English, German, French and Slovenian. It follows the language of your system, and you can choose another one under Settings, Appearance.

Most German, French and Slovenian texts are new, so corrections from native speakers are very welcome. [Open an issue](https://github.com/Rabbit-Company/Passky-Client/issues) or a pull request for the file in `src/locales`. To add a language, copy `src/locales/fr.json`, translate it, add the language to `src/core/languages.ts` and its file to `catalogs` in `src/ui/i18n.ts`. `bun test tests/locales.test.ts` checks that every text and placeholder is there.

## Development

```bash
bun install
bun run build            # dist/app for Tauri
bun run build --web      # dist/web for the web vault
bun run build --chromium # dist/chromium for Chrome and Edge
bun run build --firefox  # dist/firefox for Firefox
bun run build --all      # build app, web, Chromium and Firefox
bun run build --source   # dist/Passky_<version>_source.zip for store reviewers
bun run tauri dev        # run the desktop app
```

The browser extensions need only [Bun](https://bun.sh) 1.4.5. After `bun install --frozen-lockfile` the build uses no network, and two builds of the same source give identical files.

### Building the browser extension from source

These steps make an exact copy of the Firefox and Chrome extensions. They need Linux or macOS (x64 or arm64). The release builds run on Ubuntu 24.04.

1. Install Bun 1.4.5 with `curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.5"`, open a new terminal and check that `bun --version` prints `1.4.5`. Node.js and npm are not needed.
2. In the source folder, install the exact dependency versions from `bun.lock` with `bun install --frozen-lockfile`.
3. Run `bun run build --firefox`. The extension is in `dist/firefox`. For Chrome and Edge, run `bun run build --chromium` instead, which writes `dist/chromium`.

`scripts/build.ts` does every step. It writes `src/ui/icons.generated.ts` from the `heroicons` package and `src/core/public-suffixes.generated.ts` from `scripts/data/public_suffix_list.dat`, bundles and minifies the TypeScript in `src` with Bun, builds the CSS with Tailwind CSS, and copies the manifest, icons, translations and the Argon2id worker from `@rabbit-company/argon2id`.

`bun run tauri dev` builds the app once and restarts it when Rust code changes. To work on the interface, also run `bun run dev` in a second terminal. It rebuilds `dist/app` on every save. Open the developer tools with Ctrl+Shift+I, or by right clicking a text field and choosing Inspect Element, and press Ctrl+R there to reload the window with your changes.

## Tests

```bash
bun test                 # unit, UI and integration tests
bun run test:e2e         # end to end tests in the real Tauri webview
cd src-tauri && cargo test
```

The integration tests run against a real Passky Server and look for a clone next to this repository:

```bash
git clone https://github.com/Rabbit-Company/Passky-Server.git ../Passky-Server
cd ../Passky-Server && bun install
```

Without it those tests are skipped and the rest still run. To use a checkout somewhere else, set `PASSKY_SERVER_DIR`, for example in a `.env` file, which Bun loads on its own.

End to end tests need `tauri-driver` and `WebKitWebDriver`.

## Android

The Android project lives in `src-tauri/gen/android` and contains Passky's own Kotlin code, so never run `tauri android init` again. Building needs the Android SDK, NDK 29 and a JDK with `javac`, for example the one inside Android Studio:

```bash
export ANDROID_HOME=$HOME/Android/Sdk NDK_HOME=$ANDROID_HOME/ndk/29.0.14206865 JAVA_HOME=/path/to/android-studio/jbr
bunx tauri android build --debug --apk --target x86_64
```

`bun run test:android` installs that APK on a running emulator and tests signing in, the back button, fingerprint unlock, autofill and passkeys in Chrome. It refuses real phones because it clears Passky's data. The emulator needs a screen lock with fingerprint 1 enrolled, and Chrome must use "Autofill using another service" under Settings, Autofill services. Every page it opens is served from 127.0.0.1 through `adb reverse`.

`src-tauri/gen/android/app/src/main/res/raw/privileged_browsers.json` is Google's list of browsers that may pass a website to passkey providers. Update it from https://www.gstatic.com/gpm-passkeys-privileged-apps/apps.json before a release.

## Security rules

- The interface is built only through `src/ui/dom.ts`. Text is always inserted as text, event attributes and unsafe links are refused, and a test fails the build if any other file uses `innerHTML`, `eval` or similar.
- The vault key and decrypted passwords live in memory only. Settings and the key derivation parameters of upgraded accounts are the only things stored on the device.
- The Content Security Policy allows scripts only from the app itself. `wasm-unsafe-eval` is needed to compile WebAssembly and does not allow `eval`.
- The Tauri window can only use the clipboard and open https links through one command. It can not navigate away from the app or open new windows.

## Sessions and vault updates

```mermaid
sequenceDiagram
    participant Client as Unlocked client
    participant Server as Passky Server
    participant Cache as Shared session store
    participant DB as Vault database
    Client->>Server: Sign in with password, optional second factor and X448 + ML-KEM-1024 public key
    Server->>Cache: Store bearer token and keyed IP fingerprint | cap at 32 sessions
    opt Account already has 32 sessions
        Cache->>Cache: Remove oldest session and its token
    end
    Server-->>Client: Session token and key exchange ciphertext | web: 4 hour idle limit, 24 hour maximum | apps: 14 day idle limit, 30 day maximum
    loop Every 15 to 30 seconds while visible and unlocked, and when Passky comes back to the front
        Client->>Server: GET /passwords?since=revision&check=1 with bearer token and HMAC-SHA-512 proof
        Server->>Cache: Verify token, IP and one-time proof | extend idle limit
        Server->>DB: Read users.vault_index_revision
        alt Revision unchanged
            Server-->>Client: unchanged | revision
        else Revision changed
            Server-->>Client: Changed revision
            Client->>Server: GET /passwords
            Server-->>Client: Encrypted vault and index
            Client->>Client: Verify and display vault
        end
    end
    alt IP changes or session expires
        Server-->>Client: Unauthorized
        Client->>Server: Sign in again with the vault keys | second factor if enabled
    else Session revoked from another device
        Server-->>Client: Unauthorized | reason REVOKED
        Client->>Client: Close the vault | full sign in with master password
    end
```

The server stores an HMAC of the client IP for each session, not the IP itself. If no HMAC key is configured, the server generates one at startup and sessions end after a restart. Multiple server instances need the same configured key. Each account can have 32 active REST and legacy sessions. A successful sign-in beyond that limit ends the oldest session. Settings shows client type, version and activity times. These client labels are supplied by the app and are not proof of device identity. On Passky Server 10.2 the session is also bound to a key the app and the server agree on at sign in with a hybrid post-quantum key exchange (X448 and ML-KEM-1024). The key never crosses the network, and every request carries a one-time HMAC-SHA-512 proof made with it, so a copied token is refused. A Passky app or extension can be set to stay signed in when the device changes networks. This takes effect at the next sign in and needs the device key, and the session list marks such sessions. The web app always stays on its IP. A locked, closed or hidden client does not poll. A revoked session is remembered until it would have ended, so its client asks for the master password instead of renewing with the keys it holds. A device that was lost while unlocked still holds those keys, so after revoking it, change the master password too. Older servers continue to work without revision polling or the active sessions screen.

## License

Passky Client is licensed under the [European Union Public Licence v. 1.2](https://github.com/Rabbit-Company/Passky-Client/blob/main/LICENSE) (EUPL-1.2).
