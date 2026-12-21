// Vitest configuration for the real-browser pass (test-browser/). Separate from vitest.config.mjs and
// vite.config.js on purpose: those run component tests in jsdom, this drives Chrome against the built
// app over HTTP. Node environment (the page provides its own DOM), one file at a time (each spawns a
// server process and a browser), and generous timeouts because a first Chrome launch is slow.
// Run it with `npm run test:browser` after `npm run build`; see README "Browser pass".

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test-browser/**/*.test.js"],
    fileParallelism: false,
    // The contrast report drives probe states through the app's own loop, which needs a pass to land.
    testTimeout: 150_000,
    hookTimeout: 60_000,
  },
});
