// 개발·시험용 정적 서버. 실제 사용은 GitHub Pages 같은 HTTPS 정적 호스팅에 public/ 을 올려서 한다.
// /dev-roms/ 경로는 이 PC(localhost)에서 접속할 때만 roms/ 폴더의 ROM 을 내준다(시험 자동화용).
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pub = path.join(root, "public");
const roms = path.join(root, "roms");
const port = Number(process.env.PORT || 8080);

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".wasm": "application/wasm",
  ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json",
  ".data": "application/octet-stream", ".zip": "application/zip", ".txt": "text/plain; charset=utf-8",
};

function isLoopback(req) {
  const a = req.socket.remoteAddress || "";
  return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
}

function send(res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); return res.end("404"); }
    res.writeHead(200, {
      "content-type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "content-length": st.size,
      "cache-control": "no-cache",
    });
    fs.createReadStream(file).pipe(res);
  });
}

http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch { res.writeHead(400); return res.end(); }
  if (p.startsWith("/dev-roms/")) {
    if (!isLoopback(req)) { res.writeHead(403); return res.end("forbidden"); }
    // roms/ 아래 하위 폴더(arcade/, snes/, nes/)까지 허용하되 roms/ 밖으로는 못 나가게 한다
    const f = path.normalize(path.join(roms, p.slice("/dev-roms/".length)));
    if (!f.startsWith(roms + path.sep)) { res.writeHead(403); return res.end(); }
    return send(res, f);
  }
  if (p.endsWith("/")) p += "index.html";
  const f = path.normalize(path.join(pub, p));
  if (!f.startsWith(pub)) { res.writeHead(403); return res.end(); }
  send(res, f);
}).listen(port, "0.0.0.0", () => {
  console.log(`[Z-Arcade] 개발 서버: http://localhost:${port}/`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const n of list || []) if (n.family === "IPv4" && !n.internal) console.log(`  같은 Wi-Fi 휴대폰: http://${n.address}:${port}/`);
  }
});
