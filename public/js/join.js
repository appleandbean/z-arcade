// 참가자 화면: 방장에게 접속 → 화면·소리 받기 → 터치 패드 입력을 방장에게 보내기(자동 재연결 포함)
"use strict";

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);

// 각자 실행 모드에서는 이 휴대폰의 에뮬레이터가 소리를 낸다. 브라우저가 소리를 막아 둔 채(suspended) 만들어질 수 있으므로
// EmulatorJS 가 만드는 AudioContext 를 기억해 두었다가, 화면을 만질 때(패드·버튼) 다시 켠다.
const EmuAudio = (() => {
  const list = [];
  for (const k of ["AudioContext", "webkitAudioContext"]) {
    const C = window[k];
    if (typeof C !== "function") continue;
    try { window[k] = class extends C { constructor(...a) { super(...a); list.push(this); } }; } catch { /* 무시 */ }
  }
  const resume = () => { for (const c of list) if (c.state === "suspended") c.resume().catch(() => {}); };
  // park: 영상으로 보는 동안(그리고 각자 실행 화면이 나오기 전) 에뮬레이터 소리를 0으로(영상 소리와 겹치지 않게).
  // 소리 장치를 멈추면(suspend) 안 된다: EmulatorJS 가 소리 출력에 맞춰 프레임을 돌려, 멈추면 에뮬레이터도 멈춘다(docs/netplay-phase5.md)
  let parked = false;
  const park = on => {
    parked = !!on;
    const e = window.EJS_emulator;
    try { if (e && typeof e.setVolume === "function") e.setVolume(parked ? 0 : (e.volume || 0.6)); } catch { /* 무시 */ }
    if (!parked) resume();
  };
  for (const ev of ["pointerdown", "touchstart", "keydown"]) document.addEventListener(ev, resume, { capture: true, passive: true });
  return { resume, park, parked: () => parked, blocked: () => list.some(c => c.state === "suspended") };
})();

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
  peerOpts: null,
  iceFails: 0,
  conn: null,
  call: null,
  slot: null,
  players: 4,
  seatSelect: false, // 오락실 게임: 자리를 직접 고를 수 있다
  roster: [],        // 방장이 보내 준 자리 목록(자리 고르기 창 표시용)
  ep: 0,             // 방장이 준 자리 번호(입력에 붙여 보냄). 연결할 때마다 0으로
  rv: 0,             // 마지막으로 받은 자리 목록 순번. 연결할 때마다 0으로
  layoutKey: null,
  pad: null,
  mask: 0,
  turbo: { bits: 0, frames: 3 }, // 터보 버튼과 속도(방장에게 함께 보내면 방장이 프레임에 맞춰 연타한다)
  seq: 0,
  retryTimer: null,
  leaving: false,
  lastPong: 0,
  // 각자 실행 모드: hash(준비 중인 게임 파일), state(idle·loading·starting·ready·failed),
  // token(진행 중인 준비 작업 표시. 바뀌면 이전 작업은 멈춘다), xfer(진행 중인 파일 받기), started(에뮬레이터를 켰음)
  emu: { hash: null, key: null, state: "idle", token: null, xfer: null, started: false },
  // 연결 방식(넷플레이 5단계): 방장이 게임 중에 바꿀 수 있다. runGen·runRv: 마지막으로 받은 안내의 게임 회차와 번호(늦게 온 옛 안내를 거른다),
  // run: 마지막으로 받은 안내, hostRun: 방장의 지금 연결 방식("local" | "video"),
  // pref: 이 휴대폰의 선택("local" = 방이 각자 실행이면 따름, "video" = 각자 실행 방에서도 영상으로 봄. 휴대폰에 기억)
  runGen: null, runRv: -1, run: null, hostRun: "video", runLv: null,
  pref: (() => { try { return localStorage.getItem("zarcade.guestRun") === "video" ? "video" : "local"; } catch { return "local"; } })(),
  // 반응 속도(넷플레이 6단계, 각자 실행 중): auto = 지연이 크면 롤백, stable = 롤백 없음(입력이 방장 왕복만큼 늦음), fast = 롤백. 휴대폰에 기억
  speed: (() => { try { const v = localStorage.getItem("zarcade.speed"); return v === "stable" || v === "fast" ? v : "auto"; } catch { return "auto"; } })(),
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

// 각자 실행 중에 방장이 게임을 바꾸면 에뮬레이터를 새로 켜려고 페이지를 다시 연다(reloadForNewGame) → 바로 다시 참가
const rejoinCode = sessionStorage.getItem("zarcade.rejoin");
if (rejoinCode) sessionStorage.removeItem("zarcade.rejoin");
// 개발용: ?showemu=1 이면 영상 대신 이 휴대폰의 에뮬레이터 화면을 보여 준다
if (params.get("showemu") === "1") document.body.classList.add("emu-visible");

// 시험용: ?autojoin=1 이면 바로 참가
if ((params.get("autojoin") === "1" || (rejoinCode && rejoinCode === hashCode)) && hashCode) {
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
  if (LS.state === "live" || LS.state === "syncing") return; // 각자 실행: 화면은 이 휴대폰이 만든다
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

// 신호 서버로는 방장을 찾았는데 실제 연결(ICE)이 열리지 않은 횟수. 중계 서버가 없으면 안내를 띄운다.
function noDirectRoute() { return J.iceFails >= 2 && !turnReady(); }
const NO_DIRECT_MSG = "방장 휴대폰과 직접 연결이 안 되는 네트워크예요. 두 휴대폰을 같은 Wi‑Fi(손님용 Wi‑Fi 제외)에 연결해 보세요. 계속 다시 시도합니다…";

async function ensurePeer() {
  if (J.peer && !J.peer.destroyed) {
    if (J.peer.open) return J.peer;
    if (J.peer.disconnected) { try { J.peer.reconnect(); } catch { /* 무시 */ } }
    return new Promise(resolve => J.peer.once("open", () => resolve(J.peer)));
  }
  // 중계 서버 설정을 받는 동안 다시 불려도 Peer 는 하나만 만든다
  if (!J.peerOpts) J.peerOpts = peerOptions();
  const opts = await J.peerOpts;
  J.peerOpts = null;
  if (J.peer && !J.peer.destroyed) return ensurePeer();
  return new Promise(resolve => {
    const peer = new Peer(opts);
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
  showOverlay(noDirectRoute() ? NO_DIRECT_MSG : "방장에게 연결하는 중…");
  setNet("연결 중", "wait");
  const peer = await ensurePeer();
  if (J.leaving) return;
  if (J.conn) { try { J.conn.close(); } catch { /* 무시 */ } }
  J.welcomedAt = 0;
  J.ep = 0;
  J.rv = 0;
  const conn = peer.connect(PEER_PREFIX + J.code, { reliable: false, serialization: "json" });
  J.conn = conn;
  // 개발용(이 PC에서만, ?netlag=100): 게임 연결의 보내기·받기를 각각 절반씩 늦춰 왕복 지연을 흉내 낸다(롤백 시험용)
  const NETLAG = ["localhost", "127.0.0.1"].includes(location.hostname) ? Number(params.get("netlag")) || 0 : 0;
  if (NETLAG > 0) { const send = conn.send.bind(conn); conn.send = m => { setTimeout(() => { try { send(m); } catch { /* 무시 */ } }, NETLAG / 2); }; }
  const deliver = d => { if (J.conn === conn) onData(d); };
  const startedAt = performance.now();
  let opened = false, done = false;
  conn.on("open", () => {
    opened = true;
    // ?seat=2 처럼 주소로 자리를 정해 왔으면 그 자리를 먼저 부탁한다(비어 있지 않으면 들어가서 고른다)
    const want = Number(params.get("seat")) - 1;
    conn.send({ t: "hello", cid: J.cid, name: J.name, want: Number.isInteger(want) && want >= 0 && want < 4 ? want : -1 });
    showOverlay("방장 화면을 기다리는 중…");
  });
  conn.on("data", d => { if (NETLAG > 0) setTimeout(() => deliver(d), NETLAG / 2); else deliver(d); }); // 바꾼 뒤 닫히는 옛 연결의 늦은 메시지는 버린다
  const lost = () => {
    if (done || J.conn !== conn || J.leaving) return;
    done = true;
    // 방이 없을 때(peer-unavailable)는 곧바로 실패하므로, 한참 기다리다 못 연 경우만 직접 연결 실패로 센다
    if (!opened && peer.open && performance.now() - startedAt > 8000) J.iceFails++;
    if (LS.state === "live" || LS.state === "syncing") lsHalt();
    setNet("끊김", "bad");
    showOverlay(noDirectRoute() ? NO_DIRECT_MSG : "연결이 끊겼습니다. 다시 연결하는 중…");
    scheduleRetry(1500);
  };
  conn.on("close", lost);
  conn.on("error", lost);
  // 일정 시간 안에 열리지 않으면 다시 시도(중계를 거치면 조금 더 걸릴 수 있다)
  setTimeout(() => { if (J.conn === conn && !conn.open) { try { conn.close(); } catch { /* 무시 */ } lost(); } }, 15000);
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
      // 순서 보장이 없는 채널이라, 자리를 연달아 바꾸면 옛 welcome 이 늦게 올 수 있다 → 걸러 낸다
      const ep = Number.isInteger(msg.ep) && msg.ep >= 0 ? msg.ep : 0;
      if (ep < J.ep) break;
      J.ep = ep;
      const slot =Number.isInteger(msg.slot) && msg.slot >= -1 && msg.slot <= 3 ? msg.slot : -1;
      const players = Number.isInteger(msg.players) ? Math.max(1, Math.min(4, msg.players)) : 4;
      const prevSlot = J.slot;
      const moved = J.welcomedAt && Number.isInteger(prevSlot) && prevSlot !== slot;
      J.slot = slot;
      J.players = players;
      J.seatSelect = !!msg.seatSelect;
      J.welcomedAt = performance.now();
      J.iceFails = 0;
      const title = String(msg.title || "").slice(0, 60);
      $("gameTitle").textContent = title;
      document.title = "Z-Arcade · " + (title || "참가");
      const badge = $("slotBadge");
      if (slot >= 0) {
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
          onChange: m => { J.mask = m; sendInput(); rbOnInput(); },
        });
      }
      J.pad.setEnabled(slot >= 0);
      bindTurbo(layoutKey);
      onRunInfo(msg.run);
      $("seatBtn").classList.toggle("hidden", !J.seatSelect);
      if (msg.pick && J.seatSelect) openSeatPicker();
      else {
        closeSeatPicker();
        if (moved) toast(slot < 0 ? "관전으로 옮겼어요" : prevSlot < 0 ? `${slot + 1}P로 들어왔어요` : `${slot + 1}P 자리로 옮겼어요`);
        else if (slot < 0 && !J.seatSelect) toast(`이 게임은 최대 ${players}인이라 관전으로 들어왔어요`, 3500);
        else if (slot < 0 && !J.spectHinted) {
          J.spectHinted = true; // 관전 안내는 한 번만
          toast("관전 중이에요. 메뉴(☰)의 자리 바꾸기로 빈자리에 들어갈 수 있어요", 3500);
        }
      }
      setNet("연결됨", "ok");
      break;
    }
    case "seat-no":
      // 고른 자리를 다른 사람이 먼저 차지했거나 쓸 수 없음 → 이유를 알리고 다시 고르게 한다
      toast(String(msg.reason || "그 자리는 고를 수 없어요").slice(0, 60), 3000);
      if (J.seatSelect) openSeatPicker();
      break;
    case "roster": {
      // 늦게 도착한 옛 목록은 무시(순번이 없는 예전 방장 화면은 그대로 받는다)
      if (Number.isInteger(msg.rv)) {
        if (msg.rv < J.rv) break;
        J.rv = msg.rv;
      }
      // 받은 값은 숫자만 골라 쓰고, 화면에는 textContent 로만 넣는다
      const box = $("roster");
      box.textContent = "";
      J.roster = [];
      for (const r of Array.isArray(msg.roster) ? msg.roster.slice(0, 4) : []) {
        if (!r || typeof r !== "object") continue;
        const s = r.slot;
        if (!Number.isInteger(s) || s < 0 || s > 3 || J.roster.some(x => x.slot === s)) continue;
        J.roster.push({ slot: s, on: !!r.on, host: !!r.host, held: !!r.held, name: String(r.name || "").slice(0, 12) });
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
      if (!$("seatSheet").classList.contains("hidden")) renderSeatPicker();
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
      J.rtt = rtt;
      showNet();
      updateVideoDelay();
      break;
    }
    case "ls":
      lsReceive(msg);
      break;
    case "lh":
      lsHostHash(msg);
      break;
    case "run":
      // 방장이 게임 중에 연결 방식을 바꿈(또는 놓친 안내를 다시 보냄)
      if (J.welcomedAt) onRunInfo(msg.run);
      break;
    case "ls-stop":
      lsStopped(msg);
      break;
    case "host-changing":
      // 게임이 바뀌므로 누르고 있던 입력을 모두 뗀다
      if (J.mask) { J.mask = 0; sendInput(); }
      if (LS.state !== "failed") lsHalt(); // 각자 실행 중이면 멈춘다(같은 게임으로 다시 열리면 새로 맞춘다)
      // 받던 게임 파일은 멈춘다(방장이 다시 방을 열면 welcome 으로 새로 알려 준다)
      if (!J.emu.started) resetLocal();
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
  // 방장은 립싱크를 끄려고 영상과 소리를 서로 다른 스트림으로 보낸다 → 받은 트랙을 한 스트림으로 모아 재생
  const merged = new MediaStream();
  call.on("stream", stream => {
    if (J.call !== call) return;
    J.gotStream = true;
    const v = $("video");
    for (const t of stream.getTracks()) {
      for (const old of merged.getTracks()) if (old.kind === t.kind && old !== t) merged.removeTrack(old);
      if (!merged.getTracks().includes(t)) merged.addTrack(t);
    }
    if (v.srcObject !== merged) v.srcObject = merged;
    // 지연을 줄이기 위해 수신 버퍼를 최소로
    const pc = call.peerConnection;
    if (pc) for (const r of pc.getReceivers()) {
      try { r.playoutDelayHint = 0; } catch { /* 미지원 */ }
      try { if ("jitterBufferTarget" in r) r.jitterBufferTarget = 0; } catch { /* 미지원 */ }
    }
    v.muted = LS.state === "live"; // 각자 실행 중에는 이 휴대폰 에뮬레이터 소리만
    v.play().then(() => {
      $("soundBtn").classList.add("hidden");
    }).catch(() => {
      // 자동 재생 제한: 소리 없이 먼저 보여 주고, 버튼으로 소리 켜기
      v.muted = true;
      v.play().catch(() => {});
      $("soundBtn").classList.remove("hidden");
    });
    if (LS.state !== "live") hideOverlay();
  });
  const dropped = () => {
    if (J.call !== call) return;
    J.call = null;
    J.gotStream = false;
    if (J.leaving || LS.state === "live") return; // 각자 실행을 시작해 방장이 영상을 끊음
    showOverlay("화면 연결이 끊겼습니다. 다시 연결하는 중…");
    // 데이터 연결이 살아 있으면 화면만 다시 요청한다
    J.lastVideoReq = performance.now();
    try { if (J.conn && J.conn.open) J.conn.send({ t: "need-video" }); } catch { /* 무시 */ }
  };
  call.on("close", dropped);
  call.on("error", dropped);
}

// ───────── 각자 실행 모드(넷플레이 2단계) ─────────
// 방장이 '각자 실행'으로 게임을 시작하면, 자리에 앉은 참가자는 게임 파일을 받아(받아 둔 것이 있으면 그것을) 확인하고
// 방장과 같은 설정으로 에뮬레이터를 켠 뒤 0프레임에서 기다린다. 준비되면 방장 상태를 받아 함께 진행한다(아래 "각자 실행: 방장이 확정한 입력으로 진행").
const LOCAL_START_LIMIT = 60_000; // 에뮬레이터를 켜기 시작해서 이 시간 안에 준비되지 않으면 실패로 본다
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 방장이 welcome 에 넣어 보낸 연결 방식. 각자 실행이 아니거나 값이 올바르지 않으면 null
// 방장이 게임 중에 영상으로 바꿨어도 게임 정보는 함께 온다(mode: "video"). active: 지금 각자 실행인지
function parseRun(run) {
  if (!run || typeof run !== "object" || (run.mode !== "local" && run.mode !== "video") || run.hash === undefined) return null;
  const info = {
    active: run.mode === "local",
    hash: String(run.hash || ""),
    size: Number(run.size),
    name: String(run.name || "").slice(0, 128),
    system: normalizeSystem(String(run.system || "")),
    fp: String(run.fp || "").slice(0, 2000),
    gen: /^[A-Za-z0-9]{1,16}$/.test(String(run.gen || "")) ? String(run.gen) : null, // 게임 회차(상태 요청에 붙인다)
  };
  if (!RomShare.isHash(info.hash) || !Number.isInteger(info.size) || info.size <= 0 || info.size > RomShare.MAX_SIZE) return null;
  if (!info.name || /[\\/]/.test(info.name) || !LOCAL_RUN_SYSTEMS.includes(info.system)) return null;
  return info;
}

// 같은 게임인지는 파일 해시뿐 아니라 이름(EmulatorJS 게임 이름·치트 파일 이름에 쓰임)과 설정 지문까지 함께 본다
const runKey = info => `${info.hash}|${info.name}|${info.fp}`;

function onRunInfo(run) {
  // 게임 정보가 들어 있는데 형식이 틀린 안내는 받지 않은 것으로 한다(방장이 다시 보내게 번호도 올리지 않는다)
  if (run && typeof run === "object" && run.hash !== undefined && !parseRun(run)) return;
  // 늦게 도착한 옛 안내(같은 게임 회차 안에서 번호가 작으면)는 쓰지 않고, 마지막으로 받은 안내를 다시 적용한다
  // (자리 안내와 함께 온 옛 안내 때문에, 자리가 바뀐 뒤 최신 연결 방식을 적용하지 못하는 일이 없게). 번호가 없으면(옛 방장) 그대로 받는다
  if (run && typeof run === "object" && typeof run.gen === "string" && Number.isInteger(run.rv)) {
    if (run.gen === J.runGen && run.rv < J.runRv) run = J.run;
    else { J.runGen = run.gen; J.runRv = run.rv; }
  }
  J.run = run;
  const info = parseRun(run);
  const key = info && runKey(info);
  const wasRun = J.hostRun;
  J.hostRun = info && info.active ? "local" : "video";
  updateRunPref();
  // 방장이 각자 실행을 새로 켰다(영상을 거쳐 다시 켬. 사이의 영상 안내를 놓쳤어도 lv 로 안다):
  // 옛 맞추기는 방장이 이미 잊었으므로 버리고, 지난번에 따라가지 못해 영상으로 굳은 것도 새로 시도한다
  const lv = info && Number.isInteger(run.lv) ? run.lv : null;
  const newRound = J.hostRun === "local" && (wasRun !== "local" || (lv !== null && J.runLv !== null && lv !== J.runLv));
  if (lv !== null) J.runLv = lv;
  if (newRound) {
    if (LS.state === "live" || LS.state === "syncing") lsHalt(true);
    if (LS.state === "failed") lsReset();
  }
  // 이미 다른 게임으로 에뮬레이터를 켰다: EmulatorJS 는 한 페이지에서 한 번만 켤 수 있으므로 페이지를 새로 연다
  if (J.emu.started && key !== J.emu.key) return reloadForNewGame();
  if (J.emu.started) {
    // 같은 게임: (다시 연결된) 방장에게 지금 상태를 다시 알리고, 방장과 아직 맞추지 않았으면(새 연결·새 회차) 맞춘다.
    // 방장이 영상으로 바꿨거나 이 휴대폰이 영상을 골랐으면 각자 실행을 멈추고 영상으로 본다(에뮬레이터는 켜 둔 채로)
    J.emu.gen = info.gen;
    reportEmu(J.emu.state);
    if (!info.active || J.pref === "video") return lsOff();
    return lsEnsure();
  }
  const seated = Number.isInteger(J.slot) && J.slot >= 0;
  // 영상 모드이거나, 영상을 골랐거나, 받던 게임이 바뀌었거나, 관전으로 옮겼으면 받던 것을 멈춘다(관전은 받지 않는다. 자리에 앉으면 받는다)
  if (!info || !info.active || J.pref === "video" || !seated || (J.emu.key && J.emu.key !== key)) { resetLocal(); return; }
  if (J.emu.key === key && J.emu.state !== "failed") { J.emu.gen = info.gen; return reportEmu(J.emu.state); } // 받는 중이면 그대로(방장이 새로 열렸으면 새 회차로)
  // 처음이거나, 지난번에 실패했으면 다시 시도
  prepareLocal(info).catch(e => failLocal(J.emu.token, "게임을 준비하지 못했어요: " + (e && e.message ? e.message : e)));
}

// 진행 중인 준비 작업을 멈추고 처음 상태로(에뮬레이터를 켜기 전에만)
function resetLocal() {
  if (J.emu.started) return;
  if (J.emu.xfer) { try { J.emu.xfer.cancel(); } catch { /* 무시 */ } }
  J.emu = { hash: null, key: null, state: "idle", token: null, xfer: null, started: false };
  setRunBadge("");
}

async function prepareLocal(info) {
  resetLocal();
  const token = {};
  J.emu = { hash: info.hash, key: runKey(info), gen: info.gen, state: "loading", token, xfer: null, started: false };
  const alive = () => J.emu.token === token;
  // 방장과 같은 프리셋(인원, 4인 장치, 자동 리셋)으로 계산되는지 먼저 확인한다
  const game = resolveGameConfig({ system: info.system, fileName: info.name });
  if (emulatorFingerprint(game) !== info.fp) return failLocal(token, "방장과 Z-Arcade 버전이 달라요. 두 휴대폰 모두 새로고침해 주세요");
  reportEmu("loading");
  setRunBadge("게임 확인 중…");
  let blob = await RomShare.cache.get(info.hash, info.size);
  if (!alive()) return;
  if (!blob) {
    let lastErr = null;
    for (let attempt = 0; attempt < 3 && !blob; attempt++) {
      if (attempt) await sleep(2000);
      if (!alive()) return;
      try {
        const peer = await ensurePeer();
        if (!alive()) return;
        setRunBadge("게임 받는 중 0%");
        J.emu.xfer = RomShare.fetch(peer, PEER_PREFIX + J.code, info, {
          cid: J.cid,
          onProgress: p => { if (alive()) setRunBadge(`게임 받는 중 ${Math.floor(p * 100)}%`); },
        });
        blob = await J.emu.xfer.promise;
      } catch (e) {
        lastErr = e;
        console.warn("게임 파일 받기 실패", e);
      }
      if (!alive()) return;
      J.emu.xfer = null;
    }
    if (!blob) return failLocal(token, "게임 파일을 받지 못했어요" + (lastErr && lastErr.message ? `: ${lastErr.message}` : ""));
    await RomShare.cache.put(info.hash, blob, { name: info.name, system: info.system });
    if (!alive()) return;
  }
  startLocalEmu(info, game, blob, token);
}

function startLocalEmu(info, game, blob, token) {
  EmuAudio.park(true); // 각자 실행 화면이 나올 때(lsShowLocal) 켠다
  J.emu.state = "starting";
  J.emu.started = true;
  setRunBadge("게임 준비 중…");
  reportEmu("loading");
  const file = new File([blob], info.name);
  Object.assign(window, emulatorGlobals(game, file, { localRun: true }), {
    // 시간 제한(LOCAL_START_LIMIT)을 넘겨 실패로 알린 뒤에 늦게 켜져도 실제로 켜진 것이므로 준비 완료로 바로잡는다
    EJS_onGameStart: () => {
      if (J.emu.token !== token) return;
      clearTimeout(J.emu.startTimer);
      J.emu.state = "ready";
      if (EmuAudio.parked()) setTimeout(() => { if (EmuAudio.parked()) EmuAudio.park(true); }, 0); // 켜지며 EmulatorJS 가 음량을 되돌리므로 다시 0으로
      setRunBadge("각자 실행 준비됨", "ok");
      reportEmu("ready");
      lsEnsure();
    },
  });
  // 방장 상태를 불러오기 전에는 0프레임에서 기다린다(lsInput 이 null). 불러온 뒤에는 방장이 확정한 입력이 도착한 프레임까지 진행한다.
  // 엄격 모드: 입력을 넣지 못하면 넣을 때까지 기다리고, 프레임 명령(다시 시작)이 실패하면 멈추고 영상으로 돌린다
  NetSync.start({ inputFor: lsInput, onFrameEnd: lsFrameEnd, onLoad: lsLoaded, strict: true, onHalt: why => lsFail("게임 진행 중 오류가 나서 영상으로 바꿨어요(" + why + ")") });
  // 에뮬레이터는 한 페이지에서 한 번만 켤 수 있어, 켜기에 실패하면 이 페이지에서는 다시 시도하지 않는다(새로고침하면 다시 시도)
  J.emu.startTimer = setTimeout(() => failLocal(token, "이 휴대폰에서 게임을 켜지 못했어요. 새로고침하면 다시 시도합니다"), LOCAL_START_LIMIT);
  const s = document.createElement("script");
  s.src = "vendor/emulatorjs/loader.js";
  s.onerror = () => failLocal(token, "에뮬레이터를 불러오지 못했어요. 새로고침하면 다시 시도합니다");
  document.body.appendChild(s);
}

function failLocal(token, why) {
  if (J.emu.token !== token || J.emu.state === "failed") return;
  clearTimeout(J.emu.startTimer);
  J.emu.state = "failed";
  J.emu.xfer = null;
  setRunBadge("각자 실행 실패 · 영상으로 계속", "bad");
  toast(why, 4000);
  reportEmu("failed");
}

// 방장에게 준비 상태를 알린다. 순번(s)을 붙여, 순서 보장이 없는 채널에서 늦게 도착한 옛 보고를 방장이 버리게 한다
let emuSeq = 0;
function reportEmu(state) {
  if (state === "starting") state = "loading";
  if (!J.emu.hash || !["loading", "ready", "failed"].includes(state)) return;
  try { if (J.conn && J.conn.open) J.conn.send({ t: "emu", state, hash: J.emu.hash, s: ++emuSeq }); } catch { /* 무시 */ }
}

function setRunBadge(text, cls) {
  const b = $("runBadge");
  b.textContent = text || "";
  b.className = "run-badge" + (cls ? " " + cls : "") + (text ? "" : " hidden");
}

// 방장이 다른 게임으로 바꿨는데 이 페이지의 에뮬레이터는 이미 켜져 있다 → 같은 방에 다시 참가하도록 표시하고 새로 연다.
// 자리는 방장이 60초 동안 맡아 두므로 같은 자리로 돌아간다.
function reloadForNewGame() {
  if (J.reloading) return;
  J.reloading = true;
  J.emu.token = null; // 새로 열기 직전에 늦게 오는 시작 알림이 옛 게임 상태를 보고하지 않게
  J.mask = 0;
  sendInput();
  J.leaving = true;
  try { sessionStorage.setItem("zarcade.rejoin", J.code); } catch { /* 무시 */ }
  try { if (J.conn && J.conn.open) J.conn.send({ t: "bye" }); } catch { /* 무시 */ }
  showOverlay("새 게임을 준비하는 중…");
  setTimeout(() => location.reload(), 200);
}

// ───────── 각자 실행: 방장이 확정한 입력으로 진행(넷플레이 3단계, js/lockstep.js) ─────────
// 게임이 준비되면 방장에게 상태를 받아 불러오고, 그 뒤로는 방장이 보내 주는 프레임별 확정 입력이 도착한 만큼만 진행한다.
// 화면·소리는 이 휴대폰의 에뮬레이터가 만든다(방장은 영상을 끊는다). 내 버튼은 지금처럼 방장에게 보내고,
// 방장이 확정해 돌려준 입력으로 진행하므로 모든 휴대폰이 같은 결과를 낸다.
const LS_RING = 2048;     // 받은 확정 입력을 보관하는 프레임 수(방장의 입력 기록 1024 + 한 번에 받는 240 보다 넉넉히)
const LS_CUSHION = 2;     // 입력이 바닥나 멈췄으면 이만큼 모일 때까지 기다렸다 진행(도착 간격이 흔들려도 덜 끊기게)
// 받아 둔 프레임(뒤처짐)이 FF_ON 보다 많거나, LS_CUSHION + 1 보다 많은 채로 FF_HOLD 프레임(약 0.5초) 넘게 이어지면 빨리 감기로 따라잡고,
// LS_CUSHION 이하가 되면 멈춘다. 그냥 두면 한 번 생긴 뒤처짐이 그대로 남아 그만큼 늦게 보이기 때문이다.
// 빨리 감기를 FF_MAX 프레임(약 2초) 해도 줄지 않으면 이 휴대폰이 더 빨리 돌 수 없는 것이므로 끄고 FF_COOL 프레임(약 5초) 쉰다
// (빨리 감기 중에는 소리도 빨라지므로 계속 켜 두지 않는다. 계속 뒤처지면 방장이 멈추고 다시 맞추거나 영상으로 돌린다).
const FF_ON = 8, FF_HOLD = 30, FF_RATIO = 4, FF_MAX = 120, FF_COOL = 300;
// 빨리 감기로도 줄지 않는 뒤처짐이 LS_SOFT_BACKLOG 프레임 넘게 LS_SOFT_MS 동안 이어지면, 화면은 그대로 둔 채 방장 상태를 다시 받아
// 지금 프레임으로 건너뛴다(방장은 그동안 잠깐 멈춘다). 너무 잦지 않게 LS_SOFT_GAP 에 한 번까지.
const LS_SOFT_BACKLOG = 12, LS_SOFT_MS = 3000, LS_SOFT_GAP = 20000;
const LS_SYNC_LIMIT = 20000; // 맞추기 한 번(중개 서버 연결 기다리기 포함)의 마감 시간
const LS_RETRY_RESET = 60000; // 이만큼 문제없이 진행하면 다시 맞춘 횟수를 처음으로(잠깐씩 다른 앱에 다녀와도 영상으로 굳지 않게)
const LS_MAX_RETRY = 3;   // 맞추기 실패·뒤처짐으로 다시 맞추는 최대 횟수(넘으면 이 게임에서는 영상으로)
// 상태를 불러오기 전에 이 휴대폰 코어가 마지막 부팅·다시 시작 뒤 돌았어야 하는 프레임 수(방장의 LS_SETTLE 과 같은 값).
// 모자라면 빈 입력으로 마저 돌린 뒤 불러온다. 한 프레임도 돌지 않은 코어나, 다시 시작하고 몇 프레임 만에 멈춘 코어에
// 상태를 불러오면 상태에 담기지 않는 코어 내부 값이 달라 방장과 결과가 크게 갈라졌다(docs/netplay-phase3.md, netplay-phase4.md).
const LS_SETTLE = 120;
// 디싱크 감지(4단계): Lockstep.HASH_EVERY 프레임마다 내 상태 해시를 만들어 방장이 보낸 같은 프레임의 해시와 비교하고,
// 크게 다르면(Lockstep.compareHashes) 화면은 그대로 둔 채 방장 상태를 다시 받는다. 다시 맞춘 직후에는 LS_DESYNC_GAP 동안
// 또 맞추지 않고, LS_DESYNC_WINDOW 안에 LS_DESYNC_MAX 번을 넘게 어긋나면 이 게임은 각자 실행이 맞지 않는 것으로 보고 영상으로 돌린다.
const LS_DESYNC_GAP = 10000, LS_DESYNC_MAX = 5, LS_DESYNC_WINDOW = 120000;
const LS_HASH_KEEP = 8;   // 비교를 기다리며 보관하는 해시 수(내 것·방장 것 각각)
const LS = {
  state: "off",           // off: 맞추지 않음, syncing: 상태 받는 중, live: 진행 중, failed: 이 게임에서는 영상으로
  id: 0,                  // 방장이 정한 맞추기 번호(확정 입력 메시지에 붙어 온다)
  F: 0,                   // 불러온 상태의 프레임
  gen: null,              // 맞춘 게임 회차
  conn: null,             // 맞출 때의 방장 연결(다시 연결되면 방장이 잊으므로 다시 맞춘다)
  xfer: null, token: null,
  rxF: new Int32Array(LS_RING).fill(-1), // 칸마다 들어 있는 프레임 번호
  rx: new Uint16Array(LS_RING * 4),      // 프레임별 확정 입력 4자리
  top: -1,                // 빠짐없이 받은 마지막 프레임
  starving: true,         // 입력이 바닥나 기다리는 중
  ff: false,              // 빨리 감기 중
  over: 0,                // 뒤처짐이 쌓인 채로 이어진 프레임 수
  ffFrames: 0,            // 이번 빨리 감기로 진행한 프레임 수
  ffCool: 0,              // 이 프레임 전에는 빨리 감기를 다시 켜지 않는다
  lagSince: 0,            // 뒤처짐이 LS_SOFT_BACKLOG 를 넘기 시작한 시각(0 = 넘지 않음)
  lastSoft: 0,            // 마지막으로 다시 받아 건너뛴 시각
  seen: new Set(),        // 이미 예약한 명령 번호
  lastAck: 0, ackTimer: null, retries: 0,
  loaded: false,          // 상태를 한 번이라도 불러옴(그 전에는 미리 돌리기를 한다)
  ready: false,           // 이번 맞추기의 상태를 실제로 다 불러옴(NetSync onLoad). 그 뒤에만 방장에게 알린다
  att: 0,                 // 맞추기 시도 번호(방장에게 보내, 늦게 도착한 옛 시도의 그만둠 알림을 가려내게 한다)
  liveAt: 0,              // 진행을 시작한 시각
  deadline: null,         // 맞추기 마감 타이머
  myH: new Map(),         // 프레임 → 내 상태 해시(방장 해시를 기다리는 중)
  hostH: new Map(),       // 프레임 → 방장 상태 해시(내 해시를 기다리는 중)
  hf: -1,                 // 받은 마지막 방장 해시 프레임(방장에게 알려 다시 보내지 않게)
  cmps: [],               // 최근 비교 결과 [프레임, 다른 조각 수, 조각 수](확인용)
  lastDesync: -1e9,       // 마지막으로 어긋남을 감지해 다시 맞춘 시각(처음에는 아주 오래전: 페이지를 연 직후의 감지도 버리지 않게)
  desyncAt: [],           // 최근 어긋남 감지 시각들
  ran: 0,                 // 이 코어가 실제로 진행한 프레임 수(불러오기와 무관하게 계속 센다)
  resetRan: 0,            // 마지막 부팅·다시 시작 때의 ran
  restartAt: -1,          // 받은 다시 시작 명령 중 가장 늦은 프레임(롤백은 그 뒤 자리 잡을 때까지 켜지 않는다)
  settleWait: null,       // 코어가 자리 잡기를 기다리는 맞추기(자리 잡으면 부른다)
};
// 마지막 부팅·다시 시작 뒤 코어가 LS_SETTLE 프레임 넘게 돌았는지
const lsSettled = () => LS.ran - LS.resetRan >= LS_SETTLE;

// 상태를 받아야 하면 받는다(게임 준비 완료, 방장에게 새로 연결, 새 게임 회차)
function lsEnsure() {
  if (J.emu.state !== "ready" || !J.emu.gen || LS.state === "failed" || LS.state === "syncing") return;
  if (J.hostRun !== "local" || J.pref === "video") return; // 방장이 영상으로 바꿨거나 이 휴대폰이 영상을 골랐다
  if (LS.state === "live" && LS.gen === J.emu.gen && LS.conn === J.conn) return;
  if (!J.conn || !J.conn.open || !J.welcomedAt) return;
  if (!lsSettled()) return; // 빈 입력으로 마저 돌리고(lsInput), 자리 잡으면 lsFrameEnd 가 다시 부른다
  lsSync();
}

// soft: 각자 실행 중에 뒤처짐을 없애려고 다시 받는 경우(화면은 이 휴대폰 화면을 그대로 둔다)
async function lsSync(soft) {
  lsHalt(soft);
  const token = {};
  LS.token = token;
  LS.state = "syncing";
  const att = ++LS.att;
  if (!soft) setRunBadge("방장 게임에 맞추는 중…");
  const gen = J.emu.gen, conn = J.conn;
  // 마감: 중개 서버 연결을 기다리거나 방장이 프레임 경계에 오지 않아 끝없이 기다리지 않게
  const deadline = new Promise((_, rej) => { LS.deadline = setTimeout(() => rej(new Error("시간이 너무 오래 걸려요")), LS_SYNC_LIMIT); });
  try {
    // 방금 다시 시작한 코어면 자리 잡을 때까지 빈 입력으로 돌린 뒤 상태를 받는다(방장이 그사이 멈춰 기다리지 않게 요청 전에)
    if (!lsSettled()) {
      await Promise.race([new Promise(res => { LS.settleWait = res; }), deadline]);
      if (LS.token !== token) return;
    }
    const peer = await Promise.race([ensurePeer(), deadline]);
    if (LS.token !== token) return;
    LS.xfer = Lockstep.fetchState(peer, PEER_PREFIX + J.code, { gen, att }, { cid: J.cid });
    const st = await Promise.race([LS.xfer.promise, deadline]);
    clearTimeout(LS.deadline);
    LS.xfer = null;
    if (LS.token !== token) return;
    // 받는 사이 방장과 다시 연결됐거나 게임 회차가 바뀌었으면 방장이 이 상태를 잊었으므로 다시 받는다
    if (J.conn !== conn || J.emu.gen !== gen) { LS.state = "off"; LS.token = null; return lsEnsure(); }
    if (!NetSync.loadState(st.bytes, st.f)) throw new Error("상태를 불러오지 못했어요");
    LS.loaded = true;
    LS.rxF.fill(-1);
    LS.seen.clear();
    LS.myH.clear();
    LS.hostH.clear();
    LS.hf = -1; // 방장도 이 맞추기 번호로는 아무 해시도 보내지 않은 것으로 안다
    LS.restartAt = -1; // 상태와 함께 오는 명령으로 다시 정한다
    // 확정 입력은 지금부터 받아 둔다. 방장에게 알리고 화면을 바꾸는 것은 불러오기 루프가 실제로 끝난 뒤(lsLoaded)
    Object.assign(LS, { id: st.id, F: st.f, gen, conn, top: st.f - 1, starving: true, over: 0, ffCool: 0, lagSince: 0, ready: false, state: "live" });
    for (const c of st.cmds) lsSchedule(c);
  } catch (e) {
    clearTimeout(LS.deadline);
    if (LS.token !== token) return;
    if (LS.xfer) { try { LS.xfer.cancel(); } catch { /* 무시 */ } }
    LS.xfer = null;
    LS.settleWait = null; // 자리 잡기를 기다리다 마감됐으면, 자리 잡을 때 lsFrameEnd 가 새로 맞추기를 부르게
    LS.state = "off";
    LS.token = null;
    console.warn("방장 게임에 맞추지 못함", e);
    lsShowLocal(false);
    // 방장이 이 휴대폰을 각자 실행 중으로 알고 영상을 보내지 않을 수 있으므로 알린다(새 맞추기 번호는 모르므로 시도 번호로)
    try { if (J.conn && J.conn.open) J.conn.send({ t: "ls-quit", att }); } catch { /* 무시 */ }
    if (++LS.retries > LS_MAX_RETRY) return lsFail("방장 게임에 맞추지 못해 영상으로 봅니다" + (e && e.message ? `: ${e.message}` : ""));
    setRunBadge("다시 맞추는 중…");
    setTimeout(lsEnsure, 3500); // 방장은 한 참가자의 맞추기를 3초에 한 번까지 받는다
  }
}

// NetSync: 상태 불러오기 루프가 끝남 → 이제 이 상태로 진행한다. 방장에게 알리고(방장은 멈춤을 풀고 영상을 끊는다) 화면을 바꾼다
function lsLoaded() {
  if (LS.state !== "live" || LS.ready) return;
  LS.ready = true;
  LS.liveAt = performance.now();
  lsShowLocal(true);
  lsAck(true);
}

// 진행을 멈춘다(받은 확정 입력은 버리고 영상으로). 다시 맞추면 이어 간다. keepView: 화면을 바꾸지 않는다(곧바로 다시 맞출 때)
function lsHalt(keepView) {
  if (LS.xfer) { try { LS.xfer.cancel(); } catch { /* 무시 */ } LS.xfer = null; }
  clearTimeout(LS.deadline);
  LS.token = null;
  LS.settleWait = null;
  LS.ready = false;
  if (LS.state !== "failed") LS.state = "off";
  rbOff();
  lsSetFF(false);
  if (!keepView) lsShowLocal(false);
}

// 이 게임에서는 각자 실행을 그만두고 영상으로 본다(방장에게 알려 영상을 다시 받는다)
function lsFail(why) {
  if (LS.state === "failed") return;
  const id = LS.id, att = LS.att;
  lsHalt();
  LS.state = "failed";
  try { if (J.conn && J.conn.open) J.conn.send({ t: "ls-quit", id, att }); } catch { /* 무시 */ }
  setRunBadge("각자 실행 멈춤 · 영상으로 계속", "bad");
  toast(why, 4000);
}

// 각자 실행을 그만두고 영상으로 본다(방장이 영상으로 바꿨거나 이 휴대폰이 영상을 골랐을 때. 실패로 세지 않는다).
// 방장이 아직 이 휴대폰을 각자 실행으로 알고 있으면 영상을 다시 걸도록 알린다
function lsOff() {
  if (LS.state === "live" || LS.state === "syncing") {
    const id = LS.id, att = LS.att;
    lsHalt();
    try { if (J.conn && J.conn.open) J.conn.send({ t: "ls-quit", id, att }); } catch { /* 무시 */ }
  }
  if (J.emu.state === "ready") setRunBadge(J.pref === "video" ? "영상으로 보는 중" : "", "ok");
}
// 영상으로 굳은 각자 실행을 처음 상태로(다시 시도할 수 있게)
function lsReset() {
  if (LS.state === "failed") LS.state = "off";
  LS.retries = 0;
  LS.desyncAt = [];
  setRunBadge("");
}

function lsShowLocal(on) {
  const was = document.body.classList.contains("local-live");
  document.body.classList.toggle("local-live", on);
  setTimeout(showNet, 0); // 지연 표시도 바로 바꾼다(LS.state 가 바뀐 뒤에)
  if (on) {
    $("video").muted = true; // 영상이 잠시 더 와도 소리가 겹치지 않게(방장이 곧 끊는다)
    hideOverlay();
    setRunBadge("각자 실행 중", "ok");
    EmuAudio.park(false);
  } else if (was) {
    EmuAudio.park(true);
    if (LS.state !== "failed") setRunBadge(J.emu.state === "ready" ? "각자 실행 준비됨" : "", "ok");
    // 영상으로 돌아감: 이미 받고 있던 영상이 있으면 소리를 되살린다(각자 실행 중에 도착한 영상은 음소거해 두었다)
    if (J.gotStream) {
      const v = $("video");
      v.muted = false;
      v.play().then(() => $("soundBtn").classList.add("hidden")).catch(() => { v.muted = true; v.play().catch(() => {}); $("soundBtn").classList.remove("hidden"); });
      hideOverlay();
    }
  }
}

// 지금 바로 진행을 멈추고(다음 프레임부터 입력을 주지 않는다) 곧이어 방장 상태를 다시 받는다.
// 프레임 훅이나 메시지 처리 도중에도 부를 수 있다(맞추기는 바로 다음에 시작하고, 그사이 다른 맞추기가 시작됐으면 그대로 둔다)
function lsResyncNow() {
  lsHalt(true);
  const att = LS.att;
  setTimeout(() => { if (LS.state === "off" && LS.att === att && !LS.token) lsSync(true); }, 0);
}

// 방장이 보낸 프레임 지정 명령을 그 프레임 직전에 실행하도록 예약한다
function lsSchedule(c) {
  if (LS.state !== "live") return; // 멈췄거나 다시 받는 중: 명령은 상태와 함께 다시 온다
  if (LS.seen.has(c.id)) return;
  LS.seen.add(c.id);
  if (c.k === "restart" && c.f > LS.restartAt) LS.restartAt = c.f;
  if (RB.on) {
    // 롤백 중: 다시 시작 직후의 상태는 불러오면 갈라지므로 롤백을 그만둔다. 그만두기(앞서간 만큼 기다림)를 마치기 전에
    // 그 프레임에 닿을 수 있으면(이미 지나 예측 진행했을 수도 있다) 바로 멈추고 방장 상태를 다시 받는다
    // (방장은 다시 시작 뒤 자리 잡은 상태를 보낸다. 같은 메시지의 확정 입력도 받지 않는다)
    if (c.f <= NetSync.next() + RB.W + 2) { RB.why = "다시 시작 명령(다시 받기)"; lsResyncNow(); return; }
    rbExit("다시 시작 명령");
  }
  // 이미 지난 프레임의 명령이면 방장과 다른 흐름이 된다 → 멈추고 영상으로
  if (c.f < NetSync.next()) return lsFail("방장 명령이 늦게 도착해 영상으로 바꿨어요");
  // 이 맞추기 번호로 진행 중일 때만 실행한다(멈춘 뒤 자리 잡기로 빈 입력 진행하는 동안 옛 명령이 실행되지 않게)
  const id = LS.id;
  NetSync.at(c.f, () => {
    if (LS.state !== "live" || LS.id !== id) return;
    if (c.k === "restart") { window.EJS_emulator.gameManager.restart(); LS.resetRan = LS.ran; }
  });
}

// 방장 → {t:"ls", id, a: 첫 프레임, r: 입력 묶음, c: 명령}
function lsReceive(msg) {
  if (LS.state !== "live" || msg.id !== LS.id) return;
  if (RB.on && Number.isInteger(msg.sl)) { RB.sl = msg.sl; RB.slAt = performance.now(); }
  const cmds = Lockstep.parseCommands(msg.c);
  if (!cmds) return; // 명령 목록이 틀린 메시지는 통째로 버린다(일부 명령만 받고 진행하지 않게)
  // 명령을 먼저 예약한다(그 프레임의 입력이 같은 메시지로 오므로, 입력보다 늦게 예약되는 일이 없게)
  for (const c of cmds) if (c.f > LS.F) lsSchedule(c);
  if (LS.state !== "live") return;
  const top0 = LS.top;
  // 아직 진행하지 않은 프레임의 칸은 덮어쓰지 않는다(이 휴대폰이 멈춘 사이 계속 받아도). 넘치는 프레임은 버리고, 뒤처짐은 방장이 따진다
  const limit = NetSync.next() + LS_RING;
  const ok = Lockstep.decodeRuns(msg.a, msg.r, (f, a, b, c, d) => {
    if (f <= LS.top || f >= limit) return;
    const k = f % LS_RING;
    LS.rxF[k] = f;
    LS.rx[k * 4] = a; LS.rx[k * 4 + 1] = b; LS.rx[k * 4 + 2] = c; LS.rx[k * 4 + 3] = d;
  });
  if (!ok) return;
  while (LS.rxF[(LS.top + 1) % LS_RING] === LS.top + 1) LS.top++;
  if (LS.top !== top0) lsAck(false);
}

// 빠짐없이 받은 마지막 프레임을 방장에게 알린다(방장은 그다음부터 다시 보낸다). 너무 잦지 않게 30ms 에 한 번까지
function lsAck(force) {
  if (LS.state !== "live" || !LS.ready) return;
  const now = performance.now();
  if (!force && now - LS.lastAck < 30) {
    if (!LS.ackTimer) LS.ackTimer = setTimeout(() => { LS.ackTimer = null; lsAck(true); }, 30);
    return;
  }
  LS.lastAck = now;
  // x: 다음에 진행할 프레임(방장이 이 휴대폰이 실제로 얼마나 뒤처졌는지 본다)
  try { if (J.conn && J.conn.open) J.conn.send({ t: "la", id: LS.id, f: LS.top, x: NetSync.frame(), live: 1, hf: LS.hf }); } catch { /* 무시 */ }
}

// ───────── 디싱크 감지(4단계) ─────────
// 방장 → {t:"lh", id, f, s, bs, h}: 방장이 프레임 f 직전에 만든 상태 해시
function lsHostHash(msg) {
  if (LS.state !== "live" || msg.id !== LS.id || !Number.isInteger(msg.f) || msg.f <= LS.F) return;
  const h = { s: msg.s, bs: msg.bs, h: msg.h };
  if (!Lockstep.validHashes(h)) return; // 틀린 해시는 받았다고 알리지 않는다(방장이 다시 보낸다)
  if (msg.f > LS.hf) LS.hf = msg.f;
  if (LS.hostH.has(msg.f)) return;
  LS.hostH.set(msg.f, h);
  lsTrimHashes(LS.hostH);
  lsCompare(msg.f);
}
// 프레임 f 직전의 내 상태 해시(lsFrameEnd 가 방장과 같은 경계에서 부른다)
function lsHashAt(f) {
  let bytes = null;
  try { bytes = window.EJS_emulator.gameManager.getState(); } catch (e) { console.warn("해시용 상태 저장 실패", e); }
  if (!bytes || !bytes.length) return;
  LS.myH.set(f, Lockstep.blockHashes(bytes));
  lsTrimHashes(LS.myH);
  lsCompare(f);
}
function lsTrimHashes(map) {
  const old = NetSync.frame() - LS_HASH_KEEP * Lockstep.HASH_EVERY;
  for (const k of [...map.keys()]) if (k < old) map.delete(k);
  while (map.size > LS_HASH_KEEP) map.delete(Math.min(...map.keys()));
}
function lsCompare(f) {
  const a = LS.myH.get(f), b = LS.hostH.get(f);
  if (!a || !b) return;
  LS.myH.delete(f);
  LS.hostH.delete(f);
  const r = Lockstep.compareHashes(a, b);
  LS.cmps.push([f, r.d, r.n]);
  if (LS.cmps.length > 30) LS.cmps.shift();
  if (r.bad) lsDesync(f, r);
}
function lsDesync(f, r) {
  const now = performance.now();
  if (now - LS.lastDesync < LS_DESYNC_GAP) return; // 방금 다시 맞췄다: 다음 비교에서 다시 본다
  LS.lastDesync = now;
  LS.desyncAt = LS.desyncAt.filter(t => now - t < LS_DESYNC_WINDOW);
  LS.desyncAt.push(now);
  console.warn(`방장 게임과 어긋남: 프레임 ${f}, 다른 조각 ${r.d}/${r.n}`);
  try { if (J.conn && J.conn.open) J.conn.send({ t: "ls-desync", id: LS.id, f, d: r.d, n: r.n }); } catch { /* 무시 */ }
  // 프레임 처리 중일 수 있으므로 바로 다음에
  // (그사이 다른 일로 새로 맞췄으면 그 맞추기를 건드리지 않는다)
  const id = LS.id, still = () => LS.state === "live" && LS.id === id;
  if (LS.desyncAt.length > LS_DESYNC_MAX) setTimeout(() => { if (still()) lsFail("방장 게임과 자꾸 어긋나 영상으로 봅니다"); }, 0);
  else setTimeout(() => { if (still()) lsSync(true); }, 0);
}

// NetSync: 프레임 f 의 확정 입력. 아직 도착하지 않았으면 null(그 프레임을 진행하지 않고 기다림)
function lsInput(f) {
  // 진행 중이 아니면 멈춰 있되, 코어가 아직 자리 잡지 않았으면 빈 입력으로 돌린다(상태를 불러오기 전 준비)
  if (LS.state !== "live") return lsSettled() ? null : [0, 0, 0, 0];
  if (RB.on) return rbInput(f); // 롤백: 확정 입력을 기다리지 않고 앞서 진행
  if (f > LS.top) { LS.starving = true; return null; }
  if (LS.starving && LS.top - f + 1 < LS_CUSHION) return null;
  LS.starving = false;
  const k = f % LS_RING;
  if (LS.rxF[k] !== f) return null;
  return [LS.rx[k * 4], LS.rx[k * 4 + 1], LS.rx[k * 4 + 2], LS.rx[k * 4 + 3]];
}

// 프레임을 하나 진행할 때마다: 받아 둔 프레임이 쌓였으면 빨리 감기로 따라잡는다(빨리 감기도 루프 한 번에 한 프레임이라 세기는 그대로)
function lsFrameEnd(frame) {
  LS.ran++;
  if (LS.state !== "live" && LS.ran - LS.resetRan === LS_SETTLE) {
    if (LS.settleWait) { const w = LS.settleWait; LS.settleWait = null; w(); } // 기다리던 맞추기를 잇는다
    if (LS.state === "off") setTimeout(lsEnsure, 0); // 기다리던 맞추기가 없으면 새로(lsEnsure 가 필요한지 따진다)
  }
  if (LS.state !== "live") return lsSetFF(false);
  if (RB.on) {
    // 롤백 중: 원래 루프 시간을 재고(W 정하기), 해시는 확정 상태를 저장할 때 만든다(rbSaveConf). 빨리 감기로 따라잡기는 하지 않는다
    if (RB.natT0) { RB.tNat.push(performance.now() - RB.natT0); RB.natT0 = 0; if (RB.tNat.length > RB_TUNE) RB.tNat.shift(); }
    if (!RB.exiting && !rbWanted()) rbExit("조건 바뀜");
  } else {
    // 방장과 같은 경계(프레임 frame 을 실행하기 직전, 그 프레임의 명령보다 먼저)에서 상태 해시
    if (LS.ready && frame > LS.F && frame % Lockstep.HASH_EVERY === 0) lsHashAt(frame);
    if (LS.state !== "live") return lsSetFF(false);
    if (!LS.ff && rbWanted()) { rbStart(); if (RB.on) return; }
  }
  if (LS.state !== "live") return lsSetFF(false);
  if (RB.on) {
    // 롤백 중에도 확정 입력이 너무 쌓이면(이 휴대폰이 느림) 방장 상태를 다시 받아 건너뛴다(아래와 같은 규칙)
    const now = performance.now(), backlog = LS.top - frame + 1;
    if (backlog <= LS_SOFT_BACKLOG) LS.lagSince = 0;
    else if (!LS.lagSince) LS.lagSince = now;
    else if (now - LS.lagSince > LS_SOFT_MS && now - LS.lastSoft > LS_SOFT_GAP) {
      LS.lastSoft = now;
      LS.lagSince = 0;
      setTimeout(() => { if (LS.state === "live") lsSync(true); }, 0);
    }
    return;
  }
  const backlog = LS.top - frame + 1; // 받았지만 아직 진행하지 않은 프레임 수
  LS.over = backlog > LS_CUSHION + 1 ? LS.over + 1 : 0;
  if (LS.ff) {
    if (backlog <= LS_CUSHION) { lsSetFF(false); LS.over = 0; }
    else if (++LS.ffFrames > FF_MAX) { lsSetFF(false); LS.over = 0; LS.ffCool = frame + FF_COOL; }
  } else if (frame >= LS.ffCool && (backlog > FF_ON || LS.over > FF_HOLD)) {
    LS.ffFrames = 0;
    lsSetFF(true);
  }
  // 빨리 감기로도 줄지 않는 뒤처짐: 방장 상태를 다시 받아 건너뛴다(프레임 처리 중이므로 바로 다음에)
  const now = performance.now();
  if (backlog <= LS_SOFT_BACKLOG) LS.lagSince = 0;
  else if (!LS.lagSince) LS.lagSince = now;
  else if (now - LS.lagSince > LS_SOFT_MS && now - LS.lastSoft > LS_SOFT_GAP) {
    LS.lastSoft = now;
    LS.lagSince = 0;
    setTimeout(() => { if (LS.state === "live") lsSync(true); }, 0);
  }
}
function lsSetFF(on) {
  if (LS.ff === on) return;
  const gm = window.EJS_emulator && window.EJS_emulator.gameManager;
  if (!gm) return;
  try {
    if (on) gm.setFastForwardRatio(FF_RATIO);
    gm.toggleFastForward(on ? 1 : 0);
    LS.ff = on;
  } catch (e) { console.warn("빨리 감기 전환 실패", e); }
}

// 방장 → {t:"ls-stop", id, why}: 방장이 각자 실행을 멈추고 영상으로 돌렸다(이 휴대폰이 너무 뒤처짐 등) → 다시 맞춘다
function lsStopped(msg) {
  if (LS.state !== "live" || msg.id !== LS.id) return;
  lsHalt();
  if (++LS.retries > LS_MAX_RETRY) return lsFail("이 휴대폰이 게임 속도를 따라가지 못해 영상으로 봅니다");
  toast("방장 게임과 다시 맞추는 중…", 2500);
  setTimeout(lsEnsure, 500);
}

// ───────── 롤백(넷플레이 6단계, docs/netplay-phase6.md) ─────────
// 각자 실행 중 반응 속도가 "빠름(롤백)"이면(자동은 지연이 클 때) 방장 확정 입력을 기다리지 않고 앞서 진행한다.
//  - 내 버튼은 짧은 탭·최소 유지·터보까지 이 휴대폰이 처리해 프레임 번호를 붙여 미리 보낸다({t:"fi"}). 방장은 그 프레임에 그대로 넣는다.
//    그래서 내 입력은 (입력 지연 D 프레임 뒤의) 그 프레임에 바로 반영해 진행해도 방장과 같다.
//  - 다른 자리 입력은 마지막 확정 입력을 계속 누른다고 예측한다.
//  - 매 프레임 "W프레임 전의 확정 상태"(그 전 입력이 모두 방장 확정 입력인 상태)로 되감아 지금까지 다시 계산한다(js/rollback.js).
//    확정 입력이 와서 예측이 틀렸으면 이 계산에서 저절로 고쳐진다. 지연이 작아 고칠 것이 없어도 W프레임을 다시 계산한다:
//    일이 늘 같은 양이라 휴대폰 CPU 클럭이 높게 유지되고 프레임마다 걸리는 시간이 일정하다(6단계 휴대폰 측정).
//  - 앞서가는 정도(방장 확정보다 몇 프레임 앞인가)는 W를 넘지 않는다. 방장이 알려 주는 "내 프레임 입력이 몇 프레임 일찍 도착했는가"(sl)가
//    RB_SL_TARGET 이 되도록 앞서가는 정도와 입력 지연 D를 맞춘다. D는 가능한 한 0으로, 앞서가기(W)로 모자라는 만큼만 둔다.
//  - W는 이 휴대폰에서 실제로 잰 "불러오기 + 다시 계산 1프레임 × W + 원래 루프"가 RB_BUDGET 안에 들도록 한 칸씩 맞춘다.
//  - 상태 해시(4단계 디싱크 감지)는 확정 상태를 저장할 때 만든다(앞서 진행한 화면의 상태는 예측이 섞여 있어 쓰지 않는다).
//  - 다시 시작 명령: 다시 시작 직후 저장한 상태를 불러오면 크게 갈라지므로(3단계) 그 전에 롤백을 그만두고,
//    이미 그 프레임 가까이 앞서갔으면 방장 상태를 다시 받는다(lsSchedule).
const RB_WMAX = 8;          // 되감는 프레임 수 상한
const RB_WSTART = 2;        // 처음 W(재 가면서 맞춘다)
const RB_DMAX = 20;         // 입력 지연 상한
const RB_BUDGET = 12;       // 되감기 + 원래 루프가 이 시간(ms) 안에 들도록 W를 정한다(1/60초에 여유를 둠)
const RB_SL_TARGET = 2;     // 내 프레임 입력이 방장에게 이만큼 일찍 도착하게(도착 간격 흔들림 여유)
const RB_CTRL = 45;         // 앞서가는 정도·입력 지연을 고치는 간격(프레임)
const RB_TUNE = 120;        // W를 고치는 간격(프레임)
const RB_WARM = 180;        // 켠 뒤 이만큼은 잰 시간을 버린다(쉬던 휴대폰은 CPU 클럭이 오를 때까지 2.5~4배 느리다)
const RB_GIVEUP = 3;        // W 정하기에서 1프레임도 감당하지 못하는 일이 이만큼 연달아야 그만둔다(약 6초)
// 자동: 감당할 수 있는 W 가 이보다 작은 일이 RB_LOW_N 번 연달면 이 게임에서는 안정으로 돌아간다.
// W 가 작으면 입력 지연 D 가 "왕복 지연 + 여유 − W" 만큼 남아 안정과 거의 같고 발열만 늘기 때문이다(휴대폰 실측: W 1 · D 4~5 · 왕복 34ms)
const RB_AUTO_MINW = 3, RB_LOW_N = 2;
const RB_STAMP_SEND = 12;   // 프레임 입력을 보낼 때 다시 담는 최근 프레임 수(빠진 메시지를 메운다)
const RB_AUTO_ON = 40, RB_AUTO_OFF = 30; // 자동: 왕복 지연이 RB_AUTO_ON ms 이상이면 롤백, RB_AUTO_OFF 미만으로 떨어지면 안정
const RB = {
  on: false, exiting: false,
  slot: -1, ep: 0, id: 0,   // 롤백을 시작할 때의 내 자리·자리 번호(ep)·맞추기 번호
  sess: 0,                  // 롤백을 켤 때마다 1씩(방장이 끈 뒤 늦게 온 옛 프레임 입력을 버리게)
  W: RB_WSTART, D: 0,
  conf: new Map(),          // 프레임 f → f 직전 상태(그 전 프레임 입력이 모두 확정 입력)
  confTop: -1,              // conf 의 가장 큰 프레임
  own: new Map(),           // 프레임 → 내 자리 최종 입력(방장에게 보낸 값)
  ownTop: -1,               // 내 입력을 정한 마지막 프레임
  shaper: null,
  sl: null, slAt: 0,        // 방장이 알려 준 여유(프레임)와 받은 시각
  ctrlAt: 0, tuneAt: 0, extra: 0, pause: 0,
  applied: [-1, -1, -1, -1], // 에뮬레이터에 지금 들어가 있는 입력(-1 = 모름). 상태를 불러와도 입력은 그대로다
  tLoad: [], tFrame: [], tNat: [], natT0: 0,
  tExtra: [],               // 되감기 밖의 롤백 처리 시간(입력 정해 보내기, 마지막 확정 상태 저장 등)
  resimMs: 0,               // 이번 프레임 되감기(불러오기 + 다시 계산)에 걸린 시간
  hashed: -1,               // 해시를 만든 마지막 프레임
  cant: false,              // 이 휴대폰은 롤백을 감당하지 못함(이 게임에서는 안정으로)
  warm: true,               // 예열 중(첫 W 정하기에서 잰 시간을 버린다)
  over: 0,                  // 1프레임도 감당하지 못한 W 정하기가 연달아 몇 번인지
  low: 0,                   // 자동: 감당할 수 있는 W 가 RB_AUTO_MINW 보다 작은 W 정하기가 연달아 몇 번인지
  meas: "",                 // 마지막으로 잰 시간(메뉴에 보여 준다)
  wLast: 0,                 // 마지막으로 정한 W(다시 켤 때 이어서)
};

// 내 자리 최종 입력 만들기: 방장 host.js 의 frameMask 와 같은 규칙(짧은 탭, 최소 유지, 터보)을 이 휴대폰에서 프레임 번호 기준으로 처리한다
function rbMakeShaper(prev) {
  const MIN_HOLD = 3; // host.js MIN_HOLD_FRAMES 와 같은 값
  const s = { raw: 0, tap: 0, prev: prev | 0, bits: 0, frames: 3, pressedAt: new Array(16).fill(-1e9), turboStart: new Array(16).fill(0) };
  return {
    // 지금 누르고 있는 버튼이 바뀜. at: 다음에 입력을 정할 프레임(터보 위상 시작)
    setRaw(mask, turbo, at) {
      mask = (mask | 0) & 0xffff;
      const heldBefore = s.raw & s.bits;
      if (turbo) { s.bits = (Number(turbo.bits) | 0) & 0xffff; s.frames = Math.max(1, Math.min(8, Number(turbo.frames) | 0 || 3)); }
      s.tap |= mask & ~s.raw;
      s.raw = mask;
      const newly = mask & s.bits & ~heldBefore;
      if (newly) for (let b = 0; b < 16; b++) if (newly & (1 << b)) s.turboStart[b] = at;
    },
    next(f) {
      const raw = s.raw | s.tap;
      s.tap = 0;
      const held = raw & s.bits;
      let mask = raw;
      if (held) for (let b = 0; b < 16; b++) {
        const bit = 1 << b;
        if ((held & bit) && Math.floor((f - s.turboStart[b]) / s.frames) % 2 !== 0) mask &= ~bit;
      }
      let next = mask;
      for (let b = 0; b < 16; b++) {
        const bit = 1 << b;
        if ((s.prev & bit) && !(mask & bit)) { if (!(held & bit) && f - s.pressedAt[b] < MIN_HOLD) next |= bit; }
        else if ((next & bit) && !(s.prev & bit)) s.pressedAt[b] = f;
      }
      s.prev = next;
      return next;
    },
    // 아직 어느 프레임에도 넣지 않은 짧은 탭(이미 뗀 버튼)이 있는지
    pendingTap() { return (s.tap & ~s.raw) !== 0; },
  };
}

// 받아 둔 확정 입력 [m0..m3](없으면 null)
function lsMasksAt(f) {
  const k = f % LS_RING;
  if (f < 0 || LS.rxF[k] !== f) return null;
  return [LS.rx[k * 4], LS.rx[k * 4 + 1], LS.rx[k * 4 + 2], LS.rx[k * 4 + 3]];
}
// 프레임 f 에 넣을 입력: 확정 입력이 있으면 그것, 없으면 예측(다른 자리는 마지막 확정 입력, 내 자리는 내가 보낸 값)
function rbMasks(f) {
  if (f <= LS.top) { const m = lsMasksAt(f); if (m) return m; }
  const m = lsMasksAt(LS.top) || [0, 0, 0, 0];
  if (RB.own.has(f)) m[RB.slot] = RB.own.get(f);
  else if (RB.own.has(RB.ownTop)) m[RB.slot] = RB.own.get(RB.ownTop);
  return m;
}
// 다시 계산 중 입력 넣기(바뀐 버튼만)
function rbApply(m) {
  const gm = window.EJS_emulator.gameManager;
  for (let p = 0; p < 4; p++) {
    const d = RB.applied[p] < 0 ? 0xffff : (m[p] ^ RB.applied[p]);
    if (!d) continue;
    for (let b = 0; b < 16; b++) if (d & (1 << b)) gm.simulateInput(p, b, (m[p] >> b) & 1);
    RB.applied[p] = m[p];
  }
}
// 확정 상태 저장(프레임 f 직전). 해시를 만들 프레임이면 4단계 비교에 넣는다
function rbSaveConf(f) {
  const bytes = Rollback.saveState();
  RB.conf.set(f, bytes);
  if (f > RB.confTop) RB.confTop = f;
  if (LS.ready && f > LS.F && f > RB.hashed && f % Lockstep.HASH_EVERY === 0) {
    RB.hashed = f;
    LS.myH.set(f, Lockstep.blockHashes(bytes));
    lsTrimHashes(LS.myH);
    lsCompare(f);
  }
}
function rbTrimConf(target) {
  const keep = target - RB_WMAX - 4;
  for (const k of [...RB.conf.keys()]) if (k < keep && k !== RB.confTop) RB.conf.delete(k);
  for (const k of [...RB.own.keys()]) if (k < keep) RB.own.delete(k);
}
// 내 입력을 프레임 h 까지 정하고 방장에게 보낸다(새로 정한 것이 없어도 force 면 최근 것을 다시 보낸다)
function rbStamp(h, force) {
  let added = false;
  for (let f = RB.ownTop + 1; f <= h; f++) { RB.own.set(f, RB.shaper.next(f)); RB.ownTop = f; added = true; }
  if ((!added && !force) || !RB.own.has(RB.ownTop)) return;
  const to = RB.ownTop;
  let from = to - RB_STAMP_SEND + 1;
  while (from < to && !RB.own.has(from)) from++;
  const runs = Lockstep.encodeSlotRuns(from, to, f => RB.own.get(f) | 0);
  try { if (J.conn && J.conn.open) J.conn.send({ t: "fi", id: RB.id, ep: RB.ep, s: RB.sess, a: from, r: runs }); } catch { /* 무시 */ }
}
// 다시 계산을 시작하기 전: 에뮬레이터에 지금 들어가 있는 입력을 NetSync 에게서 받는다(모르면 처음 한 번 모든 버튼을 맞춘다)
function rbSyncApplied() {
  const a = NetSync.appliedState();
  for (let p = 0; p < 4; p++) RB.applied[p] = a ? a[p] : -1;
}
// 훅 안에서 에뮬레이터 입력을 직접 바꿨다 → NetSync 가 바뀐 버튼만 넣도록 지금 들어가 있는 값을 알려 준다
function rbHandApplied() {
  if (RB.applied.every(x => x >= 0)) NetSync.setApplied(RB.applied);
  else NetSync.dirty();
}
// 프레임 target 직전 상태를 만든다: 확정 상태로 되감아 target 직전까지 다시 계산한다(확정 입력 + 예측)
function rbResim(target) {
  const C = LS.top;
  RB.resimMs = 0;
  rbSyncApplied();
  let S = Math.min(target - RB.W, RB.confTop);
  const lo = Math.min(...RB.conf.keys());
  if (S < lo) S = lo;
  if (S >= target) return true; // 다시 계산할 프레임이 없다(지금 상태가 곧 확정 상태)
  const base = RB.conf.get(S);
  if (!base) return false;
  const r = Rollback.resimulate(base, target - S, i => {
    const fr = S + i;
    if (i > 0 && fr > RB.confTop && fr <= C + 1) rbSaveConf(fr);
    rbApply(rbMasks(fr));
  });
  if (!r.ok) { console.warn("되감기 실패", r.why); return false; }
  RB.resimMs = r.ms;
  if (target > RB.confTop && target <= C + 1) rbSaveConf(target);
  RB.tLoad.push(r.loadMs);
  RB.tFrame.push((r.ms - r.loadMs) / (target - S));
  if (RB.tLoad.length > RB_TUNE) { RB.tLoad.shift(); RB.tFrame.shift(); }
  rbTrimConf(target);
  return true;
}
const rbP90 = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * 0.9))]; };
// 잰 시간으로 W를 한 칸씩 맞춘다. 1프레임도 감당하지 못하면 이 게임에서는 롤백을 그만둔다
// 개발용(이 PC에서만, ?rbw=4): W를 고정한다(화면 그리기가 느린 헤드리스 시험용)
const RB_FORCE_W = ["localhost", "127.0.0.1"].includes(location.hostname) ? Math.min(RB_WMAX, Number(params.get("rbw")) || 0) : 0;
const rbP50 = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
// 잰 시간 글(ms): 불러오기 · 다시 계산 1프레임 · 그 밖 처리 · 원래 루프
const rbMeasText = (c0, c1, cx, cn) => `불러오기 ${c0.toFixed(1)} · 1프레임 ${c1.toFixed(1)} · 그 밖 ${cx.toFixed(1)} · 원래 ${cn.toFixed(1)}ms`;
function rbTune() {
  // 예열: 켠 직후(CPU 클럭이 오르기 전, 새 코드가 아직 느릴 때) 잰 시간은 버린다
  if (RB.warm) { RB.warm = false; RB.tLoad = []; RB.tFrame = []; RB.tNat = []; RB.tExtra = []; return; }
  if (RB.tLoad.length < 60 || RB.tNat.length < 60 || RB.tExtra.length < 60) return;
  const c0 = rbP90(RB.tLoad), c1 = Math.max(0.2, rbP90(RB.tFrame)), cn = rbP90(RB.tNat), cx = rbP90(RB.tExtra);
  RB.meas = rbMeasText(c0, c1, cx, cn) + " (90%값)";
  rbShowInfo();
  if (RB_FORCE_W) { RB.W = RB_FORCE_W; return; }
  const best = Math.floor((RB_BUDGET - c0 - cx - cn) / c1);
  // 그만두기는 가운데값으로 따진다(가끔 튀는 프레임 때문에 그만두지 않게). 연달아 넘칠 때만 그만둔다. 그동안은 W 를 1 로
  const m0 = rbP50(RB.tLoad), m1 = rbP50(RB.tFrame), mx = rbP50(RB.tExtra), mn = rbP50(RB.tNat);
  if (m0 + m1 + mx + mn > 1000 / 60) RB.over++; else RB.over = 0;
  if (RB.over >= RB_GIVEUP) {
    RB.cant = true;
    const t = rbMeasText(m0, m1, mx, mn);
    RB.meas = t + " (가운데값)";
    rbShowInfo();
    rbExit("감당 못 함 " + t);
    toast("이 휴대폰은 빠름(롤백)을 감당하기 어려워 안정으로 바꿨어요 · " + t, 8000);
    return;
  }
  // 자동: 롤백으로 줄일 수 있는 지연(W 만큼)이 작으면 발열만 느니 이 게임에서는 안정으로 돌아간다("빠름"을 직접 고르면 계속 쓴다)
  if (J.speed === "auto" && best < RB_AUTO_MINW) RB.low++; else RB.low = 0;
  if (RB.low >= RB_LOW_N) {
    J.emu.rbLow = true; // 이 게임 동안(새 게임이면 J.emu 가 새로 만들어진다)
    rbExit("자동: 이득 적음(W " + Math.max(0, best) + ")");
    toast(`자동: 이 휴대폰은 롤백으로 줄일 수 있는 지연이 작아(W ${Math.max(0, best)}) 안정으로 돌아갔어요`, 5000);
    return;
  }
  const want = RB.over ? 1 : Math.max(1, Math.min(RB_WMAX, best));
  if (want > RB.W) RB.W++;
  else if (want < RB.W) RB.W = RB.over ? want : RB.W - 1;
  RB.wLast = RB.W;
}
// 메뉴의 반응 속도 아래에 마지막으로 잰 롤백 시간을 보여 준다(휴대폰 시험 때 그대로 알려 줄 수 있게)
function rbShowInfo() {
  const el = $("rbInfo");
  if (!el) return;
  el.textContent = RB.meas ? "롤백 측정: " + RB.meas + (RB.on ? ` · W ${RB.W} · D ${RB.D}` : "") : "";
  el.classList.toggle("hidden", !RB.meas);
}
// 앞서가는 정도와 입력 지연을 방장이 알려 준 여유(sl)에 맞춘다
function rbControl(f) {
  const sl = performance.now() - RB.slAt < 1000 ? RB.sl : null;
  if (sl === null) return;
  // 이번 프레임을 보통으로 진행하면 확정 입력보다 f - C 프레임 앞선다. 한 프레임 더 진행해도 W 안이어야 앞서가기를 늘린다
  const ahead = f - LS.top;
  if (sl < RB_SL_TARGET) { if (ahead + 1 <= RB.W) RB.extra = 1; else if (RB.D < RB_DMAX) RB.D++; }
  else if (sl > RB_SL_TARGET + 1) { if (RB.D > 0) RB.D--; else RB.pause = 1; }
  else if (RB.D > 0 && ahead + 1 <= RB.W) { RB.extra = 1; RB.D--; } // 입력 지연을 앞서가기로 바꾼다(여유는 그대로)
}

// NetSync: 롤백 중 프레임 f 의 입력(앞서가지 못하면 null 로 기다림).
// 중간에 예외가 나면 코어(일부만 다시 계산했을 수 있음)와 NetSync 의 프레임 번호가 어긋나므로, 이 프레임을 진행하지 않고 바로 멈춰 방장 상태를 다시 받는다
function rbInput(f) {
  try { return rbStep(f); } catch (e) { console.warn("롤백 처리 실패", e); return rbAbort(); }
}
function rbStep(f) {
  if (Rollback.suspended()) return null; // 이전 루프가 아직 소리 대기로 멈춰 있다(드묾)
  const C = LS.top;
  if (RB.exiting) {
    // 그만두는 중: 앞서간 프레임이 모두 확정될 때까지 기다렸다가 확정 입력으로 마지막으로 고치고 보통 진행으로
    if (f - 1 > C) return null;
    if (!rbResim(f)) return rbAbort();
    rbHandApplied();
    rbOff();
    return lsInput(f);
  }
  // 프레임 f 까지 진행하면 C+1..f 의 f-C 프레임을 예측으로 진행한 셈이다. W 를 넘으면 확정 입력을 기다린다
  if (f - C > RB.W) return null;
  if (RB.pause) { RB.pause = 0; return null; }
  if (f >= RB.ctrlAt) { RB.ctrlAt = f + RB_CTRL; rbControl(f); }
  if (f >= RB.tuneAt) { RB.tuneAt = f + RB_TUNE; rbTune(); if (RB.exiting) return null; }
  const t0 = performance.now();
  // 확정 입력보다 뒤처졌다(이 휴대폰이 잠깐 느렸음): 매 프레임 한 프레임씩 더 진행해 따라잡는다
  if (C - (f - 1) >= 2) RB.extra = 1;
  let target = f;
  if (RB.extra) { RB.extra = 0; if (target + 1 - C <= RB.W) target++; }
  rbStamp(target + RB.D);
  if (!rbResim(target)) return rbAbort();
  if (target > f && !NetSync.advance(target - f)) return rbAbort();
  rbHandApplied();
  const m = rbMasks(target);
  const now = performance.now();
  RB.tExtra.push(Math.max(0, now - t0 - RB.resimMs));
  if (RB.tExtra.length > RB_TUNE) RB.tExtra.shift();
  RB.natT0 = now;
  return m;
}

// 롤백을 쓸지(반응 속도 설정·이 휴대폰·지연·게임 상태)
function rbWanted() {
  if (LS.state !== "live" || !LS.ready || RB.cant || J.speed === "stable") return false;
  if (typeof Rollback === "undefined" || !Rollback.available()) return false;
  if (!(Number.isInteger(J.slot) && J.slot >= 0) || !lsSettled()) return false;
  if (J.speed === "auto" && (J.rtt == null || J.rtt < (RB.on ? RB_AUTO_OFF : RB_AUTO_ON))) return false;
  if (J.speed === "auto" && J.emu.rbLow) return false; // 이 게임에서 이득이 적다고 판정함
  if (RB.on && (J.slot !== RB.slot || J.ep !== RB.ep || LS.id !== RB.id)) return false;
  // 아직 실행하지 않은 다시 시작 명령이 있으면 그 뒤 자리 잡을 때까지 켜지 않는다
  if (!RB.on && LS.restartAt >= NetSync.frame()) return false;
  return true;
}
// 보통 진행 → 롤백(프레임 경계 직후 lsFrameEnd 에서)
function rbStart() {
  if (Rollback.suspended()) return;
  const f = NetSync.frame();
  if (f - 1 > LS.top) return; // (보통 진행에서는 늘 확정 입력까지만 진행했다)
  const prev = lsMasksAt(f - 1);
  Object.assign(RB, {
    on: true, exiting: false, slot: J.slot, ep: J.ep, id: LS.id, sess: RB.sess + 1,
    W: RB_FORCE_W || RB.wLast || RB_WSTART,
    // 처음에는 왕복 지연만큼 입력 지연을 두고(보통 진행과 같은 느낌), 방장이 알려 주는 여유를 보며 앞서가기로 옮긴다
    D: Math.max(0, Math.min(RB_DMAX, Math.ceil((J.rtt || 50) / (1000 / 60)) + 1)),
    confTop: -1, ownTop: f - 1, sl: null, slAt: 0, ctrlAt: f + RB_CTRL, tuneAt: f + RB_WARM, extra: 0, pause: 0, warm: true, over: 0, low: 0,
    tLoad: [], tFrame: [], tNat: [], tExtra: [], natT0: 0, resimMs: 0, hashed: f - 1,
  });
  RB.conf.clear();
  RB.own.clear();
  RB.applied.fill(-1);
  RB.shaper = rbMakeShaper(prev ? prev[J.slot] : 0);
  RB.shaper.setRaw(J.mask, J.turbo, f);
  try { rbSaveConf(f); } catch (e) { console.warn("롤백 시작 실패", e); RB.on = false; return; }
  setTimeout(showNet, 0);
}
// 롤백을 그만둔다(앞서간 프레임을 확정 입력으로 고친 뒤 보통 진행으로)
function rbExit(why) { if (RB.on && !RB.exiting) { RB.exiting = true; RB.why = why || ""; } }
// 바로 끈다(상태를 새로 받을 때, 또는 그만두기를 마쳤을 때). 방장은 이 자리를 보통 입력으로 돌린다.
// 아직 프레임에 넣지 않은 짧은 탭은 한 프레임 더 정해 보내고(방장은 끄기 알림 뒤에 오는 보통 입력만 새로 모은다),
// f: 마지막으로 정해 보낸 프레임(방장은 그 프레임까지는 받은 프레임 입력을 그대로 쓴다)
function rbOff() {
  if (!RB.on) return;
  try { if (RB.shaper && RB.shaper.pendingTap()) rbStamp(RB.ownTop + 1); } catch (e) { console.warn("마지막 입력 보내기 실패", e); }
  RB.on = false;
  RB.exiting = false;
  RB.conf.clear();
  RB.own.clear();
  try { if (J.conn && J.conn.open) J.conn.send({ t: "fi", id: RB.id, ep: RB.ep, s: RB.sess, on: 0, f: RB.ownTop }); } catch { /* 무시 */ }
  setTimeout(showNet, 0);
}
// 되감기가 실패했다(상태가 어긋났을 수 있음): 이 프레임부터 바로 멈추고 방장 상태를 다시 받는다
function rbAbort() {
  RB.why = "되감기 실패";
  lsResyncNow();
  return null;
}
// 버튼이 바뀜(롤백 중이면 다음에 정할 프레임부터 반영)
function rbOnInput() {
  if (RB.on && RB.shaper) RB.shaper.setRaw(J.mask, J.turbo, RB.ownTop + 1);
}

// ───────── 지연 표시 ─────────
// "입력"은 데이터 연결 왕복 시간(ping). "영상"은 버튼을 누른 뒤 화면에 보이기까지의 추정치로,
// ping(입력 올라감 + 영상 내려옴) + 수신 쪽 대기 버퍼·디코딩 시간(WebRTC getStats)을 더한 값이다.
// 방장 쪽 화면 캡처·인코딩 시간과 화면 출력 시간은 포함하지 않으므로 실제 지연은 이보다 조금 크다.
let videoStatPrev = null;
// 각자 실행 중 이 화면이 방장보다 대략 몇 프레임 늦은지: 확정 입력이 오는 데 걸리는 시간(왕복의 절반) + 받아 두고 아직 진행하지 않은 프레임
function lsLagText() {
  if (!LS.ready || J.rtt == null) return "";
  if (RB.on) return " · 롤백 " + RB.W + "프레임" + (RB.D ? " · 입력 지연 " + RB.D + "프레임" : "");
  const n = Math.max(0, Math.round(J.rtt / 2 / (1000 / 60)) + Math.max(0, LS.top - NetSync.frame() + 1));
  return " · " + n + "프레임 늦음";
}
function showNet() {
  const rtt = J.rtt;
  if (rtt == null) return;
  const v = J.videoDelay;
  const worst = v != null ? v : rtt;
  const tail = LS.state === "live" ? " · 각자 실행" + lsLagText() : v != null ? " · 영상 ≈" + v + "ms" : "";
  setNet("입력 " + rtt + "ms" + tail, worst < 60 ? "ok" : worst < 150 ? "wait" : "bad");
  $("netStatus").title = J.videoDetail || "";
}
async function updateVideoDelay() {
  const pc = J.call && J.gotStream && J.call.peerConnection;
  if (!pc || !pc.getStats) { J.videoDelay = null; J.videoDetail = ""; videoStatPrev = null; return; }
  let cur = null;
  try {
    const stats = await pc.getStats();
    stats.forEach(r => {
      if (r.type === "inbound-rtp" && (r.kind === "video" || r.mediaType === "video")) {
        cur = {
          jb: r.jitterBufferDelay || 0, jbn: r.jitterBufferEmittedCount || 0,
          dec: r.totalDecodeTime || 0, decn: r.framesDecoded || 0,
          proc: r.totalProcessingDelay, fps: r.framesPerSecond || 0,
        };
      }
    });
  } catch { return; }
  if (!cur) return;
  const prev = videoStatPrev;
  videoStatPrev = cur;
  if (!prev) return; // 직전 측정과의 차이(약 2초 평균)로 계산하므로 첫 측정은 건너뜀
  const dn = cur.jbn - prev.jbn, dd = cur.decn - prev.decn;
  if (dn <= 0 || dd <= 0) return;
  const jbMs = (cur.jb - prev.jb) / dn * 1000;
  const decMs = (cur.dec - prev.dec) / dd * 1000;
  // totalProcessingDelay(받은 뒤 디코딩이 끝날 때까지)가 있으면 그것을, 없으면 버퍼 + 디코딩
  const procMs = (cur.proc != null && prev.proc != null) ? (cur.proc - prev.proc) / dd * 1000 : jbMs + decMs;
  J.videoDelay = Math.round((J.rtt || 0) + procMs);
  J.videoDetail = "ping " + J.rtt + "ms + 수신 처리 " + Math.round(procMs) + "ms(버퍼 " + Math.round(jbMs) + " · 디코딩 " + Math.round(decMs) + ")" +
    (cur.fps ? " · " + Math.round(cur.fps) + "fps" : "") + " / 방장 쪽 인코딩·화면 출력 시간은 빠져 있어 실제 지연은 조금 더 큽니다";
  showNet();
}

// ───────── 자리 고르기(오락실 게임) ─────────
function renderSeatPicker() {
  const seats = [];
  for (let i = 0; i < J.players; i++) {
    const r = J.roster.find(x => x.slot === i) || {};
    const mine = i === J.slot;
    const who = r.host ? "방장" : r.name || "친구";
    seats.push({
      slot: i,
      current: mine,
      taken: !mine && !!(r.on || r.held),
      sub: mine ? "지금 내 자리" : r.on ? who : r.held ? "돌아올 친구 자리" : "비어 있음",
    });
  }
  renderSeatButtons($("seatBtns"), seats, pickSeat);
  const seated = Number.isInteger(J.slot) && J.slot >= 0;
  $("seatAuto").classList.toggle("hidden", seated);
  $("seatSpect").textContent = seated ? "관전으로 옮기기" : "관전만 하기";
}
function openSeatPicker() {
  renderSeatPicker();
  $("menuSheet").classList.add("hidden");
  $("seatSheet").classList.remove("hidden");
}
function closeSeatPicker() { $("seatSheet").classList.add("hidden"); }
function sendSeat(msg) {
  closeSeatPicker();
  try { if (J.conn && J.conn.open) J.conn.send(Object.assign({ t: "seat" }, msg)); else toast("방장과 다시 연결된 뒤에 골라 주세요"); } catch { /* 무시 */ }
}
function pickSeat(slot) {
  if (slot === J.slot) { closeSeatPicker(); return; }
  sendSeat({ slot });
}
// 고르기 창을 닫으면: 앉아 있으면 그냥 닫고, 아직 자리가 없으면 관전으로 지내겠다고 알린다
// (관전 정원이 가득하면 방장이 거절하고 창이 다시 뜬다)
function dismissSeatPicker() {
  if (Number.isInteger(J.slot) && J.slot >= 0) closeSeatPicker();
  else sendSeat({ slot: -1 });
}
$("seatAuto").onclick = () => sendSeat({ auto: true });
$("seatSpect").onclick = () => sendSeat({ slot: -1 });
$("seatBtn").onclick = openSeatPicker;

// ───────── 입력 송신 ─────────
function sendInput() {
  if (J.leaving || !J.conn || !J.conn.open || !(Number.isInteger(J.slot) && J.slot >= 0)) return;
  try { J.conn.send({ t: "in", s: ++J.seq, ep: J.ep, m: J.mask, tb: J.turbo.bits, tr: J.turbo.frames }); } catch { /* 무시 */ }
}
// 메뉴의 터보 줄을 지금 게임의 버튼 배치에 맞추고, 바뀌면 곧바로 방장에게 알린다
function bindTurbo(layoutKey) {
  J.turbo = layoutKey ? Turbo.get(layoutKey) : { bits: 0, frames: 3 };
  if (J.pad) J.pad.setTurbo(J.turbo.bits);
  Turbo.bind({
    box: $("turboBtns"), speedSel: $("turboSpeed"), note: $("turboNote"), layoutKey,
    onChange: t => { J.turbo = t; if (J.pad) J.pad.setTurbo(t.bits); sendInput(); rbOnInput(); },
  });
}
// 0.2초마다 현재 상태를 다시 보내 놓친 입력을 보정. 각자 실행 중이면 받은 프레임 알림도 다시 보낸다(순서·도착 보장이 없으므로)
function heartbeat() {
  sendInput();
  if (LS.state === "live" && LS.ready) {
    lsAck(true);
    if (RB.on && !RB.exiting) rbStamp(RB.ownTop, true); // 롤백: 최근 프레임 입력을 다시 보낸다(빠진 메시지 메우기)
    if (EmuAudio.blocked()) $("soundBtn").classList.remove("hidden");
    if (LS.retries && performance.now() - LS.liveAt > LS_RETRY_RESET) LS.retries = 0;
  }
}
function ping() {
  if (J.conn && J.conn.open) { try { J.conn.send({ t: "ping", ts: performance.now(), rv: J.runRv, gen: J.runGen }); } catch { /* 무시 */ } }
  // 6초 넘게 응답이 없으면 끊긴 것으로 보고 다시 연결
  if (J.lastPong && performance.now() - J.lastPong > 6000 && J.conn && J.conn.open) {
    J.lastPong = 0;
    try { J.conn.close(); } catch { /* 무시 */ }
  }
}

// ───────── 메뉴 ─────────
// 연결 방식 선택(넷플레이 5단계): 방장이 각자 실행을 켠 적이 있는 게임에서, 자리에 앉아 있으면 보인다
function updateRunPref() {
  // 관전으로 옮겨도 이미 켠 에뮬레이터로 각자 실행 중일 수 있으므로 그때도 보인다
  const show = !!parseRun(J.run) && ((Number.isInteger(J.slot) && J.slot >= 0) || J.emu.started);
  $("runPrefRow").classList.toggle("hidden", !show);
  $("runPref").checked = J.pref !== "video";
  // 반응 속도(6단계): 이 휴대폰에서 직접 돌릴 때만 의미가 있다
  $("speedRow").classList.toggle("hidden", !show || J.pref === "video");
  $("speedSel").value = J.speed;
}
$("speedSel").onchange = () => {
  J.speed = $("speedSel").value;
  try { localStorage.setItem("zarcade.speed", J.speed); } catch { /* 무시 */ }
  if (J.speed === "fast") RB.cant = false; // 직접 고르면 다시 시도한다
  // 실제 전환은 다음 프레임 경계에서(lsFrameEnd 가 rbWanted 로 판단)
  toast(J.speed === "stable" ? "반응 속도: 안정(딜레이)" : J.speed === "fast" ? "반응 속도: 빠름(롤백)" : "반응 속도: 자동", 2000);
};
$("runPref").onchange = () => {
  J.pref = $("runPref").checked ? "local" : "video";
  try { localStorage.setItem("zarcade.guestRun", J.pref); } catch { /* 무시 */ }
  updateRunPref();
  if (J.pref === "video") {
    lsOff();
    if (!J.emu.started) resetLocal(); // 받던 게임 파일은 멈춘다(다시 켜면 이어서가 아니라 처음부터 받는다. 받아 둔 파일은 그대로)
    toast("이 휴대폰은 영상으로 봅니다", 2500);
  } else {
    if (LS.state === "failed") lsReset();
    if (J.hostRun === "local") toast("이 휴대폰에서 직접 돌리도록 바꾸는 중…", 2500);
    if (J.run) onRunInfo(J.run);
  }
};
$("soundBtn").onclick = () => {
  EmuAudio.resume();
  const v = $("video");
  if (LS.state === "live") { $("soundBtn").classList.add("hidden"); return; }
  v.muted = false;
  v.play().catch(() => {});
  $("soundBtn").classList.add("hidden");
};
$("menuBtn").onclick = () => $("menuSheet").classList.remove("hidden");
document.querySelectorAll(".close-sheet").forEach(b => {
  const sheet = b.closest(".sheet");
  b.onclick = () => sheet.id === "seatSheet" ? dismissSeatPicker() : sheet.classList.add("hidden");
});
document.querySelectorAll(".sheet").forEach(s => s.addEventListener("click", e => {
  if (e.target !== s) return;
  if (s.id === "seatSheet") dismissSeatPicker(); else s.classList.add("hidden");
}));
$("fsBtn").onclick = () => { toggleFullscreen(); $("menuSheet").classList.add("hidden"); };
if (!fullscreenSupported()) $("fsBtn").classList.add("hidden");
Vibe.bind($("vibeStick"), $("vibeBtn"), $("vibeNote"));
GamepadView.bind($("gpFull"), $("gpNote"));
bindTurbo(null); // 방장에게 연결되기 전에는 안내만 보인다
$("sharpBtn").onclick = () => {
  const on = $("video").classList.toggle("sharp");
  $("sharpBtn").textContent = on ? "화면 부드럽게" : "화면 선명하게";
};
$("leaveBtn").onclick = () => {
  // 먼저 모든 버튼을 뗀 상태를 보내고, 그다음 입력 전송을 멈춘다
  J.mask = 0;
  sendInput();
  J.leaving = true;
  // leave: 진짜로 나감 → 방장이 내 자리를 바로 비운다
  try { J.conn && J.conn.send({ t: "bye", leave: true }); } catch { /* 무시 */ }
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
