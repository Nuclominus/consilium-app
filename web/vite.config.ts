import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));

/** The .woff copies of the fonts are for browsers without woff2, which cannot run this app anyway. */
const woff2Only = {
  postcssPlugin: "woff2-only",
  Declaration: {
    src(decl: { value: string }) {
      const value = decl.value.replace(/,\s*url\([^)]*\.woff\)\s*format\(["']woff["']\)/g, "");
      if (value !== decl.value) decl.value = value;
    },
  },
};

export default defineConfig({
  root,
  css: { postcss: { plugins: [woff2Only] } },
  build: { outDir: fileURLToPath(new URL("../dist/web", import.meta.url)), emptyOutDir: true, sourcemap: true },
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
  resolve: { alias: { react: "preact/compat", "react-dom": "preact/compat" } },
  server: {
    port: 5173,
    proxy: { "/api": "http://127.0.0.1:4317" },
  },
});
