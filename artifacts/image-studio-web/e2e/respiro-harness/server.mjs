// Server statico per il test di Respiro: serve `public/` (il visualizzatore e i tessuti) e la pagina
// che fa la parte della piattaforma. Nessuna dipendenza, solo 127.0.0.1.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const port = Number(process.env.PORT ?? "4197");
const here = fileURLToPath(new URL(".", import.meta.url));
const roots = { "/": join(here, "..", "..", "public"), "/harness/": here };
const types = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json",
  ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".css": "text/css; charset=utf-8",
};

createServer(async (request, response) => {
  const path = decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname);
  const prefix = path.startsWith("/harness/") ? "/harness/" : "/";
  const root = roots[prefix];
  const file = normalize(join(root, path.slice(prefix.length) || "index.html"));
  if (!file.startsWith(normalize(root + sep))) { response.writeHead(403).end(); return; }
  try {
    const body = await readFile(file);
    response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" }).end(body);
  } catch {
    response.writeHead(path === "/" ? 200 : 404, { "content-type": "text/plain" }).end(path === "/" ? "ok" : "not found");
  }
}).listen(port, "127.0.0.1");
