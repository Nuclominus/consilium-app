import { listPackage } from "@electron/asar";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

const MAX_MB = 35;

/** Stops the build when files that the app never reads are packed again, or its own code grows unnoticed. */
export function problems(files, bytes) {
  const extra = files.filter((f) => /\.(map|[cm]?ts|tsbuildinfo)$/.test(f));
  const mb = bytes / 1e6;
  return [
    ...(extra.length ? [`${extra.length} source maps or TypeScript files, for example ${extra[0]}`] : []),
    ...(mb > MAX_MB ? [`app.asar is ${mb.toFixed(1)} MB, over the limit of ${MAX_MB} MB in desktop/check-package.mjs`] : []),
  ];
}

export default function checkPackage({ appOutDir, packager }) {
  const resources = path.join(appOutDir, `${packager.appInfo.productFilename}.app`, "Contents", "Resources");
  const asar = path.join(resources, "app.asar");
  const found = problems(listPackage(asar, { isPack: false }), statSync(asar).size);
  const missing = ["consilium-parakeet", "consilium-tinyasr"].filter((f) => !existsSync(path.join(resources, "voice", f)));
  if (missing.length) throw new Error(`The packaged app has no ${missing.join(" and ")}: run npm run build:voice`);
  const licenses = ["LICENSE", "NOTICE.md"].filter((f) => !existsSync(path.join(resources, "licenses", "consilium-tinyasr", f)));
  if (licenses.length) throw new Error(`The packaged app has no ${licenses.join(" and ")} of consilium-tinyasr, and its license requires them`);
  if (found.length) throw new Error(`The packaged app holds too much: ${found.join("; ")}`);
}
