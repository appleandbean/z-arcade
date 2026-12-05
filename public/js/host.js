// 방장 화면: 게임 목록 → 게임 실행(EmulatorJS) → 방 열기(PeerJS) → 친구에게 화면·소리 송출, 친구 입력을 2P~4P로 주입
"use strict";

// ───────────────────────── 0. EmulatorJS 로딩 전에 해 두는 준비 ─────────────────────────
// (1) WebGL 화면을 매 프레임 복사할 수 있도록 preserveDrawingBuffer 를 켠다.
(() => {
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (typeof type === "string" && type.startsWith("webgl")) attrs = Object.assign({}, attrs, { preserveDrawingBuffer: true });
    return orig.call(this, type, attrs);
  };
})();
// (2) 에뮬레이터 소리가 스피커로 나갈 때 같은 소리를 송출용 스트림에도 흘려 보낸다.
// 스피커 쪽에는 방장 전용 음량 노드(hostGain)를 끼워, 방장만 소리를 꺼도 친구에게 가는 소리는 유지되게 한다.
const AudioTap = (() => {
  const nodes = new Map(); // AudioContext → { tap, hostGain }
  let latest = null;
  let hostMuted = false;
  const origConnect = AudioNode.prototype.connect;
  const origDisconnect = AudioNode.prototype.disconnect;
  const isDest = d => typeof AudioDestinationNode !== "undefined" && d instanceof AudioDestinationNode;
  function get(ctx) {
    let n = nodes.get(ctx);
    if (!n && typeof ctx.createMediaStreamDestination === "function") {
      const hostGain = ctx.createGain();
      hostGain.gain.value = hostMuted ? 0 : 1;
      origConnect.call(hostGain, ctx.destination);
      n = { tap: ctx.createMediaStreamDestination(), hostGain };
      nodes.set(ctx, n);
    }
    return n;
  }
  AudioNode.prototype.connect = function (dest, ...rest) {
    if (isDest(dest) && this !== (nodes.get(dest.context) || {}).hostGain) {
      const n = get(dest.context);
      if (n) {
        latest = n;
        try { origConnect.call(this, n.tap, ...rest); } catch { /* 무시 */ }
        origConnect.call(this, n.hostGain, ...rest);
        return dest;
      }
    }
    return origConnect.call(this, dest, ...rest);
  };
  AudioNode.prototype.disconnect = function (dest, ...rest) {
    if (isDest(dest)) {
      const n = nodes.get(dest.context);
      if (n && this !== n.hostGain) {
        try { origDisconnect.call(this, n.tap); } catch { /* 무시 */ }
        try { origDisconnect.call(this, n.hostGain); } catch { /* 무시 */ }
        return;
      }
    }
    return origDisconnect.call(this, dest, ...rest);
  };
  return {
    track() { const t = latest && latest.tap.stream.getAudioTracks()[0]; return t && t.readyState === "live" ? t : null; },
    setHostMuted(m) { hostMuted = m; for (const n of nodes.values()) n.hostGain.gain.value = m ? 0 : 1; },
  };
})();

// ───────────────────────── 1. 상태 ─────────────────────────
const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const isLocalDev = ["localhost", "127.0.0.1"].includes(location.hostname);

const QUALITY = {
  low: { w: 320, h: 240, fps: 30, bitrate: 500_000 },
  mid: { w: 480, h: 360, fps: 60, bitrate: 1_200_000 },
  high: { w: 640, h: 480, fps: 60, bitrate: 2_500_000 },
};

const S = {
  game: null,        // resolveGameConfig 결과
  entry: null,       // 라이브러리 항목
  started: false,    // 에뮬레이터 시작 완료
  peer: null,
  code: null,
  slots: [],         // index = 플레이어 번호(0=방장). { cid, name, conn, call, connected, lastSeen, mask }
  spectators: new Map(), // conn.peer → { conn, call, name, cid }
  prevMask: [0, 0, 0, 0],
  quality: localStorage.getItem("zarcade.quality") || "mid",
  capCanvas: null,
  capStream: null,
  muted: false,
  pad: null,
};

// ───────────────────────── 2. 게임 목록 화면 ─────────────────────────
async function renderLibrary() {
  const list = await Library.list();
  const ul = $("gameList");
  ul.innerHTML = "";
  $("emptyHint").classList.toggle("hidden", list.length > 0);
  for (const e of list) {
    const cfg = resolveGameConfig(e);
    const li = document.createElement("li");
    li.className = "game-item";
    li.innerHTML = `
      <button class="game-main">
        <span class="g-title">${escapeHtml(cfg.title)}</span>
        <span class="g-meta">${escapeHtml(SYSTEMS[e.system] ? SYSTEMS[e.system].name : e.system)} · 최대 ${cfg.players}인 · ${escapeHtml(e.fileName)}</span>
      </button>
      <button class="game-del" aria-label="삭제">✕</button>`;
    li.querySelector(".game-main").onclick = () => startFromLibrary(e.id);
    li.querySelector(".game-del").onclick = async () => {
      if (confirm(`'${cfg.title}'을(를) 이 휴대폰 목록에서 지울까요?`)) { await Library.remove(e.id); renderLibrary(); }
    };
    ul.appendChild(li);
  }
}

let pendingFiles = [];
$("fileInput").addEventListener("change", async e => {
  pendingFiles = Array.from(e.target.files || []);
  e.target.value = "";
  if (!pendingFiles.length) return;
  const guesses = await Promise.all(pendingFiles.map(guessSystemFile));
  const box = $("addList");
  box.innerHTML = "";
  pendingFiles.forEach((f, i) => {
    const row = document.createElement("label");
    row.className = "field";
    const opts = Object.entries(SYSTEMS).map(([k, s]) => `<option value="${k}" ${k === guesses[i] ? "selected" : ""}>${s.name}</option>`).join("");
    row.innerHTML = `<span class="ellipsis">${escapeHtml(f.name)}</span><select data-i="${i}">${opts}</select>`;
    box.appendChild(row);
  });
  openSheet("addSheet");
});
$("addOk").onclick = async () => {
  const sels = $("addList").querySelectorAll("select");
  try {
    for (const sel of sels) await Library.add(pendingFiles[Number(sel.dataset.i)], sel.value);
    toast("저장했습니다");
  } catch (err) {
    alert("저장에 실패했습니다: " + (err && err.message ? err.message : err));
  }
  pendingFiles = [];
  closeSheets();
  renderLibrary();
};

async function startFromLibrary(id) {
  if (S.starting || S.game) return; // 연달아 눌러도 한 번만 시작
  S.starting = true;
  enterFullscreen(); // 터치 직후에 바로 요청해야 휴대폰에서 거부되지 않는다
  let e;
  try { e = await Library.get(id); } catch { e = null; }
  if (!e) { S.starting = false; return toast("게임을 찾을 수 없습니다"); }
  Library.update(id, { lastPlayed: Date.now() });
  const file = new File([e.blob], e.fileName, { type: e.blob.type || "application/octet-stream" });
  startGame(e, file);
}

// ───────────────────────── 3. 게임 실행 ─────────────────────────
function startGame(entry, file) {
  S.entry = entry;
  S.game = resolveGameConfig(entry);
  document.title = "Z-Arcade · " + S.game.title;
  $("libraryView").classList.add("hidden");
  $("gameView").classList.remove("hidden");
  $("menuTitle").textContent = S.game.title;
  enterFullscreen();
  WakeLock.init();

  // 방장 패드 = 1P
  S.turbo = Turbo.get(S.game.layoutKey);
  S.pad = createPad({
    root: $("pad"),
    layout: S.game.layout,
    selectLabel: S.game.selectLabel,
    startLabel: S.game.startLabel,
    startBits: S.game.startBits,
    onChange: m => applyMask(0, m, S.turbo),
  });
  S.pad.setTurbo(S.turbo.bits);
  Turbo.bind({
    box: $("turboBtns"), speedSel: $("turboSpeed"), note: $("turboNote"), layoutKey: S.game.layoutKey,
    onChange: t => { S.turbo = t; S.pad.setTurbo(t.bits); applyMask(0, S.pad.mask, t); },
  });
  S.slots[0] = { cid: "host", name: "방장", connected: true, mask: 0 };

  // EmulatorJS 설정(전역 변수 방식). ZARCADE_RA_CFG 는 멀티탭·포스코어 같은 4인 주변기기 설정
  Object.assign(window, {
    ZARCADE_RA_CFG: S.game.raCfg,
    ZARCADE_RA_REMAP: S.game.raRemap,
    EJS_player: "#game",
    EJS_core: S.game.core,
    EJS_gameUrl: file,
    EJS_gameName: fileBase(entry.fileName),
    EJS_pathtodata: "vendor/emulatorjs/",
    EJS_startOnLoaded: true,
    EJS_language: "ko-KO",
    EJS_color: "#ff1f7a",
    EJS_backgroundColor: "#000",
    EJS_volume: 0.6,
    EJS_threads: false,
    // 키보드는 Z-Arcade 패드가 직접 처리하므로 에뮬레이터 자체 키 설정은 비운다
    EJS_defaultControls: { 0: {}, 1: {}, 2: {}, 3: {} },
    EJS_onGameStart: onEmulatorStarted,
  });
  const s = document.createElement("script");
  s.src = "vendor/emulatorjs/loader.js";
  document.body.appendChild(s);

  // 개발용 자동 시험(?nonet)에서는 방을 열지 않는다(연결 중개 서버에 시험용 방을 만들지 않기 위해)
  if (!(isLocalDev && params.has("nonet"))) openRoom();
}

function onEmulatorStarted() {
  S.started = true;
  const emu = window.EJS_emulator;
  try { emu.elements.parent.blur && emu.elements.parent.blur(); } catch { /* 무시 */ }
  startCapture();
  // EEPROM 초기화 후 리셋을 기다리는 기판: 약 12초(720프레임) 뒤 자동으로 한 번 다시 시작
  if (S.game.bootReset) {
    toast("첫 부팅 초기화 중… 잠시 후 자동으로 다시 시작합니다", 5000);
    const gm = emu.gameManager;
    const iv = setInterval(() => {
      let f = 0;
      try { f = gm.getFrameNum(); } catch { /* 무시 */ }
      if (f >= 720) { clearInterval(iv); gm.restart(); }
    }, 500);
  }
  // 이미 들어와 있던 친구들에게 화면 보내기
  for (const g of allGuests()) ensureCall(g);
  pushRoster();
}

// 입력 주입: 비트 마스크의 바뀐 부분만 simulateInput 으로 보낸다.
// 아주 짧은 탭(누름·뗌이 한 프레임 안에 도착)도 게임이 읽을 수 있도록 최소 MIN_HOLD 동안은 누른 상태를 유지한다.
// 터보(연사): 터보 버튼을 누르고 있는 동안 에뮬레이터 프레임 번호에 맞춰 누름·뗌을 번갈아 넣는다.
// 네트워크를 거치지 않고 방장 쪽에서 만들기 때문에 친구 자리도 연타 간격이 고르다.
const MIN_HOLD = 50; // ms (약 3프레임)
const rawMask = [0, 0, 0, 0];      // 실제로 누르고 있는 버튼
const turboBits = [0, 0, 0, 0];    // 터보가 켜진 버튼
const turboFrames = [3, 3, 3, 3];  // 누름·뗌 한쪽이 이어지는 프레임 수
const turboStart = [0, 0, 0, 0];   // 터보 버튼을 누르기 시작한 프레임(누르자마자 바로 눌린 상태로 시작)
const wantMask = [0, 0, 0, 0];
const pressedAt = [new Array(16).fill(0), new Array(16).fill(0), new Array(16).fill(0), new Array(16).fill(0)];
const releaseTimer = [0, 0, 0, 0];

function curFrame() {
  try {
    const f = window.EJS_emulator.gameManager.getFrameNum();
    if (Number.isFinite(f)) return f;
  } catch { /* 무시 */ }
  return Math.floor(performance.now() / (1000 / 60));
}

// player 자리의 입력을 바꾼다. turbo({ bits, frames })를 주면 그 자리의 터보 설정도 바꾼다.
function applyMask(player, mask, turbo) {
  if (player < 0 || player > 3) return;
  const heldBefore = rawMask[player] & turboBits[player];
  if (turbo) {
    turboBits[player] = (Number(turbo.bits) | 0) & 0xffff;
    turboFrames[player] = Math.max(1, Math.min(8, Number(turbo.frames) | 0 || 3));
  }
  rawMask[player] = mask;
  const held = mask & turboBits[player];
  if (held && !heldBefore) turboStart[player] = curFrame();
  pushMask(player);
}

// 터보 위상을 반영한 최종 입력을 에뮬레이터에 넣는다
function pushMask(player) {
  const held = rawMask[player] & turboBits[player];
  let mask = rawMask[player];
  if (held) {
    const f = curFrame();
    if (f < turboStart[player]) turboStart[player] = f; // 게임을 다시 시작해 프레임 번호가 줄어든 경우
    const on = Math.floor((f - turboStart[player]) / turboFrames[player]) % 2 === 0;
    if (!on) mask &= ~held;
  }
  wantMask[player] = mask;
  const gm = window.EJS_emulator && window.EJS_emulator.gameManager;
  if (!S.started || !gm) { S.prevMask[player] = 0; return; }
  const prev = S.prevMask[player];
  const now = performance.now();
  let next = prev;
  let wait = 0;
  for (let bit = 0; bit < 16; bit++) {
    const b = 1 << bit;
    const want = (mask & b) !== 0, had = (prev & b) !== 0;
    if (want && !had) { gm.simulateInput(player, bit, 1); next |= b; pressedAt[player][bit] = now; }
    else if (!want && had) {
      // 터보가 만든 뗌은 프레임에 맞춘 것이므로 최소 유지 시간을 기다리지 않는다
      const left = (held & b) ? 0 : MIN_HOLD - (now - pressedAt[player][bit]);
      if (left > 0) wait = Math.max(wait, left);
      else { gm.simulateInput(player, bit, 0); next &= ~b; }
    }
  }
  S.prevMask[player] = next;
  if (wait > 0) {
    clearTimeout(releaseTimer[player]);
    releaseTimer[player] = setTimeout(() => pushMask(player), wait + 1);
  }
}

// 터보 버튼을 누르고 있는 자리만 매 화면 갱신마다 다시 계산한다
(function turboTick() {
  for (let p = 0; p < 4; p++) if (rawMask[p] & turboBits[p]) pushMask(p);
  requestAnimationFrame(turboTick);
})();

// ───────────────────────── 4. 화면·소리 송출 스트림 ─────────────────────────
function startCapture() {
  const q = QUALITY[S.quality] || QUALITY.mid;
  const cap = document.createElement("canvas");
  cap.width = q.w; cap.height = q.h;
  const ctx = cap.getContext("2d", { alpha: false });
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, cap.width, cap.height);
  S.capCanvas = cap;
  // 프레임을 직접 밀어 넣는 방식(captureStream(0) + requestFrame): 에뮬레이터가 새 프레임을 그린 직후 바로 보내
  // 브라우저의 캡처 주기를 기다리는 지연을 없앤다. 지원하지 않는 브라우저는 고정 주기 캡처로 대신한다.
  let vt = null, manual = false;
  try {
    S.capStream = cap.captureStream(0);
    vt = S.capStream.getVideoTracks()[0];
    manual = !!(vt && typeof vt.requestFrame === "function");
  } catch { /* 아래에서 대신 */ }
  if (!manual) {
    S.capStream = cap.captureStream(q.fps);
    vt = S.capStream.getVideoTracks()[0];
  }
  if (vt && "contentHint" in vt) vt.contentHint = "motion";

  let lastFrame = -1, lastPush = 0;
  const draw = () => {
    const emu = window.EJS_emulator;
    const src = emu && emu.canvas;
    if (src && src.width && src.height) {
      // 에뮬레이터 프레임이 바뀌었을 때만 복사·전송(120Hz 화면에서 같은 프레임을 두 번 보내지 않음).
      // 멈춰 있어도 0.5초마다 한 장은 보내 화면이 끊기지 않게 한다.
      let f = -2;
      try { f = emu.gameManager.getFrameNum(); } catch { /* 무시 */ }
      const now = performance.now();
      if (f !== lastFrame || f === -2 || now - lastPush > 500) {
        lastFrame = f; lastPush = now;
        // 화면 비율을 유지하며 가운데 맞춤
        const sw = src.width, sh = src.height;
        const scale = Math.min(cap.width / sw, cap.height / sh);
        const dw = Math.round(sw * scale), dh = Math.round(sh * scale);
        ctx.drawImage(src, 0, 0, sw, sh, (cap.width - dw) >> 1, (cap.height - dh) >> 1, dw, dh);
        if (manual) { try { vt.requestFrame(); } catch { /* 무시 */ } }
      }
    }
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}

function setQuality(key) {
  if (!QUALITY[key]) return;
  S.quality = key;
  localStorage.setItem("zarcade.quality", key);
  const q = QUALITY[key];
  if (S.capCanvas) {
    S.capCanvas.width = q.w; S.capCanvas.height = q.h;
    const ctx = S.capCanvas.getContext("2d");
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, q.w, q.h);
  }
  for (const g of allGuests()) if (g.call) tuneSender(g.call);
  toast("화질: " + $("qualitySel").selectedOptions[0].textContent);
}

async function tuneSender(call) {
  const pc = call.peerConnection;
  if (!pc) return;
  const q = QUALITY[S.quality] || QUALITY.mid;
  for (const sender of pc.getSenders()) {
    if (!sender.track || sender.track.kind !== "video") continue;
    try {
      const p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = q.bitrate;
      p.encodings[0].maxFramerate = q.fps;
      p.degradationPreference = "maintain-framerate";
      await sender.setParameters(p);
    } catch (e) { console.warn("송출 설정 실패", e); }
  }
}

function buildOutgoingStream() {
  const ms = new MediaStream();
  const vt = S.capStream && S.capStream.getVideoTracks()[0];
  if (vt) ms.addTrack(vt);
  const at = AudioTap.track();
  if (at) ms.addTrack(at);
  return ms;
}

// ───────────────────────── 5. 방(P2P) ─────────────────────────
function allGuests() {
  return [...S.slots.slice(1).filter(Boolean), ...S.spectators.values()].filter(g => g.conn && g.connected);
}

function openRoom() {
  let code = normalizeCode(params.get("code")) || sessionStorage.getItem("zarcade.roomCode") || randomCode();
  // 게임을 바꿔 다시 열 때는 이전 연결이 서버에서 정리될 때까지 같은 코드로 몇 번 더 시도한다
  let sameCodeRetries = (params.get("code") || sessionStorage.getItem("zarcade.roomCode")) ? 6 : 0;
  const tryOpen = async () => {
    S.code = code;
    $("roomCode").textContent = "····";
    setNet("연결 중…", "wait");
    const opts = await peerOptions();
    const peer = new Peer(PEER_PREFIX + code, opts);
    S.peer = peer;
    peer.on("open", () => {
      sessionStorage.setItem("zarcade.roomCode", code);
      $("roomCode").textContent = code;
      $("inviteCode").textContent = code;
      $("qrBox").innerHTML = qrSvg(joinUrl(code));
      setNet("방 열림", "ok");
      if (!allGuests().length && !params.has("noinvite")) openSheet("inviteSheet");
    });
    peer.on("connection", onGuestConnection);
    peer.on("disconnected", () => {
      setNet("중개 서버 재연결 중…", "wait");
      setTimeout(() => { if (!peer.destroyed) peer.reconnect(); }, 1500);
    });
    peer.on("error", err => {
      console.warn("Peer 오류", err.type, err);
      if (err.type === "unavailable-id") {
        peer.destroy();
        if (sameCodeRetries-- > 0) { setTimeout(tryOpen, 2000); return; }
        code = randomCode();
        sessionStorage.removeItem("zarcade.roomCode");
        setTimeout(tryOpen, 300);
      } else if (["network", "server-error", "socket-error", "socket-closed"].includes(err.type)) {
        setNet("인터넷 연결 확인 필요", "bad");
      }
    });
  };
  tryOpen();
}

const MAX_SPECTATORS = 3;   // 관전은 최대 3명(방장 휴대폰의 영상 인코딩 부담 제한)
const INPUT_TIMEOUT = 1000; // 참가자 입력 신호가 이 시간 넘게 끊기면 버튼을 모두 뗀 것으로 본다

function onGuestConnection(conn) {
  const g = { conn, call: null, name: "친구", cid: null, connected: false, lastSeen: Date.now(), lastIn: 0, slot: -1, lastSeq: -1 };
  conn.on("open", () => { g.connected = true; });
  // 16초 안에 인사(hello)가 없으면 정리(참가자 쪽 연결 대기 15초보다 조금 길게)
  setTimeout(() => { if (!g.cid && !g._gone) { try { conn.close(); } catch { /* 무시 */ } onGuestGone(g); } }, 16000);
  conn.on("data", msg => onGuestMessage(g, msg));
  const gone = () => onGuestGone(g);
  conn.on("close", gone);
  conn.on("error", gone);
  // ICE 가 끊기면 즉시 버튼을 모두 뗀 것으로 처리
  const watch = setInterval(() => {
    const pc = conn.peerConnection;
    if (!pc) return;
    if (["disconnected", "failed", "closed"].includes(pc.iceConnectionState)) {
      if (g.slot > 0 && S.slots[g.slot] === g) applyMask(g.slot, 0);
      if (pc.iceConnectionState !== "disconnected") { clearInterval(watch); gone(); }
    }
    if (!conn.open && pc.iceConnectionState === "closed") clearInterval(watch);
  }, 1000);
  g._watch = watch;
}

function onGuestMessage(g, msg) {
  if (!msg || typeof msg !== "object" || g._gone) return; // 이미 나간 연결의 늦은 메시지는 무시
  g.lastSeen = Date.now();
  switch (msg.t) {
    case "hello": {
      if (g.cid) return; // 한 연결에서 인사는 한 번만
      g.cid = String(msg.cid || "").slice(0, 64) || randomId(8);
      g.name = String(msg.name || "").slice(0, 12) || "친구";
      assignSlot(g);
      break;
    }
    case "in": {
      if (g.slot <= 0 || S.slots[g.slot] !== g) return;
      const seq = Number(msg.s) || 0;
      if (seq <= g.lastSeq && g.lastSeq - seq < 100000) return; // 늦게 도착한 옛 입력은 버림
      g.lastSeq = seq;
      g.lastIn = performance.now();
      // tb: 터보 버튼, tr: 터보 속도(누름·뗌 한쪽 프레임 수). 예전 참가 화면은 보내지 않으므로 0(터보 없음)
      applyMask(g.slot, (Number(msg.m) | 0) & 0xffff, { bits: Number(msg.tb) | 0, frames: Number(msg.tr) | 0 });
      break;
    }
    case "ping":
      safeSend(g.conn, { t: "pong", ts: Number(msg.ts) || 0 });
      break;
    case "need-video":
      // 참가자가 화면을 못 받고 있다고 알려 옴 → 화면 연결을 새로 건다(5초에 한 번까지)
      if (g.cid && performance.now() - (g._lastRecall || 0) > 5000) { g._lastRecall = performance.now(); ensureCall(g, true); }
      break;
    case "bye":
      onGuestGone(g);
      break;
  }
}

// 기기(cid)별 자리 기억: 방장이 게임을 바꿔 페이지가 새로 열려도 같은 사람이 같은 자리로 돌아오게 한다
function loadSlotMap() {
  try { return JSON.parse(sessionStorage.getItem("zarcade.slotMap") || "{}") || {}; } catch { return {}; }
}
function saveSlot(cid, slot) {
  const m = loadSlotMap();
  for (const k of Object.keys(m)) if (m[k] === slot && k !== cid) delete m[k];
  m[cid] = slot;
  try { sessionStorage.setItem("zarcade.slotMap", JSON.stringify(m)); } catch { /* 무시 */ }
}

function assignSlot(g) {
  const max = S.game ? S.game.players : 4;
  // 1) 같은 기기(cid)가 쓰던 자리 우선
  let slot = S.slots.findIndex((s, i) => i > 0 && s && s.cid === g.cid);
  if (slot > 0) {
    const old = S.slots[slot];
    if (old.conn && old.conn !== g.conn) { try { old.conn.close(); } catch { /* 무시 */ } if (old.call) try { old.call.close(); } catch { /* 무시 */ } }
  } else {
    slot = -1;
    // 2) 방장이 새로고침(게임 바꾸기)하기 전에 이 기기가 쓰던 자리가 비어 있으면 그 자리
    const remembered = loadSlotMap()[g.cid];
    if (remembered > 0 && remembered < max) {
      const s = S.slots[remembered];
      if (!s || !s.connected) slot = remembered;
    }
  }
  if (slot <= 0) {
    // 3) 빈자리 또는 60초 넘게 비어 있는 자리(다른 기기가 기억해 둔 자리는 가능하면 피한다)
    const reserved = new Set(Object.entries(loadSlotMap()).filter(([cid]) => cid !== g.cid).map(([, s]) => s));
    for (let pass = 0; pass < 2 && slot <= 0; pass++) for (let i = 1; i < max; i++) {
      if (pass === 0 && reserved.has(i)) continue;
      const s = S.slots[i];
      if (!s || (!s.connected && Date.now() - s.lastSeen > 60_000)) { slot = i; break; }
    }
  }
  if (slot > 0 && slot < max) {
    g.slot = slot;
    S.slots[slot] = g;
    saveSlot(g.cid, slot);
    applyMask(slot, 0, { bits: 0, frames: 3 }); // 새 사람의 터보 설정은 첫 입력 신호로 받는다
  } else {
    if (S.spectators.size >= MAX_SPECTATORS && !S.spectators.has(g.conn.peer)) {
      safeSend(g.conn, { t: "full" });
      setTimeout(() => { try { g.conn.close(); } catch { /* 무시 */ } onGuestGone(g); }, 300);
      return;
    }
    g.slot = -1;
    S.spectators.set(g.conn.peer, g);
  }
  safeSend(g.conn, {
    t: "welcome",
    slot: g.slot,
    title: S.game.title,
    system: S.game.system,
    layoutKey: S.game.layoutKey,
    players: S.game.players,
    selectLabel: S.game.selectLabel,
    startLabel: S.game.startLabel,
    startBits: S.game.startBits,
  });
  toast(g.slot > 0 ? `${g.name} 님이 ${g.slot + 1}P로 들어왔어요` : `${g.name} 님이 관전으로 들어왔어요`);
  if (allGuests().length) closeSheet("inviteSheet");
  ensureCall(g);
  pushRoster();
}

function ensureCall(g, force = false) {
  if (!S.started || !g.conn || !g.connected || g._gone) return;
  if (g.call) {
    if (!force && g.call.open) return;
    // 다시 걸기: 기존 통화는 닫는다(한 연결당 화면 통화는 하나만)
    const old = g.call; g.call = null;
    try { old.close(); } catch { /* 무시 */ }
  }
  const stream = buildOutgoingStream();
  if (!stream.getTracks().length) return;
  const call = S.peer.call(g.conn.peer, stream, { sdpTransform: sdp => splitAvSync(preferH264(sdp)), metadata: { kind: "screen" } });
  if (!call) return;
  g.call = call;
  const t0 = performance.now();
  const pcWatch = setInterval(() => {
    const pc = call.peerConnection;
    const st = pc && pc.connectionState;
    if (st === "connected") { clearInterval(pcWatch); tuneSender(call); return; }
    if (g._gone || g.call !== call || st === "failed" || st === "closed") { clearInterval(pcWatch); return; }
    // 20초 안에 연결되지 않으면 정리(참가자가 다시 요청하면 새로 건다)
    if (performance.now() - t0 > 20000) {
      clearInterval(pcWatch);
      if (g.call === call) g.call = null;
      try { call.close(); } catch { /* 무시 */ }
    }
  }, 300);
  call.on("close", () => { if (g.call === call) g.call = null; });
  call.on("error", e => console.warn("화면 송출 오류", e));
}

function onGuestGone(g) {
  if (g._gone) return;
  g._gone = true;
  g.connected = false;
  g.lastSeen = Date.now();
  clearInterval(g._watch);
  // 같은 기기가 새로 접속해 자리를 이어받았다면 그 자리의 입력은 건드리지 않는다
  if (g.slot > 0 && S.slots[g.slot] === g) applyMask(g.slot, 0);
  if (g.call) { try { g.call.close(); } catch { /* 무시 */ } g.call = null; }
  S.spectators.delete(g.conn && g.conn.peer);
  pushRoster();
}

function safeSend(conn, msg) {
  try { if (conn && conn.open) conn.send(msg); } catch { /* 무시 */ }
}

function pushRoster() {
  const max = S.game ? S.game.players : 4;
  const roster = [];
  for (let i = 0; i < max; i++) {
    const s = S.slots[i];
    roster.push({ slot: i, name: s ? s.name : "", on: !!(s && s.connected) });
  }
  const spect = [...S.spectators.values()].filter(g => g.connected).length;
  // 방장 화면 표시
  const box = $("roster");
  box.innerHTML = roster.map(r =>
    `<span class="chip ${r.on ? "on" : ""}" style="--pc:${PLAYER_COLORS[r.slot]}">${r.slot + 1}P${r.on ? " " + escapeHtml(r.name) : ""}</span>`
  ).join("") + (spect ? `<span class="chip spect">관전 ${spect}</span>` : "");
  for (const g of allGuests()) safeSend(g.conn, { t: "roster", roster, spect });
}

function setNet(text, cls) {
  const n = $("netStatus");
  n.textContent = text;
  n.className = "net " + (cls || "");
}

// ───────────────────────── 6. 메뉴·초대 ─────────────────────────
function openSheet(id) { $(id).classList.remove("hidden"); }
function closeSheet(id) { $(id).classList.add("hidden"); }
function closeSheets() { document.querySelectorAll(".sheet").forEach(s => s.classList.add("hidden")); }
document.querySelectorAll(".close-sheet").forEach(b => b.onclick = closeSheets);
document.querySelectorAll(".sheet").forEach(s => s.addEventListener("click", e => { if (e.target === s) closeSheets(); }));

$("inviteBtn").onclick = () => openSheet("inviteSheet");
$("menuBtn").onclick = () => openSheet("menuSheet");
$("shareBtn").onclick = async () => {
  const url = joinUrl(S.code);
  if (navigator.share) { try { await navigator.share({ title: "Z-Arcade 같이 하자!", text: `방 코드 ${S.code}`, url }); } catch { /* 취소 */ } }
  else copyText(url);
};
$("copyBtn").onclick = () => copyText(joinUrl(S.code));
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); toast("링크를 복사했습니다"); }
  catch { prompt("아래 링크를 복사하세요", t); }
}
$("qualitySel").value = S.quality;
$("qualitySel").onchange = e => setQuality(e.target.value);
$("muteBtn").onclick = () => {
  S.muted = !S.muted;
  // 방장 스피커만 끄고 친구에게 가는 소리는 유지한다
  AudioTap.setHostMuted(S.muted);
  $("muteBtn").textContent = S.muted ? "내 소리 켜기" : "내 소리 끄기";
};
if (!fullscreenSupported()) $("fsBtn").classList.add("hidden"); // 아이폰 Safari 등
Vibe.bind($("vibeStick"), $("vibeBtn"), $("vibeNote"));
GamepadView.bind($("gpFull"), $("gpNote"));
$("fsBtn").onclick = () => { toggleFullscreen(); closeSheets(); };

// 참가자 입력 신호가 1초 넘게 끊기면(앱 멈춤, 통신 끊김) 그 자리 버튼을 모두 뗀다
setInterval(() => {
  if (!S.started) return;
  const now = performance.now();
  for (let i = 1; i < 4; i++) {
    const g = S.slots[i];
    if (!g || g._gone) continue;
    if ((rawMask[i] || wantMask[i] || S.prevMask[i]) && now - (g.lastIn || 0) > INPUT_TIMEOUT) applyMask(i, 0);
  }
}, 250);
$("restartBtn").onclick = () => {
  const gm = window.EJS_emulator && window.EJS_emulator.gameManager;
  if (gm && confirm("게임을 처음부터 다시 시작할까요?")) { gm.restart(); closeSheets(); }
};
$("changeBtn").onclick = () => {
  if (!confirm("지금 게임을 끝내고 목록으로 돌아갈까요? (방 코드는 유지됩니다)")) return;
  for (const g of allGuests()) safeSend(g.conn, { t: "host-changing" });
  setTimeout(() => { location.href = "host.html"; }, 200);
};
window.addEventListener("pagehide", () => {
  for (const g of allGuests()) safeSend(g.conn, { t: "host-changing" });
});

// 방장 화면이 가려지면 게임이 멈춘다는 안내
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  if (S.started) toast("방장 화면이 꺼지거나 다른 앱으로 가면 게임이 잠시 멈춥니다");
});

// ───────────────────────── 7. 시작 ─────────────────────────
(async () => {
  // 개발 시험용: localhost 에서만 ?rom=/dev-roms/파일&system=기종 으로 바로 실행
  const devRom = params.get("rom");
  if (devRom && isLocalDev) {
    const res = await fetch(devRom);
    if (!res.ok) return alert("시험용 ROM 을 불러오지 못했습니다: " + devRom);
    const blob = await res.blob();
    const name = devRom.split("/").pop();
    const file = new File([blob], name);
    const entry = { id: "dev", fileName: name, system: params.get("system") || await guessSystemFile(file), size: blob.size };
    // &device=teamplayer|teamplayer2|wayplay|jcart : 목록에 없는 ROM(4인 시험 ROM 등)을 4인 어댑터로 시험
    const device = params.get("device");
    if (device) (GAMES_4P[entry.system] = GAMES_4P[entry.system] || {})[fileBase(name)] = { title: name, players: 4, device: device === "jcart" ? undefined : device };
    startGame(entry, file);
    return;
  }
  renderLibrary();
})();
