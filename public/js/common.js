// Z-Arcade 공통 설정: 기종, 버튼 배치, 게임별 프리셋, 연결 설정, 작은 도구들
"use strict";

// RetroPad 버튼 번호(EmulatorJS simulateInput 기준)
const RP = { B: 0, Y: 1, SELECT: 2, START: 3, UP: 4, DOWN: 5, LEFT: 6, RIGHT: 7, A: 8, X: 9, L: 10, R: 11 };

// 버튼 정의: id(고유 이름), label(화면 표시), bits(누를 RetroPad 번호들), color, pos(오른쪽 버튼 영역 배치 좌표: 0~1)
// pos: 버튼 영역 안의 중심 위치(0~1), size: 버튼 지름(버튼 영역 너비에 대한 비율)
const LAYOUTS = {
  // 일반 오락실 4버튼
  arcade4: {
    size: 0.40,
    buttons: [
      { id: "b1", label: "1", bits: [RP.B], color: "#ff4d6d", pos: [0.20, 0.50] },
      { id: "b2", label: "2", bits: [RP.A], color: "#ffd23f", pos: [0.50, 0.80] },
      { id: "b3", label: "3", bits: [RP.Y], color: "#3ddc97", pos: [0.50, 0.20] },
      { id: "b4", label: "4", bits: [RP.X], color: "#4cc9f0", pos: [0.80, 0.50] },
    ],
  },
  // 오락실 2버튼 + 동시누르기(필살기) 버튼
  arcade2: {
    size: 0.46,
    buttons: [
      { id: "b1", label: "공격", bits: [RP.B], color: "#ff4d6d", pos: [0.27, 0.70] },
      { id: "b2", label: "점프", bits: [RP.A], color: "#4cc9f0", pos: [0.73, 0.45] },
      { id: "sp", label: "필살", bits: [RP.B, RP.A], color: "#ffd23f", pos: [0.30, 0.22], size: 0.36 },
    ],
  },
  // 오락실 6버튼(대전격투)
  arcade6: {
    size: 0.32,
    buttons: [
      { id: "b1", label: "약P", bits: [RP.Y], color: "#4cc9f0", pos: [0.17, 0.34] },
      { id: "b2", label: "중P", bits: [RP.X], color: "#4cc9f0", pos: [0.50, 0.24] },
      { id: "b3", label: "강P", bits: [RP.L], color: "#4cc9f0", pos: [0.83, 0.24] },
      { id: "b4", label: "약K", bits: [RP.B], color: "#ff4d6d", pos: [0.17, 0.74] },
      { id: "b5", label: "중K", bits: [RP.A], color: "#ff4d6d", pos: [0.50, 0.64] },
      { id: "b6", label: "강K", bits: [RP.R], color: "#ff4d6d", pos: [0.83, 0.64] },
    ],
  },
  // 슈퍼패미컴
  snes: {
    size: 0.40,
    buttons: [
      { id: "y", label: "Y", bits: [RP.Y], color: "#3ddc97", pos: [0.20, 0.50] },
      { id: "x", label: "X", bits: [RP.X], color: "#4cc9f0", pos: [0.50, 0.20] },
      { id: "b", label: "B", bits: [RP.B], color: "#ffd23f", pos: [0.50, 0.80] },
      { id: "a", label: "A", bits: [RP.A], color: "#ff4d6d", pos: [0.80, 0.50] },
    ],
    shoulders: [
      { id: "l", label: "L", bits: [RP.L] },
      { id: "r", label: "R", bits: [RP.R] },
    ],
  },
  // 패미컴
  nes: {
    size: 0.46,
    buttons: [
      { id: "b", label: "B", bits: [RP.B], color: "#ff4d6d", pos: [0.27, 0.62] },
      { id: "a", label: "A", bits: [RP.A], color: "#ff4d6d", pos: [0.73, 0.40] },
    ],
  },
};

// 진동 피드백 설정(휴대폰에 저장). 처음에는 모두 꺼져 있다.
const Vibe = {
  KEY: "zarcade.vibe",
  supported: typeof navigator !== "undefined" && typeof navigator.vibrate === "function",
  get() {
    try {
      const v = JSON.parse(localStorage.getItem(this.KEY) || "{}");
      return { stick: v.stick === true, buttons: v.buttons === true };
    } catch { return { stick: false, buttons: false }; }
  },
  set(part, on) {
    const v = this.get();
    v[part] = !!on;
    try { localStorage.setItem(this.KEY, JSON.stringify(v)); } catch { /* 무시 */ }
  },
  buzz(ms = 8) { if (this.supported) { try { navigator.vibrate(ms); } catch { /* 무시 */ } } },
  // 메뉴의 진동 스위치 두 개(조이스틱, 버튼)를 설정과 연결한다
  bind(stickInput, buttonsInput, noteEl) {
    const v = this.get();
    stickInput.checked = v.stick;
    buttonsInput.checked = v.buttons;
    stickInput.onchange = () => { this.set("stick", stickInput.checked); if (stickInput.checked) this.buzz(30); };
    buttonsInput.onchange = () => { this.set("buttons", buttonsInput.checked); if (buttonsInput.checked) this.buzz(30); };
    if (noteEl) noteEl.classList.toggle("hidden", this.supported);
  },
};

// 기종: EmulatorJS 코어 이름, 기본 버튼 배치, 최대 인원, 시스템 버튼 이름
const SYSTEMS = {
  arcade: { name: "오락실 (FBNeo)", core: "fbneo", layout: "arcade4", players: 4, selectLabel: "동전", startLabel: "시작", exts: ["zip", "7z"] },
  mame: { name: "오락실 (MAME 2003+)", core: "mame2003_plus", layout: "arcade4", players: 4, selectLabel: "동전", startLabel: "시작", exts: [] },
  snes: { name: "슈퍼패미컴", core: "snes9x", layout: "snes", players: 2, selectLabel: "SELECT", startLabel: "START", exts: ["sfc", "smc", "fig", "swc", "bs"] },
  nes: { name: "패미컴", core: "fceumm", layout: "nes", players: 2, selectLabel: "SELECT", startLabel: "START", exts: ["nes", "fds", "unf", "unif"] },
};

// 오락실 게임별 프리셋(ROM 파일 이름 기준). 없는 게임은 기종 기본값을 쓴다.
const ARCADE_PRESETS = {
  // bootReset: 첫 부팅 때 EEPROM 을 초기화한 뒤 리셋을 기다리는 기판 → 자동으로 한 번 다시 시작
  tmnt2: { title: "터틀즈 인 타임 (4인 미국판)", players: 4, layout: "arcade2", bootReset: true, startBits: [RP.A] },
  tmnt2a: { title: "터틀즈 인 타임 (4인 아시아판)", players: 4, layout: "arcade2", bootReset: true, startBits: [RP.A] },
  tmht24pe: { title: "터틀즈 인 타임 (4인 유럽판)", players: 4, layout: "arcade2", bootReset: true, startBits: [RP.A] },
  tmnt22pu: { title: "터틀즈 인 타임 (2인 미국판)", players: 2, layout: "arcade2", bootReset: true },
  tmht22pe: { title: "터틀즈 인 타임 (2인 유럽판)", players: 2, layout: "arcade2", bootReset: true },
  tmnt: { title: "닌자거북이 (4인)", players: 4, layout: "arcade2" },
  ssriders: { title: "선셋 라이더스 (4인)", players: 4, layout: "arcade2", bootReset: true },
  simpsons: { title: "심슨 가족 (4인)", players: 4, layout: "arcade2", bootReset: true },
  xmen: { title: "엑스맨 (4인)", players: 4, layout: "arcade2", bootReset: true },
  dino: { title: "캐딜락 & 다이노소어 (3인)", players: 3, layout: "arcade2" },
  punisher: { title: "퍼니셔 (2인)", players: 2, layout: "arcade2" },
  wof: { title: "천지를 먹다 2 계열 (3인)", players: 3, layout: "arcade2" },
  ffight: { title: "파이널 파이트 (2인)", players: 2, layout: "arcade2" },
  sf2: { title: "스트리트 파이터 II (2인)", players: 2, layout: "arcade6" },
  sf2ce: { title: "스트리트 파이터 II' (2인)", players: 2, layout: "arcade6" },
};

// 플레이어 색(1P~4P)
const PLAYER_COLORS = ["#4cc9f0", "#ff9f1c", "#b388ff", "#ff4d6d"];

// 방 코드: 헷갈리는 글자(0/O, 1/I/L) 제외
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const PEER_PREFIX = "zarcade-v1-";

// 연결 설정(PeerJS 기본 STUN/TURN 사용). 연결 중개는 PeerJS 공개 서버를 쓴다.
const PEER_OPTIONS = { debug: 1 };

function randomCode(n = 4) {
  const a = new Uint32Array(n);
  crypto.getRandomValues(a);
  let s = "";
  for (let i = 0; i < n; i++) s += CODE_CHARS[a[i] % CODE_CHARS.length];
  return s;
}
function randomId(n = 16) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return Array.from(a, b => b.toString(16).padStart(2, "0")).join("");
}
function normalizeCode(s) {
  return String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
}
function baseUrl() {
  // 현재 페이지가 있는 폴더 주소(GitHub Pages 하위 경로 대응)
  return location.origin + location.pathname.replace(/[^/]*$/, "");
}
function joinUrl(code) {
  return baseUrl() + "join.html#" + code;
}

// 게임 이름 → 프리셋/기종 판단
function fileBase(name) {
  return String(name).split(/[\\/]/).pop().replace(/\.[^.]+$/, "").toLowerCase();
}
function fileExt(name) {
  const m = String(name).toLowerCase().match(/\.([^.]+)$/);
  return m ? m[1] : "";
}
function guessSystem(fileName) {
  const ext = fileExt(fileName);
  for (const [k, s] of Object.entries(SYSTEMS)) if (s.exts.includes(ext)) return k;
  return "arcade";
}
// 게임 설정 최종 결정: { system, core, layoutKey, layout, players, title, selectLabel, startLabel }
function resolveGameConfig(entry) {
  const sys = SYSTEMS[entry.system] || SYSTEMS.arcade;
  const base = fileBase(entry.fileName);
  const preset = (entry.system === "arcade" || entry.system === "mame") ? ARCADE_PRESETS[base] : null;
  const layoutKey = entry.layout || (preset && preset.layout) || sys.layout;
  return {
    system: entry.system,
    core: sys.core,
    layoutKey,
    layout: LAYOUTS[layoutKey] || LAYOUTS[sys.layout],
    players: Math.max(1, Math.min(4, entry.players || (preset && preset.players) || sys.players)),
    title: entry.title || (preset && preset.title) || base,
    bootReset: !!(preset && preset.bootReset) && entry.system === "arcade",
    selectLabel: sys.selectLabel,
    startLabel: sys.startLabel,
    // 시작 버튼이 실제로 누를 버튼(4인 기판은 시작 버튼이 없어 점프로 시작)
    startBits: (preset && preset.startBits) || [RP.START],
  };
}

// 화면 꺼짐 방지(지원 기기만)
const WakeLock = {
  lock: null,
  async on() {
    try {
      if ("wakeLock" in navigator && document.visibilityState === "visible") {
        this.lock = await navigator.wakeLock.request("screen");
      }
    } catch { /* 미지원·거부 시 무시 */ }
  },
  init() {
    this.on();
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") this.on(); });
  },
};

// 전체화면 + 가로 고정 시도
// 문서 전체 화면을 쓸 수 있는지(아이폰 Safari 일반 탭은 지원하지 않는다)
function fullscreenSupported() {
  return !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
}
function isFullscreen() {
  return !!(document.fullscreenElement || document.webkitFullscreenElement);
}
async function enterFullscreen() {
  if (!fullscreenSupported() || isFullscreen()) return;
  const el = document.documentElement;
  try {
    if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: "hide" });
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  } catch { /* 사용자 동작 없이 요청하면 거부될 수 있다 → 현재 화면에서 계속 */ }
}
function toggleFullscreen() {
  if (!isFullscreen()) return enterFullscreen();
  if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
  else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
}

function toast(msg, ms = 2200) {
  let t = document.getElementById("toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove("show"), ms);
}

// QR 코드 SVG 생성(qrcode-generator 사용)
function qrSvg(text, cell = 6) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: cell, margin: 2, scalable: true });
}

// SDP 에서 H.264 영상 코덱을 우선하도록 순서 조정(휴대폰 하드웨어 인코더 활용, 실패 시 원본 유지)
function preferH264(sdp) {
  try {
    const lines = sdp.split("\r\n");
    const mIdx = lines.findIndex(l => l.startsWith("m=video"));
    if (mIdx < 0) return sdp;
    const h264 = new Set();
    for (const l of lines) {
      const m = l.match(/^a=rtpmap:(\d+) H264\/90000/i);
      if (m) h264.add(m[1]);
    }
    if (!h264.size) return sdp;
    const parts = lines[mIdx].split(" ");
    const head = parts.slice(0, 3);
    const pts = parts.slice(3);
    const first = pts.filter(p => h264.has(p));
    const rest = pts.filter(p => !h264.has(p));
    lines[mIdx] = head.concat(first, rest).join(" ");
    return lines.join("\r\n");
  } catch { return sdp; }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
