import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "../..");
const stubs = path.join(here, "stubs");

export default defineConfig({
  root: here,
  publicDir: path.join(app, "public"),
  base: "/",
  define: {
    __VITE_BASE_PATH__: JSON.stringify("/"),
    __APP_MODE__: JSON.stringify("test"),
  },
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^@\/lib\/firebase$/, replacement: path.join(stubs, "firebase.ts") },
      { find: /^(\.\.\/)+lib\/firebase$/, replacement: path.join(stubs, "firebase.ts") },
      { find: /^firebase\/firestore$/, replacement: path.join(stubs, "firebase.ts") },
      { find: /^@\/context\/StudioContext$/, replacement: path.join(stubs, "studio-context.ts") },
      { find: /^@\/lib\/booking-campaigns$/, replacement: path.join(stubs, "booking-campaigns.ts") },
      { find: /^@\/lib\/wedding-seo$/, replacement: path.join(stubs, "wedding-seo.ts") },
      { find: /^@\/hooks\/useSEO$/, replacement: path.join(stubs, "use-seo.ts") },
      { find: /^@\/components\/Navigation$/, replacement: path.join(stubs, "noop-components.tsx") },
      { find: /^@\/components\/ReviewsWidget$/, replacement: path.join(stubs, "noop-components.tsx") },
      { find: /^@\/components\/StudioLogo$/, replacement: path.join(stubs, "noop-components.tsx") },
      { find: /^@\/components\/PublicContactCard$/, replacement: path.join(stubs, "noop-components.tsx") },
      { find: /^@\/components\/PublicStudioStructuredData$/, replacement: path.join(stubs, "noop-components.tsx") },
      { find: /^@\//, replacement: `${path.join(app, "src")}/` },
      { find: /^@shared\//, replacement: `${path.resolve(app, "../../lib/shared-src")}/` },
    ],
    dedupe: ["react", "react-dom"],
  },
  server: {
    host: "127.0.0.1",
    port: Number(process.env.PORT || 4186),
    strictPort: true,
    fs: { strict: false },
  },
});
