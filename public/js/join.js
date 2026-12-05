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
  const startedAt = performance.now();
  let opened = false, done = false;
  conn.on("open", () => {
    opened = true;
    // ?seat=2 처럼 주소로 자리를 정해 왔으면 그 자리를 먼저 부탁한다(비어 있지 않으면 들어가서 고른다)
    const want = Number(params.get("seat")) - 1;
    conn.send({ t: "hello", cid: J.cid, name: J.name, want: Number.isInteger(want) && want >= 0 && want < 4 ? want : -1 });
    showOverlay("방장 화면을 기다리는 중…");
  });
  conn.on("data", onData);
  const lost = () => {
    if (done || J.conn !== conn || J.leaving) return;
    done = true;
    // 방이 없을 때(peer-unavailable)는 곧바로 실패하므로, 한참 기다리다 못 연 경우만 직접 연결 실패로 센다
    if (!opened && peer.open && performance.now() - startedAt > 8000) J.iceFails++;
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
          onChange: m => { J.mask = m; sendInput(); },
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
    case "host-changing":
      // 게임이 바뀌므로 누르고 있던 입력을 모두 뗀다
      if (J.mask) { J.mask = 0; sendInput(); }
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

// ───────── 각자 실행 모드(넷플레이 2단계) ─────────
// 방장이 '각자 실행'으로 게임을 시작하면, 자리에 앉은 참가자는 게임 파일을 받아(받아 둔 것이 있으면 그것을) 확인하고
// 방장과 같은 설정으로 에뮬레이터를 켠 뒤 0프레임에서 기다린다. 화면은 3단계(lockstep) 전까지 계속 영상으로 본다.
const LOCAL_START_LIMIT = 60_000; // 에뮬레이터를 켜기 시작해서 이 시간 안에 준비되지 않으면 실패로 본다
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 방장이 welcome 에 넣어 보낸 연결 방식. 각자 실행이 아니거나 값이 올바르지 않으면 null
function parseRun(run) {
  if (!run || typeof run !== "object" || run.mode !== "local") return null;
  const info = {
    hash: String(run.hash || ""),
    size: Number(run.size),
    name: String(run.name || "").slice(0, 128),
    system: normalizeSystem(String(run.system || "")),
    fp: String(run.fp || "").slice(0, 2000),
  };
  if (!RomShare.isHash(info.hash) || !Number.isInteger(info.size) || info.size <= 0 || info.size > RomShare.MAX_SIZE) return null;
  if (!info.name || /[\\/]/.test(info.name) || !LOCAL_RUN_SYSTEMS.includes(info.system)) return null;
  return info;
}

// 같은 게임인지는 파일 해시뿐 아니라 이름(EmulatorJS 게임 이름·치트 파일 이름에 쓰임)과 설정 지문까지 함께 본다
const runKey = info => `${info.hash}|${info.name}|${info.fp}`;

function onRunInfo(run) {
  const info = parseRun(run);
  const key = info && runKey(info);
  // 이미 다른 게임으로 에뮬레이터를 켰다: EmulatorJS 는 한 페이지에서 한 번만 켤 수 있으므로 페이지를 새로 연다
  if (J.emu.started && key !== J.emu.key) return reloadForNewGame();
  if (J.emu.started) return reportEmu(J.emu.state); // 같은 게임: (다시 연결된) 방장에게 지금 상태를 다시 알린다
  const seated = Number.isInteger(J.slot) && J.slot >= 0;
  // 영상 모드이거나, 받던 게임이 바뀌었거나, 관전으로 옮겼으면 받던 것을 멈춘다(관전은 받지 않는다. 자리에 앉으면 받는다)
  if (!info || !seated || (J.emu.key && J.emu.key !== key)) { resetLocal(); return; }
  if (J.emu.key === key && J.emu.state !== "failed") return reportEmu(J.emu.state); // 받는 중이면 그대로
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
  J.emu = { hash: info.hash, key: runKey(info), state: "loading", token, xfer: null, started: false };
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
      setRunBadge("각자 실행 준비됨", "ok");
      reportEmu("ready");
    },
  });
  // 2단계: 프레임을 진행하지 않고 0프레임에서 기다린다(이 프레임의 입력이 아직 없음 = null).
  // 3단계에서 방장 상태를 불러온 뒤, 방장이 확정한 입력이 도착하는 만큼 진행한다.
  NetSync.start({ inputFor: () => null });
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

// ───────── 지연 표시 ─────────
// "입력"은 데이터 연결 왕복 시간(ping). "영상"은 버튼을 누른 뒤 화면에 보이기까지의 추정치로,
// ping(입력 올라감 + 영상 내려옴) + 수신 쪽 대기 버퍼·디코딩 시간(WebRTC getStats)을 더한 값이다.
// 방장 쪽 화면 캡처·인코딩 시간과 화면 출력 시간은 포함하지 않으므로 실제 지연은 이보다 조금 크다.
let videoStatPrev = null;
function showNet() {
  const rtt = J.rtt;
  if (rtt == null) return;
  const v = J.videoDelay;
  const worst = v != null ? v : rtt;
  setNet("입력 " + rtt + "ms" + (v != null ? " · 영상 ≈" + v + "ms" : ""), worst < 60 ? "ok" : worst < 150 ? "wait" : "bad");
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
    onChange: t => { J.turbo = t; if (J.pad) J.pad.setTurbo(t.bits); sendInput(); },
  });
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
