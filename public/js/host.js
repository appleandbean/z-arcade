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
  slots: [],         // index = 플레이어 번호(0=1P). 방장 자리는 S.hostSlot. { cid, name, conn, call, connected, lastSeen, mask }
  host: null,        // 방장 자리 표시용 객체(S.slots[S.hostSlot] === S.host)
  hostSlot: 0,       // 방장 자리(오락실 게임은 방장이 고른다)
  spectators: new Map(), // conn.peer → { conn, call, name, cid }
  prevMask: [0, 0, 0, 0],
  quality: localStorage.getItem("zarcade.quality") || "mid",
  capCanvas: null,
  capStream: null,
  muted: false,
  pad: null,
  run: "video",      // 연결 방식: "video"(방장 화면을 영상으로 보냄) | "local"(각자 실행: 참가자 휴대폰도 게임을 돌림)
  rom: null,         // 각자 실행 모드에서 참가자에게 보낼 게임 파일 { hash, size, name, file }
  gen: randomId(8),  // 게임 회차: 방장 페이지가 새로 열릴 때마다 바뀐다(참가자의 맞추기 요청이 이번 게임의 것인지 확인)
  localOk: false,    // 이 게임은 각자 실행을 쓸 수 있다(게임 중에 연결 방식을 바꿀 수 있다. 넷플레이 5단계)
  file: null,        // 지금 게임 파일(게임 중에 각자 실행으로 바꿀 때 해시를 구하고 참가자에게 보낸다)
  runVer: 0,         // 연결 방식 안내 번호(바꿀 때마다 1씩. 참가자가 놓친 안내를 ping 으로 알아채 다시 받는다)
  runLv: 0,          // 각자 실행을 켠 횟수(참가자가 영상 안내를 놓친 채 다시 각자 실행 안내를 받아도 옛 맞추기를 버리게)
  switching: false,  // 연결 방식을 바꾸는 중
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
    // 오락실 게임은 방장이 몇 P로 할지 먼저 고른다(고른 버튼을 누르는 순간 게임 시작)
    // 콘솔 게임은 자리가 자동이라 바로 시작하되, 각자 실행을 쓸 수 있으면 연결 방식만 먼저 고른다
    li.querySelector(".game-main").onclick = () => cfg.seatSelect ? askHostSeat(e, cfg)
      : canRunLocal(cfg, { size: e.size, name: e.fileName }) ? askRunMode(e, cfg) : startFromLibrary(e.id, 0);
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

async function startFromLibrary(id, hostSlot, run) {
  if (S.starting || S.game) return; // 연달아 눌러도 한 번만 시작
  S.starting = true;
  enterFullscreen(); // 터치 직후에 바로 요청해야 휴대폰에서 거부되지 않는다
  let e;
  try { e = await Library.get(id); } catch { e = null; }
  if (!e) { S.starting = false; return toast("게임을 찾을 수 없습니다"); }
  const file = new File([e.blob], e.fileName, { type: e.blob.type || "application/octet-stream" });
  // 각자 실행: 참가자가 받은 파일을 확인할 수 있도록 파일 해시를 구한다(한 번 구하면 목록에 기억).
  // 기억한 해시는 그 파일을 추가한 시각(addedAt)과 짝이 맞을 때만 쓴다(다른 탭에서 같은 이름·크기의 파일로 바꿔 넣은 경우 대비)
  let hash = null;
  if (run === "local" && canRunLocal(resolveGameConfig(e), file)) {
    hash = RomShare.isHash(e.sha256) && e.sha256For === e.addedAt ? e.sha256 : await RomShare.sha256(file).catch(() => null);
    if (!hash) toast("게임 파일을 확인하지 못해 영상으로 보냅니다", 3500);
  }
  Library.update(id, hash ? { lastPlayed: Date.now(), sha256: hash, sha256For: e.addedAt } : { lastPlayed: Date.now() });
  startGame(e, file, hostSlot, hash ? { mode: "local", hash } : null);
}

// 각자 실행 모드를 쓸 수 있는 게임인지(기종, 파일 크기, 참가자가 그대로 받아 쓸 수 있는 파일 이름)
function canRunLocal(cfg, file) {
  return LOCAL_RUN_SYSTEMS.includes(cfg.system) && file.size > 0 && file.size <= RomShare.MAX_SIZE
    && file.name.length > 0 && file.name.length <= 128 && !/[\\/]/.test(file.name);
}
// 방장이 마지막으로 고른 연결 방식(게임 시작 창의 스위치)
function loadRunMode() {
  try { return localStorage.getItem("zarcade.runMode") === "local" ? "local" : "video"; } catch { return "video"; }
}

// 방장이 게임마다 마지막으로 고른 자리(다음에 같은 게임을 고를 때 표시)
function loadHostSeats() {
  try { return JSON.parse(localStorage.getItem("zarcade.hostSeat") || "{}") || {}; } catch { return {}; }
}
function rememberHostSeat(id, slot) {
  const m = loadHostSeats();
  m[id] = slot;
  try { localStorage.setItem("zarcade.hostSeat", JSON.stringify(m)); } catch { /* 무시 */ }
}

// 게임 시작 전: 방장 자리 고르기
function askHostSeat(entry, cfg) {
  if (S.starting || S.game) return;
  const last = loadHostSeats()[entry.id];
  const hasLast = Number.isInteger(last) && last >= 0 && last < cfg.players;
  const cur = hasLast ? last : 0;
  $("seatTitle").textContent = "몇 P로 할까요?";
  $("seatHint").textContent = `${cfg.title} · 최대 ${cfg.players}인. 친구들은 들어올 때 남은 자리 중에서 고릅니다.`;
  const seats = [];
  for (let i = 0; i < cfg.players; i++) seats.push({ slot: i, sub: i === cur && hasLast ? "지난번 자리" : "", current: i === cur });
  // 연결 방식 스위치: 각자 실행을 쓸 수 있는 게임에서만 보인다
  const localOk = canRunLocal(cfg, { size: entry.size, name: entry.fileName });
  $("runRow").classList.toggle("hidden", !localOk);
  $("runLocal").checked = loadRunMode() === "local";
  renderSeatButtons($("seatBtns"), seats, slot => {
    const run = localOk && $("runLocal").checked ? "local" : "video";
    if (localOk) { try { localStorage.setItem("zarcade.runMode", run); } catch { /* 무시 */ } }
    closeSheets();
    rememberHostSeat(entry.id, slot);
    startFromLibrary(entry.id, slot, run);
  });
  openSheet("seatSheet");
}

// 게임 시작 전(자리가 자동인 콘솔 게임): 연결 방식만 고르고 시작한다. 오락실의 자리 고르기 창을 같이 쓴다
function askRunMode(entry, cfg) {
  if (S.starting || S.game) return;
  $("seatTitle").textContent = "게임 시작";
  $("seatHint").textContent = `${cfg.title} · 최대 ${cfg.players}인. 친구 자리는 들어오는 순서대로 정해집니다.`;
  $("runRow").classList.remove("hidden");
  $("runLocal").checked = loadRunMode() === "local";
  const box = $("seatBtns");
  box.textContent = "";
  const b = document.createElement("button");
  b.type = "button";
  b.className = "btn primary";
  b.style.gridColumn = "1 / -1";
  b.textContent = "시작하기";
  b.onclick = () => {
    const run = $("runLocal").checked ? "local" : "video";
    try { localStorage.setItem("zarcade.runMode", run); } catch { /* 무시 */ }
    closeSheets();
    startFromLibrary(entry.id, 0, run);
  };
  box.appendChild(b);
  openSheet("seatSheet");
}

// 게임 중: 방장 자리 바꾸기(비어 있는 자리로만)
function openHostSeatPicker() {
  if (!S.game || !S.game.seatSelect) return;
  $("seatTitle").textContent = "내 자리 바꾸기";
  $("seatHint").textContent = "친구가 쓰고 있는 자리는 고를 수 없어요.";
  $("runRow").classList.add("hidden"); // 연결 방식은 게임을 시작할 때만 고른다
  const seats = [];
  for (let i = 0; i < S.game.players; i++) {
    const s = S.slots[i];
    const mine = s === S.host;
    const other = !mine && seatHolder(i);
    const back = !mine && !other && reservedBy(i);
    seats.push({ slot: i, current: mine, taken: !!(other || back), sub: mine ? "지금 내 자리" : other ? other.name : back ? "돌아올 친구 자리" : "비어 있음" });
  }
  renderSeatButtons($("seatBtns"), seats, slot => { closeSheets(); setHostSlot(slot); });
  closeSheets();
  openSheet("seatSheet");
}

function setHostSlot(n) {
  if (!S.game || !S.game.seatSelect || !Number.isInteger(n) || n < 0 || n >= S.game.players || n === S.hostSlot) return;
  const holder = seatHolder(n);
  if (holder) return toast(`${holder.name} 님이 쓰고 있는 자리예요`);
  if (reservedBy(n)) return toast("곧 돌아올 친구 자리예요. 잠시 뒤에 다시 골라 주세요");
  const old = S.hostSlot;
  const prev = S.slots[n];
  if (prev && prev !== S.host) prev.slot = -1; // 잠시 끊겨 있던 참가자의 자리는 비운다(다시 들어오면 새로 고른다)
  clearSlot(old);
  S.slots[old] = undefined;
  S.hostSlot = n;
  S.slots[n] = S.host;
  saveSlot("host", n);
  if (S.entry) rememberHostSeat(S.entry.id, n);
  applyMask(n, S.pad ? S.pad.mask : 0, S.turbo);
  updateSeatBtn();
  toast(`방장 자리를 ${n + 1}P로 바꿨어요`);
  pushRoster();
}

function updateSeatBtn() {
  const on = !!(S.game && S.game.seatSelect);
  $("seatBtn").classList.toggle("hidden", !on);
  if (on) $("seatBtn").textContent = `내 자리 바꾸기 (지금 ${S.hostSlot + 1}P)`;
}

// ───────────────────────── 3. 게임 실행 ─────────────────────────
// run: 각자 실행이면 { mode: "local", hash(게임 파일 SHA-256) }, 아니면 null(영상)
function startGame(entry, file, hostSlot, run) {
  S.entry = entry;
  S.game = resolveGameConfig(entry);
  S.run = run && run.mode === "local" && RomShare.isHash(run.hash) && canRunLocal(S.game, file) ? "local" : "video";
  S.rom = S.run === "local" ? { hash: run.hash, size: file.size, name: file.name, file } : null;
  S.file = file;
  S.localOk = canRunLocal(S.game, file);
  S.runLv = S.run === "local" ? 1 : 0;
  // 방장 자리: 오락실 게임은 방장이 고른 자리, 그 밖에는 1P
  S.hostSlot = S.game.seatSelect && Number.isInteger(hostSlot) && hostSlot >= 0 && hostSlot < S.game.players ? hostSlot : 0;
  document.title = "Z-Arcade · " + S.game.title;
  $("libraryView").classList.add("hidden");
  $("gameView").classList.remove("hidden");
  $("menuTitle").textContent = S.game.title;
  enterFullscreen();
  WakeLock.init();

  // 방장 패드 = S.hostSlot 자리(게임 중에 바뀔 수 있으므로 매번 S.hostSlot 을 읽는다)
  S.turbo = Turbo.get(S.game.layoutKey);
  S.pad = createPad({
    root: $("pad"),
    layout: S.game.layout,
    selectLabel: S.game.selectLabel,
    startLabel: S.game.startLabel,
    startBits: S.game.startBits,
    onChange: m => applyMask(S.hostSlot, m, S.turbo),
  });
  S.pad.setTurbo(S.turbo.bits);
  Turbo.bind({
    box: $("turboBtns"), speedSel: $("turboSpeed"), note: $("turboNote"), layoutKey: S.game.layoutKey,
    onChange: t => { S.turbo = t; S.pad.setTurbo(t.bits); applyMask(S.hostSlot, S.pad.mask, t); },
  });
  S.host = { cid: "host", name: "방장", connected: true, mask: 0 };
  S.slots[S.hostSlot] = S.host;
  saveSlot("host", S.hostSlot); // 이 자리를 기억해 두던 참가자 기록은 지운다
  updateSeatBtn();
  updateRunSwitch();

  // EmulatorJS 설정(전역 변수 방식). 각자 실행 모드의 참가자와 같은 설정을 쓰도록 common.js 의 emulatorGlobals 로 만든다
  // 치트(js/cheats.js)는 각자 실행 모드에서 쓰지 않는다: 참가자 휴대폰에 같은 치트 파일·구성을 맞추는 일은 아직 없다(docs/netplay-phase3.md)
  // 각자 실행을 쓸 수 있는 게임은 연결 방식과 상관없이 같은 설정으로 켠다(게임 중에 바꿀 수 있게). 치트 파일도 늘 넣고,
  // 각자 실행 중에는 치트를 잠근다(Cheats.lock): 켜지 않은 치트 파일만으로는 결과가 갈라지지 않았다(docs/netplay-phase5.md)
  const local = S.run === "local";
  if (local) Cheats.lock(true);
  Object.assign(window, emulatorGlobals(S.game, file, { localRun: S.localOk }), {
    EJS_externalFiles: Cheats.filesFor(S.game.core, fileBase(entry.fileName)), // FBNeo 치트 파일(js/cheats.js)
    EJS_onGameStart: onEmulatorStarted,
  });
  // 프레임 단위 입력: 매 프레임 직전에 4자리의 최종 입력을 확정해 넣는다(첫 프레임부터 세도록 게임을 불러오기 전에 시작)
  // 각자 실행: 실행한 프레임의 확정 입력을 참가자에게 보내고(lsFrameEnd), 입력을 넣지 못하면 넣을 때까지 진행하지 않는다(strict)
  // 참가자가 상태를 받아 불러오는 동안에는 잠깐 진행을 멈춘다(lsHolding): 참가자가 뒤처지지 않은 채로 출발하게
  // 입력을 끝내 넣지 못하고 진행하면(onGiveUp) 참가자에게 보낸 흐름과 달라졌을 수 있으므로 모두 다시 맞추게 한다
  // 각자 실행을 쓸 수 있는 게임은 영상으로 시작해도 이 경로로 진행한다(각자 실행하는 참가자가 없으면 하는 일이 없다).
  // 엄격 모드만 연결 방식에 따라 바꾼다(setRunMode)
  NetSync.start({ inputFor: S.localOk ? f => (lsHolding() ? null : frameInputs(f)) : frameInputs, onFrameEnd: S.localOk ? lsFrameEnd : null, strict: local, onGiveUp: local ? lsResyncAll : null });
  // EEPROM 초기화 후 리셋을 기다리는 기판: 정확히 BOOT_RESET_FRAME 프레임째 직전에 한 번 다시 시작
  if (S.game.bootReset) restartEmu(BOOT_RESET_FRAME);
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
  Cheats.onStarted(emu.gameManager, S.game.core, fileBase(S.entry.fileName)); // 각자 실행 중이면 잠긴 채로(메뉴 숨김)
  if (S.game.bootReset) toast("첫 부팅 초기화 중… 잠시 후 자동으로 다시 시작합니다", 5000);
  updateRunSwitch();
  // 이미 들어와 있던 친구들에게 화면 보내기
  for (const g of allGuests()) ensureCall(g);
  pushRoster();
}

// 입력: 터치·게임패드·친구 신호는 applyMask 로 "지금 누르고 있는 버튼"(rawMask)만 바꾼다.
// 에뮬레이터에 들어가는 최종 입력은 매 프레임 직전에 frameInputs 가 프레임 번호 기준으로 확정한다(NetSync).
//  - 짧은 탭: 두 프레임 사이에 눌렀다 뗀 버튼도 tapLatch 에 모아 두었다가 다음 프레임에 넣는다.
//  - 최소 유지: 누른 버튼은 최소 MIN_HOLD_FRAMES 프레임 동안 누른 상태로 둔다(게임이 짧은 탭을 읽도록).
//  - 터보(연사): 터보 버튼을 누르고 있는 동안 프레임 번호에 맞춰 누름·뗌을 번갈아 넣는다.
// 모든 판단을 방장이 프레임 단위로 하므로, 나중에 이 확정 입력만 친구들에게 보내면 모두 같은 결과가 나온다.
const MIN_HOLD_FRAMES = 3;         // 약 50ms
const BOOT_RESET_FRAME = 720;      // EEPROM 초기화를 기다리는 기판의 자동 리셋 시점(약 12초)
const newBitArrays = () => [0, 1, 2, 3].map(() => new Array(16).fill(0));
const rawMask = [0, 0, 0, 0];      // 실제로 누르고 있는 버튼
const tapLatch = [0, 0, 0, 0];     // 지난 프레임 이후 새로 누른 버튼(그새 뗐어도 한 번은 넣는다)
const releaseNow = [false, false, false, false]; // 자리를 비웠다: 다음 프레임에 최소 유지 없이 모두 뗀다
const turboBits = [0, 0, 0, 0];    // 터보가 켜진 버튼
const turboFrames = [3, 3, 3, 3];  // 누름·뗌 한쪽이 이어지는 프레임 수
const turboStart = newBitArrays(); // 버튼별로 터보를 누르기 시작한 프레임(누르자마자 눌린 상태로 시작)
const wantMask = [0, 0, 0, 0];     // 최소 유지를 적용하기 전의 입력
const pressedAt = newBitArrays();  // 버튼별로 눌린 상태가 된 프레임
// 롤백(넷플레이 6단계): 각자 실행하며 되감기를 쓰는 참가자는 자기 자리의 "프레임별 최종 입력"(짧은 탭·최소 유지·터보까지
// 참가자 휴대폰이 처리한 값)을 프레임 번호를 붙여 미리 보낸다({t:"fi"}). 방장은 그 프레임이 오면 그 값을 그대로 넣는다.
// 참가자는 자기 입력을 그 프레임에 바로 반영해 진행하고(다른 자리는 예측), 방장 확정 입력이 오면 되감아 고친다.
// 그 프레임이 지나도록 도착하지 않으면 마지막으로 넣은 값을 유지한다(참가자는 확정 입력을 보고 되감아 맞춘다).
// 방장은 받은 입력이 몇 프레임 일찍 왔는지(sl, 최근 FI_SLACK_MS 동안의 최솟값)를 확정 입력과 함께 알려, 참가자가 앞서갈 정도를 맞추게 한다.
const FI_TIMEOUT = 1000;           // 이만큼 프레임 입력이 오지 않으면 그 자리는 보통 입력(rawMask)으로 돌아간다
const FI_AHEAD = 240;              // 이보다 먼 미래 프레임의 입력은 받지 않는다
const FI_SLACK_MS = 500;
// 자리별 { g, id, s, masks: Map(프레임 → 마스크), cur, top: 받은 가장 큰 프레임, until: 끄기 알림이 온 뒤 이 프레임까지만 씀, at, sl: [[시각, 여유]] }
const fiSlot = [null, null, null, null];
// 참가자 g 의 프레임 입력 묶음 {t:"fi", id, ep, s, a: 첫 프레임, r: 한 자리 묶음} 또는 끄기 {t:"fi", id, ep, s, on: 0, f: 마지막으로 보낸 프레임}.
// s: 참가자가 롤백을 켤 때마다 1씩 올리는 번호. 끈 번호 이하의 묶음은 늦게 온 것이므로 버린다(g.fiOff)
function onFrameInputs(g, msg) {
  const p = g.slot;
  if (p < 0 || S.slots[p] !== g || !g.ls || msg.id !== g.ls.id) return;
  if (!Number.isInteger(msg.ep) || msg.ep !== g.ep) return;
  const s = msg.s;
  if (!Number.isInteger(s) || s < 1 || s <= (g.fiOff || 0)) return;
  let fs = fiSlot[p];
  if (fs && (fs.g !== g || fs.id !== msg.id || fs.s !== s)) fs = null;
  if (msg.on === 0) {
    g.fiOff = s;
    if (!fs) return;
    // 이미 받은 프레임 입력은 그 프레임까지 그대로 쓰고(끄기 직전에 예약한 짧은 탭이 사라지지 않게) 그 뒤 보통 입력으로 돌아간다.
    // 그때까지 보통 입력으로 모인 탭은 프레임 입력에 이미 담겼으므로 버리고, 이 알림 뒤에 오는 보통 입력부터 모은다
    fs.until = Number.isInteger(msg.f) ? msg.f : -1;
    tapLatch[p] = 0;
    return;
  }
  if (fs && fs.until !== undefined) return; // (같은 번호로는 끄기 뒤에 묶음이 오지 않는다)
  if (!fs) fs = { g, id: msg.id, s, masks: new Map(), cur: S.prevMask[p] | 0, top: -1, at: 0, sl: [] };
  const next = NetSync.frame(); // 다음에 실행할 프레임
  const prevTop = fs.top;
  let top = -1, late = -1, lateMask = 0;
  const ok = Lockstep.decodeSlotRuns(msg.a, msg.r, (f, m) => {
    if (f > top) top = f;
    if (f < next) { if (f > late) { late = f; lateMask = m; } }
    else if (f < next + FI_AHEAD) fs.masks.set(f, m);
  });
  if (!ok || top < 0) return;
  fiSlot[p] = fs;
  const now = performance.now();
  fs.at = now;
  g.lastIn = now;
  if (top <= prevTop) return; // 새 프레임이 없는 묶음(다시 보낸 것·순서가 바뀌어 늦게 온 것): 여유 계산과 늦은 값 반영에 쓰지 않는다
  fs.top = top;
  // 이미 지난 프레임용 입력만 왔다(늦음): 이전에 받은 어떤 프레임보다 새 값일 때만 다음 프레임부터 그 값을 유지한다
  // (옛 묶음이 이미 적용한 버튼 뗌을 되돌리지 않게)
  if (late > prevTop && !fs.masks.size) fs.cur = lateMask;
  fs.sl.push([now, top - next]);
  while (fs.sl.length && now - fs.sl[0][0] > FI_SLACK_MS) fs.sl.shift();
}
// 자리 p 가 프레임 입력을 쓰는 중이면 그 기록을, 아니면 null
function fiActive(p) {
  const fs = fiSlot[p];
  if (!fs || S.slots[p] !== fs.g || !fs.g.ls || fs.g.ls.id !== fs.id || performance.now() - fs.at > FI_TIMEOUT) return null;
  return fs;
}

// player 자리의 입력을 바꾼다. turbo({ bits, frames })를 주면 그 자리의 터보 설정도 바꾼다.
function applyMask(player, mask, turbo) {
  if (player < 0 || player > 3) return;
  mask = (mask | 0) & 0xffff;
  const heldBefore = rawMask[player] & turboBits[player];
  if (turbo) {
    turboBits[player] = (Number(turbo.bits) | 0) & 0xffff;
    turboFrames[player] = Math.max(1, Math.min(8, Number(turbo.frames) | 0 || 3));
  }
  // 게임이 시작되기 전(로딩 중)에 눌렀다 뗀 버튼은 모으지 않는다(시작하자마자 엉뚱하게 눌리지 않도록)
  if (S.started) tapLatch[player] |= mask & ~rawMask[player];
  rawMask[player] = mask;
  // 터보 위상은 버튼마다 따로 센다(다른 터보 버튼의 뗌 위상에 짧은 탭이 묻히지 않도록)
  const newly = mask & turboBits[player] & ~heldBefore;
  if (newly) for (let bit = 0; bit < 16; bit++) if (newly & (1 << bit)) turboStart[player][bit] = NetSync.frame();
}

// 자리를 비우거나(이동·나가기), 연결이 끊기거나, 입력 신호가 끊겼을 때: 그 자리의 버튼과 대기 중인 탭을 모두 지운다.
// 최소 유지도 적용하지 않고 다음 프레임에 바로 뗀다. 터보 설정은 그 자리의 다음 입력 신호로 다시 받는다.
function clearSlot(player) {
  if (player < 0 || player > 3) return;
  rawMask[player] = 0;
  tapLatch[player] = 0;
  turboBits[player] = 0;
  releaseNow[player] = true;
  fiSlot[player] = null;
}

// 프레임 f 직전에 player 자리의 최종 입력을 정한다
function frameMask(player, f) {
  // 롤백 참가자: 그 참가자가 이 프레임용으로 보낸 최종 입력(없으면 마지막 값 유지)
  let fs = fiActive(player);
  // 끄기 알림이 왔고 받은 프레임 입력을 다 썼다: 이 프레임부터 보통 입력으로
  if (fs && fs.until !== undefined && f > fs.until) { fiSlot[player] = null; fs = null; }
  if (fs) {
    if (fs.masks.has(f)) fs.cur = fs.masks.get(f);
    for (const k of fs.masks.keys()) if (k <= f) fs.masks.delete(k);
    // 보통 입력으로 모인 탭은 프레임 입력에 담겨 있으므로 버린다. 끄기 알림 뒤(until 이 있음)에 온 보통 입력은 돌아간 뒤에 넣는다
    if (fs.until === undefined) tapLatch[player] = 0;
    const prev = S.prevMask[player];
    // 보통 입력으로 돌아갈 때 최소 유지가 이어지도록 눌린 프레임을 기록한다
    const pressed = fs.cur & ~prev;
    if (pressed) for (let bit = 0; bit < 16; bit++) if (pressed & (1 << bit)) pressedAt[player][bit] = f;
    wantMask[player] = fs.cur;
    S.prevMask[player] = fs.cur;
    return fs.cur;
  }
  if (releaseNow[player]) {
    releaseNow[player] = false;
    wantMask[player] = 0;
    S.prevMask[player] = 0;
    return 0;
  }
  const raw = rawMask[player] | tapLatch[player];
  tapLatch[player] = 0;
  const held = raw & turboBits[player];
  let mask = raw;
  if (held) {
    for (let bit = 0; bit < 16; bit++) {
      const b = 1 << bit;
      if (!(held & b)) continue;
      const on = Math.floor((f - turboStart[player][bit]) / turboFrames[player]) % 2 === 0;
      if (!on) mask &= ~b;
    }
  }
  wantMask[player] = mask;
  const prev = S.prevMask[player];
  let next = mask;
  for (let bit = 0; bit < 16; bit++) {
    const b = 1 << bit;
    if ((prev & b) && !(mask & b)) {
      // 터보가 만든 뗌은 프레임에 맞춘 것이므로 최소 유지를 적용하지 않는다
      if (!(held & b) && f - pressedAt[player][bit] < MIN_HOLD_FRAMES) next |= b;
    } else if ((next & b) && !(prev & b)) {
      pressedAt[player][bit] = f;
    }
  }
  S.prevMask[player] = next;
  return next;
}

function frameInputs(f) {
  return [frameMask(0, f), frameMask(1, f), frameMask(2, f), frameMask(3, f)];
}

// 게임을 처음부터 다시 시작한다. 게임 상태를 바꾸는 조작이므로 프레임 경계(at)에서 한다.
// frame 을 주지 않으면 다음 프레임 직전에 한다. 리셋 전에 모인 짧은 탭은 버린다.
// 각자 실행 모드에서는 명령 기록(lsCmds)에 남겨 참가자도 같은 프레임에 다시 시작하게 한다.
function restartEmu(frame) {
  let entry = null;
  const f = NetSync.at(frame === undefined ? NetSync.frame() : frame, at => {
    tapLatch.fill(0);
    try {
      window.EJS_emulator.gameManager.restart();
    } catch (e) {
      // 방장에서 실패한 명령은 참가자에게 보내지 않는다. 상태와 함께 이미 받은 참가자가 있을 수 있고
      // 방장 게임이 일부만 바뀌었을 수도 있으므로, 각자 실행 중인 참가자는 모두 다시 맞추게 한다.
      if (entry) { entry.failed = true; lsResyncAll(); }
      throw e;
    }
    if (entry) entry.done = true;
    lsSettleFrame = at + LS_SETTLE; // 다시 시작 직후에는 참가자에게 보낼 상태를 저장하지 않는다(아래 LS_SETTLE)
  });
  // 영상으로 진행 중이어도 기록한다(게임 중에 각자 실행으로 바꾼 뒤 맞추는 참가자에게 아직 실행하지 않은 다시 시작을 보내야 한다)
  if (S.localOk) entry = lsCommand(f, "restart");
  return f;
}

// ───────────────────────── 3-1. 각자 실행: 확정 입력 보내기(넷플레이 3단계, js/lockstep.js) ─────────────────────────
// 각자 실행하는 참가자 g 에는 g.ls = { id, att, F, ack, exec, live, loaded, holdUntil } 가 붙는다.
//  id: 맞추기 번호(상태를 보낼 때마다 새로), att: 참가자가 정한 시도 번호(늦게 온 그만둠 알림을 가려낸다),
//  F: 보낸 상태의 프레임, ack: 참가자가 빠짐없이 받았다고 알린 마지막 프레임, exec: 참가자가 실제로 진행한 마지막 프레임,
//  live: 참가자가 상태를 불러와 진행을 시작함(이때부터 영상을 보내지 않는다), loaded: 이 맞추기 번호의 상태를 불러왔다고 알림,
//  holdUntil: 불러왔다는 알림을 기다리며 방장이 진행을 멈추는 마감 시각(0 = 멈추지 않음)
const LS_BEHIND = 600;    // 참가자가 받거나 진행한 프레임이 이만큼(약 10초) 뒤처지면 멈추고 영상으로 돌린다(참가자가 다시 맞춤)
const LS_HOLD_MS = 2500;  // 상태를 저장한 뒤 참가자가 불러왔다고 알릴 때까지 방장이 진행을 멈추는 최대 시간
const LS_HOLD_GAP = 5000; // 방장 멈춤은 방 전체에서 이 간격에 한 번까지(여러 참가자가 잇달아 맞춰도 게임이 계속 멈추지 않게)
const LS_SYNC_GAP = 3000; // 한 기기(cid)의 맞추기 요청은 이 간격에 한 번까지(다시 연결해도 이어서 센다)
const LS_MAX_SENDS = 2;   // 동시에 보내는 상태 수
// 부팅·다시 시작 뒤 이 프레임 수(약 2초)가 지나기 전에는 상태를 저장하지 않는다. 다시 시작 7프레임 뒤에 저장한 상태를 불러온
// 참가자가 크게 갈라졌다: 상태에 담기지 않는 코어 내부 값이 부팅·다시 시작 직후 몇 프레임 동안 바뀌다가 자리 잡는 것으로 보인다
// (참가자도 자기 코어가 부팅·다시 시작 뒤 같은 프레임 수를 돈 다음에만 상태를 불러온다: join.js LS_SETTLE, docs/netplay-phase3·4.md)
const LS_SETTLE = 120;
let lsSettleFrame = LS_SETTLE;
const lsCmds = [];        // 프레임 지정 명령 기록 { id, f, k, done, failed }
const lsSyncAt = new Map(); // 기기(cid) → 마지막 맞추기 요청 시각
let lsCmdSeq = 0, lsSyncSeq = 0, lsLastHold = -1e9;
const lsSyncConns = new Set(); // 열려 있는 맞추기 연결
// 디싱크 감지(4단계): 방장이 Lockstep.HASH_EVERY 프레임마다 만든 마지막 상태 해시 { f, s, bs, h }.
// 각자 실행 중인 참가자에게 보내면 참가자가 같은 프레임의 자기 해시와 비교해, 크게 다르면 스스로 다시 맞춘다
let lsHash = null;
const LS_HASH_RESEND = 250; // 참가자가 받았다고 알리지 않으면 이 간격(ms)으로 다시 보낸다(순서·도착 보장 없는 연결)

// 상태를 저장해 보낸 뒤 아직 불러왔다는 알림이 없는 참가자가 있으면(최대 LS_HOLD_MS) 방장도 진행하지 않는다.
// 그사이 방장이 앞서 가면 참가자가 그만큼 뒤처진 채로 출발하고, 휴대폰이 더 빨리 돌 수 없으면 그 뒤처짐이 계속 남는다.
function lsHolding() {
  const now = performance.now();
  for (const g of allGuests()) if (g.ls && !g.ls.loaded && now < g.ls.holdUntil) return true;
  return false;
}

function lsCommand(f, k) {
  const entry = { id: ++lsCmdSeq, f, k, done: false, failed: false };
  lsCmds.push(entry);
  return entry;
}

// 방장이 프레임 하나를 실행할 때마다: 각자 실행하는 참가자에게 받지 못한 프레임부터 지금까지의 확정 입력을 보낸다
function lsFrameEnd(frame) {
  // 오래된 명령 기록 정리(입력 기록 보관 범위 밖)
  while (lsCmds.length && lsCmds[0].f < frame - 1100) lsCmds.shift();
  // 프레임 frame 을 실행하기 직전(그 프레임의 명령보다도 먼저)의 상태 해시. 참가자도 같은 경계에서 만든다
  if (frame % Lockstep.HASH_EVERY === 0 && allGuests().some(g => g.ls && g.ls.loaded)) lsHashAt(frame);
  for (const g of allGuests()) if (g.ls) lsSend(g, frame);
}
function lsHashAt(frame) {
  lsHash = null;
  let bytes = null;
  try { bytes = window.EJS_emulator.gameManager.getState(); } catch (e) { console.warn("해시용 상태 저장 실패", e); }
  if (bytes && bytes.length) lsHash = Object.assign({ f: frame }, Lockstep.blockHashes(bytes));
}
// 마지막 해시를 아직 받지 못한 참가자에게 보낸다(참가자가 "la" 의 hf 로 받은 해시 프레임을 알린다)
function lsSendHash(g) {
  const ls = g.ls, h = lsHash;
  if (!h || !ls.loaded || h.f <= ls.F || ls.hf >= h.f) return;
  const now = performance.now();
  if (now - ls.lhAt < LS_HASH_RESEND) return;
  ls.lhAt = now;
  safeSend(g.conn, { t: "lh", id: ls.id, f: h.f, s: h.s, bs: h.bs, h: h.h });
}
function lsSend(g, frame) {
  const ls = g.ls;
  const last = frame - 1; // 실행을 마친 마지막 프레임
  // 상태를 보내는 동안에는 참가자가 아직 받을 수 없으므로 뒤처짐을 따지지 않는다
  if (!g.lsReq && last - Math.min(ls.ack, ls.exec) > LS_BEHIND) return lsStop(g, "behind");
  // 보내는 쪽 대기열이 밀려 있으면 이번에는 건너뛴다(같은 구간을 프레임마다 쌓지 않고, 다음에 최신 ack 기준으로 다시 묶는다)
  const dc = g.conn.dataChannel;
  if ((g.conn.bufferSize || 0) > 0 || (dc && dc.bufferedAmount > 64 * 1024)) return;
  lsSendHash(g);
  const from = ls.ack + 1, to = Math.min(last, from + Lockstep.WINDOW - 1);
  if (to < from) return;
  const runs = Lockstep.encodeRuns(from, to, f => NetSync.masksAt(f));
  if (!runs) return lsStop(g, "behind");
  // 상태와 함께 보낸 명령(F 프레임)은 빼고, 그 뒤 프레임의 명령만 함께 보낸다(방장에서 실패한 명령은 보내지 않는다)
  const c = lsCmds.filter(x => x.f >= from && x.f <= to && x.f > ls.F && !x.failed).map(x => [x.id, x.f, x.k]);
  if (c.length > Lockstep.MAX_COMMANDS) return lsStop(g, "resync");
  const m = { t: "ls", id: ls.id, a: from, r: runs };
  if (c.length) m.c = c;
  // 롤백 참가자: 보낸 프레임 입력이 최근에 가장 늦게(덜 일찍) 도착했을 때 몇 프레임 일찍 왔는지(음수 = 늦음)
  const fs = g.slot >= 0 ? fiActive(g.slot) : null;
  if (fs && fs.g === g && fs.sl.length) m.sl = Math.min(...fs.sl.map(x => x[1]));
  safeSend(g.conn, m);
}
// 각자 실행을 멈추고 영상으로 돌린다. why 를 주면 참가자에게 알린다(참가자가 스스로 그만둔 경우는 알리지 않음).
// 이 알림이 빠지더라도, 참가자가 옛 번호로 받은 프레임을 알려 오면 다시 알린다("la" 처리)
function lsStop(g, why) {
  const ls = g.ls;
  if (!ls) return;
  g.ls = null;
  if (g.slot >= 0 && fiSlot[g.slot] && fiSlot[g.slot].g === g) fiSlot[g.slot] = null;
  if (why) safeSend(g.conn, { t: "ls-stop", id: ls.id, why });
  if (ls.live && why === "behind") toast(`${g.name} 님 휴대폰이 게임을 따라오지 못해 영상으로 돌렸어요`, 3500);
  ensureCall(g);
  pushRoster();
}
// 방장 게임이 참가자에게 보낸 흐름과 달라졌을 수 있다(명령 실패, 입력 넣기 실패) → 각자 실행 중인 참가자를 모두 다시 맞추게 한다
function lsResyncAll() {
  for (const g of allGuests()) if (g.ls) lsStop(g, "resync");
}

// 참가자가 상태를 받으러 연 연결(metadata.kind = "sync"). 지금 방에 들어와 있는 참가자(같은 PeerJS 주소)에게만 보낸다.
function lsGuestByPeer(peerId) {
  return allGuests().find(g => g.cid && g.conn.peer === peerId) || null;
}
function onSyncConnection(conn) {
  const close = () => { try { conn.close(); } catch { /* 무시 */ } };
  if (S.run !== "local" || !S.rom) { setTimeout(close, 0); return; }
  let asked = false, reqGuest = null, req = null, captured = false;
  const noRequest = setTimeout(() => { if (!asked) close(); }, 10_000);
  lsSyncConns.add(conn); // 영상으로 바꾸면 닫는다(setRunMode)
  const no = reason => { Lockstep.sendJson(conn, { t: "err", reason }); setTimeout(close, 500); };
  conn.on("data", d => {
    if (asked || typeof d !== "string") return;
    let m;
    try { m = JSON.parse(d); } catch { return; }
    if (!m || m.t !== "get") return;
    asked = true;
    clearTimeout(noRequest);
    const g = lsGuestByPeer(conn.peer);
    if (!S.started) return no("방장 게임이 아직 켜지는 중이에요");
    if (!g || m.gen !== S.gen) return no("지금 방의 게임이 아니에요");
    if (g.lsReq) return no("이미 맞추는 중이에요");
    const now = performance.now();
    if (now - (lsSyncAt.get(g.cid) || -1e9) < LS_SYNC_GAP) return no("잠시 뒤에 다시 맞춰 주세요");
    if (allGuests().filter(x => x.lsReq).length >= LS_MAX_SENDS) return no("다른 친구와 맞추는 중이에요");
    lsSyncAt.set(g.cid, now);
    const att = Number.isInteger(m.att) ? m.att : 0;
    const token = {};
    reqGuest = g; req = token;
    g.lsReq = token; // 진행 중인 맞추기(연결이 닫히면 취소)
    const finish = () => { if (g.lsReq === token) g.lsReq = null; };
    // 다음 프레임 경계에서 상태를 저장한다(그 프레임의 입력을 넣기 직전 = 프레임 f 를 실행하기 전 상태).
    // 부팅·다시 시작 직후라면 자리 잡을 때까지 미룬다(그 사이 다시 시작하면 또 미룬다)
    const capture = f => {
      if (g.lsReq !== token) return; // 그사이 연결이 닫혀 취소됨
      if (S.run !== "local") { finish(); return no("영상으로 바뀌었어요"); } // 그사이 방장이 연결 방식을 바꿈
      if (f < lsSettleFrame) { NetSync.at(lsSettleFrame, capture); return; }
      captured = true;
      let bytes = null;
      try { bytes = window.EJS_emulator.gameManager.getState(); } catch (e) { console.warn("상태 저장 실패", e); }
      if (!bytes || !bytes.length || g._gone || !conn.open) { finish(); return no("게임 상태를 저장하지 못했어요"); }
      // 이 프레임에 아직 실행하지 않은 명령(상태 저장 뒤에 예약된 것)과 그 뒤의 명령을 함께 보낸다
      const cmds = lsCmds.filter(x => x.f >= f && !x.done && !x.failed).map(x => [x.id, x.f, x.k]);
      if (cmds.length > Lockstep.MAX_COMMANDS) { finish(); return no("예약된 명령이 너무 많아요"); }
      const id = ++lsSyncSeq;
      const old = g.ls;
      const t = performance.now();
      const hold = t - lsLastHold > LS_HOLD_GAP;
      if (hold) lsLastHold = t;
      g.ls = { id, att, F: f, ack: f - 1, exec: f - 1, live: !!(old && old.live), loaded: false, holdUntil: hold ? t + LS_HOLD_MS : 0, hf: -1, lhAt: 0 };
      Lockstep.sendState(conn, { t: "meta", id, f, c: cmds }, bytes)
        .catch(e => {
          console.warn("상태 보내기 실패", e);
          if (g.ls && g.ls.id === id) { if (g.ls.live) lsStop(g, null); else g.ls = null; }
        })
        .finally(finish);
    };
    NetSync.at(Math.max(NetSync.frame(), lsSettleFrame), capture);
  });
  conn.on("close", () => {
    clearTimeout(noRequest);
    lsSyncConns.delete(conn);
    // 상태를 저장하기 전에 닫혔으면 요청을 취소한다(저장한 뒤라면 보내기가 실패하며 정리된다)
    if (reqGuest && reqGuest.lsReq === req && !captured) reqGuest.lsReq = null;
  });
  conn.on("error", close);
}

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
  return [...S.slots.filter(s => s && s !== S.host), ...S.spectators.values()].filter(g => g.conn && g.connected);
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
      // 게임을 바꿔 방을 다시 연 경우: 먼저 있던 친구들이 돌아올 자리를 60초 동안 비워 둔다
      if (HAD_ROOM && !reserveUntil) reserveUntil = Date.now() + 60_000;
      sessionStorage.setItem("zarcade.roomCode", code);
      $("roomCode").textContent = code;
      $("inviteCode").textContent = code;
      $("qrBox").innerHTML = qrSvg(joinUrl(code));
      setNet("방 열림", "ok");
      if (!allGuests().length && !params.has("noinvite")) openSheet("inviteSheet");
    });
    // 게임 파일 전송용·상태 맞추기용 연결(각자 실행 모드)은 따로 처리한다
    peer.on("connection", conn => {
      const kind = conn.metadata && conn.metadata.kind;
      if (kind === "rom") onRomConnection(conn);
      else if (kind === "sync") onSyncConnection(conn);
      else onGuestConnection(conn);
    });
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
      if (g.slot >= 0 && S.slots[g.slot] === g) clearSlot(g.slot);
      if (pc.iceConnectionState !== "disconnected") { clearInterval(watch); gone(); }
    }
    if (!conn.open && pc.iceConnectionState === "closed") clearInterval(watch);
  }, 1000);
  g._watch = watch;
}

// 각자 실행 모드: 참가자가 게임 파일을 받으러 연 연결. 지금 자리에 앉아 있는 참가자(같은 PeerJS 주소)에게만 보낸다.
const MAX_ROM_SENDS = 3; // 동시에 보내는 수(자리가 최대 3개 남으므로)
let romSends = 0;
function seatedGuestByPeer(peerId) {
  return S.slots.find(s => s && s !== S.host && !s._gone && s.conn && s.conn.peer === peerId && s.slot >= 0) || null;
}
function onRomConnection(conn) {
  const close = () => { try { conn.close(); } catch { /* 무시 */ } };
  if (S.run !== "local" || !S.rom) { setTimeout(close, 0); return; }
  // 전송 수는 "자리에 앉은 참가자의 요청을 받아들인 때"부터 연결이 닫힐 때까지 센다.
  // 요청 없이 열어만 둔 연결은 세지 않고 10초 뒤 닫는다(정상 참가자의 자리를 막지 않게).
  let active = false;
  const noRequest = setTimeout(() => { if (!active) close(); }, 10_000);
  RomShare.serve(conn, {
    getRom: hash => {
      if (!seatedGuestByPeer(conn.peer) || !S.rom || hash !== S.rom.hash || romSends >= MAX_ROM_SENDS) return null;
      active = true;
      romSends++;
      clearTimeout(noRequest);
      return S.rom;
    },
    // 보내는 도중 관전으로 옮기거나 나가면 멈춘다(진행이 멈춘 전송은 romshare.js 가 20초 뒤 끊는다)
    allowed: () => !!(S.rom && seatedGuestByPeer(conn.peer)),
    onClose: () => {
      clearTimeout(noRequest);
      if (active) { active = false; romSends--; }
    },
  });
}

function onGuestMessage(g, msg) {
  if (!msg || typeof msg !== "object" || g._gone) return; // 이미 나간 연결의 늦은 메시지는 무시
  g.lastSeen = Date.now();
  switch (msg.t) {
    case "hello": {
      if (g.cid) return; // 한 연결에서 인사는 한 번만
      g.cid = String(msg.cid || "").slice(0, 64) || randomId(8);
      if (g.cid === "host") g.cid = randomId(8); // 방장 자리 기록과 겹치지 않게
      g.name = String(msg.name || "").slice(0, 12) || "친구";
      // want: 참가 주소에 ?seat=번호 로 미리 정한 자리(0부터). 없으면 들어온 뒤 고른다
      assignSlot(g, Number.isInteger(msg.want) ? msg.want : -1);
      break;
    }
    case "seat":
      // 참가자가 자리를 고름: slot(0부터), -1 = 관전, auto = 빈자리 아무 데나
      if (g.cid) requestSeat(g, msg.auto ? "auto" : (Number.isInteger(msg.slot) ? msg.slot : -2));
      break;
    case "in": {
      if (g.slot < 0 || S.slots[g.slot] !== g) return;
      // 자리를 옮기기 전에 보낸 입력은 버린다(ep 를 안 보내는 예전 참가 화면은 그대로 받는다)
      if (Number.isInteger(msg.ep) && msg.ep !== g.ep) return;
      const seq = Number(msg.s) || 0;
      if (seq <= g.lastSeq && g.lastSeq - seq < 100000) return; // 늦게 도착한 옛 입력은 버림
      g.lastSeq = seq;
      g.lastIn = performance.now();
      // tb: 터보 버튼, tr: 터보 속도(누름·뗌 한쪽 프레임 수). 예전 참가 화면은 보내지 않으므로 0(터보 없음)
      applyMask(g.slot, (Number(msg.m) | 0) & 0xffff, { bits: Number(msg.tb) | 0, frames: Number(msg.tr) | 0 });
      break;
    }
    case "fi":
      // 롤백 참가자의 프레임별 입력(위 onFrameInputs)
      onFrameInputs(g, msg);
      break;
    case "ping":
      safeSend(g.conn, { t: "pong", ts: Number(msg.ts) || 0 });
      // 참가자가 연결 방식 안내를 놓쳤으면 다시 보낸다(순서·도착 보장 없는 연결)
      if (S.game && (msg.rv !== S.runVer || msg.gen !== S.gen)) sendRun(g);
      break;
    case "emu": {
      // 각자 실행 모드: 참가자 휴대폰의 게임 준비 상태(loading: 받는 중, ready: 에뮬레이터 대기 중, failed: 실패)
      const st = ["loading", "ready", "failed"].includes(msg.state) ? msg.state : null;
      if (!st || !S.rom || msg.hash !== S.rom.hash) return;
      // 순서 보장이 없는 채널이라 늦게 도착한 옛 보고(예: ready 뒤의 loading)는 순번으로 버린다
      const seq = Number(msg.s) || 0;
      if (seq && seq <= (g.emuSeq || 0)) return;
      if (seq) g.emuSeq = seq;
      if (g.emu === st) return;
      g.emu = st;
      if (st === "ready") toast(`${g.name} 님 휴대폰에서 게임 준비 완료(각자 실행)`);
      else if (st === "failed") toast(`${g.name} 님은 게임을 받지 못해 영상으로 계속합니다`, 3500);
      pushRoster();
      break;
    }
    case "la": {
      // 각자 실행: 참가자가 빠짐없이 받은 마지막 프레임(f), 다음에 진행할 프레임(x). live = 상태를 불러와 진행을 시작함
      const ls = g.ls;
      if (!Number.isInteger(msg.id) || !Number.isInteger(msg.f)) return;
      if (!ls || msg.id !== ls.id) {
        // 이미 멈춘(또는 바뀐) 맞추기 번호의 알림: 멈춤 알림이 빠졌을 수 있으므로 다시 알린다(0.3초에 한 번까지).
        // 참가자가 새로 맞추는 중이면 옛 번호의 멈춤 알림은 무시한다.
        if (performance.now() - (g.lsStopSent || 0) > 300) { g.lsStopSent = performance.now(); safeSend(g.conn, { t: "ls-stop", id: msg.id, why: "stale" }); }
        return;
      }
      ls.loaded = true; // 참가자는 상태를 다 불러온 뒤에만 이 번호로 알린다
      if (msg.f > ls.ack && msg.f < NetSync.frame()) ls.ack = msg.f;
      if (Number.isInteger(msg.x)) ls.exec = Math.max(ls.exec, Math.min(msg.x - 1, ls.ack));
      // 받은 마지막 방장 해시 프레임(방장이 만든 마지막 해시보다 뒤일 수는 없다)
      if (Number.isInteger(msg.hf) && msg.hf > ls.hf && lsHash && msg.hf <= lsHash.f) ls.hf = msg.hf;
      if (msg.live && !ls.live) {
        ls.live = true;
        // 이제 참가자 휴대폰이 게임 화면·소리를 직접 만든다 → 영상 송출을 끊는다
        if (g.call) { const c = g.call; g.call = null; try { c.close(); } catch { /* 무시 */ } }
        toast(`${g.name} 님 휴대폰에서 각자 실행 시작`);
        pushRoster();
      }
      break;
    }
    case "ls-desync":
      // 참가자가 자기 상태 해시가 방장과 크게 다르다고 알려 옴(참가자는 스스로 다시 맞춘다). 기록만 남긴다
      if (g.ls && msg.id === g.ls.id) {
        g.lsDesyncs = (g.lsDesyncs || 0) + 1;
        console.info(`${g.name} 님 디싱크 감지: 프레임 ${msg.f}, 다른 조각 ${msg.d}/${msg.n} (누적 ${g.lsDesyncs}회)`);
      }
      break;
    case "ls-quit":
      // 참가자가 각자 실행을 그만둠(에뮬레이터 오류 등) → 영상으로
      // att: 참가자의 맞추기 시도 번호(다시 맞추다 실패해 새 맞추기 번호를 모를 때). 늦게 온 옛 시도의 알림은 무시한다
      if (g.ls && (msg.id === g.ls.id || (Number.isInteger(msg.att) && msg.att > 0 && msg.att === g.ls.att))) lsStop(g, null);
      break;
    case "need-video":
      // 참가자가 화면을 못 받고 있다고 알려 옴 → 화면 연결을 새로 건다(5초에 한 번까지)
      if (g.cid && performance.now() - (g._lastRecall || 0) > 5000) { g._lastRecall = performance.now(); ensureCall(g, true); }
      break;
    case "bye":
      // leave: 참가자가 '나가기'를 누름 → 자리를 바로 비운다(새로고침·앱 전환은 자리를 잠시 맡아 둔다)
      if (msg.leave) releaseSeat(g, true);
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

function forgetSlot(cid) {
  const m = loadSlotMap();
  if (!(cid in m)) return;
  delete m[cid];
  try { sessionStorage.setItem("zarcade.slotMap", JSON.stringify(m)); } catch { /* 무시 */ }
}

// 방장이 게임을 바꿔 방을 다시 연 직후 60초 동안만, 다른 기기가 기억해 둔 자리를 비워 둔다(그 사람이 돌아올 자리).
// 예전에는 이미 나간 사람의 기록까지 계속 피해서, 순서대로 들어와도 2P를 건너뛰고 3P가 되는 일이 있었다.
const HAD_ROOM = !!sessionStorage.getItem("zarcade.roomCode");
let reserveUntil = 0;

const SEAT_HOLD = 60_000; // 잠깐 끊긴 참가자의 자리를 맡아 두는 시간
function maxPlayers() { return S.game ? S.game.players : 4; }

// i번 자리를 지금 쓰고 있는(또는 잠깐 끊겨 맡아 둔) 사람. except 는 본인이라 빼고 본다.
function seatHolder(i, except) {
  const s = S.slots[i];
  if (!s || s === except) return null;
  if (s === S.host || s.connected || Date.now() - s.lastSeen <= SEAT_HOLD) return s;
  return null;
}
// 방을 다시 연 직후, 아직 돌아오지 않은 다른 기기가 기억해 둔 자리인지
function reservedBy(i, g) {
  if (Date.now() > reserveUntil) return null;
  for (const [cid, s] of Object.entries(loadSlotMap())) {
    if (s !== i || cid === "host" || (g && cid === g.cid)) continue;
    if (S.slots.some(x => x && x.cid === cid) || [...S.spectators.values()].some(x => x.cid === cid)) continue; // 이미 돌아옴
    return cid;
  }
  return null;
}
function seatFree(i, g) {
  return Number.isInteger(i) && i >= 0 && i < maxPlayers() && !seatHolder(i, g) && !reservedBy(i, g);
}
// 빈자리 아무 데나: 1P부터 차례로. 다 차 있으면 돌아올 사람 몫으로 비워 둔 자리라도 쓴다.
function autoSlot(g) {
  const max = maxPlayers();
  for (let i = 0; i < max; i++) if (seatFree(i, g)) return i;
  for (let i = 0; i < max; i++) if (!seatHolder(i, g)) return i;
  return -1;
}
// 관전 인원(자리를 고르는 중인 사람은 빼고 센다)
function spectatorCount(except) {
  return [...S.spectators.values()].filter(x => x !== except && x.connected && !x._gone && !x.picking).length;
}
// 자리를 고르는 중인 사람 수. 빈자리 수만큼만 받아, 관전 정원을 넘겨 영상 송출이 늘어나지 않게 한다.
function pickerCount(except) {
  return [...S.spectators.values()].filter(x => x !== except && x.connected && !x._gone && x.picking).length;
}
// 앉을 수 있는 자리 수(autoSlot 과 같은 기준: 지금 쓰는 사람이 없는 자리)
function openSeatCount(g) {
  let n = 0;
  for (let i = 0; i < maxPlayers(); i++) if (!seatHolder(i, g)) n++;
  return n;
}

// 자리 번호(ep): 자리가 바뀔 때마다 늘린다. 참가자는 welcome 으로 받은 ep 를 입력에 붙여 보내고,
// 방장은 ep 가 다른 입력(자리를 옮기기 전에 보낸 것)을 버린다. 순서 보장이 없는 채널이라 필요하다.
let seatEpoch = 0;

// 같은 기기(cid)가 새로 접속하면 예전 연결은 닫는다(한 기기가 자리 두 개를 차지하지 않게)
function supersede(g) {
  for (const x of [...S.slots.filter(Boolean), ...S.spectators.values()]) {
    if (x === g || x === S.host || x.cid !== g.cid || x._gone) continue;
    try { if (x.conn) x.conn.close(); } catch { /* 무시 */ }
    onGuestGone(x);
  }
}

// g 를 slot 자리에 앉힌다(앉아 있던 자리·관전 목록에서는 뺀다)
function occupy(g, slot) {
  if (g.slot >= 0 && g.slot !== slot && S.slots[g.slot] === g) { clearSlot(g.slot); S.slots[g.slot] = undefined; }
  if (g.conn && S.spectators.get(g.conn.peer) === g) S.spectators.delete(g.conn.peer);
  g.picking = false;
  g.ep = ++seatEpoch;
  g.slot = slot;
  S.slots[slot] = g;
  saveSlot(g.cid, slot);
  clearSlot(slot); // 새 사람의 터보 설정은 첫 입력 신호로 받는다
}
// g 가 앉아 있던 자리를 비운다. forget 이면 다시 들어와도 그 자리로 돌려보내지 않는다.
function releaseSeat(g, forget) {
  if (g.slot >= 0 && S.slots[g.slot] === g) { clearSlot(g.slot); S.slots[g.slot] = undefined; }
  g.slot = -1;
  if (forget && g.cid) forgetSlot(g.cid);
}
function toSpectator(g, picking) {
  const was = g.slot;
  releaseSeat(g, false);
  if (was >= 0 || !g.ep) g.ep = ++seatEpoch;
  g.picking = !!picking;
  S.spectators.set(g.conn.peer, g);
}

function assignSlot(g, want) {
  const max = maxPlayers();
  let slot = -1;
  supersede(g);
  // 1) 같은 기기(cid)가 지금 쓰고 있는 자리(재접속)
  const same = S.slots.findIndex(s => s && s !== S.host && s.cid === g.cid);
  if (same >= 0 && same < max) {
    const old = S.slots[same];
    if (old.conn && old.conn !== g.conn) { try { old.conn.close(); } catch { /* 무시 */ } if (old.call) try { old.call.close(); } catch { /* 무시 */ } }
    slot = same;
  } else {
    // 2) 방장이 새로고침(게임 바꾸기)하기 전에 이 기기가 쓰던 자리가 비어 있으면 그 자리
    const remembered = loadSlotMap()[g.cid];
    if (Number.isInteger(remembered) && remembered >= 0 && remembered < max && !seatHolder(remembered, g)) slot = remembered;
  }
  // 같은 기기의 예전 관전 기록은 정리
  for (const [k, x] of S.spectators) if (x !== g && x.cid === g.cid) S.spectators.delete(k);
  // 3) 오락실: 주소로 미리 정한 자리가 비어 있으면 그 자리, 아니면 들어와서 직접 고른다
  //    그 밖의 기종: 지금처럼 빈자리 자동 배정
  let pick = false;
  if (slot < 0) {
    if (S.game && S.game.seatSelect) {
      if (seatFree(want, g)) slot = want;
      else pick = true;
    } else {
      slot = autoSlot(g);
    }
  }
  if (slot >= 0) {
    occupy(g, slot);
  } else {
    // 자리를 고르는 동안과 관전은 관전 목록에 둔다. 고르는 사람은 빈자리 수만큼만 받고,
    // 고를 자리가 없으면 관전으로, 관전도 가득하면 돌려보낸다.
    const canPick = pick && pickerCount(g) < openSeatCount(g);
    if (!canPick && spectatorCount(g) >= MAX_SPECTATORS) {
      safeSend(g.conn, { t: "full" });
      setTimeout(() => { try { g.conn.close(); } catch { /* 무시 */ } onGuestGone(g); }, 300);
      return;
    }
    if (!canPick) pick = false;
    toSpectator(g, pick);
  }
  sendWelcome(g, pick);
  toast(g.slot >= 0 ? `${g.name} 님이 ${g.slot + 1}P로 들어왔어요`
    : pick ? `${g.name} 님이 들어와 자리를 고르는 중이에요` : `${g.name} 님이 관전으로 들어왔어요`);
  if (allGuests().length) closeSheet("inviteSheet");
  ensureCall(g);
  pushRoster();
}

// pick: 참가자 화면에 자리 고르기 창을 띄우라는 뜻
function sendWelcome(g, pick) {
  safeSend(g.conn, {
    t: "welcome",
    slot: g.slot,
    ep: g.ep || 0, // 늦게 도착한 옛 welcome 을 참가자가 걸러 낼 수 있게
    pick: !!pick,
    seatSelect: !!S.game.seatSelect,
    title: S.game.title,
    system: S.game.system,
    layoutKey: S.game.layoutKey,
    players: S.game.players,
    selectLabel: S.game.selectLabel,
    startLabel: S.game.startLabel,
    startBits: S.game.startBits,
    run: runInfo(),
  });
}

// 연결 방식 안내. 각자 실행이면 참가자가 받을 게임 파일과, 같은 설정인지 확인할 값(fp), 게임 회차(gen)를 함께 보낸다.
// 참가자는 게임을 준비한 뒤 gen 을 붙여 상태를 요청하고, 상태를 불러오면 영상 대신 자기 휴대폰 화면으로 본다.
// 게임 중에 영상으로 바꾼 뒤에도 게임 정보를 함께 보낸다(참가자가 이미 켠 에뮬레이터를 같은 게임으로 알아보고 두었다가 다시 쓰게).
// rv·gen: 안내 번호와 게임 회차. 참가자가 ping 에 받은 번호를 실어 보내면, 놓친 안내를 pong 과 함께 다시 보낸다
function runInfo() {
  if (!S.rom) return { mode: "video", rv: S.runVer, gen: S.gen };
  return { mode: S.run, hash: S.rom.hash, size: S.rom.size, name: S.rom.name, system: S.game.system, fp: emulatorFingerprint(S.game), gen: S.gen, rv: S.runVer, lv: S.runLv };
}
function sendRun(g) { safeSend(g.conn, { t: "run", run: runInfo() }); }

// 게임 중에 연결 방식을 바꾼다(방장 메뉴). 게임은 그대로 이어 간다.
//  - 각자 실행으로: 게임 파일 해시를 구하고(처음이면) 켜 둔 치트를 끈 뒤 엄격 모드로 바꾸고 알린다. 참가자는 게임 파일을 받아
//    (받아 둔 것이 있으면 그것으로) 에뮬레이터를 켜고 지금 상태를 받아 맞춘다(3단계의 중간 입장과 같은 경로)
//  - 영상으로: 각자 실행 중인 참가자를 모두 멈추고 영상을 다시 건다. 참가자는 켠 에뮬레이터를 그대로 두었다가 다시 바꾸면 쓴다
async function setRunMode(mode) {
  if (!S.game || !S.started || !S.localOk || S.switching || (mode !== "local" && mode !== "video") || mode === S.run) return updateRunSwitch();
  S.switching = true;
  updateRunSwitch();
  try {
    if (mode === "local") {
      if (!S.rom) {
        const e = S.entry;
        let hash = RomShare.isHash(e.sha256) && e.sha256For === e.addedAt ? e.sha256 : null;
        if (!hash) {
          toast("게임 파일을 확인하는 중…", 2000);
          hash = await RomShare.sha256(S.file).catch(() => null);
          if (hash && e.id) Library.update(e.id, { sha256: hash, sha256For: e.addedAt }).catch(() => {});
        }
        if (!hash) { toast("게임 파일을 확인하지 못해 바꾸지 못했어요", 3500); return; }
        if (S.run === "local") return; // 그사이 바뀜(일어나지 않지만 안전하게)
        S.rom = { hash, size: S.file.size, name: S.file.name, file: S.file };
      }
      Cheats.lock(true);
      S.run = "local";
      S.runLv++;
      NetSync.setStrict(true, lsResyncAll);
      toast("각자 실행으로 바꿨어요. 친구 휴대폰이 게임을 받아 맞추는 대로 바뀝니다", 3500);
    } else {
      S.run = "video";
      NetSync.setStrict(false, null);
      for (const g of allGuests()) if (g.ls) lsStop(g, null); // 영상을 다시 건다(참가자에게는 아래 안내로 알린다)
      // 저장을 기다리거나 보내는 중인 상태도 그만둔다(닫히면 요청이 취소되고, 보내던 것은 실패로 정리된다)
      for (const c of [...lsSyncConns]) { try { c.close(); } catch { /* 무시 */ } }
      for (const g of allGuests()) g.lsReq = null;
      Cheats.lock(false);
      toast("영상으로 바꿨어요", 2500);
    }
    S.runVer++;
    for (const g of allGuests()) sendRun(g);
    pushRoster();
  } finally {
    S.switching = false;
    updateRunSwitch();
  }
}
// 메뉴의 연결 방식 스위치(각자 실행을 쓸 수 있는 게임에서만 보인다)
function updateRunSwitch() {
  const on = !!(S.game && S.localOk);
  $("runSwitchRow").classList.toggle("hidden", !on);
  $("runSwitch").checked = S.run === "local";
  $("runSwitch").disabled = !S.started || S.switching;
}

// 참가자의 자리 요청: n = 0부터의 자리 번호, -1 = 관전, "auto" = 빈자리 아무 데나
function requestSeat(g, n) {
  if (g._gone || !S.game) return;
  const no = reason => { safeSend(g.conn, { t: "seat-no", reason }); pushRoster(); };
  if (!S.game.seatSelect) return no("이 게임은 자리를 고를 수 없어요");
  let auto = false;
  if (n === "auto") {
    if (g.slot >= 0) { sendWelcome(g, false); return; }
    // 입장할 때 고를 자리가 있는지 판정한 기준(autoSlot)과 같게: 다 차 있으면 돌아올 사람 몫의 자리라도 쓴다
    n = autoSlot(g);
    if (n < 0) return no("빈자리가 없어요. 관전으로 볼 수 있어요");
    auto = true;
  }
  if (n === -1) {
    if (g.slot >= 0 || g.picking) {
      // 자리를 고르던 사람이 관전을 택한 경우도 관전 정원을 지킨다
      if (spectatorCount(g) >= MAX_SPECTATORS) return no("관전 자리가 가득 찼어요. 빈자리를 골라 주세요");
      const from = g.slot;
      if (from >= 0) releaseSeat(g, true);
      toSpectator(g, false);
      toast(from >= 0 ? `${g.name} 님이 ${from + 1}P에서 관전으로 옮겼어요` : `${g.name} 님이 관전으로 들어왔어요`);
    }
    sendWelcome(g, false);
    pushRoster();
    return;
  }
  if (!Number.isInteger(n) || n < 0 || n >= S.game.players) return no("없는 자리예요");
  if (n === g.slot) { sendWelcome(g, false); return; }
  if (auto ? seatHolder(n, g) : !seatFree(n, g)) {
    const h = seatHolder(n, g);
    return no(h ? `${h.name} 님이 쓰고 있는 자리예요` : "다른 친구가 곧 돌아올 자리예요. 잠시 뒤에 다시 골라 주세요");
  }
  const from = g.slot;
  occupy(g, n);
  sendWelcome(g, false);
  toast(from >= 0 ? `${g.name} 님이 ${from + 1}P에서 ${n + 1}P로 옮겼어요` : `${g.name} 님이 ${n + 1}P를 골랐어요`);
  pushRoster();
}

function ensureCall(g, force = false) {
  if (!S.started || !g.conn || !g.connected || g._gone) return;
  if (g.ls && g.ls.live) return; // 각자 실행 중: 참가자 휴대폰이 화면을 직접 만든다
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
  if (g.slot >= 0 && S.slots[g.slot] === g) clearSlot(g.slot);
  if (g.call) { try { g.call.close(); } catch { /* 무시 */ } g.call = null; }
  // 같은 참가자 주소로 다시 들어온 새 연결은 지우지 않는다
  if (g.conn && S.spectators.get(g.conn.peer) === g) S.spectators.delete(g.conn.peer);
  pushRoster();
}

function safeSend(conn, msg) {
  try { if (conn && conn.open) conn.send(msg); } catch { /* 무시 */ }
}

// 자리 목록: on = 지금 접속 중, host = 방장 자리, held = 잠깐 끊긴 사람이나 돌아올 사람 몫으로 비워 둔 자리
function buildRoster() {
  const max = maxPlayers();
  const roster = [];
  for (let i = 0; i < max; i++) {
    const s = S.slots[i];
    const on = !!(s && s.connected);
    const held = !on && !!(seatHolder(i) || reservedBy(i));
    // ready: 각자 실행 모드에서 그 자리 참가자의 휴대폰에 게임이 준비됨
    const ready = on && s !== S.host && S.run === "local" && s.emu === "ready";
    const live = on && s !== S.host && !!(s.ls && s.ls.live); // 각자 실행 중(영상 없이 확정 입력으로 진행)
    roster.push({ slot: i, name: on || held ? (s && s.name) || "" : "", on, host: s === S.host, held, ready, live });
  }
  const spect = [...S.spectators.values()].filter(g => g.connected).length;
  return { roster, spect };
}
let lastRosterJson = "";
let rosterSeq = 0; // 순번: 참가자가 늦게 도착한 옛 목록을 걸러 낸다
function pushRoster() {
  const { roster, spect } = buildRoster();
  lastRosterJson = JSON.stringify([roster, spect]);
  const rv = ++rosterSeq;
  // 방장 화면 표시
  const box = $("roster");
  box.innerHTML = roster.map(r =>
    `<span class="chip ${r.on ? "on" : ""} ${r.host ? "me" : ""}" style="--pc:${PLAYER_COLORS[r.slot]}">${r.slot + 1}P${r.on ? " " + escapeHtml(r.name) : r.held ? " 대기" : ""}${r.live ? " ⚡" : r.ready ? " ✓" : ""}</span>`
  ).join("") + (spect ? `<span class="chip spect">관전 ${spect}</span>` : "");
  for (const g of allGuests()) safeSend(g.conn, { t: "roster", roster, spect, rv });
}
// 맡아 둔 자리가 시간이 지나 풀리는 것처럼 사건 없이 바뀌는 상태도 알린다
setInterval(() => {
  if (!S.game) return;
  const { roster, spect } = buildRoster();
  if (JSON.stringify([roster, spect]) !== lastRosterJson) pushRoster();
}, 3000);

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
$("seatBtn").onclick = openHostSeatPicker;
$("runSwitch").onchange = () => setRunMode($("runSwitch").checked ? "local" : "video");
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
  for (let i = 0; i < 4; i++) {
    const g = S.slots[i];
    if (!g || g === S.host || g._gone) continue;
    if ((rawMask[i] || wantMask[i] || S.prevMask[i]) && now - (g.lastIn || 0) > INPUT_TIMEOUT) clearSlot(i);
  }
}, 250);
$("restartBtn").onclick = () => {
  const gm = window.EJS_emulator && window.EJS_emulator.gameManager;
  if (gm && confirm("게임을 처음부터 다시 시작할까요?")) { restartEmu(); closeSheets(); }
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
    // &run=local : 각자 실행 모드로 시작(참가자에게 게임 파일을 보내 참가자 휴대폰에서도 에뮬레이터를 켠다)
    const run = params.get("run") === "local" ? { mode: "local", hash: await RomShare.sha256(file) } : null;
    // &seat=2 : 방장을 2P로 시작(오락실 게임만)
    startGame(entry, file, (Number(params.get("seat")) || 1) - 1, run);
    return;
  }
  renderLibrary();
})();
