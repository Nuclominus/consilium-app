// electron-builder config for the dev build: the release config (electron-builder.cjs) with its
// own name, bundle id, icon and output folder, so "Consilium Dev" installs next to "Consilium".
// Used by `npm run desktop:dist:dev`.
/* global require, module */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- electron-builder loads this CommonJS file
const build = require("./electron-builder.cjs");

module.exports = {
  ...build,
  appId: `${build.appId}.dev`,
  productName: "Consilium Dev",
  // Read by desktop/main.mjs at start to pick the app name and leave consilium:// alone.
  extraMetadata: { consiliumChannel: "dev" },
  directories: { ...build.directories, output: "release-dev" },
  mac: { ...build.mac, icon: "desktop/build/icon-dev.png" },
  dmg: { ...build.dmg, title: "Consilium Dev" },
  // The release build owns consilium:// links.
  protocols: [],
  // The dev build never updates itself: no latest-mac.yml, no app-update.yml.
  publish: null,
};
