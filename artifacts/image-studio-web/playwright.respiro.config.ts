import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

// Respiro: visualizzatore 3D autonomo, provato da solo e dentro una pagina che fa la parte della piattaforma.
const port = Number(process.env.RESPIRO_E2E_PORT ?? "4197");

if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error("RESPIRO_E2E_PORT deve essere una porta valida tra 1024 e 65535.");
}

const baseURL = `http://127.0.0.1:${port}`;
const systemChromium = "/repl/tools/bin/chromium";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "respiro-viewer.spec.ts",
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  outputDir: join(tmpdir(), "image-studio-respiro-playwright"),
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1280, height: 860 },
    browserName: "chromium",
    // In locale si può usare il Chrome installato: E2E_BROWSER_CHANNEL=chrome.
    ...(process.env.E2E_BROWSER_CHANNEL ? { channel: process.env.E2E_BROWSER_CHANNEL } : {}),
    launchOptions: {
      ...(existsSync(systemChromium) ? { executablePath: systemChromium } : {}),
      // WebGL senza scheda video (macchine di CI e Replit).
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    },
    baseURL,
    headless: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "node e2e/respiro-harness/server.mjs",
    cwd: fileURLToPath(new URL(".", import.meta.url)),
    env: { PORT: String(port) },
    url: `${baseURL}/`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
