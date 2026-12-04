// 참가자 화면: 방장에게 접속 → 화면·소리 받기 → 터치 패드 입력을 방장에게 보내기(자동 재연결 포함)
"use strict";

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);

const J = {
  code: null,
  name: "",
  // 기기(탭)별 식별자: 같은 탭에서 새로고침하면 유지되고, 다른 탭은 서로 다른 참가자로 취급한다
  cid: params.get("cid") || sessionStorage.getItem("zarcade.cid") || (() => { const c = randomId(8); sessionStorage.setItem("zarcade.cid", c); return c; })(),
  padKey: null,
  gotStream: false,
  welcomedAt: 0,
  lastVideoReq: 0,
  peer: null,
  conn: null,
  call: null,
  slot: null,
  layoutKey: null,
  pad: null,
  mask: 0,
  seq: 0,
  retryTimer: null,
  leaving: false,
  lastPong: 0,
};

// ───────── 참가 전 화면 ─────────
const hashCode = normalizeCode(decodeURIComponent(location.hash.slice(1)));
$("codeInput").value = hashCode || "";
$("nameInput").value = params.get("name") || localStorage.getItem("zarcade.name") || "";
$("codeInput").addEventListener("input", e => { e.target.value = normalizeCode(e.target.value); });

$("joinForm").addEventListener("submit", e => {
  e.preventDefault();
  const code = normalizeCode($("codeInput").value);
  if (code.length < 4) { toast("방 코드 4자리를 입력하세요"); return; }
  J.code = code;
  J.name = $("nameInput").value.trim().slice(0, 12);
  localStorage.setItem("zarcade.name", J.name);
  history.replaceState(null, "", "#" + code);
  startPlay();
});

// 시험용: ?autojoin=1 이면 바로 참가
if (params.get("autojoin") === "1" && hashCode) {
  J.code = hashCode;
  J.name = ($("nameInput").value || "").slice(0, 12);
  startPlay();
}

function startPlay() {
  $("joinView").classList.add("hidden");
  $("playView").classList.remove("hidden");
  enterFullscreen();
  WakeLock.init();
  // 사용자가 누른 직후라 소리 재생 허용을 미리 얻어 둔다
  const v = $("video");
  v.muted = false;
  v.play().catch(() => {});
  connect();
  setInterval(heartbeat, 200);
  setInterval(ping, 2000);
  setInterval(videoWatchdog, 2000);
}

// 데이터 연결은 살아 있는데 화면이 안 오거나 끊겼으면 방장에게 화면을 다시 요청한다
function videoWatchdog() {
  if (J.leaving || !J.conn || !J.conn.open || !J.welcomedAt) return;
  const noVideo = !J.call || !J.gotStream;
  if (noVideo && performance.now() - J.welcomedAt > 8000 && performance.now() - J.lastVideoReq > 6000) {
    J.lastVideoReq = performance.now();
    try { J.conn.send({ t: "need-video" }); } catch { /* 무시 */ }
  }
}

// ───────── 연결 ─────────
function showOverlay(text) {
  $("overlayText").textContent = text;
  $("overlay").classList.remove("hidden");
}
function hideOverlay() { $("overlay").classList.add("hidden"); }
function setNet(text, cls) { const n = $("netStatus"); n.textContent = text; n.className = "net " + (cls || ""); }

function ensurePeer() {
  return new Promise(resolve => {
    if (J.peer && !J.peer.destroyed) {
      if (J.peer.open) return resolve(J.peer);
      if (J.peer.disconnected) { try { J.peer.reconnect(); } catch { /* 무시 */ } }
      J.peer.once("open", () => resolve(J.peer));
      return;
    }
    const peer = new Peer(PEER_OPTIONS);
    J.peer = peer;
    peer.on("open", () => resolve(peer));
    peer.on("call", onCall);
    peer.on("disconnected", () => { if (!J.leaving) setTimeout(() => { if (!peer.destroyed && peer.disconnected) peer.reconnect(); }, 1500); });
    peer.on("error", err => {
      console.warn("Peer 오류", err.type, err);
      if (err.type === "peer-unavailable") {
        showOverlay(`방 ${J.code}을(를) 찾는 중… (방장 화면이 켜져 있는지 확인하세요)`);
        scheduleRetry(2500);
      } else if (["network", "server-error", "socket-error", "socket-closed"].includes(err.type)) {
        showOverlay("인터넷 연결을 확인하는 중…");
        scheduleRetry(3000);
      }
    });
  });
}

async function connect() {
  if (J.leaving) return;
  clearTimeout(J.retryTimer);
  showOverlay("방장에게 연결하는 중…");
  setNet("연결 중", "wait");
  const peer = await ensurePeer();
  if (J.conn) { try { J.conn.close(); } catch { /* 무시 */ } }
  J.welcomedAt = 0;
  const conn = peer.connect(PEER_PREFIX + J.code, { reliable: false, serialization: "json" });
  J.conn = conn;
  conn.on("open", () => {
    conn.send({ t: "hello", cid: J.cid, name: J.name });
    showOverlay("방장 화면을 기다리는 중…");
  });
  conn.on("data", onData);
  const lost = () => {
    if (J.conn !== conn || J.leaving) return;
    setNet("끊김", "bad");
    showOverlay("연결이 끊겼습니다. 다시 연결하는 중…");
    scheduleRetry(1500);
  };
  conn.on("close", lost);
  conn.on("error", lost);
  // 일정 시간 안에 열리지 않으면 다시 시도
  setTimeout(() => { if (J.conn === conn && !conn.open) { try { conn.close(); } catch { /* 무시 */ } lost(); } }, 12000);
}

function scheduleRetry(ms) {
  if (J.leaving) return;
  clearTimeout(J.retryTimer);
  J.retryTimer = setTimeout(connect, ms);
}

function onData(msg) {
  if (!msg || typeof msg !== "object") return;
  switch (msg.t) {
    case "welcome": {
      const slot = Number.isInteger(msg.slot) && msg.slot >= -1 && msg.slot <= 3 ? msg.slot : -1;
      const players = Number.isInteger(msg.players) ? Math.max(1, Math.min(4, msg.players)) : 4;
      J.slot = slot;
      J.welcomedAt = performance.now();
      const title = String(msg.title || "").slice(0, 60);
      $("gameTitle").textContent = title;
      document.title = "Z-Arcade · " + (title || "참가");
      const badge = $("slotBadge");
      if (slot > 0) {
        badge.textContent = (slot + 1) + "P";
        badge.style.setProperty("--pc", PLAYER_COLORS[slot]);
        badge.classList.remove("spect");
      } else {
        badge.textContent = "관전";
        badge.classList.add("spect");
      }
      const layoutKey = Object.prototype.hasOwnProperty.call(LAYOUTS, msg.layoutKey) ? msg.layoutKey : "arcade4";
      const startBits = Array.isArray(msg.startBits) ? msg.startBits.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < 16) : [RP.START];
      const selectLabel = String(msg.selectLabel || "SELECT").slice(0, 8);
      const startLabel = String(msg.startLabel || "START").slice(0, 8);
      // 배치·시작 버튼·글자가 하나라도 다르면 패드를 새로 만든다(이전 게임 입력은 모두 뗀다)
      const padKey = JSON.stringify([layoutKey, startBits, selectLabel, startLabel]);
      if (J.padKey !== padKey || !J.pad) {
        if (J.pad) J.pad.destroy();
        J.mask = 0;
        J.padKey = padKey;
        J.pad = createPad({
          root: $("pad"),
          layout: LAYOUTS[layoutKey],
          selectLabel, startLabel, startBits,
          onChange: m => { J.mask = m; sendInput(); },
        });
      }
      J.pad.setEnabled(slot > 0);
      if (slot <= 0) toast(`이 게임은 최대 ${players}인이라 관전으로 들어왔어요`, 3500);
      setNet("연결됨", "ok");
      break;
    }
    case "roster": {
      // 받은 값은 숫자만 골라 쓰고, 화면에는 textContent 로만 넣는다
      const box = $("roster");
      box.textContent = "";
      for (const r of Array.isArray(msg.roster) ? msg.roster.slice(0, 4) : []) {
        const s = Number(r && r.slot);
        if (!Number.isInteger(s) || s < 0 || s > 3) continue;
        const chip = document.createElement("span");
        chip.className = "chip" + (r.on ? " on" : "") + (s === J.slot ? " me" : "");
        chip.style.setProperty("--pc", PLAYER_COLORS[s]);
        chip.textContent = (s + 1) + "P";
        box.appendChild(chip);
      }
      const sp = Math.max(0, Math.min(99, Number(msg.spect) | 0));
      if (sp) {
        const chip = document.createElement("span");
        chip.className = "chip spect";
        chip.textContent = "관전 " + sp;
        box.appendChild(chip);
      }
      break;
    }
    case "full":
      J.leaving = true;
      showOverlay("방이 가득 찼습니다. 방장에게 확인해 주세요.");
      setNet("가득 참", "bad");
      break;
    case "pong": {
      const rtt = Math.round(performance.now() - msg.ts);
      J.lastPong = performance.now();
      setNet(rtt + "ms", rtt < 60 ? "ok" : rtt < 150 ? "wait" : "bad");
      break;
    }
    case "host-changing":
      // 게임이 바뀌므로 누르고 있던 입력을 모두 뗀다
      if (J.mask) { J.mask = 0; sendInput(); }
      showOverlay("방장이 게임을 바꾸는 중… 잠시 후 자동으로 다시 연결됩니다");
      break;
  }
}

function onCall(call) {
  // 지금 방의 방장이 건 화면 연결만 받는다
  if (call.peer !== PEER_PREFIX + J.code) { try { call.close(); } catch { /* 무시 */ } return; }
  if (J.call && J.call !== call) { try { J.call.close(); } catch { /* 무시 */ } }
  J.call = call;
  J.gotStream = false;
  call.answer(undefined, { sdpTransform: preferH264 });
  call.on("stream", stream => {
    if (J.call !== call) return;
    J.gotStream = true;
    const v = $("video");
    v.srcObject = stream;
    // 지연을 줄이기 위해 수신 버퍼를 최소로
    const pc = call.peerConnection;
    if (pc) for (const r of pc.getReceivers()) {
      try { r.playoutDelayHint = 0; } catch { /* 미지원 */ }
      try { if ("jitterBufferTarget" in r) r.jitterBufferTarget = 0; } catch { /* 미지원 */ }
    }
    v.muted = false;
    v.play().then(() => {
      $("soundBtn").classList.add("hidden");
    }).catch(() => {
      // 자동 재생 제한: 소리 없이 먼저 보여 주고, 버튼으로 소리 켜기
      v.muted = true;
      v.play().catch(() => {});
      $("soundBtn").classList.remove("hidden");
    });
    hideOverlay();
  });
  const dropped = () => {
    if (J.call !== call) return;
    J.call = null;
    J.gotStream = false;
    if (J.leaving) return;
    showOverlay("화면 연결이 끊겼습니다. 다시 연결하는 중…");
    // 데이터 연결이 살아 있으면 화면만 다시 요청한다
    J.lastVideoReq = performance.now();
    try { if (J.conn && J.conn.open) J.conn.send({ t: "need-video" }); } catch { /* 무시 */ }
  };
  call.on("close", dropped);
  call.on("error", dropped);
}

// ───────── 입력 송신 ─────────
function sendInput() {
  if (J.leaving || !J.conn || !J.conn.open || !(J.slot > 0)) return;
  try { J.conn.send({ t: "in", s: ++J.seq, m: J.mask }); } catch { /* 무시 */ }
}
function heartbeat() { sendInput(); } // 0.2초마다 현재 상태를 다시 보내 놓친 입력을 보정
function ping() {
  if (J.conn && J.conn.open) { try { J.conn.send({ t: "ping", ts: performance.now() }); } catch { /* 무시 */ } }
  // 6초 넘게 응답이 없으면 끊긴 것으로 보고 다시 연결
  if (J.lastPong && performance.now() - J.lastPong > 6000 && J.conn && J.conn.open) {
    J.lastPong = 0;
    try { J.conn.close(); } catch { /* 무시 */ }
  }
}

// ───────── 메뉴 ─────────
$("soundBtn").onclick = () => {
  const v = $("video");
  v.muted = false;
  v.play().catch(() => {});
  $("soundBtn").classList.add("hidden");
};
$("menuBtn").onclick = () => $("menuSheet").classList.remove("hidden");
document.querySelectorAll(".close-sheet").forEach(b => b.onclick = () => $("menuSheet").classList.add("hidden"));
$("menuSheet").addEventListener("click", e => { if (e.target.id === "menuSheet") $("menuSheet").classList.add("hidden"); });
$("fsBtn").onclick = () => { toggleFullscreen(); $("menuSheet").classList.add("hidden"); };
if (!fullscreenSupported()) $("fsBtn").classList.add("hidden");
Vibe.bind($("vibeStick"), $("vibeBtn"), $("vibeNote"));
$("sharpBtn").onclick = () => {
  const on = $("video").classList.toggle("sharp");
  $("sharpBtn").textContent = on ? "화면 부드럽게" : "화면 선명하게";
};
$("leaveBtn").onclick = () => {
  // 먼저 모든 버튼을 뗀 상태를 보내고, 그다음 입력 전송을 멈춘다
  J.mask = 0;
  sendInput();
  J.leaving = true;
  try { J.conn && J.conn.send({ t: "bye" }); } catch { /* 무시 */ }
  setTimeout(() => { try { J.peer && J.peer.destroy(); } catch { /* 무시 */ } location.href = "index.html"; }, 150);
};
window.addEventListener("pagehide", () => {
  J.mask = 0;
  sendInput();
  try { J.conn && J.conn.open && J.conn.send({ t: "bye" }); } catch { /* 무시 */ }
});
// 다른 앱에 갔다 돌아왔을 때 연결 상태 점검
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && J.code && !J.leaving && (!J.conn || !J.conn.open)) connect();
});
