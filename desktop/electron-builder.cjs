// electron-builder config for the release build: the "build" section of package.json, plus
// Developer ID signing and notarization when the environment asks for them (docs/en/signing.md).
// Without signing variables the app stays ad-hoc signed, as before.
/* global require, module, process */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- electron-builder loads this CommonJS file
const { build } = require("../package.json");

const env = process.env;
const signed = env.CONSILIUM_SIGN === "1" || Boolean(env.CSC_LINK) || Boolean(env.CSC_NAME);
const notarize =
  signed &&
  Boolean(
    (env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID) ||
      env.APPLE_KEYCHAIN_PROFILE ||
      (env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER),
  );

// Without "identity" electron-builder picks the Developer ID certificate from CSC_LINK, CSC_NAME or the keychain.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- drops the ad-hoc identity
const { identity, ...macBase } = build.mac;

const mac = signed
  ? {
      ...macBase,
      hardenedRuntime: true,
      gatekeeperAssess: false,
      entitlements: "desktop/entitlements.mac.plist",
      entitlementsInherit: "desktop/entitlements.mac.plist",
      notarize,
    }
  : { ...build.mac, notarize: false };

module.exports = { ...build, mac };
