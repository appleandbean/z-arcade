// 각자 실행 모드(넷플레이 3단계): 방장과 참가자가 같은 게임을 각자 돌리며 방장이 확정한 입력으로 같은 프레임을 진행한다.
//
// 방장이 기준(host-authoritative)이다.
//  - 참가자는 지금처럼 누르고 있는 버튼만 방장에게 보낸다({t:"in"}). 방장은 매 프레임 4자리의 최종 입력을 확정해(NetSync) 실행한다.
//  - 방장은 실행한 프레임의 확정 입력과 프레임 지정 명령(다시 시작 등)을 각자 실행하는 참가자에게 보낸다({t:"ls"}).
//    게임 입력용 연결(순서·도착 보장 없음)로 보내므로, 참가자가 받았다고 알린 프레임(ack) 다음부터 지금까지를 매번 다시 담는다.
//  - 참가자는 확정 입력이 도착한 프레임까지만 진행한다. 뒤처지면 빨리 감기로 따라잡는다.
//  - 시작 맞추기: 참가자가 따로 연 "도착·순서 보장" 연결(metadata.kind = "sync")로 상태를 요청하면,
//    방장은 다음 프레임 경계에서 상태를 저장해 {t:"meta", id, f, size, c} + 이진 조각 + {t:"end"} 로 보낸다.
//    참가자는 NetSync.loadState 로 불러와 프레임 f 부터 이어 간다.
//  - 디싱크 감지(4단계): 양쪽이 HASH_EVERY 프레임마다 상태 조각 해시를 만들고, 방장이 {t:"lh"} 로 보내면 참가자가 비교해
//    크게 다르면 스스로 다시 맞춘다.
// 이 파일은 양쪽이 함께 쓰는 부분(입력 묶음 줄이기·풀기, 상태 보내기·받기, 상태 해시)만 담는다.
"use strict";

const Lockstep = (() => {
  const WINDOW = 240;               // 메시지 하나에 담는 최대 프레임 수(약 4초)
  const CHUNK = 16 * 1024;
  const HIGH = 1024 * 1024, LOW = 256 * 1024;
  const IDLE_MS = 15000;            // 상태 받기가 이 시간 동안 진행되지 않으면 실패
  const MAX_STATE = 32 * 1024 * 1024;
  const COMMANDS = ["restart"];     // 프레임 지정 명령 종류
  const MAX_COMMANDS = 64;          // 메시지 하나에 담는 최대 명령 수(보내는 쪽도 같은 한도를 지킨다)

  // ───────── 확정 입력 묶음 ─────────
  // 같은 입력이 이어지는 프레임을 [개수, m0, m1, m2, m3] 하나로 줄인다. masksAt(f) 가 null 이면 null(보관 범위 밖)
  function encodeRuns(from, to, masksAt) {
    const runs = [];
    let cur = null;
    for (let f = from; f <= to; f++) {
      const m = masksAt(f);
      if (!m) return null;
      if (cur && cur[1] === m[0] && cur[2] === m[1] && cur[3] === m[2] && cur[4] === m[3]) cur[0]++;
      else { cur = [1, m[0] | 0, m[1] | 0, m[2] | 0, m[3] | 0]; runs.push(cur); }
    }
    return runs;
  }
  // 받은 묶음을 풀어 프레임마다 put(f, m0, m1, m2, m3) 를 부른다. 형식이 틀리면 false
  function decodeRuns(from, runs, put) {
    if (!Number.isInteger(from) || from < 0 || !Array.isArray(runs) || runs.length > WINDOW) return false;
    let f = from, total = 0;
    for (const r of runs) {
      if (!Array.isArray(r) || r.length !== 5) return false;
      const n = r[0];
      if (!Number.isInteger(n) || n < 1 || (total += n) > WINDOW) return false;
      const m = [1, 2, 3, 4].map(i => (Number(r[i]) | 0) & 0xffff);
      for (let k = 0; k < n; k++, f++) put(f, m[0], m[1], m[2], m[3]);
    }
    return true;
  }
  // 롤백(6단계): 참가자가 자기 자리의 프레임별 입력을 미리 보낼 때 쓰는 한 자리 묶음 [[개수, 마스크], ...]
  const SLOT_WINDOW = 120;
  function encodeSlotRuns(from, to, maskAt) {
    const runs = [];
    let cur = null;
    for (let f = from; f <= to; f++) {
      const m = maskAt(f) & 0xffff;
      if (cur && cur[1] === m) cur[0]++;
      else { cur = [1, m]; runs.push(cur); }
    }
    return runs;
  }
  // 받은 한 자리 묶음을 풀어 프레임마다 put(f, 마스크). 형식이 틀리면 false(아무것도 부르지 않는다)
  function decodeSlotRuns(from, runs, put) {
    if (!Number.isInteger(from) || from < 0 || !Array.isArray(runs) || runs.length > SLOT_WINDOW) return false;
    let total = 0;
    for (const r of runs) {
      if (!Array.isArray(r) || r.length !== 2 || !Number.isInteger(r[0]) || r[0] < 1 || (total += r[0]) > SLOT_WINDOW) return false;
    }
    let f = from;
    for (const r of runs) {
      const m = (Number(r[1]) | 0) & 0xffff;
      for (let k = 0; k < r[0]; k++, f++) put(f, m);
    }
    return true;
  }
  // 받은 명령 목록 [[id, f, 종류], ...] 을 [{ id, f, k }] 로. 없으면 [], 하나라도 틀리거나 MAX_COMMANDS 를 넘으면 null
  // (명령을 일부만 받고 그 프레임을 진행하면 방장과 갈라지므로, 받는 쪽은 null 이면 메시지 전체를 버린다)
  function parseCommands(list) {
    if (list === undefined) return [];
    if (!Array.isArray(list) || list.length > MAX_COMMANDS) return null;
    const out = [];
    for (const c of list) {
      if (!Array.isArray(c) || !Number.isInteger(c[0]) || !Number.isInteger(c[1]) || c[1] < 0 || !COMMANDS.includes(c[2])) return null;
      out.push({ id: c[0], f: c[1], k: c[2] });
    }
    return out;
  }

  // ───────── 디싱크 감지(4단계): 조각별 해시 ─────────
  // 방장과 참가자가 같은 프레임 경계(HASH_EVERY 의 배수)에서 각자 상태를 저장해 조각마다 해시를 만들고, 참가자가 비교한다.
  // 같은 진행이어도 상태의 몇 바이트(코어의 시간 관련 값 등)는 늘 흔들리므로 바이트 하나하나가 아니라
  // "다른 조각의 수"로 판단한다. 흔들리는 바이트는 몇 조각에만 몰려 있고, 실제로 갈라지면 조각 대부분이 달라진다.
  const HASH_EVERY = 300;           // 해시를 만드는 프레임 간격(약 5초)
  const HASH_BLOCKS = 128;          // 상태를 나누는 최대 조각 수(조각 크기는 최소 1KB)
  const MAX_HASHES = 4096;          // 받는 쪽이 받아들이는 최대 조각 수(MAX_STATE / 최소 조각)
  // bytes → { s: 크기, bs: 조각 크기, h: [조각별 FNV-1a 32비트] }
  const blockSize = s => Math.max(1024, Math.ceil(s / HASH_BLOCKS));
  function blockHashes(bytes) {
    const s = bytes.length;
    const bs = blockSize(s);
    const h = [];
    for (let off = 0; off < s; off += bs) {
      const end = Math.min(s, off + bs);
      let x = 0x811c9dc5;
      for (let i = off; i < end; i++) x = Math.imul(x ^ bytes[i], 0x01000193);
      h.push(x >>> 0);
    }
    return { s, bs, h };
  }
  // 받은 해시 묶음이 형식에 맞는지(조각 크기가 blockHashes 의 규칙대로이고 조각 수가 크기와 맞는지)
  function validHashes(o) {
    if (!o || !Number.isInteger(o.s) || o.s <= 0 || o.s > MAX_STATE || o.bs !== blockSize(o.s) || !Array.isArray(o.h)) return false;
    if (o.h.length > MAX_HASHES || o.h.length !== Math.ceil(o.s / o.bs)) return false;
    return o.h.every(x => Number.isInteger(x) && x >= 0 && x <= 0xffffffff);
  }
  // 두 해시 묶음 비교 → { d: 다른 조각 수, n: 조각 수, bad: 갈라졌다고 볼지 }
  // 크기나 조각 크기가 다르면 바로 갈라진 것으로 본다. 다른 조각이 max(8, 전체의 15%) 이상이면 갈라진 것.
  function compareHashes(a, b) {
    if (a.s !== b.s || a.bs !== b.bs || a.h.length !== b.h.length) return { d: -1, n: Math.max(a.h.length, b.h.length), bad: true };
    const n = a.h.length;
    let d = 0;
    for (let i = 0; i < n; i++) if (a.h[i] !== b.h[i]) d++;
    return { d, n, bad: d >= Math.min(n, Math.max(8, Math.ceil(n * 0.15))) };
  }

  // ───────── 방장: 상태 보내기 ─────────
  const sendJson = (conn, m) => { try { conn.dataChannel.send(JSON.stringify(m)); } catch { /* 닫힘 */ } };
  async function sendState(conn, header, bytes) {
    const dc = conn.dataChannel;
    dc.bufferedAmountLowThreshold = LOW;
    sendJson(conn, Object.assign({}, header, { size: bytes.length }));
    for (let off = 0; off < bytes.length; off += CHUNK) {
      if (!conn.open || dc.readyState !== "open") throw new Error("연결이 닫혔습니다");
      if (dc.bufferedAmount > HIGH) await waitLow(dc);
      dc.send(bytes.slice(off, off + CHUNK).buffer);
    }
    sendJson(conn, { t: "end" });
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

  // ───────── 참가자: 상태 받기 ─────────
  // req: 방장에게 보낼 요청({ gen }). 돌려주는 값: { promise(→ { id, f, cmds, bytes }), cancel() }
  function fetchState(peer, hostId, req, { cid } = {}) {
    let conn = null, idle = null, settled = false, resolveP, rejectP;
    const promise = new Promise((res, rej) => { resolveP = res; rejectP = rej; });
    const done = (err, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(idle);
      try { if (conn) conn.close(); } catch { /* 무시 */ }
      if (err) rejectP(err); else resolveP(v);
    };
    const touch = () => { clearTimeout(idle); idle = setTimeout(() => done(new Error("방장이 응답하지 않습니다")), IDLE_MS); };
    let head = null, buf = null, got = 0, chain = Promise.resolve();
    const handle = async d => {
      if (settled) return;
      if (typeof d === "string") {
        let m;
        try { m = JSON.parse(d); } catch { return; }
        if (!m) return;
        if (m.t === "err") return done(new Error(String(m.reason || "방장이 상태를 보내지 못했습니다").slice(0, 80)));
        if (m.t === "meta" && !head) {
          if (!Number.isInteger(m.id) || !Number.isInteger(m.f) || m.f < 0 || !Number.isInteger(m.size) || m.size <= 0 || m.size > MAX_STATE)
            return done(new Error("방장이 보낸 상태 정보가 올바르지 않습니다"));
          const cmds = parseCommands(m.c);
          if (!cmds) return done(new Error("방장이 보낸 명령 목록이 올바르지 않습니다"));
          head = { id: m.id, f: m.f, cmds };
          buf = new Uint8Array(m.size);
          touch();
          return;
        }
        if (m.t === "end") {
          if (!head || got !== buf.length) return done(new Error("상태를 끝까지 받지 못했습니다"));
          return done(null, Object.assign(head, { bytes: buf }));
        }
        return;
      }
      const chunk = d instanceof Blob ? new Uint8Array(await d.arrayBuffer())
        : d instanceof ArrayBuffer ? new Uint8Array(d)
        : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : null;
      if (settled || !chunk || !buf || !chunk.length) return;
      if (got + chunk.length > buf.length) return done(new Error("상태 크기가 맞지 않습니다"));
      buf.set(chunk, got);
      got += chunk.length;
      touch();
    };
    try {
      conn = peer.connect(hostId, { reliable: true, serialization: "raw", metadata: { kind: "sync", cid: String(cid || "") } });
    } catch (e) {
      done(e);
      return { promise, cancel() {} };
    }
    touch();
    conn.on("open", () => { touch(); try { conn.dataChannel.send(JSON.stringify(Object.assign({ t: "get" }, req))); } catch (e) { done(e); } });
    conn.on("data", d => { chain = chain.then(() => handle(d)).catch(e => done(e)); });
    conn.on("close", () => { chain.then(() => done(new Error("방장과의 맞추기 연결이 끊겼습니다"))); });
    conn.on("error", e => done(e instanceof Error ? e : new Error("맞추기 연결 오류")));
    return { promise, cancel() { done(new Error("취소")); } };
  }

  return { WINDOW, MAX_COMMANDS, HASH_EVERY, encodeRuns, decodeRuns, encodeSlotRuns, decodeSlotRuns, parseCommands, blockHashes, validHashes, compareHashes, sendJson, sendState, fetchState };
})();
