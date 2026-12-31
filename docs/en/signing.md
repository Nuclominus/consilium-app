# Signing and notarizing the macOS app

[Українська](../uk/signing.md) · **English**

Signing is optional. Without the variables below, `npm run desktop:dist` and
`npm run desktop:dist:dev` build an ad-hoc signed app, as before: it runs, but Gatekeeper
asks for right-click → Open on first launch.

The configs live in `desktop/electron-builder.cjs` (release) and
`desktop/electron-builder.dev.cjs` (dev, which extends the release one). Entitlements for the
hardened runtime are in `desktop/entitlements.mac.plist`.

## What turns it on

| Variables | Result |
| --- | --- |
| none | ad-hoc signature, no hardened runtime, no notarization |
| `CONSILIUM_SIGN=1`, or `CSC_LINK`, or `CSC_NAME` | Developer ID signature with hardened runtime |
| the above plus notarization credentials (below) | signed, notarized and stapled |

- `CONSILIUM_SIGN=1` uses the "Developer ID Application" certificate from the login keychain.
- `CSC_NAME` picks a certificate by name, e.g. `Developer ID Application: Jane Doe (TEAMID)`.
- `CSC_LINK` is a path, URL or base64 of an exported `.p12`; `CSC_KEY_PASSWORD` is its password.

## One-time setup

1. **Certificate.** Only the Account Holder of the team can create a Developer ID certificate.
   In Xcode → Settings → Accounts → (team) → Manage Certificates → `+` → Developer ID
   Application. Or on developer.apple.com → Certificates → `+` → Developer ID Application, with
   a CSR from Keychain Access → Certificate Assistant → Request a Certificate From a
   Certificate Authority.
2. **Intermediate certificates.** A certificate only counts as valid when its issuer is in
   the keychain. Install these from https://www.apple.com/certificateauthority/ by
   double-clicking them:
   - Worldwide Developer Relations - G3 (issues "Apple Development" certificates)
   - Developer ID - G2 (issues "Developer ID Application" certificates)
3. **Check.** `security find-identity -v -p codesigning` must list
   `Developer ID Application: … (TEAMID)` among the valid identities.
4. **Notarization credentials.** App-specific password from appleid.apple.com → Sign-In and
   Security → App-Specific Passwords. Team ID from developer.apple.com → Membership details.

Notarization credentials, any one of:

- `APPLE_KEYCHAIN_PROFILE`: a profile saved once with `notarytool` (best for local builds,
  the password stays in the keychain);
- `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` (used in CI);
- `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` (App Store Connect API key).

## Local build

Save the notarization credentials once; `notarytool` asks for the app-specific password:

```bash
xcrun notarytool store-credentials consilium --apple-id you@example.com --team-id TEAMID
```

Then build:

```bash
CONSILIUM_SIGN=1 APPLE_KEYCHAIN_PROFILE=consilium npm run desktop:dist:dev
```

Notarization uploads the app to Apple and usually takes a few minutes.

Verify the result:

```bash
codesign --verify --deep --strict --verbose=2 "release-dev/mac-arm64/Consilium Dev.app"
spctl -a -vv "release-dev/mac-arm64/Consilium Dev.app"
```

`spctl` should print `accepted` and `source=Notarized Developer ID`.

## CI (release.yml)

Export the Developer ID certificate with its private key from Keychain Access as a `.p12`,
then add repository secrets:

- `CSC_LINK`: `base64 -i DeveloperID.p12 | pbcopy`, pasted as the value
- `CSC_KEY_PASSWORD`: the `.p12` password
- `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`: as above

`scripts/set-signing-secrets.sh DeveloperID.p12` sets `CSC_LINK`, `CSC_KEY_PASSWORD` and
`APPLE_APP_SPECIFIC_PASSWORD`, asking for the two passwords in the terminal.

With `CSC_LINK` unset the workflow builds unsigned, exactly as before. With all five set, the
release is signed and notarized, and its notes drop the right-click → Open hint.

## Own runner

By default the workflows run on GitHub's machines, which use up the paid Actions minutes. To run
them on your own Apple silicon Mac:

1. add a runner in Settings → Actions → Runners → New self-hosted runner (macOS, ARM64) and
   install it as a service (`./svc.sh install`, then `./svc.sh start`);
2. set the repository variable `RUNNER` to `self-hosted`. Delete the variable to go back.

The Mac needs Xcode 26 or newer. Jobs wait while it is asleep, off or signed out. The runner executes
the repository's code under your account, so use it only while the repository is private.

## Troubleshooting

- **"This operation can only be performed by the Account Holder."** Xcode is not treating you
  as the team owner. Check developer.apple.com → Account: accept any pending Program License
  Agreement banner, make sure Membership shows Active, and that your role is Account Holder.
  A freshly paid membership can take up to 48 hours to settle. Then remove and re-add the
  Apple ID in Xcode → Settings → Accounts.
- **"0 valid identities found" while a certificate is in the keychain.** The intermediate
  certificate is missing or expired; install the ones from step 2.
- **The app crashes at start after signing.** An entitlement is missing; compare
  `codesign -d --entitlements - <app>` with `desktop/entitlements.mac.plist`.

## Releasing

One command does the whole release:

```bash
npm run release -- minor
```

Instead of `minor` use `patch`, `major` or an exact version such as `0.7.0`. The command:

1. raises the version on a `release/<version>` branch, writes the release notes to
   `changelog/<version>.md` and opens a pull request;
2. shows the notes and waits. `y` merges and publishes, `e` opens the notes in your editor
   (`$VISUAL` or `$EDITOR`, otherwise nano), `r` writes them again, anything else stops. You can also
   edit the file in the pull request on GitHub: the command shows the new text before it merges;
3. after `y`, waits for a green CI check, merges the pull request and pushes the tag
   `v<version>`. release.yml then builds, signs, notarizes and publishes the app.

Nothing is merged or published before `y`. If you stop, run the same command to continue with
the same notes. If the pull request is already merged but there is no tag, `npm run release`
without a version publishes it after one more question. The command works in a temporary
folder, so your current branch and unsaved changes do not matter. It needs the GitHub CLI
(`gh`) and the Claude CLI, both signed in.

The notes become the release page as is, with the install steps below them. They come from the
commits since the previous tag, which the Claude CLI on this computer rewrites for users in
Ukrainian and English. In each language they are split into ✨ New features, 🚀 Improvements and
🐛 Fixes; a section with nothing in it is left out. `npm run changelog` does only this
step. For a version that is already tagged, run `npm run changelog -- 0.6.2`; `--force` replaces an
existing file.

With the repository variable `PUBLISH_SOURCE=true` (Settings → Secrets and variables →
Actions → Variables) the workflow also pushes the source code to `Nuclominus/consilium-app`
as one commit per release, made with `git archive`. Paths marked `export-ignore` in
`.gitattributes` (workflows, git hooks, `CLAUDE.md`) stay out. Signing secrets never leave
this repository. `RELEASES_TOKEN` needs Contents read/write on `consilium-app`.

## App updates

The release build updates itself with electron-updater (`desktop/updater.mjs`). The `publish`
section of the build config points it at the latest release of `Nuclominus/consilium-app`;
`npm run desktop:dist` builds with `--publish never`, so electron-builder only writes
`latest-mac.yml` and the `.zip.blockmap`, and release.yml uploads them next to the `.zip`.
Keep the `.zip` and `latest-mac.yml` names as electron-builder wrote them: the yml names the zip.
macOS installs an update only if it is signed with the same Developer ID as the running app,
so every public release must be signed. The dev build has no `publish` and never checks.
