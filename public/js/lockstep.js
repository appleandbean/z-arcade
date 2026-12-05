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
// 이 파일은 양쪽이 함께 쓰는 부분(입력 묶음 줄이기·풀기, 상태 보내기·받기)만 담는다.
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

  return { WINDOW, MAX_COMMANDS, encodeRuns, decodeRuns, parseCommands, sendJson, sendState, fetchState };
})();
