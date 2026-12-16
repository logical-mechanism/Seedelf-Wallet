// The pay page's e2e: the built page (dist/, `npm run build:page`), served
// as GitHub Pages serves it, with a fake browser wallet and the data layer's
// server answered from e2e/fixtures (e2e/support.ts). Nothing reaches a real network.

import { defineConfig } from "@playwright/test";

const PORT = 4174;

export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  retries: 0,
  workers: 2,
  use: { baseURL: `http://localhost:${PORT}/`, viewport: { width: 420, height: 900 }, colorScheme: "dark" },
  webServer: { command: `npx vite preview --port ${PORT} --strictPort`, url: `http://localhost:${PORT}/`, reuseExistingServer: false },
});
