// 각자 실행 모드: 방장 휴대폰의 게임 파일(ROM)을 참가자 휴대폰으로 보내고, 참가자 브라우저에 보관한다.
//
// - 전송은 게임 입력용 연결(순서 보장 없음, JSON)과 따로, 방장에게 "순서·도착 보장" 데이터 연결을 하나 더 열어서 한다.
//   PeerJS 연결 metadata 에 { kind: "rom" } 을 붙여 방장이 구분한다. 직렬화는 raw(문자열·ArrayBuffer 그대로)다.
// - 주고받는 순서: 참가자 {t:"get", hash} → 방장 {t:"meta", hash, size} → 이진 조각들 → {t:"end", hash} (실패하면 {t:"err", reason})
// - 받은 파일은 SHA-256 으로 확인한 뒤 참가자 IndexedDB(zarcade-guest)에 해시를 열쇠로 보관한다.
//   방장의 게임 목록(IndexedDB zarcade)과는 다른 저장소라 서로 영향을 주지 않는다.
"use strict";

const RomShare = (() => {
  const CHUNK = 16 * 1024;          // 조각 크기: 모든 브라우저가 한 번에 받는 크기
  const HIGH = 1024 * 1024;         // 보내는 쪽 대기열이 이보다 크면 줄어들 때까지 기다린다
  const LOW = 256 * 1024;
  const IDLE_MS = 20000;            // 이 시간 동안 아무것도 오가지 않으면 실패로 본다
  const MAX_SIZE = 128 * 1024 * 1024; // 보낼 수 있는 가장 큰 게임 파일
  const CACHE_MAX_BYTES = 256 * 1024 * 1024; // 참가자 보관함 전체 한도
  const CACHE_MAX_ITEMS = 10;

  // ───────── SHA-256 ─────────
  // 보안 연결(https, localhost)에서는 브라우저 기능을 쓰고, 같은 Wi‑Fi 의 http 주소처럼 쓸 수 없을 때는 아래 계산을 쓴다.
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  function sha256Js(bytes) {
    const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const w = new Uint32Array(64);
    const len = bytes.length;
    const total = ((len + 9 + 63) >> 6) << 6;     // 덧붙이기를 포함한 64바이트 단위 길이
    const tail = new Uint8Array(total - (len & ~63));
    tail.set(bytes.subarray(len & ~63));
    tail[len & 63] = 0x80;
    const bits = len * 8;
    const tv = new DataView(tail.buffer);
    tv.setUint32(tail.length - 8, Math.floor(bits / 0x100000000));
    tv.setUint32(tail.length - 4, bits >>> 0);
    const full = len & ~63;
    const bv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const block = (view, off) => {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
      for (let i = 16; i < 64; i++) {
        const a = w[i - 15], b = w[i - 2];
        const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
        const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const t1 = (hh + S1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
    };
    for (let off = 0; off < full; off += 64) block(bv, off);
    for (let off = 0; off < tail.length; off += 64) block(tv, off);
    return Array.from(h, x => x.toString(16).padStart(8, "0")).join("");
  }
  async function sha256(data) {
    const buf = data instanceof Blob ? await data.arrayBuffer() : data;
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (globalThis.isSecureContext && globalThis.crypto && crypto.subtle) {
      try {
        const d = await crypto.subtle.digest("SHA-256", bytes);
        return Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, "0")).join("");
      } catch { /* 아래 계산으로 */ }
    }
    return sha256Js(bytes);
  }
  const isHash = s => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);

  // ───────── 방장: 보내기 ─────────
  // conn: 참가자가 연 전송 연결. 연결 하나로 파일 하나만 보내고, 다 받은 참가자가 닫는다.
  //  getRom(hash): 보내도 되면 { hash, size, file }, 아니면 null(거절). 보내기로 한 순간부터 연결이 닫힐 때까지가 "전송 중"이다.
  //  allowed(): 보내는 도중에도 조각마다 확인한다(그사이 참가자가 관전으로 옮기거나 나가면 멈춤).
  //  onClose(): 연결이 닫히면 한 번 부른다.
  function serve(conn, { getRom, allowed, onClose }) {
    let busy = false, closed = false, after = null;
    const close = () => { try { conn.close(); } catch { /* 무시 */ } };
    const closedOnce = () => { if (closed) return; closed = true; clearTimeout(after); if (onClose) onClose(); };
    const sendJson = m => { try { conn.dataChannel.send(JSON.stringify(m)); } catch { /* 닫힘 */ } };
    conn.on("close", closedOnce);
    conn.on("error", () => { closedOnce(); close(); });
    conn.on("data", async d => {
      if (busy || typeof d !== "string") return;
      let m;
      try { m = JSON.parse(d); } catch { return; }
      if (!m || m.t !== "get" || !isHash(m.hash)) return;
      busy = true;
      const rom = getRom(m.hash);
      if (!rom) { sendJson({ t: "err", reason: "방장이 이 게임을 보낼 수 없습니다" }); setTimeout(close, 500); return; }
      try {
        const dc = conn.dataChannel;
        const bytes = new Uint8Array(await rom.file.arrayBuffer());
        if (bytes.length !== rom.size) throw new Error("게임 파일 크기가 달라졌습니다");
        dc.bufferedAmountLowThreshold = LOW;
        sendJson({ t: "meta", hash: rom.hash, size: rom.size });
        for (let off = 0; off < bytes.length; off += CHUNK) {
          if (!conn.open || dc.readyState !== "open") throw new Error("연결이 닫혔습니다");
          if (allowed && !allowed()) throw new Error("자리를 비워 전송을 멈췄습니다");
          if (dc.bufferedAmount > HIGH) await waitLow(dc);
          dc.send(bytes.slice(off, off + CHUNK).buffer);
        }
        sendJson({ t: "end", hash: rom.hash });
        // 참가자가 받고 닫는다. 대기열이 다 빠질 시간을 주고도 닫지 않으면 정리한다
        after = setTimeout(close, IDLE_MS);
      } catch (e) {
        sendJson({ t: "err", reason: String(e && e.message || e).slice(0, 80) });
        setTimeout(close, 500);
      }
    });
  }
  function waitLow(dc) {
    return new Promise((res, rej) => {
      const t = setTimeout(() => { cleanup(); rej(new Error("상대가 받지 않습니다")); }, IDLE_MS);
      const onLow = () => { cleanup(); res(); };
      const onClose = () => { cleanup(); rej(new Error("연결이 닫혔습니다")); };
      const cleanup = () => { clearTimeout(t); dc.removeEventListener("bufferedamountlow", onLow); dc.removeEventListener("close", onClose); };
      dc.addEventListener("bufferedamountlow", onLow);
      dc.addEventListener("close", onClose);
    });
  }

  // ───────── 참가자: 받기 ─────────
  // info: { hash, size }. 돌려주는 값: { promise(→ Blob), cancel() }
  function fetchRom(peer, hostId, info, { cid, onProgress } = {}) {
    let conn = null, idle = null, settled = false;
    let resolveP, rejectP;
    const promise = new Promise((res, rej) => { resolveP = res; rejectP = rej; });
    const done = (err, blob) => {
      if (settled) return;
      settled = true;
      clearTimeout(idle);
      try { if (conn) conn.close(); } catch { /* 무시 */ }
      if (err) rejectP(err); else resolveP(blob);
    };
    const touch = () => { clearTimeout(idle); idle = setTimeout(() => done(new Error("방장이 응답하지 않습니다")), IDLE_MS); };
    if (!isHash(info.hash) || !(info.size > 0 && info.size <= MAX_SIZE)) {
      done(new Error("게임 파일 정보가 올바르지 않습니다"));
      return { promise, cancel() {} };
    }
    // 받을 자리는 방장이 크기를 확인해 준(meta) 뒤에 만든다(방장이 알린 크기만 믿고 미리 큰 메모리를 잡지 않게)
    let buf = null, got = 0;
    let chain = Promise.resolve(); // 이진 조각이 Blob 으로 올 때도 받은 순서대로 처리한다
    // 시간 초과는 실제로 진행될 때(올바른 meta·조각·end)만 다시 센다
    const handle = async d => {
      if (settled) return;
      if (typeof d === "string") {
        let m;
        try { m = JSON.parse(d); } catch { return; }
        if (!m) return;
        if (m.t === "err") return done(new Error(String(m.reason || "방장이 보내지 못했습니다").slice(0, 80)));
        if (m.t === "meta" && !buf) {
          if (m.hash !== info.hash || m.size !== info.size) return done(new Error("방장이 다른 게임 파일을 보냈습니다"));
          buf = new Uint8Array(info.size);
          touch();
          return;
        }
        if (m.t === "end") {
          if (!buf || m.hash !== info.hash || got !== info.size) return done(new Error("게임 파일을 끝까지 받지 못했습니다"));
          touch();
          const hash = await sha256(buf);
          if (settled) return;
          if (hash !== info.hash) return done(new Error("받은 게임 파일이 손상되었습니다"));
          return done(null, new Blob([buf]));
        }
        return;
      }
      const chunk = d instanceof Blob ? new Uint8Array(await d.arrayBuffer())
        : d instanceof ArrayBuffer ? new Uint8Array(d)
        : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : null;
      if (settled || !chunk || !buf || !chunk.length) return;
      if (got + chunk.length > info.size) return done(new Error("게임 파일 크기가 맞지 않습니다"));
      buf.set(chunk, got);
      got += chunk.length;
      touch();
      if (onProgress) { try { onProgress(got / info.size); } catch { /* 무시 */ } }
    };
    try {
      conn = peer.connect(hostId, { reliable: true, serialization: "raw", metadata: { kind: "rom", cid: String(cid || "") } });
    } catch (e) {
      done(e);
      return { promise, cancel() {} };
    }
    touch();
    conn.on("open", () => { touch(); try { conn.dataChannel.send(JSON.stringify({ t: "get", hash: info.hash })); } catch (e) { done(e); } });
    conn.on("data", d => { chain = chain.then(() => handle(d)).catch(e => done(e)); });
    conn.on("close", () => { chain.then(() => done(new Error("방장과의 전송 연결이 끊겼습니다"))); });
    conn.on("error", e => done(e instanceof Error ? e : new Error("전송 연결 오류")));
    return { promise, cancel() { done(new Error("취소")); } };
  }

  // ───────── 참가자 보관함 ─────────
  const Cache = (() => {
    const DB = "zarcade-guest", STORE = "roms";
    let dbp = null;
    const db = () => dbp || (dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "hash" });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
    const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    async function store(mode) { return (await db()).transaction(STORE, mode).objectStore(STORE); }
    return {
      // 해시와 크기가 맞는 파일만 돌려준다(보관 중 손상되었으면 지운다)
      async get(hash, size) {
        try {
          const e = await req((await store("readonly")).get(hash));
          if (!e || !(e.blob instanceof Blob) || e.blob.size !== size) return null;
          if (await sha256(e.blob) !== hash) { await this.remove(hash); return null; }
          e.usedAt = Date.now();
          req((await store("readwrite")).put(e)).catch(() => {});
          return e.blob;
        } catch { return null; }
      },
      async put(hash, blob, meta) {
        try {
          const e = Object.assign({}, meta, { hash, blob, size: blob.size, usedAt: Date.now() });
          await req((await store("readwrite")).put(e));
          await this.trim(hash);
        } catch (err) { console.warn("받은 게임을 보관하지 못함", err); }
      },
      async remove(hash) { try { await req((await store("readwrite")).delete(hash)); } catch { /* 무시 */ } },
      // 오래 안 쓴 것부터 지워 개수·용량 한도를 지킨다(keep 은 방금 넣은 것)
      async trim(keep) {
        const all = await req((await store("readonly")).getAll());
        // 방금 넣은 것(keep)을 맨 앞에 두고 세어, 한도를 넘는 나머지를 지운다
        all.sort((a, b) => (b.hash === keep) - (a.hash === keep) || (b.usedAt || 0) - (a.usedAt || 0));
        let bytes = 0, n = 0;
        for (const e of all) {
          const size = e.size || 0;
          if (e.hash !== keep && (n + 1 > CACHE_MAX_ITEMS || bytes + size > CACHE_MAX_BYTES)) { await this.remove(e.hash); continue; }
          bytes += size; n++;
        }
      },
    };
  })();

  return { sha256, isHash, serve, fetch: fetchRom, cache: Cache, MAX_SIZE };
})();
