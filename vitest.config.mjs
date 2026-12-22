// Vitest configuration for the frontend component tests (test-web/). Deliberately a separate file
// from vite.config.js: that config carries app-build concerns (build.outDir into web/dist, the dev
// proxy to the Node server) which must not leak into or depend on the test run.
//
// The @quasar/vite-plugin is reused here for exactly what Quasar's own runtime error prescribes:
// it aliases "quasar" to the client build (without the alias, Vitest resolves Quasar's SSR build,
// which refuses to install) and auto-imports the q-* components each template resolves, matching
// how src/main.js + vite.config.js give the app its components. It must come after the Vue plugin.
// The app uses plain CSS, so no sass transforms are involved here or in the build.
// The @vue/test-utils alias below is exact-match (^...$) so subpath imports keep resolving through
// the package exports; it exists because the jsdom environment resolves the "browser" condition,
// whose build does not export cleanup() — the esm-bundler build is the one meant for bundler-based
// test runners.

import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import vue from "@vitejs/plugin-vue";
import { quasar } from "@quasar/vite-plugin";

export default defineConfig({
  plugins: [vue(), quasar()],
  resolve: {
    alias: [
      { find: /^@vue\/test-utils$/, replacement: fileURLToPath(new URL("node_modules/@vue/test-utils/dist/vue-test-utils.esm-bundler.mjs", import.meta.url)) },
    ],
  },
  test: {
    environment: "jsdom",
    include: ["test-web/**/*.test.js"],
    setupFiles: ["./test-web/setup.js"],
  },
});