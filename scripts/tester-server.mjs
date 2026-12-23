// Serves a web export of the app and forwards /api to the local API, so one
// public tunnel address is enough for testers. Used by scripts/tester-link.sh.
import { createReadStream, existsSync, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";

const [dir, port = "8090", apiPort = "8082"] = process.argv.slice(2);
// Only the published page knows this, so only it can say whose request it passes on.
const proxyKey = process.env.TESTER_PROXY_KEY || "";
const root = path.resolve(dir);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".ttf": "font/ttf", ".woff2": "font/woff2" };

http
  .createServer((req, res) => {
    if (req.url.startsWith("/api/") || req.url === "/api") {
      // The published page passes each tester's own address along, so the API's
      // per-address limits count testers separately instead of as one visitor.
      const vouched = proxyKey && req.headers["x-tester-key"] === proxyKey;
      const tester = (vouched && req.headers["x-tester-ip"]) || req.headers["cf-connecting-ip"] || "";
      const upstream = http.request({ host: "127.0.0.1", port: apiPort, path: req.url, method: req.method, headers: { ...req.headers, "x-forwarded-for": tester } }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      upstream.on("error", () => res.writeHead(502).end("The API is not running."));
      req.pipe(upstream);
      return;
    }
    let wanted = root;
    try {
      wanted = path.join(root, decodeURIComponent(new URL(req.url, "http://x").pathname));
    } catch {
      // A malformed address is just another unknown page.
    }
    // Anything that is not a file inside the export is an app screen: serve the app.
    const inside = wanted.startsWith(root + path.sep) && existsSync(wanted) && statSync(wanted).isFile();
    const file = inside ? wanted : path.join(root, "index.html");
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(res);
  })
  .listen(Number(port), "127.0.0.1", () => console.log(`Tester build on http://127.0.0.1:${port}`));
