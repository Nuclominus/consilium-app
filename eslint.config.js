import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/", "node_modules/", "sessions/", "release/", "release-dev/", "native/", "site/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
);
