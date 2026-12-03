import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

const webPort = Number(process.env.QUOTE_SIGNATURE_RECIPIENTS_E2E_PORT ?? 4186);
const apiPort = Number(process.env.QUOTE_SIGNATURE_RECIPIENTS_API_PORT ?? 8186);
const baseURL = `http://127.0.0.1:${webPort}`;
const apiURL = `http://127.0.0.1:${apiPort}`;
const authEmulator = "127.0.0.1:9091";
const firestoreEmulator = "127.0.0.1:8091";

if (![webPort, apiPort].every((port) => Number.isInteger(port) && port >= 1024 && port <= 65535)) {
  throw new Error("Le porte E2E per la correzione dei destinatari non sono valide.");
}

export default defineConfig({
  testDir: "./e2e",
  testMatch: "quote-signature-recipients.spec.ts",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  reporter: "list",
  outputDir: "/tmp/image-studio-quote-signature-recipients-playwright",
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    headless: true,
    launchOptions: existsSync("/repl/tools/bin/chromium")
      ? { executablePath: "/repl/tools/bin/chromium" }
      : undefined,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command:
        `PORT=${apiPort} FIREBASE_AUTH_EMULATOR_HOST=${authEmulator} ` +
        `FIRESTORE_EMULATOR_HOST=${firestoreEmulator} ` +
        "pnpm --filter @workspace/api-server run dev",
      url: `${apiURL}/api/healthz`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command:
        `PORT=${webPort} BASE_PATH=/ ` +
        `VITE_FIREBASE_AUTH_EMULATOR_HOST=${authEmulator} ` +
        `VITE_FIRESTORE_EMULATOR_HOST=${firestoreEmulator} ` +
        `VITE_API_PROXY_TARGET=${apiURL} ` +
        "pnpm --filter @workspace/image-studio-web run dev",
      url: `${baseURL}/`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
