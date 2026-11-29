import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.HOMEPAGE_IMAGES_E2E_PORT || 4186);
const baseURL = `http://127.0.0.1:${port}`;
const systemChromium = "/repl/tools/bin/chromium";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "homepage-images.e2e.spec.ts",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  outputDir: "/tmp/image-studio-homepage-images-playwright",
  use: {
    ...devices["Desktop Chrome"],
    browserName: "chromium",
    launchOptions: existsSync(systemChromium)
      ? { executablePath: systemChromium }
      : undefined,
    baseURL,
    headless: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command:
      `PORT=${port} pnpm exec vite --config e2e/homepage-image-harness/vite.config.ts`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
