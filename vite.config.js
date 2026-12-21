// Vite config: Vue SFCs plus Quasar, with a dev proxy so /api and /icons reach the Node server.

import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { quasar, transformAssetUrls } from "@quasar/vite-plugin";

const API = process.env.DASHDELUXE_API ?? "http://127.0.0.1:4173";

export default defineConfig({
  plugins: [vue({ template: { transformAssetUrls } }), quasar()],
  server: {
    port: 5173,
    proxy: { "/api": API, "/icons": API },
  },
  // The Node server serves web/dist, so the build writes there and not to dist/.
  build: { outDir: "web/dist", emptyOutDir: true },
});
