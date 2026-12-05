// 내장 치트(public/cheats/) 만들기. ROM 은 저장소에 넣지 않으며, 치트 파일과 목록만 만든다.
//
//   node tools/build-cheats.mjs [--roms <ROM 폴더>] [--mame <MAME 치트 폴더>] [--inner <이름표.json>] [--rebuild]
//
// - ROM 폴더(기본 roms/)에서 기종 폴더(arcade, nes, snes, md) 안의 파일을 찾는다.
// - 오락실: MAME 치트 모음(cheat.7z 를 푼 폴더, <롬>.xml)에서 같은 이름의 파일을 복사한다. 변환은 게임을 열 때 한다.
// - 콘솔: libretro-database(GitHub)의 .cht 목록에서 제목·지역이 맞는 파일을 받는다.
//   제목·지역은 압축 안 실제 ROM 이름 → ROM 헤더(슈퍼패미컴·메가 드라이브) → 바깥 파일 이름 순으로 정한다.
//   지역이 다른 판의 치트는 주소가 달라 넣지 않는다. 개정판(Rev) 표시도 맞춘다.
// - .7z 는 Node 로 열 수 없으므로 바깥 파일 이름을 쓴다. 정확히 하려면 --inner 로 { "상대경로": "안쪽 ROM 이름" } 표를 준다.
// - 이미 index.json 에 있는 ROM 은 그대로 둔다(--rebuild 를 주면 처음부터 다시 만든다).
// - index.json: { arcade: ["ffight", ...], nes|snes|md: { "<파일 이름(확장자 뺌, 소문자)>": ["<cht 파일>", ...] } }
//   키는 public/js/common.js 의 fileBase() 와 같다.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "public", "cheats");
const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const romsDir = path.resolve(opt("--roms") || path.join(root, "roms"));
const mameDir = opt("--mame");
const innerMap = opt("--inner") ? JSON.parse(fs.readFileSync(opt("--inner"), "utf8")) : {};
const rebuild = args.includes("--rebuild");

const LR_DIRS = { nes: "Nintendo - Nintendo Entertainment System", snes: "Nintendo - Super Nintendo Entertainment System", md: "Sega - Mega Drive - Genesis" };
const LR_API = "https://api.github.com/repos/libretro/libretro-database";
const LR_RAW = "https://raw.githubusercontent.com/libretro/libretro-database/master/cht/";

const fileBase = name => String(name).split(/[\\/]/).pop().replace(/\.[^.]+$/, "").toLowerCase();

function walk(d, acc = []) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, acc); else acc.push(p);
  }
  return acc;
}

// ── zip: 가장 큰 파일의 이름과 내용 ──
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return null;
  let p = buf.readUInt32LE(eocd + 16);
  const n = buf.readUInt16LE(eocd + 10);
  let best = null;
  for (let k = 0; k < n && buf.readUInt32LE(p) === 0x02014b50; k++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nl);
    if (!name.endsWith("/") && (!best || usize > best.usize)) best = { name, method, csize, usize, off };
    p += 46 + nl + el + cl;
  }
  if (!best) return null;
  const lh = best.off, start = lh + 30 + buf.readUInt16LE(lh + 26) + buf.readUInt16LE(lh + 28);
  const raw = buf.subarray(start, start + best.csize);
  let data = null;
  try { data = best.method === 0 ? raw : best.method === 8 ? zlib.inflateRawSync(raw) : null; } catch { data = null; }
  return { name: best.name, data };
}

// ── ROM 헤더의 지역 ──
function headerRegion(sys, b) {
  if (!b) return "";
  if (sys === "snes") {
    const off = b.length % 1024 === 512 ? 512 : 0;
    let best = null;
    for (const base of [0x7fc0, 0xffc0]) {
      const h = b.subarray(off + base, off + base + 32);
      if (h.length < 32) continue;
      if (((h[0x1c] | (h[0x1d] << 8)) ^ (h[0x1e] | (h[0x1f] << 8))) === 0xffff) best = h;
    }
    return best ? ({ 0: "J", 1: "U" }[best[0x19]] || "E") : "";
  }
  if (sys === "md") {
    if (b.toString("latin1", 0x100, 0x104) !== "SEGA" && b.toString("latin1", 0x101, 0x105) !== "SEGA") return "";
    return [...b.toString("latin1", 0x1f0, 0x1f3)].filter(c => "JUE".includes(c)).join("");
  }
  return "";
}

// ── 이름 비교 ──
function titleKey(name) {
  let t = name.replace(/\.(nes|fds|unf|unif|smc|sfc|fig|swc|bs|md|bin|gen|smd|zip|7z|cht)$/i, "").replace(/\s*[([].*$/, "");
  t = t.replace(/^(.*), (The|A|An)$/i, "$2 $1");
  return t.toLowerCase().replace(/[^a-z0-9]/g, "");
}
const TAGS = { U: /^(USA|U)$/i, J: /^(Japan|J)$/i, E: /^(Europe|E)$/i, K: /^(Korea|K)$/i, A: /^Asia$/i, S: /^Sweden$/i, G: /^(Germany|G)$/i };
function regions(name) {
  const set = new Set();
  for (const m of name.matchAll(/\(([^)]*)\)/g)) {
    for (const p0 of m[1].split(/,\s*/)) {
      const p = p0.trim();
      for (const [k, re] of Object.entries(TAGS)) if (re.test(p)) set.add(k);
      if (/^(World|W)$/i.test(p)) ["U", "J", "E"].forEach(x => set.add(x));
      if (/^[JUE]{2,3}$/.test(p)) [...p].forEach(x => set.add(x));
    }
  }
  return set;
}
const variant = n => [...n.matchAll(/\((Rev ?[^)]*|PRG\d|V\d+\.\d+|Sega Smash Pack|[^)]*Collection[^)]*)\)/gi)]
  .map(m => m[1].toLowerCase().replace(/^prg0$|^v1\.0$/, "").replace(/^prg1$|^v1\.1$/, "rev 1").replace(/^rev ?a$/, "rev 1").replace(/^rev ?b$/, "rev 2"))
  .filter(Boolean).sort().join("|");
const unwanted = n => /\(Rumbles?\)|\[T[+-]|\(Beta\)|\(Proto|\(Hack\)|\(Unl\)|\(Pirate\)/i.test(n);

function pickCht(list, inner, outer, region) {
  const byTitle = new Map();
  for (const c of list) { const k = titleKey(c); if (!byTitle.has(k)) byTitle.set(k, []); byTitle.get(k).push(c); }
  const keys = [...byTitle.keys()];
  const find = k => {
    if (byTitle.has(k)) return byTitle.get(k);
    // 부제를 빼거나 더한 이름(한쪽이 다른 쪽의 앞부분): 가장 긴 것
    const pre = keys.filter(x => x.length >= 8 && k.length >= 8 && (k.startsWith(x) || x.startsWith(k))).sort((a, b) => b.length - a.length);
    return pre.length ? byTitle.get(pre[0]) : [];
  };
  let cands = find(titleKey(inner));
  if (!cands.length) cands = find(titleKey(outer));
  if (!cands.length) return { files: [], why: "목록에 없음" };
  let pick = cands.filter(c => [...regions(c)].some(x => region.has(x)));
  if (!pick.length) {
    if (region.size) return { files: [], why: "지역이 다른 판만 있음: " + cands.join(" / ") };
    for (const r of ["U", "J", "E"]) { pick = cands.filter(c => regions(c).has(r)); if (pick.length) break; }
    if (!pick.length) pick = cands;
  }
  if (pick.length > 1) {
    const want = variant(inner);
    const same = pick.filter(c => variant(c) === want);
    const plain = pick.filter(c => !variant(c)); // 판 표시 없는 파일(대개 첫 판·공통)
    if (same.length) pick = same;
    else if (plain.length) pick = plain;
  }
  return { files: pick, why: region.size ? "" : "지역 모름(추정)" };
}

async function getJson(url) {
  const r = await fetch(url, { headers: { "user-agent": "z-arcade-build" } });
  if (!r.ok) throw new Error(url + " " + r.status);
  return r.json();
}

// ── 실행 ──
const idxPath = path.join(out, "index.json");
const index = !rebuild && fs.existsSync(idxPath) ? JSON.parse(fs.readFileSync(idxPath, "utf8")) : {};
index.arcade = index.arcade || [];
for (const s of Object.keys(LR_DIRS)) index[s] = index[s] || {};

const roms = fs.existsSync(romsDir) ? walk(romsDir) : [];
if (!roms.length) { console.error("ROM 폴더가 비었거나 없습니다:", romsDir); process.exit(1); }
const bySys = { arcade: [], nes: [], snes: [], md: [] };
for (const p of roms) {
  const sys = path.basename(path.dirname(p));
  if (bySys[sys]) bySys[sys].push(p);
}

// 오락실
let arcAdded = 0;
const arcMissing = [];
for (const p of bySys.arcade) {
  const set = fileBase(p);
  if (index.arcade.includes(set)) continue;
  const src = mameDir && path.join(mameDir, set + ".xml");
  if (!src || !fs.existsSync(src)) { arcMissing.push(set); continue; }
  fs.mkdirSync(path.join(out, "arcade"), { recursive: true });
  fs.copyFileSync(src, path.join(out, "arcade", set + ".xml"));
  index.arcade.push(set);
  arcAdded++;
}
index.arcade.sort();
console.log(`오락실: 새로 ${arcAdded}개, 모두 ${index.arcade.length}개` + (arcMissing.length ? ` / 치트 없음 ${arcMissing.length}개: ${arcMissing.join(" ")}` : ""));
if (!mameDir && arcMissing.length) console.log("  (--mame 으로 MAME 치트 폴더를 주면 오락실 치트를 넣습니다)");

// 콘솔
const root0 = await getJson(LR_API + "/contents/cht");
for (const sys of Object.keys(LR_DIRS)) {
  const todo = bySys[sys].filter(p => !(fileBase(p) in index[sys]));
  if (!todo.length) { console.log(`${sys}: 새 ROM 없음, 모두 ${Object.keys(index[sys]).length}개`); continue; }
  const dir = root0.find(d => d.name === LR_DIRS[sys]);
  const tree = await getJson(`${LR_API}/git/trees/${dir.sha}`);
  const list = tree.tree.map(t => t.path).filter(n => n.endsWith(".cht") && !unwanted(n));
  let added = 0;
  const skipped = [];
  for (const p of todo) {
    const rel = path.relative(romsDir, p).replace(/\\/g, "/");
    const outer = path.basename(p);
    let inner = innerMap[rel] || outer, data = null;
    if (/\.zip$/i.test(p)) { const z = readZip(fs.readFileSync(p)); if (z) { inner = innerMap[rel] || z.name; data = z.data; } }
    else if (!/\.7z$/i.test(p)) data = fs.readFileSync(p);
    else if (!innerMap[rel]) console.log(`  (7z 안을 볼 수 없어 바깥 이름을 씀: ${rel})`);
    let region = regions(inner);
    if (!region.size) region = new Set([...headerRegion(sys, data)]);
    if (!region.size) region = regions(outer);
    const r = pickCht(list, inner, outer, region);
    if (!r.files.length) { skipped.push(`${outer} — ${r.why}`); continue; }
    fs.mkdirSync(path.join(out, sys), { recursive: true });
    for (const f of r.files) {
      const dst = path.join(out, sys, f);
      if (fs.existsSync(dst)) continue;
      const res = await fetch(LR_RAW + encodeURIComponent(LR_DIRS[sys]) + "/" + encodeURIComponent(f));
      if (!res.ok) throw new Error(f + " " + res.status);
      fs.writeFileSync(dst, Buffer.from(await res.arrayBuffer()));
    }
    index[sys][fileBase(p)] = r.files;
    added++;
    if (r.why) console.log(`  ${outer}: ${r.why} → ${r.files.join(" / ")}`);
  }
  console.log(`${sys}: 새로 ${added}개, 모두 ${Object.keys(index[sys]).length}개` + (skipped.length ? ` / 못 찾음 ${skipped.length}개` : ""));
  for (const s of skipped) console.log("   -", s);
}

// 목록에서 빠진 파일 정리(--rebuild 때 남은 옛 파일)
const used = new Set([...index.arcade.map(s => "arcade/" + s + ".xml")]);
for (const s of Object.keys(LR_DIRS)) for (const files of Object.values(index[s])) for (const f of files) used.add(s + "/" + f);
let removed = 0;
for (const d of ["arcade", ...Object.keys(LR_DIRS)]) {
  const dd = path.join(out, d);
  if (!fs.existsSync(dd)) continue;
  for (const f of fs.readdirSync(dd)) if (!used.has(d + "/" + f)) { fs.unlinkSync(path.join(dd, f)); removed++; }
}
const sorted = { arcade: index.arcade };
for (const s of Object.keys(LR_DIRS)) sorted[s] = Object.fromEntries(Object.entries(index[s]).sort((a, b) => a[0].localeCompare(b[0])));
fs.writeFileSync(idxPath, JSON.stringify(sorted, null, 1) + "\n");
console.log("완료:", path.relative(root, idxPath) + (removed ? `, 쓰지 않는 파일 ${removed}개 지움` : ""));
