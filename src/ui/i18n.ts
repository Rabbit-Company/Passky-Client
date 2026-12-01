import { ErrorCode, errorMessage } from "@rabbit-company/passky-api";

const en = {
  appName: "Passky",
  tagline: "Your passwords, encrypted before they leave this device.",

  signIn: "Sign in",
  signInTitle: "Sign in to Passky",
  signingIn: "Signing in…",
  createAccount: "Create account",
  createAccountTitle: "Create your Passky account",
  creatingAccount: "Creating account…",
  haveAccount: "Already have an account?",
  noAccount: "New to Passky?",
  server: "Server",
  serverEurope: "Europe",
  serverAmerica: "America",
  serverCustom: "Custom server",
  serverCustomShort: "Custom",
  serverAddress: "Server address",
  username: "Username",
  usernameHint: "6 to 30 letters, numbers, dots or underscores.",
  email: "Email",
  emailHint: "Only used to remind you of your username.",
  masterPassword: "Master password",
  masterPasswordHint:
    "This password encrypts your vault. Passky can not recover it.",
  confirmMasterPassword: "Confirm master password",
  passwordsDoNotMatch: "Passwords do not match.",
  passwordTooWeak: "Choose a stronger master password.",
  acceptTerms: "I agree to the terms of service.",
  termsRequired: "Please agree to the terms of service.",
  twoFactorCode: "Two factor code",
  twoFactorPrompt:
    "Enter the code from your authenticator app or touch your YubiKey.",
  twoFactorTitle: "Confirm it is you",
  verify: "Verify",
  or: "or",
  enterCode: "Enter a code.",
  useSecurityKey: "Use security key",
  useBackupCode: "Use a backup code instead",
  useAuthenticatorCode: "Use an authenticator code instead",
  backupCode: "Backup code",
  backupCodePrompt:
    "Enter one of the backup codes you saved. Each code works once.",
  keyTitle: "Use your security key",
  keyInsert:
    "Insert your security key. If it has a button or light, touch it when it blinks.",
  keyTouch: "Touch your security key.",
  keySelect:
    "Several security keys are connected. Touch the one you want to use.",
  keyPin: "Enter the PIN of your security key.",
  keyPinLength: "The security key PIN must be between 4 and 63 characters.",
  keyPinLabel: "Security key PIN",
  keyPinRequired: "Enter the PIN.",
  keyPinWrong: "Wrong PIN. Try again.",
  keyPinWrongAttempts: "Wrong PIN. {count} attempts left before the key locks.",
  securityKeyNotHere:
    "Your security key can not be used on this device. Use a backup code or sign in on the web.",
  forgotUsername: "Forgot username?",
  forgotUsernameText:
    "Enter your email and we will send you the usernames registered with it.",
  sendUsernames: "Send usernames",
  usernamesSent: "If an account exists, an email is on its way.",

  unlock: "Unlock",
  unlocking: "Unlocking…",
  lockedTitle: "Vault locked",
  lockedSubtitle: "{username} on {server}",
  lockedText: "Enter your master password to unlock.",
  wrongPassword: "Master password is incorrect.",
  signOut: "Sign out",
  lockNow: "Lock",
  sessionExpired:
    "Your session expired. Enter a new two factor code to continue.",
  continue: "Continue",

  vault: "Vault",
  generator: "Generator",
  transfer: "Import and export",
  transferShort: "Transfer",
  settings: "Settings",
  search: "Search passwords",
  searchShortcut: "Search (Ctrl K)",
  addPassword: "Add password",
  editPassword: "Edit password",
  emptyVaultTitle: "Your vault is empty",
  emptyVaultText:
    "Add your first password or import them from another password manager.",
  damagedEntries:
    "{count} entries could not be decrypted. They may have been changed outside Passky.",
  website: "Website",
  password: "Password",
  note: "Note",
  optional: "Optional",
  save: "Save",
  saving: "Saving…",
  cancel: "Cancel",
  delete: "Delete",
  deleteEntryTitle: "Delete this password?",
  deleteEntryText: "{website} will be removed from your vault on every device.",
  copy: "Copy",
  copyUsername: "Copy username",
  copyPassword: "Copy password",
  moreActions: "More actions",
  copied: "{field} copied. It will be cleared in {seconds} seconds.",
  show: "Show",
  hide: "Hide",
  openWebsite: "Open website",
  generate: "Generate",
  selectEntry: "Select an item to see its details.",
  noResultsTitle: "Nothing matches \u201c{query}\u201d",
  noResultsText: "Try a different word, or search all items.",
  clearSearch: "Clear search",
  emptyFilterTitle: "Nothing here yet",
  emptyFilterText: "There are no items in this view.",
  showAll: "Show all items",
  securityCheck: "Security check",
  securityHealthy: "Your passwords look strong and unique.",
  securityChecked: "Checked {count} saved passwords.",
  weakPasswords: "Weak passwords",
  oldPasswords: "Old passwords",
  passwordOld:
    "This password was last changed on {date}. Consider changing it.",
  itemCreated: "Created {date}",
  itemUpdated: "Updated {date}",
  itemPasswordChanged: "Password changed {date}",
  passwordAge: "Suggest changing passwords after",
  passwordAgeText: "Old passwords are listed in the security check.",
  passwordAgeNever: "Never",
  passwordAgeMonths: "{count} months",
  passwordAgeYear: "1 year",
  passwordAgeYears: "{count} years",
  reusedPasswords: "Reused passwords",
  fill: "Fill",
  copyPublicKey: "Copy public key",
  openInTab: "Open in a tab",
  secureNote: "Secure note",
  secureNotes: "Notes",
  paymentCard: "Payment card",
  paymentCards: "Cards",
  addNote: "Add secure note",
  editNote: "Edit secure note",
  noteTitle: "Title",
  noteTitleRequired: "Give the note a title.",
  noteEmpty: "This note is empty.",
  addCard: "Add payment card",
  editCard: "Edit payment card",
  cardName: "Name",
  cardNamePlaceholder: "Personal Visa",
  cardholder: "Cardholder",
  cardNumber: "Card number",
  cardExpiry: "Expiry",
  cardCvv: "Security code",
  cardPin: "PIN",
  cardExpires: "Expires {date}",
  cardExpired: "This card has expired.",
  cardHidden:
    "The card number, security code and PIN are hidden until you confirm your master password.",
  cardShow: "Show card details",
  cardFillFor: "Fill a card on {host}",
  cardFillWith: "Fill {card}",
  cardFillNoFields:
    "Passky found no card fields it can fill on this page. Card fields inside payment frames can not be filled. Copy the details instead.",
  cardNumberInvalid: "Enter the card number, 12 to 19 digits.",
  cardNumberUnusual:
    "This number does not look like a valid card number. Check it, or save again to keep it anyway.",
  cardExpiryInvalid: "Enter the expiry as MM/YY.",
  cardCvvInvalid: "The security code is 3 or 4 digits.",
  passkey: "Passkey",
  passkeys: "Passkeys",
  passkeyCreated: "Created",
  passkeySaveTitle: "Save a passkey?",
  passkeySaveText:
    "{site} wants to create a passkey for {user}. Passky keeps it encrypted in your vault.",
  passkeySave: "Save passkey",
  passkeyOffer: "Sign in to {site} with a passkey",
  passkeyUseOther: "Use another device",
  passkeySignInTitle: "Sign in with a passkey",
  passkeySignInText: "Choose the passkey to use on {site}.",
  passkeyNone: "Passky has no passkey for {site}.",
  passkeyGone: "This request has ended. You can close this window.",
  passkeyExists: "A passkey for this account is already saved.",
  passkeyFailed: "Passky could not use this passkey.",
  passkeyUnsupportedServer: "Your Passky server can not store passkeys yet.",
  passkeyProvider: "Use Passky for passkeys",
  passkeyProviderText:
    "Save and use passkeys on websites. Your browser asks to let Passky run on all websites.",
  passkeyProviderDenied: "Passky needs access to websites to handle passkeys.",
  passkeyProviderFailed: "Passkeys could not be turned on: {reason}",
  passkeyDamaged: "This passkey is damaged and can not be used to sign in.",
  passkeyExplained:
    "The private key stays encrypted in your vault. Passky only uses it after you approve a sign-in on this website.",
  windowMinimize: "Minimize",
  windowMaximize: "Maximize",
  windowRestore: "Restore",
  windowClose: "Close",
  unencryptedServerShort: "Not encrypted (http). Use only on trusted networks.",
  unencryptedServer:
    "This server uses an unencrypted connection (http). Others on the same network could take over your session. Use https whenever you can.",
  hintTooShort: "Use at least 12 characters.",
  hintRepeats: "Avoid repeating the same character.",
  hintVariety: "Mix in numbers, symbols or more words.",
  hintLonger: "Add another word or a few more characters.",
  recentlyCopied: "Recently copied",
  recentlyCopiedText: "Kept only until Passky locks.",
  helloUnlock: "Unlock with Windows Hello",
  helloUnlockText:
    "Use Windows Hello instead of the master password. Passky asks for the master password again every 14 days.",
  helloEnableText:
    "Confirm your master password, then confirm it is you with Windows Hello.",
  helloTouch: "Confirm it is you with Windows Hello.",
  helloWaiting: "Waiting for Windows Hello",
  helloNoMatch:
    "Windows Hello could not confirm it is you. Use your master password.",
  helloBusy: "Windows Hello is busy. Try again in a moment.",
  helloNoneEnrolled:
    "Set up Windows Hello in the Windows settings to use it here.",
  helloFailed: "Windows Hello could not be used.",
  helloChanged:
    "Windows Hello on this device was reset. Enter your master password to use Windows Hello unlock again.",
  helloEnabled: "Windows Hello unlock is on.",
  helloDisabled: "Windows Hello unlock is off.",
  fingerprintUnlock: "Unlock with fingerprint",
  fingerprintUnlockText:
    "Use your fingerprint instead of the master password. Passky asks for the master password again every 14 days.",
  fingerprintUnlockPaused:
    "Paused until you unlock Passky with your master password once.",
  fingerprintEnableText:
    "Confirm your master password, then touch the fingerprint sensor.",
  fingerprintTouch: "Touch the fingerprint sensor.",
  fingerprintWaiting: "Waiting for fingerprint",
  fingerprintRetry: "Try again and keep your finger on the sensor.",
  fingerprintNoMatchRetry: "Not recognized. Try again.",
  fingerprintLastAttempt: "Not recognized. One attempt left.",
  fingerprintNoMatch: "Fingerprint not recognized. Use your master password.",
  fingerprintTimedOut:
    "No finger was detected. Try again or use your master password.",
  fingerprintBusy: "Another program is using the fingerprint sensor.",
  autofillTitle: "Fill with Passky",
  autofillService: "Autofill and passkeys",
  autofillServiceOn:
    "Passky fills logins and passkeys in other apps and browsers.",
  autofillServiceOff:
    "Let Passky fill logins and passkeys in other apps and browsers.",
  autofillSearch: "Search logins",
  autofillRemember:
    "Choose the login for this app. Passky will remember your choice.",
  autofillNothing: "No logins found.",
  androidApps: "Android apps",
  forgetApp: "Forget {app}",
  fingerprintChanged:
    "The fingerprints on this device changed. Enter your master password to use fingerprint unlock again.",
  fingerprintExpired:
    "Enter your master password. Passky asks for it every 14 days.",
  fingerprintOutdated: "Your master password changed. Enter it to unlock.",
  fingerprintNoneEnrolled:
    "Add a fingerprint in your system settings to use it here.",
  fingerprintKeyring: "Passky could not use the system keyring.",
  fingerprintFailed: "The fingerprint sensor could not be used.",
  fingerprintEnabled: "Fingerprint unlock is on.",
  fingerprintDisabled: "Fingerprint unlock is off.",
  sessionEnded: "Your session ended. Sign in again to continue.",
  agentPromptTitle: "Allow SSH access?",
  agentPromptText: "{program} wants to sign in with {key}.",
  agentUnknownProgram: "A program on this computer",
  agentRemember: "Don't ask again for 10 minutes",
  agentAllow: "Allow",
  agentDeny: "Deny",
  sshAgent: "SSH agent",
  agentRunning:
    "Running. {count} keys are ready for ssh and git while Passky is unlocked.",
  agentRunningOne:
    "Running. 1 key is ready for ssh and git while Passky is unlocked.",
  agentLocked: "Running. Unlock Passky to make your SSH keys available.",
  agentInUse: "Another Passky window already provides the SSH agent.",
  agentFailed: "The SSH agent could not start.",
  agentSetup: "Use with ssh and git",
  agentConfigured: "Set up in ~/.ssh/config.",
  agentNotConfigured: "ssh and git do not use Passky yet.",
  agentSetupButton: "Set up",
  agentRemoveButton: "Remove",
  agentSetupDone: "ssh and git now ask Passky for your keys.",
  agentRemoved: "Passky was removed from ~/.ssh/config.",
  agentManual: "Add these lines at the top of ~/.ssh/config:",
  agentManualSandboxed:
    "Passky can not change ~/.ssh/config from its sandbox. Add these lines at the top yourself:",
  agentSetupFailed:
    "Passky could not change ~/.ssh/config. Add the lines below yourself.",
  agentWindowsReady: "ssh in Windows finds Passky by itself.",
  agentWindowsGit:
    "Git for Windows brings its own ssh. To let it use Passky, run once:",
  agentWindowsOpenSsh: "Windows OpenSSH",
  agentWindowsService:
    "The SSH agent built into Windows is running, so ssh can not ask Passky.",
  agentWindowsServiceFix:
    "To use Passky instead, run this in PowerShell as administrator and restart Passky:",
  agentPageant: "PuTTY, WinSCP and MobaXterm",
  agentPageantReady:
    "Passky answers as Pageant. In MobaXterm, turn on Use external Pageant in the SSH settings.",
  agentPageantFailed:
    "Passky could not start Pageant support. Restart Passky to try again.",
  agentPageantInUse:
    "Pageant is already running, so these programs keep using it. Close Pageant and restart Passky to use your Passky keys.",
  sshKey: "SSH key",
  pgpKey: "PGP key",
  sshKeys: "SSH keys",
  pgpKeys: "PGP keys",
  login: "Login",
  newItem: "New item",
  editItem: "Edit item",
  addSshKey: "Add SSH key",
  addPgpKey: "Add PGP key",
  editSshKey: "Edit SSH key",
  editPgpKey: "Edit PGP key",
  keyName: "Name",
  keyNameRequired: "Give the key a name of at least 2 characters.",
  keyNameHint: "Left empty, the key comment or first user ID is used.",
  sshKeyNamePlaceholder: "GitHub deploy key",
  pgpKeyNamePlaceholder: "Work email",
  publicKey: "Public key",
  privateKey: "Private key",
  passphrase: "Passphrase",
  fingerprint: "Fingerprint",
  userIds: "User IDs",
  loadFile: "Load file",
  download: "Download",
  generateSshKey: "Generate a new Ed25519 key",
  generatePgpKey: "Generate a new PGP key",
  pgpName: "Full name",
  pgpFormat: "Format",
  pgpFormatV4: "v4, compatible",
  pgpFormatV6: "v6, newest",
  pgpFormatHint:
    "v4 works with GnuPG, Thunderbird and most other tools. v6 follows the newest standard (RFC 9580), which not every tool reads yet.",
  pgpExpires: "Expires",
  pgpNever: "Never",
  pgpOneYear: "In 1 year",
  pgpYears: "In {count} years",
  pgpPassphraseHint:
    "Protects the key when you use it outside Passky. Leave it empty for no passphrase.",
  pgpKeyGenerated: "New PGP key generated. Save to keep it.",
  pgpGenerateFailed:
    "This device can not generate PGP keys. Paste an existing key instead.",
  pgpNeedsUserId: "Enter a name, an email or both.",
  pgpInvalidName: "A name can not contain <, > or line breaks.",
  pgpInvalidEmail: "Enter a valid email address.",
  sshKeyGenerated: "New Ed25519 key generated. Save to keep it.",
  sshKeyGenerateFailed:
    "This device can not generate SSH keys. Paste an existing key instead.",
  missingKey: "Add a public key, a private key or both.",
  invalidPublicKey: "This is not a valid public key.",
  invalidPrivateKey: "This is not a valid private key.",
  keysDoNotMatch: "The public and private keys do not belong together.",
  keyTooLarge: "This key is too large to store.",
  privateKeyHidden: "Hidden until you confirm your master password.",
  showPrivateKey: "Show",
  unprotectedKey:
    "This private key has no passphrase. Anyone with a copy of it can use it.",
  confirmIdentity: "Confirm it is you",
  confirmIdentityText: "Enter your master password to use this private key.",
  downloadPrivateTitle: "Download the private key?",
  downloadPrivateText:
    "The file is not protected by your master password. Keep it somewhere safe and delete it when you no longer need it.",
  fillFor: "Fill {website}",
  suggestedFor: "Suggested for {host}",
  fillInsecure: "Passky only fills passwords on secure (https) pages.",
  fillWrongPage:
    "This page does not belong to the saved website, so Passky did not fill it.",
  fillNoFields: "Passky could not find a login form on this page.",
  fillFailed: "Passky could not fill this page.",
  back: "Back",
  entries: "{count} items",
  entry: "1 item",
  allPasswords: "All",
  favorites: "Favorites",
  unfiled: "No folder",
  folder: "Folder",
  folderHint: "Pick an existing folder or type a new name.",
  favorite: "Favorite",
  addFavorite: "Add to favorites",
  removeFavorite: "Remove from favorites",
  renameFolder: "Rename folder",
  removeFolder: "Remove folder",
  removeFolderText:
    "The {count} passwords in {folder} will stay in your vault without a folder.",
  newFolderName: "New name",
  folderRenamed: "Folder renamed.",
  newFolder: "New folder",
  folderName: "Folder name",
  moveToFolder: "Move to folder",
  moved: "Moved to {folder}.",
  movedOut: "Removed from its folder.",
  addToFolder: "Add password to {folder}",
  dropHere: "Drop to move here",
  readQrCode: "Read QR code",
  qrHint:
    "You can also paste a screenshot of the QR code with Ctrl+V or drop the image here.",
  qrRead: "Two factor code added from the QR code.",
  qrNotFound: "No QR code was found in this image.",
  qrNotTotp: "This QR code is not a two factor setup code.",
  authenticatorKey: "Authenticator key",
  authenticatorHint:
    "Paste the setup key or otpauth link the website shows when you turn on two factor authentication.",
  invalidAuthenticator:
    "This is not a valid authenticator key or otpauth link.",
  oneTimeCode: "One time code",
  copyCode: "Copy code",
  codeExpires: "Changes in {seconds} seconds",

  length: "Length",
  uppercase: "Uppercase letters",
  numbers: "Numbers",
  symbols: "Symbols",
  regenerate: "Regenerate",
  characters: "Characters",
  saveToVault: "Save to vault",
  generatorOptions: "Generator options",
  closeGeneratorOptions: "Close generator options",
  strength: "Strength",
  strengthVeryWeak: "Very weak",
  strengthWeak: "Weak",
  strengthFair: "Fair",
  strengthStrong: "Strong",
  strengthVeryStrong: "Very strong",

  importTitle: "Import",
  importText:
    "Bring your passwords from another password manager. The file is read on this device and every entry is encrypted before it is sent.",
  exportTitle: "Export",
  exportText:
    "Download your passwords. Unencrypted exports contain every password in plain text, keep them safe and delete them when you are done.",
  chooseFile: "Choose file",
  importFrom: "Import from {manager}",
  imported: "{count} passwords imported.",
  importSkipped:
    "{count} rows were skipped because they were incomplete or too long.",
  importInvalid:
    "This file can not be read. Make sure it is an unencrypted export from {manager}.",
  importEncrypted: "This is an encrypted backup. Use Restore backup instead.",
  importNothing: "No passwords were found in this file.",
  exportAs: "Export as {manager}",
  exportBackup: "Encrypted backup",
  exportBackupText: "Only readable with your master password.",
  exportWarningTitle: "Export unencrypted passwords?",
  exportWarningText: "Anyone with this file can read every password in it.",
  exportConfirm: "Export",

  security: "Security",
  upgradeTitle: "Upgrade your account security",
  upgradeText:
    "Your account uses the original Passky encryption. Upgrading adds stronger key derivation and tamper protection for every password.",
  upgradeWarning:
    "After upgrading, Passky apps older than version 10 can no longer sign in to this account.",
  upgradeButton: "Upgrade security",
  upgradeLater: "Later",
  upgrading: "Upgrading…",
  upgraded: "Your account is upgraded. Sign in again to continue.",
  changeMasterPassword: "Change master password",
  change: "Change",
  masterPasswordRow: "Used to unlock and encrypt your vault.",
  currentMasterPassword: "Current master password",
  newMasterPassword: "New master password",
  masterPasswordChanged:
    "Master password changed. Sign in with the new password.",
  twoFactor: "Two factor authentication",
  twoFactorOn: "On",
  twoFactorOff: "Off",
  enableTwoFactor: "Turn on",
  disableTwoFactor: "Turn off",
  twoFactorSetupTitle: "Scan this code",
  twoFactorSetupText:
    "Scan the code with your authenticator app, or enter the key below. Save the backup codes somewhere safe.",
  secretKey: "Key",
  backupCodes: "Backup codes",
  done: "Done",
  yubiKeys: "YubiKeys",
  addYubiKey: "Add YubiKey",
  removeYubiKey: "Remove",
  yubiKeyPrompt: "Focus the field and touch your YubiKey.",
  removeYubiKeyText: "YubiKey {id} will no longer sign you in.",
  authenticatorApp: "Authenticator app",
  turnOn: "Turn on",
  twoFactorEnabled: "Two factor authentication is on.",
  disableTwoFactorText:
    "Your authenticator app will no longer be asked for when you sign in.",
  totpScanText:
    "Scan the code with your authenticator app, or enter the key below. Then type the 6 digit code it shows.",
  totpConfirmHint: "The code changes every 30 seconds.",
  authenticatorCode: "Code from the app",
  backupCodesText:
    "Save these codes somewhere safe. Each one signs you in once if you lose your other second factors.",
  backupCodesLeft: "{count} unused codes",
  newBackupCodes: "New backup codes",
  newBackupCodesText: "Your current backup codes will stop working.",
  securityKeys: "Security keys",
  securityKeysText: "Sign in with a hardware key, your phone or a passkey.",
  securityKeysUnavailable:
    "Security keys can not be added on this device. Use the web vault to add one.",
  addSecurityKey: "Add security key",
  securityKeyName: "Name",
  securityKeyNamePlaceholder: "Blue YubiKey",
  securityKeyNameText: "Give the key a name so you can recognise it later.",
  securityKeyNameRequired: "Enter a name.",
  securityKeyAdded: "Added {date}",
  securityKeyUsed: "last used {date}",
  securityKeyNeverUsed: "never used",
  securityKeyReady: "Security key added.",
  renameSecurityKey: "Rename security key",
  removeSecurityKey: "Remove security key",
  removeSecurityKeyText: "{name} will no longer sign you in.",
  rename: "Rename",
  remove: "Remove",
  enterMasterPassword: "Enter your master password.",
  add: "Add",
  renew: "Renew",
  yubiKeysText: "Sign in with a touch of your YubiKey.",
  yubiKeysLinked: "{count} linked",
  upgradeNeeded: "Upgrade needed",
  argon2Badge: "Argon2id protected",
  premiumText: "Redeem a license key to unlock premium.",
  deleteAllRow: "Remove every password, keep the account.",
  deleteAccountRow: "Remove the account and all of its data.",
  autoLock: "Lock after inactivity",
  minutes: "{count} minutes",
  minute: "1 minute",
  clipboardClear: "Clear copied passwords after",
  backgroundClipboard: "Clear after the popup closes",
  backgroundClipboardText:
    "Clears a copied password on time even when the popup is closed, and only if it is still on the clipboard. Your browser asks to let Passky read copied data.",
  backgroundClipboardDenied:
    "Passky needs to read copied data to clear it safely.",
  backgroundClipboardFailed:
    "Clearing after the popup closes could not be turned on: {reason}",
  seconds: "{count} seconds",
  appearance: "Appearance",
  theme: "Theme",
  themeSystem: "System",
  themeLight: "Light",
  themeDark: "Dark",
  websiteIcons: "Show website icons",
  websiteIconsText:
    "Icons are loaded from DuckDuckGo, which then learns which websites you have saved.",
  account: "Account",
  premium: "Premium",
  premiumUntil: "Premium until {date}",
  freePlan: "Free plan, up to {count} passwords",
  unlimitedPlan: "Unlimited passwords",
  license: "License key",
  redeem: "Redeem",
  dangerZone: "Danger zone",
  deleteAllPasswords: "Delete all passwords",
  deleteAllTitle: "Delete every password?",
  deleteAllText: "This removes {count} from your vault. It can not be undone.",
  deleteAccount: "Delete account",
  deleteAccountTitle: "Delete your account?",
  deleteAccountText:
    "Your account and every password in it will be deleted. It can not be undone.",
  typeUsername: "Type {username} to confirm",
  about: "About",
  version: "Version {version}",
  connectedTo: "Connected to {server}",

  errorGeneric: "Something went wrong. Please try again.",
  errorInvalidField: "Some of the details are not valid.",
  securityKeyCancelled: "The security key request was cancelled.",
  errorKdfDowngrade:
    "This server asked for weaker security than your account uses. Passky stopped to protect your password.",
  sharing: "Sharing",
  sharingIntro:
    "Share passwords with people you trust. Everything stays end-to-end encrypted, and you verify every person with their contact code, so not even the server can read or change what you share.",
  sharingSetUp: "Set up sharing",
  sharingSetUpText:
    "Passky creates your sharing keys on this device and stores them encrypted. Enter your master password to confirm.",
  sharingUnavailable: "Sharing needs Passky Server 10 or newer.",
  sharingUpgradeFirst:
    "Upgrade your account security in Settings to use sharing.",
  sharingLoading: "Loading sharing…",
  contactCodeTitle: "Your contact code",
  contactCodeText:
    "People need this code to share with you. Read it out, send it through a channel you trust, or let them scan the QR code.",
  showQr: "Show QR code",
  contactsTitle: "Contacts",
  contactsText:
    "People you verified. Only verified contacts can be invited to shared folders.",
  contactsEmpty: "No contacts yet.",
  addContact: "Add contact",
  addContactText:
    "Ask the person for the contact code on their Sharing page. Compare it with them in person, on a call, or through a channel you trust.",
  contactCode: "Contact code",
  contactCodeHint:
    "30 digits. You can also read their QR code from a picture, or paste or drop a screenshot of it here.",
  qrNotContact: "This QR code is not a Passky contact code.",
  qrOtherContact: "This QR code belongs to {username}.",
  contactAdded: "{username} is verified.",
  contactMismatch:
    "The code does not match. Ask {username} to read it again. If it still does not match, do not share with them.",
  removeContact: "Remove contact",
  removeContactText:
    "You will have to verify {username} again before sharing with them.",
  sharedFolders: "Shared folders",
  sharedFoldersEmpty: "No shared folders yet.",
  newSharedFolder: "New shared folder",
  membersTitle: "Members",
  membersCount: "{count} members",
  noContactsToInvite: "Verify a contact first to invite them.",
  roleOwner: "Owner",
  roleEditor: "Can edit",
  roleViewer: "Can view",
  roleNone: "Not invited",
  invitationFrom: "Invitation from {owner}",
  acceptInvitation: "Accept",
  declineInvitation: "Decline",
  verifyOwner: "Verify {owner} to open this invitation.",
  verifyOwnerButton: "Verify {owner}",
  folderUnverified: "This folder could not be verified and stays closed.",
  sharedItemsEmpty: "This folder is empty.",
  addSharedItem: "Add item",
  shareItem: "Share",
  shareItemTitle: "Share to a folder",
  shareItemText:
    "Everyone in the folder gets a copy of {name}. The item in your vault stays as it is, and changing one does not change the other.",
  sharedFolder: "Shared folder",
  share: "Share",
  sharedTo: "Shared to {folder}.",
  shareNeedsSetup:
    "Set up sharing first, then create a shared folder for this item.",
  shareNeedsFolder:
    "You do not have a shared folder you can add items to yet. Create one on the Sharing page.",
  openSharing: "Open Sharing",
  changedBy: "Changed by {author}",
  damagedItems: "{count} items could not be verified and are hidden.",
  manageMembers: "Manage members",
  membersSaved: "Members updated.",
  membersRotated:
    "Members updated and the folder key was replaced. People you removed may have copied passwords, so change the important ones.",
  leaveFolder: "Leave folder",
  leaveFolderText: "You will lose access to the items in {name}.",
  deleteFolder: "Delete folder",
  deleteFolderText:
    "Deletes {name} and every item in it for everyone. This can not be undone.",
  stopSharing: "Stop sharing",
  stopSharingText:
    "Deletes your sharing keys, the folders you own and your memberships. Enter your master password to confirm.",
  viewOnly: "You can view this folder but not change it.",
  folderCreated: "Shared folder created.",
  sharingSaved: "Saved.",
} as const;

const errors: Partial<Record<ErrorCode, string>> = {
  [ErrorCode.USER_NOT_FOUND]:
    "There is no account with this username on this server.",
  [ErrorCode.PASSWORD_INCORRECT]: "Master password is incorrect.",
  [ErrorCode.USERNAME_TAKEN]: "This username is already taken.",
  [ErrorCode.INVALID_EMAIL]: "Email address is not valid.",
  [ErrorCode.INVALID_USERNAME]:
    "Username must be 6 to 30 letters, numbers, dots or underscores.",
  [ErrorCode.SERVER_FULL]: "This server is not accepting new accounts.",
  [ErrorCode.PASSWORD_LIMIT_REACHED]:
    "You have reached the maximum number of passwords for your plan.",
  [ErrorCode.EMAIL_NOT_FOUND]: "No account uses this email address.",
  [ErrorCode.INVALID_OTP]: "Two factor code is incorrect.",
  [ErrorCode.YUBIKEY_LIMIT_REACHED]: "You can link up to 5 YubiKeys.",
  [ErrorCode.YUBIKEY_ALREADY_LINKED]: "This YubiKey is already linked.",
  [ErrorCode.INVALID_YUBIKEY_OTP]: "The YubiKey code is not valid.",
  [ErrorCode.YUBIKEY_NOT_LINKED]: "This YubiKey is not linked to your account.",
  [ErrorCode.INVALID_TOKEN]: "Your session expired. Please sign in again.",
  [ErrorCode.TWO_FACTOR_ALREADY_ENABLED]:
    "Two factor authentication is already on.",
  [ErrorCode.TWO_FACTOR_NOT_ENABLED]:
    "Two factor authentication is already off.",
  [ErrorCode.MAIL_DISABLED]: "This server can not send emails.",
  [ErrorCode.INVALID_LICENSE]: "License key is not valid.",
  [ErrorCode.LICENSE_ALREADY_USED]: "This license key has already been used.",
  [ErrorCode.VAULT_CHANGED]:
    "Your passwords changed on another device. Please try again.",
  [ErrorCode.TOO_MANY_REQUESTS]:
    "Too many attempts. Please wait a moment and try again.",
  [ErrorCode.DATABASE_UNAVAILABLE]:
    "The server has a problem with its database. Please try again later.",
  [ErrorCode.UNSUPPORTED_SERVER]:
    "This server needs an update before it supports this.",
};

export type MessageKey = keyof typeof en;

export function t(
  key: MessageKey,
  values: Record<string, string | number> = {},
): string {
  return en[key].replace(/\{(\w+)\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  );
}

export function passwordCount(count: number): string {
  return count === 1 ? t("entry") : t("entries", { count });
}

const apiErrors: Record<string, string> = {
  UNVERIFIED_CONTACT: "Verify this person with their contact code first.",
  KEY_CHANGED: "This person's key changed. Verify them again before sharing.",
  INVALID_IDENTITY: "The server sent sharing keys that do not verify.",
  INVALID_MANIFEST: "The member list of this folder could not be verified.",
  ROLLBACK: "The server sent older data than this device already saw.",
  NOT_A_MEMBER: "You are no longer a member of this folder.",
  NOT_ALLOWED: "You are not allowed to do that in this folder.",
  INVALID_GRANT: "The folder key could not be verified.",
  INVALID_ITEM: "This item could not be verified.",
  LEGACY_KEY: "Upgrade your account security first.",
  IDENTITY_EXISTS: "Sharing is already set up.",
  SHARING_NOT_SET_UP: "Set up sharing first.",
  FOLDER_CHANGED: "The folder changed on another device. Try again.",
  ITEM_CHANGED: "The item changed on another device. Try again.",
  OWNER_CANNOT_LEAVE: "The owner can not leave. Delete the folder instead.",
  FOLDER_LIMIT_REACHED: "You own the maximum number of shared folders.",
  UPGRADE_REQUIRED: "Upgrade your account security first.",
  STATE_CHANGED: "Sharing changed on another device. Try again.",
  INVALID_CREDENTIALS: "Username or master password is incorrect.",
  INVALID_PASSWORD: "Master password is incorrect.",
  INVALID_SECOND_FACTOR: "That code or security key was not accepted.",
  USERNAME_TAKEN: "This username is already taken.",
  SERVER_FULL: "This server is not accepting new accounts.",
  PASSWORD_LIMIT_REACHED:
    "You have reached the maximum number of passwords for your plan.",
  UNAUTHORIZED: "Your session expired. Please sign in again.",
  LOCKED: "Unlock your vault to continue.",
  VAULT_CHANGED: "Your passwords changed on another device. Please try again.",
  RATE_LIMITED: "Too many attempts. Please wait a moment and try again.",
  MAIL_DISABLED: "This server can not send emails.",
  WEBAUTHN_DISABLED: "This server does not support security keys.",
  SECURITY_KEY_UNAVAILABLE:
    "Security keys are not available here. Use another sign in method.",
  SECURITY_KEY_ALREADY_REGISTERED: "This security key is already added.",
  SECURITY_KEY_WRONG_SERVER:
    "The server asked for a security key that belongs to another website, so Passky stopped.",
  SECURITY_KEY_PIN_BLOCKED:
    "The security key PIN is blocked. Reset the key to use it again.",
  SECURITY_KEY_PIN_AUTH_BLOCKED:
    "Too many wrong PINs. Unplug the security key, plug it in again and retry.",
  SECURITY_KEY_PIN_REQUIRED: "This security key needs a PIN.",
  SECURITY_KEY_BUSY: "Another security key request is still open.",
  SECURITY_KEY_DEVICE:
    "The security key did not answer correctly. Try again or use another key.",
  SECURITY_KEY_INVALID_OPTIONS:
    "The server sent an invalid security key request.",
  SECURITY_KEY_LIMIT_REACHED: "You can add up to 10 security keys.",
  SECURITY_KEY_EXISTS: "This security key is already added.",
  WEBAUTHN_CHALLENGE_EXPIRED: "That took too long. Please try again.",
  TOTP_SETUP_EXPIRED: "The setup took too long. Please start again.",
  TWO_FACTOR_ALREADY_ENABLED: "Two factor authentication is already on.",
  TWO_FACTOR_DISABLED: "Turn on two factor authentication first.",
  YUBIKEY_EXISTS: "This YubiKey is already linked.",
  YUBIKEY_LIMIT_REACHED: "You can link up to 5 YubiKeys.",
  LICENSE_INVALID: "License key is not valid.",
  LICENSE_USED: "This license key has already been used.",
  SERVER_UNREACHABLE: "The server can not be reached. Check your connection.",
  INVALID_SERVER_URL: "Server address is not valid.",
  INVALID_RESPONSE: "The server sent an answer Passky could not trust.",
  DECRYPTION_FAILED:
    "Some data could not be decrypted. It may have been changed.",
  KEY_DERIVATION_FAILED:
    "Keys could not be derived. The device may not have enough memory.",
  UNSAFE_KDF: "The server asked for unsafe security settings.",
  INTERNAL_ERROR: "The server had a problem. Please try again later.",
};

function isAbort(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === "NotAllowedError" || error.name === "AbortError")
  );
}

export function describeError(error: unknown): string {
  if (isAbort(error)) return t("securityKeyCancelled");

  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    if (error.code === "KDF_DOWNGRADE") return t("errorKdfDowngrade");
    if (error.code === "VALIDATION_FAILED")
      return "status" in error && error.status === 0 && "message" in error
        ? String(error.message)
        : t("errorInvalidField");

    return apiErrors[error.code] ?? t("errorGeneric");
  }

  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "number"
  ) {
    if (error.code === ErrorCode.KDF_DOWNGRADE) return t("errorKdfDowngrade");

    return errors[error.code as ErrorCode] ?? errorMessage(error.code);
  }

  return t("errorGeneric");
}
