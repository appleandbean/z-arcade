// 치트: 방장 휴대폰 안에만 저장하는 치트 관리 → 게임에 넣기 → 게임 중 켜기/끄기
//
// [오락실 · FBNeo]
// - FBNeo 코어는 게임을 불러올 때 /fbneo/cheats/<게임이름>.ini 를 읽어, 치트마다 코어 옵션(fbneo-cheat-<번호>-<게임>-<이름>)을 만든다.
//   (2026-12-05 시험: /home/web_user/retroarch/system/... 쪽은 읽지 않음. EmulatorJS 의 치트 코드 입력(set_cheat)은 FBNeo 에서 효과 없음)
// - 그래서 게임 시작 전에 EJS_externalFiles 로 치트 파일을 넣고, 게임 중에는 그 코어 옵션을 바꿔 켜고 끈다.
// - 목록 화면에서 넣는 파일은 ROM 이름과 같아야 한다(ffight.zip → ffight.ini). MAME 치트(ffight.xml)는 단순한 것만 FBNeo 형식으로 바꾼다.
// [슈퍼패미컴 · snes9x / 패미컴 · fceumm]
// - 치트 코드를 EmulatorJS set_cheat(코어의 retro_cheat_set)로 바로 넣는다. 게임 중에 추가해도 다시 열 필요가 없다.
// - 2026-12-05 시험으로 동작을 확인한 형식:
//   패미컴: 게임지니 6·8글자(PATGZK, PAVGZGZE), 메모리 주소 코드(0032:09)
//   슈퍼패미컴: 게임지니(C9EE-2A7E, 가운데 - 필수), 메모리 주소 코드(7E1234:05, 7E123405, 7E1234=05)
// - 받는 것: RetroArch 치트 파일(.cht), 직접 입력한 코드, MAME 치트(.xml, 패미컴은 ROM 고치기를 게임지니로 바꿈)
// [메가 드라이브 · genesis_plus_gx] 슈퍼패미컴과 같은 방식. MAME 치트는 받지 않는다.
//   2026-12-05 시험(소닉 2): 게임지니(AY8A-AAD2 → 목숨 5), 액션 리플레이(FFFE20:00C8 → 링 200) 동작.
//
// [내장 치트(public/cheats/, tools/build-cheats.mjs 로 만듦)]
// - 저장해 둔 치트가 없어도 게임을 열면 자동으로 나타난다. index.json 이 ROM 파일 이름 ↔ 치트 파일을 잇는다.
//   오락실: MAME 치트(arcade/<롬>.xml)를 열 때 FBNeo 형식으로 바꾼다. 직접 넣은 .ini/.xml 이 있으면 그것을 쓴다.
//   콘솔: libretro-database 의 .cht. 직접 넣은 코드와 합쳐 보여 주고, 저장소에는 직접 넣은 것만 저장한다.
//
// 지금은 방장 휴대폰에서만 게임이 돌고 친구는 영상을 받으므로 방장이 켠 치트가 모두에게 적용된다.
// 나중에 기기마다 따로 실행하는 방식(넷플레이)을 쓰면 치트 켜기/끄기도 모든 기기에 같은 프레임에 맞춰 넣어야 한다.
"use strict";

const Cheats = (() => {
  const DB = "zarcade-cheats", STORE = "cheats";
  const CHEAT_DIR = "/fbneo/cheats/";
  const CODE_CORES = { snes9x: "snes", fceumm: "nes", genesis_plus_gx: "md" }; // 코드 방식으로 넣는 코어 → 기종(MAME 변환 규칙·내장 치트 폴더)
  const BUNDLE = "cheats/"; // 내장 치트(public/cheats/)
  // 저장 항목(키 = game)
  //  FBNeo: { game: "ffight", fileName, text(ini), count, addedAt }
  //  코드:  { game: "codes:contra (u) [!]", kind: "codes", name: "contra (u) [!]", cheats: [{ name, code }], count, addedAt }
  const cache = new Map();
  let dbp = null;
  let gm = null, core = null, game = null;
  let items = [];     // FBNeo: { key, name, values: [], value }
  let codeItems = []; // 콘솔: { name, code, on, builtin }(builtin = 내장 치트. 지우기 없음, 저장하지 않음)
  let bundledIni = null; // 오락실: 이번 게임에 넣은 내장 치트(.ini 글)
  // 게임 시작 처리(저장소 읽기 포함)가 끝났을 때 풀리는 약속. 그 전에 추가·삭제하면
  // 늦게 끝난 시작 처리가 목록을 덮어쓰거나, 덜 읽힌 목록으로 저장해 예전 치트를 지울 수 있으므로 기다린다.
  let startedP = Promise.resolve();

  // ── 저장(IndexedDB, ROM 목록과 다른 데이터베이스) ──
  function db() {
    if (!dbp) {
      dbp = new Promise((res, rej) => {
        const r = indexedDB.open(DB, 1);
        r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "game" });
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    }
    return dbp;
  }
  async function tx(mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(STORE, mode);
      const r = fn(t.objectStore(STORE));
      t.oncomplete = () => res(r && r.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error("저장 공간이 부족하거나 저장이 거부되었습니다."));
    });
  }
  async function put(entry) { await tx("readwrite", s => s.put(entry)); cache.set(entry.game, entry); }
  const ready = (async () => {
    try { for (const e of (await tx("readonly", s => s.getAll())) || []) cache.set(e.game, e); }
    catch (e) { console.warn("치트 목록을 읽지 못했습니다", e); }
  })();
  const codesKey = name => "codes:" + name;

  // ── FBNeo 치트 파일(.ini) 읽기: cheat "이름" / default n / n "값 이름"[, cpu, 주소, 값 ...] ──
  function parseIni(text) {
    const out = [];
    let cur = null;
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith(";") || line.startsWith("//")) continue;
      let m = line.match(/^cheat\s+"([^"]*)"/i);
      if (m) { cur = { name: m[1].trim(), values: [] }; out.push(cur); continue; }
      m = line.match(/^(\d+)\s+"([^"]*)"/);
      if (m && cur) cur.values.push(m[2].trim());
    }
    return out;
  }

  // ── RetroArch 치트 파일(.cht) 읽기: cheatN_desc = "이름" / cheatN_code = "코드" ──
  function parseCht(text) {
    const map = new Map();
    for (const raw of String(text).split(/\r?\n/)) {
      const m = raw.trim().match(/^cheat(\d+)_(desc|code)\s*=\s*"?(.*?)"?\s*$/i);
      if (!m) continue;
      const o = map.get(m[1]) || {};
      o[m[2].toLowerCase()] = m[3];
      map.set(m[1], o);
    }
    return [...map.entries()].sort((a, b) => a[0] - b[0])
      .map(([n, o]) => ({ name: (o.desc || "").trim() || `치트 ${Number(n) + 1}`, code: normCode(o.code || "") }))
      .filter(c => c.code);
  }

  // 코드 다듬기: 공백·쉼표·줄바꿈으로 여러 개를 적어도 + 로 잇는다(RetroArch 방식). 대문자로 바꾼다.
  function normCode(code) {
    return String(code).toUpperCase().split(/[\s,;+]+/).filter(Boolean).join("+");
  }
  const validCode = code => /^[0-9A-Z:?=\-]+(\+[0-9A-Z:?=\-]+)*$/.test(code);
  // 내장 치트에서 그대로 쓸 수 있는 코드인지(값을 직접 채우라는 ??·XX 자리표시나 깨진 코드는 뺀다)
  const CODE_SHAPES = {
    nes: [/^[0-9A-F]{4}:[0-9A-F]{2}$/, /^[APZLGITYEOXUKSVN]{6}([APZLGITYEOXUKSVN]{2})?$/],
    snes: [/^[0-9A-F]{4}-[0-9A-F]{4}$/, /^[0-9A-F]{6}:?[0-9A-F]{2}$/],
    md: [/^[0-9A-F]{6}:[0-9A-F]{2}([0-9A-F]{2})?$/, /^[A-HJ-NPR-TV-Z0-9]{4}-[A-HJ-NPR-TV-Z0-9]{4}$/],
  };
  const usableCode = (sys, code) => !!CODE_SHAPES[sys] && code.split("+").every(p => CODE_SHAPES[sys].some(re => re.test(p)));

  // ── 내장 치트 읽기 ──
  let indexP = null;
  function bundleIndex() {
    if (!indexP) indexP = fetch(BUNDLE + "index.json").then(r => (r.ok ? r.json() : {})).catch(() => ({}));
    return indexP;
  }
  const bundleUrl = (dir, file) => BUNDLE + dir + "/" + encodeURIComponent(file);
  async function fetchText(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(url + " " + r.status);
    return r.text();
  }
  // 오락실: MAME 치트를 FBNeo 형식으로 바꾼 .ini 글(없으면 "")
  async function bundledArcadeIni(gameName) {
    const idx = await bundleIndex();
    if (!(idx.arcade || []).includes(gameName)) return "";
    const r = convertMameXml(await fetchText(bundleUrl("arcade", gameName + ".xml")));
    return r.converted ? r.ini : "";
  }
  // 콘솔: [{ name, code }](같은 코드는 한 번만)
  async function bundledCodes(sys, gameName) {
    const idx = await bundleIndex();
    const files = (idx[sys] || {})[gameName] || [];
    const out = [], have = new Set();
    for (const f of files) {
      let text = "";
      try { text = await fetchText(bundleUrl(sys, f)); } catch (e) { console.warn("내장 치트를 받지 못했습니다", e); continue; }
      for (const c of parseCht(text)) {
        if (have.has(c.code) || !usableCode(sys, c.code)) continue;
        have.add(c.code);
        out.push(c);
      }
    }
    return out;
  }

  // ── 게임지니 코드 만들기(MAME ROM 고치기 치트 변환용) ──
  // 패미컴: FCEU 의 해독식을 거꾸로 적용. cmp 를 주면 8글자(비교값 포함)
  const NES_GG = "APZLGITYEOXUKSVN";
  function nesGG(addr, val, cmp) {
    const a = addr & 0x7fff, v = val & 0xff, eight = cmp !== undefined;
    const n = [((v >> 4) & 8) | (v & 7), ((v >> 4) & 7) | ((a >> 4) & 8), ((a >> 4) & 7) | (eight ? 8 : 0),
      ((a >> 12) & 7) | (a & 8), (a & 7) | ((a >> 8) & 8), ((a >> 8) & 7) | ((eight ? cmp : v) & 8)];
    if (eight) n.push(((cmp >> 4) & 8) | (cmp & 7), ((cmp >> 4) & 7) | (v & 8));
    return n.map(x => NES_GG[x]).join("");
  }
  // 슈퍼패미컴: snes9x 의 해독식(S9xGameGenieToRaw)을 거꾸로 적용. 형식 XXXX-XXXX
  const SNES_REAL = "0123456789ABCDEF", SNES_GENIE = "DF4709156BC8A23E";
  const snesScramble = d => (((d & 0x003C00) << 10) | ((d & 0x00003C) << 14) | ((d & 0xF00000) >> 8) | ((d & 0x000003) << 10)
    | ((d & 0x00C000) >> 6) | ((d & 0x0F0000) >> 12) | ((d & 0x0003C0) >> 6)) >>> 0;
  const SNES_BITS = Array.from({ length: 24 }, (_, b) => Math.log2(snesScramble(1 << b)));
  function snesGG(addr, val) {
    let d = 0;
    for (let b = 0; b < 24; b++) if (addr & (1 << SNES_BITS[b])) d |= 1 << b;
    const raw = (val & 0xff).toString(16).toUpperCase().padStart(2, "0") + d.toString(16).toUpperCase().padStart(6, "0");
    const g = [...raw].map(c => SNES_GENIE[SNES_REAL.indexOf(c)]).join("");
    return g.slice(0, 4) + "-" + g.slice(4);
  }
  const hex = (n, w) => n.toString(16).toUpperCase().padStart(w, "0");

  // ── MAME 치트(.xml) 공통 읽기 ──
  // 계속 적용(run)되는 쓰기만 모은다. on 의 "tempN = 원래 값 읽기"와 off 의 "되돌리기"는 무시한다.
  // 결과: [{ desc, writes: [{ space: "p"|"r", size, addr, val, cmp }] }] (바꿀 수 없는 치트는 writes = null)
  function readMameXml(text) {
    const doc = new DOMParser().parseFromString(String(text), "application/xml");
    if (doc.querySelector("parsererror") || !doc.querySelector("mamecheat")) throw new Error("MAME 치트 XML 형식이 아닙니다");
    const out = [];
    for (const c of doc.querySelectorAll("mamecheat > cheat")) {
      const desc = (c.getAttribute("desc") || "").trim();
      const scripts = [...c.querySelectorAll(":scope > script")];
      if (!desc || !scripts.length) continue; // 구분선(desc=" ")
      let writes = [];
      const run = scripts.filter(s => (s.getAttribute("state") || "run") === "run");
      const others = scripts.filter(s => (s.getAttribute("state") || "run") !== "run");
      // on: temp 저장만, off: temp 로 되돌리기만 허용(그 밖의 on 동작은 한 번만 적용하는 치트라 건너뜀)
      const tempOnly = others.every(s => [...s.querySelectorAll("action")].every(a => {
        const t = a.textContent.replace(/\s+/g, "");
        return /^temp\d+=maincpu\.[pr][bwd]@[0-9a-f]+$/i.test(t) || /^maincpu\.[pr][bwd]@[0-9a-f]+=temp\d+$/i.test(t);
      }));
      if (c.querySelector(":scope > parameter") || !run.length || !tempOnly) writes = null;
      for (const a of writes ? run.flatMap(s => [...s.querySelectorAll("action")]) : []) {
        const m = a.textContent.replace(/\s+/g, "").match(/^maincpu\.([pr])([bwd])@([0-9a-f]+)=([0-9a-f]+)$/i);
        if (!m) { writes = null; break; }
        const w = { space: m[1].toLowerCase(), size: { b: 1, w: 2, d: 4 }[m[2].toLowerCase()], addr: parseInt(m[3], 16), val: parseInt(m[4], 16) };
        if (w.val >= 2 ** (w.size * 8)) { writes = null; break; }
        const cond = a.getAttribute("condition");
        if (cond) {
          // 같은 주소의 원래 값 비교만 허용: (maincpu.rb@C475==00)
          const cm = cond.replace(/\s+/g, "").match(/^\(?maincpu\.[pr]([bwd])@([0-9a-f]+)==([0-9a-f]+)\)?$/i);
          if (!cm || parseInt(cm[2], 16) !== w.addr || { b: 1, w: 2, d: 4 }[cm[1].toLowerCase()] !== w.size) { writes = null; break; }
          w.cmp = parseInt(cm[3], 16);
        }
        writes.push(w);
      }
      out.push({ desc, writes: writes && writes.length ? writes : null });
    }
    return out;
  }

  // MAME 치트 → FBNeo ini: 메인 CPU RAM 쓰기(pb, 그리고 24비트 주소의 pw·pd)만. ROM 고치기·조건은 건너뜀.
  // pw·pd 는 16비트를 넘는 주소(68000 계열 기판)만 큰 자리부터(big-endian) 바이트로 나눈다.
  function convertMameXml(text) {
    const lines = [];
    let converted = 0, skipped = 0;
    for (const c of readMameXml(text)) {
      const bytes = [];
      let ok = !!c.writes;
      for (const w of c.writes || []) {
        if (w.space !== "p" || w.cmp !== undefined || (w.size > 1 && w.addr <= 0xffff)) { ok = false; break; }
        for (let i = 0; i < w.size; i++) bytes.push([w.addr + i, (w.val >>> ((w.size - 1 - i) * 8)) & 0xff]);
      }
      if (!ok) { skipped++; continue; }
      lines.push(`cheat "${c.desc.replace(/"/g, "'")}"`, "default 0", `0 "Disabled"`,
        `1 "Enabled"` + bytes.map(([ad, v]) => `, 0, 0x${hex(ad, 6)}, 0x${hex(v, 2)}`).join(""), "");
      converted++;
    }
    return { ini: lines.join("\r\n"), converted, skipped };
  }

  // MAME 치트 → 콘솔 코드 목록
  //  패미컴: RAM(0000~7FFF) 쓰기 → 주소 코드 AAAA:VV, ROM(8000~) 고치기 → 게임지니(비교값이 있으면 8글자). 여러 바이트는 작은 자리부터.
  //  슈퍼패미컴: RAM(7E·7F 뱅크, 00~3F·80~BF 뱅크의 0000~1FFF) 쓰기 → AAAAAA:VV, ROM 고치기(비교값 없음) → 게임지니. 여러 바이트는 작은 자리부터.
  function convertMameXmlCodes(text, sys) {
    const cheats = [];
    let skipped = 0;
    for (const c of readMameXml(text)) {
      const codes = [];
      let ok = !!c.writes;
      for (const w of c.writes || []) {
        for (let i = 0; i < w.size && ok; i++) {
          const addr = w.addr + i, val = (w.val >>> (i * 8)) & 0xff;
          const cmp = w.cmp === undefined ? undefined : (w.cmp >>> (i * 8)) & 0xff;
          if (sys === "nes") {
            if (addr < 0x8000) { if (cmp !== undefined) ok = false; else codes.push(`${hex(addr, 4)}:${hex(val, 2)}`); }
            else if (addr <= 0xffff) codes.push(nesGG(addr, val, cmp));
            else ok = false;
          } else {
            const bank = addr >> 16, low = addr & 0xffff;
            const ram = bank === 0x7e || bank === 0x7f || ((bank <= 0x3f || (bank >= 0x80 && bank <= 0xbf)) && low < 0x2000);
            if (ram && cmp === undefined) codes.push(`${hex(addr, 6)}:${hex(val, 2)}`);
            else if (!ram && cmp === undefined && w.space === "r") codes.push(snesGG(addr, val));
            else ok = false;
          }
        }
        if (!ok) break;
      }
      if (!ok || !codes.length) { skipped++; continue; }
      cheats.push({ name: c.desc, code: codes.join("+") });
    }
    return { cheats, skipped };
  }

  // ── 저장 ──
  // 목록 화면: .ini/.xml → FBNeo(파일 이름 = ROM 이름), .cht → 콘솔 코드(파일 이름 = ROM 이름)
  // 게임 중(forGame): 지금 게임에 붙인다(파일 이름은 상관없음)
  async function addFiles(files, forGame) {
    await ready;
    const results = [];
    for (const f of files) {
      const target = forGame || null;
      const gameName = target ? target.game : fileBase(f.name);
      try {
        const text = await f.text();
        const isXml = /\.xml$/i.test(f.name), isIni = /\.ini$/i.test(f.name), isCht = /\.cht$/i.test(f.name);
        const codeSys = target ? CODE_CORES[target.core] : (isCht ? "any" : null);
        if (codeSys) {
          let list, skipped = 0;
          if (isCht) list = parseCht(text);
          else if (isXml && (codeSys === "nes" || codeSys === "snes")) { const r = convertMameXmlCodes(text, codeSys); list = r.cheats; skipped = r.skipped; }
          else throw new Error(codeSys === "md" ? "메가 드라이브에는 RetroArch 치트(.cht) 파일을 넣을 수 있습니다"
            : "이 게임에는 RetroArch 치트(.cht)나 MAME 치트(.xml) 파일을 넣을 수 있습니다");
          if (!list.length) throw new Error(skipped ? `바꿀 수 있는 치트가 없습니다(건너뜀 ${skipped}개)` : "치트 항목을 찾지 못했습니다");
          const n = await addCodes(gameName, list);
          results.push({ game: gameName, count: n, skipped });
          continue;
        }
        let ini = text, skipped = 0;
        if (isXml) {
          const r = convertMameXml(text);
          ini = r.ini; skipped = r.skipped;
          if (!r.converted) throw new Error(`바꿀 수 있는 치트가 없습니다(건너뜀 ${r.skipped}개)`);
        } else if (!isIni) {
          throw new Error("FBNeo 치트(.ini), MAME 치트(.xml), RetroArch 치트(.cht) 파일만 넣을 수 있습니다");
        }
        const count = parseIni(ini).length;
        if (!count) throw new Error("치트 항목을 찾지 못했습니다");
        await put({ game: gameName, fileName: f.name, text: ini, count, addedAt: Date.now() });
        results.push({ game: gameName, count, skipped });
      } catch (e) {
        results.push({ game: gameName, error: e && e.message ? e.message : String(e) });
      }
    }
    return results;
  }

  // 콘솔 게임에 코드 추가(같은 코드는 한 번만). 새로 들어간 개수를 돌려준다.
  async function addCodes(name, list) {
    const key = codesKey(name);
    const e = cache.get(key) || { game: key, kind: "codes", name, cheats: [], addedAt: Date.now() };
    const have = new Set(e.cheats.map(c => c.code));
    let n = 0;
    for (const c of list) if (c.code && !have.has(c.code)) { e.cheats.push({ name: c.name, code: c.code }); have.add(c.code); n++; }
    e.count = e.cheats.length;
    await put(e);
    return n;
  }

  async function remove(key) {
    await tx("readwrite", s => s.delete(key));
    cache.delete(key);
  }

  function summarize(results) {
    return results.map(r => r.error ? `${r.game}: ${r.error}` : `${r.game}: 치트 ${r.count}개 저장${r.skipped ? `(바꾸지 못한 ${r.skipped}개 제외)` : ""}`).join("\n");
  }

  // ── 게임 시작 전(FBNeo): EmulatorJS 에 넘길 외부 파일 목록 ──
  // EmulatorJS 는 게임 데이터를 내려받은 뒤에야 이 객체를 읽으므로, 저장소를 다 읽기 전이면 나중에 채워 넣는다.
  // Blob 으로 넘겨야 한다(blob: 주소는 ArrayBuffer 로 넘어가 0바이트 파일이 됨).
  // 직접 넣은 치트가 없으면 내장 치트(MAME → FBNeo 변환)를 넣는다. 받아 오는 데 걸리는 시간은 코어 준비보다 훨씬 짧다.
  function filesFor(coreName, gameName) {
    const files = {};
    bundledIni = null;
    if (coreName !== "fbneo") return files;
    const path = CHEAT_DIR + gameName + ".ini";
    const fill = () => {
      const e = cache.get(gameName);
      if (e && e.text) files[path] = new Blob([e.text], { type: "text/plain" });
    };
    fill();
    ready.then(async () => {
      fill();
      if (files[path]) return;
      try {
        const ini = await bundledArcadeIni(gameName);
        if (!ini || cache.has(gameName)) return;
        bundledIni = ini;
        files[path] = new Blob([ini], { type: "text/plain" });
      } catch (e) { console.warn("내장 치트를 준비하지 못했습니다", e); }
    });
    return files;
  }

  // ── 게임 시작 후 ──
  function onStarted(gameManager, coreName, gameName) {
    startedP = start(gameManager, coreName, gameName).catch(e => console.warn("치트 준비 실패", e));
    return startedP;
  }
  async function start(gameManager, coreName, gameName) {
    gm = gameManager; core = coreName; game = gameName; items = []; codeItems = [];
    const supported = coreName === "fbneo" || !!CODE_CORES[coreName];
    const btn = document.getElementById("cheatBtn");
    if (btn) btn.classList.toggle("hidden", !supported || locked); // 각자 실행 중이면 숨긴 채로(아래 lock)
    if (!supported || !gm) return render();
    if (CODE_CORES[coreName]) {
      await ready;
      const e = cache.get(codesKey(gameName));
      // 직접 넣은 치트를 위에, 내장 치트를 아래에(같은 코드는 직접 넣은 쪽만)
      const mine = e ? e.cheats.map(c => ({ name: c.name, code: c.code, on: false })) : [];
      let builtin = [];
      try { builtin = await bundledCodes(CODE_CORES[coreName], gameName); } catch (err) { console.warn("내장 치트를 읽지 못했습니다", err); }
      if (game !== gameName) return; // 그 사이 다른 게임이 시작됨
      const have = new Set(mine.map(c => c.code));
      codeItems = mine.concat(builtin.filter(c => !have.has(c.code)).map(c => ({ name: c.name, code: c.code, on: false, builtin: true })));
      const g = gm;
      atFrame(() => { try { g.resetCheat(); } catch { /* 무시 */ } });
      return render();
    }
    let opts = "";
    try { opts = gm.functions.getCoreOptions() || ""; } catch (e) { console.warn("코어 옵션을 읽지 못했습니다", e); }
    const iniText = cache.has(gameName) ? cache.get(gameName).text : bundledIni;
    const names = iniText ? parseIni(iniText) : [];
    for (const line of opts.split("\n")) {
      if (!line.startsWith("fbneo-cheat-")) continue;
      const bar = line.indexOf("|");
      const key = line.slice(0, bar);
      const rest = line.slice(bar + 1); // "기본값; 값1|값2|..."
      const semi = rest.indexOf(";");
      const def = rest.slice(0, semi).trim();
      const values = rest.slice(semi + 1).split("|").map(v => v.trim()).filter(Boolean);
      const m = key.match(/^fbneo-cheat-(\d+)-/);
      const n = m ? Number(m[1]) : -1;
      const name = (names[n] && names[n].name) || key.replace(/^fbneo-cheat-\d+-[^-]+-/, "").replace(/_/g, " ");
      items.push({ key, name, values, value: def || values[0] });
    }
    // 예전 설정이 남아 있어도 화면과 맞도록 시작할 때 모두 기본값(대개 끔)으로 둔다
    for (const it of items) setValue(it, it.value, true);
    render();
  }

  // 게임에 영향을 주는 조작은 프레임 경계(NetSync.at)에서 한다. 넷플레이에서 모든 기기가 같은 프레임에 바꾸게 하기 위해서다.
  // 화면(목록·배지)은 바로 바꾸고, 에뮬레이터 호출만 다음 프레임 직전으로 미룬다.
  function atFrame(fn) {
    if (typeof NetSync !== "undefined" && typeof NetSync.at === "function") NetSync.at(NetSync.frame(), fn); // NetSync 는 전역 const 라 window 속성이 아니다
    else fn();
  }

  // FBNeo: 코어 옵션 바꾸기
  function setValue(it, value, quiet) {
    it.value = value;
    const g = gm, key = it.key;
    atFrame(() => { try { g.setVariable(key, value); } catch (e) { console.warn("치트 설정 실패", e); } });
    if (!quiet) toast(`${it.name}: ${isOff(it, value) ? "끔" : "켬"}`);
    updateBadge();
  }
  const isOff = (it, v) => v === it.values[0];
  const label = v => v.replace(/^\d+\s*-\s*/, "").replace(/^Disabled$/i, "끔").replace(/^Enabled$/i, "켬");

  // 콘솔: 모두 지우고 켠 것만 차례 번호로 다시 넣는다(코어마다 끄기 처리가 달라 이 방식이 확실함)
  function applyCodes() {
    if (!gm) return;
    // 실행할 때가 아니라 지금 켜져 있는 코드로 정해 둔다(그 사이 목록이 바뀌어도 누른 순서대로 반영되도록)
    const g = gm, codes = codeItems.filter(c => c.on).map(c => c.code);
    atFrame(() => {
      try { g.resetCheat(); } catch (e) { console.warn("치트 초기화 실패", e); }
      codes.forEach((code, i) => {
        try { g.setCheat(i, 1, code); } catch (e) { console.warn("치트 적용 실패", code, e); }
      });
    });
    updateBadge();
  }

  function updateBadge() {
    const btn = document.getElementById("cheatBtn");
    if (!btn) return;
    const on = items.filter(it => !isOff(it, it.value)).length + codeItems.filter(c => c.on).length;
    btn.textContent = on ? `치트 (${on}개 켬)` : "치트";
  }

  // ── 게임 중 치트 창 ──
  function render() {
    const list = document.getElementById("cheatList");
    const hint = document.getElementById("cheatHint");
    const fileHint = document.getElementById("cheatFileHint");
    const codeRow = document.getElementById("cheatCodeRow");
    const input = document.getElementById("cheatInputGame");
    if (!list) return;
    const isCode = !!CODE_CORES[core];
    if (codeRow) codeRow.classList.toggle("hidden", !isCode);
    const sys = CODE_CORES[core];
    const exts = sys === "md" ? ".cht" : isCode ? ".cht,.xml" : ".ini,.xml";
    if (input) input.accept = exts;
    const fileLabel = document.getElementById("cheatFileLabel");
    if (fileLabel) fileLabel.firstChild.textContent = `＋ 치트 파일 추가 (${exts.replace(/,/g, " · ")}) `;
    if (fileHint) {
      const codeHint = {
        snes: "코드: 게임지니는 가운데 -를 넣어 주세요(예: C9EE-2A7E). 주소 코드는 7E1234:05.",
        nes: "코드: 게임지니 6·8글자(예: SXIOPO) 또는 주소 코드(예: 0032:09).",
        md: "코드: 게임지니(예: AY8A-AAD2) 또는 액션 리플레이(예: FFFE20:00C8).",
      }[sys];
      fileHint.textContent = isCode
        ? codeHint + " 여러 개는 + 로 잇습니다. 파일·코드는 지금 게임에 바로 붙습니다."
        : "파일은 지금 게임에 붙습니다. FBNeo는 게임을 불러올 때만 치트를 읽으므로, 새로 넣은 치트는 게임을 다시 열면 나타납니다."
          + (bundledIni ? " 파일을 넣으면 내장 치트 대신 그 파일을 씁니다." : "");
    }
    list.innerHTML = "";
    updateBadge();
    if (isCode) return renderCodes(list, hint);
    if (!items.length) {
      hint.textContent = cache.has(game)
        ? "치트 파일은 있지만 이 게임에서 읽지 못했어요. 게임을 다시 열어 보세요."
        : `이 게임(${game || "?"})의 치트 파일이 없어요. 아래에서 FBNeo 치트(.ini)나 MAME 치트(.xml) 파일을 추가하세요.`;
      return;
    }
    hint.textContent = "켜면 바로 적용돼요. 게임을 바꾸면 모두 꺼집니다." + (bundledIni && !cache.has(game) ? " (내장 치트: MAME 치트 모음에서 변환)" : "");
    for (const it of items) {
      const row = document.createElement("div");
      row.className = "cheat-row";
      if (it.values.length === 2) {
        row.innerHTML = `<label class="toggle"><input type="checkbox"><span></span></label>`;
        row.querySelector("span").textContent = it.name;
        const cb = row.querySelector("input");
        cb.checked = !isOff(it, it.value);
        cb.onchange = () => setValue(it, cb.checked ? it.values[1] : it.values[0]);
      } else {
        row.innerHTML = `<label class="field"><span></span><select></select></label>`;
        row.querySelector("span").textContent = it.name;
        const sel = row.querySelector("select");
        for (const v of it.values) { const o = document.createElement("option"); o.value = v; o.textContent = label(v); sel.appendChild(o); }
        sel.value = it.value;
        sel.onchange = () => setValue(it, sel.value);
      }
      list.appendChild(row);
    }
  }

  function renderCodes(list, hint) {
    const nBuiltin = codeItems.filter(c => c.builtin).length;
    hint.textContent = !codeItems.length
      ? "이 게임의 치트가 아직 없어요. 아래에 코드를 입력하거나 치트 파일을 추가하세요."
      : "켜면 바로 적용돼요. 게임을 바꾸면 모두 꺼집니다." + (nBuiltin
        ? ` 내장 치트 ${nBuiltin}개 포함(ROM 판이 다르면 듣지 않을 수 있어요).` : "");
    codeItems.forEach(c => {
      const row = document.createElement("div");
      row.className = "cheat-row code";
      row.innerHTML = `<label class="toggle"><input type="checkbox"><span><b></b><small></small></span></label>`
        + (c.builtin ? "" : `<button class="cheat-del" aria-label="치트 지우기">✕</button>`);
      row.querySelector("b").textContent = c.name;
      row.querySelector("small").textContent = c.code;
      const cb = row.querySelector("input");
      cb.checked = c.on;
      cb.onchange = () => { c.on = cb.checked; applyCodes(); toast(`${c.name}: ${c.on ? "켬" : "끔"}`); };
      const del = row.querySelector(".cheat-del");
      if (del) del.onclick = async () => {
        if (!confirm(`'${c.name}' 치트를 지울까요?`)) return;
        const i = codeItems.indexOf(c);
        if (i >= 0) codeItems.splice(i, 1);
        await saveCodes();
        applyCodes();
        render();
      };
      list.appendChild(row);
    });
  }

  // 직접 넣은 치트는 내장 치트보다 위(직접 넣은 것들의 맨 뒤)에 넣는다
  function addMine(item) {
    const i = codeItems.findIndex(c => c.builtin);
    if (i < 0) codeItems.push(item); else codeItems.splice(i, 0, item);
  }
  async function saveCodes() {
    const key = codesKey(game);
    const mine = codeItems.filter(c => !c.builtin);
    if (!mine.length) { if (cache.has(key)) await remove(key); return; }
    await put({ game: key, kind: "codes", name: game, cheats: mine.map(c => ({ name: c.name, code: c.code })), count: mine.length, addedAt: Date.now() });
  }

  // 게임 중 코드 직접 입력
  async function addTypedCode() {
    await startedP;
    const nameEl = document.getElementById("cheatName"), codeEl = document.getElementById("cheatCode");
    const code = normCode(codeEl.value);
    if (!code) return toast("코드를 입력하세요");
    if (!validCode(code)) return toast("코드에는 영문·숫자와 : - = ? + 만 쓸 수 있어요");
    if (codeItems.some(c => c.code === code)) return toast("이미 있는 코드예요");
    const name = nameEl.value.trim().slice(0, 40) || code;
    addMine({ name, code, on: true });
    await saveCodes();
    applyCodes();
    nameEl.value = ""; codeEl.value = "";
    toast(`${name}: 추가하고 켰어요`);
    render();
  }

  // ── 게임 목록 화면: 저장한 치트 목록 ──
  async function renderLibrary() {
    const box = document.getElementById("cheatLib");
    if (!box) return;
    await ready;
    const all = [...cache.values()].sort((a, b) => (a.name || a.game).localeCompare(b.name || b.game));
    box.innerHTML = "";
    box.classList.toggle("hidden", !all.length);
    if (!all.length) return;
    const title = document.createElement("span");
    title.className = "cheat-lib-title";
    title.textContent = "치트";
    box.appendChild(title);
    for (const e of all) {
      const chip = document.createElement("span");
      chip.className = "cheat-chip";
      chip.innerHTML = `<span></span><button aria-label="치트 지우기">✕</button>`;
      const shown = e.kind === "codes" ? e.name : e.game;
      chip.querySelector("span").textContent = `${shown} (${e.count})`;
      chip.querySelector("button").onclick = async () => {
        if (!confirm(`'${shown}' 치트를 모두 지울까요?`)) return;
        await remove(e.game);
        renderLibrary();
      };
      box.appendChild(chip);
    }
  }

  // ── 연결 ──
  function bindInput(input, inGame) {
    if (!input) return;
    input.addEventListener("change", async () => {
      const files = Array.from(input.files || []);
      input.value = "";
      if (!files.length) return;
      if (inGame) await startedP;
      const results = await addFiles(files, inGame && game ? { game, core } : null);
      const msg = summarize(results);
      if (results.some(r => r.error)) alert(msg); else toast(msg, 3500);
      renderLibrary();
      if (!inGame || !game) return;
      if (CODE_CORES[core]) {
        // 콘솔: 새로 들어온 코드를 목록에 붙인다(꺼진 상태로)
        const e = cache.get(codesKey(game));
        const have = new Set(codeItems.map(c => c.code));
        for (const c of e ? e.cheats : []) if (!have.has(c.code)) addMine({ name: c.name, code: c.code, on: false });
        render();
      } else if (results.some(r => !r.error)) {
        toast("저장했어요. 게임을 다시 열면 치트 목록에 나타납니다", 4000);
      }
    });
  }
  bindInput(document.getElementById("cheatInput"), false);
  bindInput(document.getElementById("cheatInputGame"), true);
  const addBtn = document.getElementById("cheatCodeAdd");
  if (addBtn) addBtn.addEventListener("click", addTypedCode);
  const codeEl = document.getElementById("cheatCode");
  if (codeEl) codeEl.addEventListener("keydown", e => { if (e.key === "Enter") addTypedCode(); });
  const cheatBtn = document.getElementById("cheatBtn");
  if (cheatBtn) cheatBtn.addEventListener("click", () => {
    document.querySelectorAll(".sheet").forEach(s => s.classList.add("hidden"));
    render();
    document.getElementById("cheatSheet").classList.remove("hidden");
    startedP.then(render); // 저장소를 아직 읽는 중이었다면 다 읽은 뒤 다시 그린다
  });
  renderLibrary();

  // 각자 실행으로 바꿀 때: 켜 둔 치트를 모두 끄고(프레임 경계에서) 치트 메뉴를 숨긴다. 영상으로 돌아오면 다시 보인다.
  // 참가자 휴대폰에는 같은 치트를 맞추지 않으므로, 켠 채로 각자 실행하면 방장과 결과가 갈라진다
  let locked = false;
  function lock(on) {
    locked = !!on;
    if (locked) {
      let n = 0;
      for (const it of items) if (!isOff(it, it.value)) { setValue(it, it.values[0], true); n++; }
      if (codeItems.some(c => c.on)) { for (const c of codeItems) c.on = false; applyCodes(); n++; }
      if (n) toast("각자 실행에서는 치트를 쓸 수 없어 모두 껐어요", 3000);
      const sheet = document.getElementById("cheatSheet");
      if (sheet) sheet.classList.add("hidden");
    }
    const btn = document.getElementById("cheatBtn");
    const supported = !!gm && (core === "fbneo" || !!CODE_CORES[core]);
    if (btn) btn.classList.toggle("hidden", locked || !supported);
  }

  return {
    ready, parseIni, parseCht, convertMameXml, convertMameXmlCodes, nesGG, snesGG, addFiles, addCodes, remove, filesFor, onStarted, lock,
    list: () => [...cache.values()],
  };
})();
