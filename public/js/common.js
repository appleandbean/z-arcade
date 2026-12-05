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
  // 메가 드라이브 6버튼 패드: 아래 줄 A·B·C(3버튼 게임은 이것만 씀), 위 줄 X·Y·Z(6버튼 게임용)
  // Genesis Plus GX 코어의 RetroPad 대응: Y→A, B→B, A→C, L→X, X→Y, R→Z, SELECT→MODE
  md: {
    size: 0.34,
    buttons: [
      { id: "x", label: "X", bits: [RP.L], color: "#4cc9f0", pos: [0.17, 0.28], size: 0.26 },
      { id: "y", label: "Y", bits: [RP.X], color: "#4cc9f0", pos: [0.50, 0.20], size: 0.26 },
      { id: "z", label: "Z", bits: [RP.R], color: "#4cc9f0", pos: [0.83, 0.12], size: 0.26 },
      { id: "a", label: "A", bits: [RP.Y], color: "#ff4d6d", pos: [0.17, 0.74] },
      { id: "b", label: "B", bits: [RP.B], color: "#ffd23f", pos: [0.50, 0.64] },
      { id: "c", label: "C", bits: [RP.A], color: "#3ddc97", pos: [0.83, 0.54] },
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

// 게임패드 전체화면: 블루투스·USB 게임패드가 연결돼 있으면 터치 패드를 숨기고 게임 화면을 가득 채운다.
// 메뉴의 스위치로 끄고 켠다(휴대폰에 저장, 처음에는 켜짐). 게임패드가 끊기면 터치 패드가 다시 나온다.
const GamepadView = {
  KEY: "zarcade.gpfull",
  supported: typeof navigator !== "undefined" && typeof navigator.getGamepads === "function",
  connected: false,
  enabled() { try { return localStorage.getItem(this.KEY) !== "0"; } catch { return true; } },
  check() {
    let any = false;
    try { any = this.supported && [...navigator.getGamepads()].some(g => g && g.connected); } catch { /* 무시 */ }
    this.connected = any;
    this.apply();
  },
  apply() {
    const on = this.connected && this.enabled();
    document.querySelectorAll(".play").forEach(p => p.classList.toggle("gp-full", on));
  },
  // 메뉴 스위치와 연결. 사용자가 누른 순간이라 브라우저 전체화면도 함께 요청한다.
  bind(input, noteEl) {
    this.input = input;
    input.checked = this.enabled();
    input.onchange = () => {
      try { localStorage.setItem(this.KEY, input.checked ? "1" : "0"); } catch { /* 무시 */ }
      if (input.checked && this.connected) enterFullscreen();
      this.apply();
    };
    if (noteEl) noteEl.textContent = this.supported
      ? "게임패드를 연결하고 아무 버튼이나 누르면 터치 패드를 숨기고 게임 화면을 크게 보여 줘요."
      : "이 브라우저는 게임패드를 지원하지 않아요.";
    this.check();
  },
};
if (GamepadView.supported) {
  window.addEventListener("gamepadconnected", () => GamepadView.check());
  window.addEventListener("gamepaddisconnected", () => GamepadView.check());
}

// 터보(연사): 켠 버튼은 누르고 있는 동안 자동으로 눌렀다 뗐다를 반복한다.
// 설정은 휴대폰에 저장하고, 버튼 배치(layoutKey)마다 따로 기억한다. 처음에는 모두 꺼져 있다.
// 실제 연타는 방장 휴대폰이 에뮬레이터 프레임에 맞춰 만든다(참가자는 터보 버튼과 속도만 보낸다).
const Turbo = {
  KEY: "zarcade.turbo",
  // frames: 누름·뗌 한쪽이 이어지는 프레임 수(60프레임 기준 초당 연타 횟수 = 30 / frames)
  SPEEDS: {
    slow: { frames: 4, label: "느림 (초당 약 8회)" },
    mid: { frames: 3, label: "보통 (초당 10회)" },
    fast: { frames: 2, label: "빠름 (초당 15회)" },
  },
  load() {
    try {
      const v = JSON.parse(localStorage.getItem(this.KEY) || "{}") || {};
      return { speed: this.SPEEDS[v.speed] ? v.speed : "mid", layouts: v.layouts && typeof v.layouts === "object" ? v.layouts : {} };
    } catch { return { speed: "mid", layouts: {} }; }
  },
  save(v) { try { localStorage.setItem(this.KEY, JSON.stringify(v)); } catch { /* 무시 */ } },
  // 배치에서 터보를 걸 수 있는 버튼: 한 버튼만 누르는 것(필살 같은 동시 누르기 버튼은 제외)
  candidates(layout) {
    const list = [...(layout.buttons || []), ...(layout.shoulders || [])].filter(b => b.bits.length === 1);
    const seen = new Set();
    return list.filter(b => !seen.has(b.bits[0]) && seen.add(b.bits[0]));
  },
  // 지금 배치의 터보 상태: { bits(터보 버튼 비트 마스크), frames }
  get(layoutKey) {
    const v = this.load();
    const layout = LAYOUTS[layoutKey];
    let allowed = 0;
    if (layout) for (const b of this.candidates(layout)) allowed |= 1 << b.bits[0];
    return { bits: (Number(v.layouts[layoutKey]) | 0) & allowed, frames: this.SPEEDS[v.speed].frames };
  },
  // 메뉴의 터보 줄(버튼별 스위치)과 속도 선택을 지금 배치에 맞게 다시 그린다. 바뀌면 onChange(get 결과)
  bind({ box, speedSel, note, layoutKey, onChange }) {
    const v = this.load();
    if (!speedSel.options.length) {
      for (const [k, s] of Object.entries(this.SPEEDS)) speedSel.add(new Option(s.label, k));
    }
    speedSel.value = v.speed;
    speedSel.onchange = () => {
      const cur = this.load();
      cur.speed = this.SPEEDS[speedSel.value] ? speedSel.value : "mid";
      this.save(cur);
      onChange && onChange(this.get(layoutKey));
    };
    box.textContent = "";
    const layout = LAYOUTS[layoutKey];
    const list = layout ? this.candidates(layout) : [];
    const mask = this.get(layoutKey).bits;
    for (const b of list) {
      const bit = b.bits[0];
      const lab = document.createElement("label");
      lab.className = "toggle";
      const inp = document.createElement("input");
      inp.type = "checkbox";
      inp.checked = (mask & (1 << bit)) !== 0;
      inp.onchange = () => {
        const cur = this.load();
        let m = Number(cur.layouts[layoutKey]) | 0;
        m = inp.checked ? (m | (1 << bit)) : (m & ~(1 << bit));
        cur.layouts[layoutKey] = m;
        this.save(cur);
        onChange && onChange(this.get(layoutKey));
      };
      const span = document.createElement("span");
      span.textContent = b.label;
      lab.append(inp, span);
      box.appendChild(lab);
    }
    speedSel.disabled = !list.length;
    if (note) note.textContent = list.length
      ? "켠 버튼은 누르고 있는 동안 자동으로 연타합니다. 이 게임의 버튼 배치마다 따로 저장돼요."
      : "게임에 들어가면 버튼별로 켤 수 있어요.";
  },
};

// 기종: EmulatorJS 코어 이름, 기본 버튼 배치, 최대 인원, 시스템 버튼 이름
const SYSTEMS = {
  arcade: { name: "오락실 (FBNeo)", core: "fbneo", layout: "arcade4", players: 4, selectLabel: "동전", startLabel: "시작", exts: ["zip", "7z"] },
  snes: { name: "슈퍼패미컴", core: "snes9x", layout: "snes", players: 2, selectLabel: "SELECT", startLabel: "START", exts: ["sfc", "smc", "fig", "swc", "bs"] },
  nes: { name: "패미컴", core: "fceumm", layout: "nes", players: 2, selectLabel: "SELECT", startLabel: "START", exts: ["nes", "fds", "unf", "unif"] },
  md: { name: "메가 드라이브", core: "genesis_plus_gx", layout: "md", players: 2, selectLabel: "MODE", startLabel: "START", exts: ["md", "gen", "smd", "bin"] },
};
// 없앤 기종 → 대신 쓸 기종. MAME 2003+(mame)는 2026-12-05에 뺐다: 이 코어로만 되는 게임이 없었고,
// 체감 지연이 FBNeo보다 컸으며, 상태 불러오기 뒤 진행이 매번 달라 각자 실행 모드(넷플레이)에 쓸 수 없다.
// 예전에 mame 로 등록해 둔 게임은 FBNeo 로 연다.
const RETIRED_SYSTEMS = { mame: "arcade" };
function normalizeSystem(system) {
  return RETIRED_SYSTEMS[system] || system;
}

// 오락실 게임별 프리셋(ROM 파일 이름 기준). 없는 게임은 기종 기본값을 쓴다.
const ARCADE_PRESETS = {
  // bootReset: 첫 부팅 때 EEPROM 을 초기화한 뒤 리셋을 기다리는 기판 → 자동으로 한 번 다시 시작
  tmnt2: { title: "터틀즈 인 타임 (4인 미국판)", players: 4, layout: "arcade2", bootReset: true, startBits: [RP.A] },
  tmnt2a: { title: "터틀즈 인 타임 (4인 아시아판)", players: 4, layout: "arcade2", bootReset: true, startBits: [RP.A] },
  tmht24pe: { title: "터틀즈 인 타임 (4인 유럽판)", players: 4, layout: "arcade2", bootReset: true, startBits: [RP.A] },
  tmnt22pu: { title: "터틀즈 인 타임 (2인 미국판)", players: 2, layout: "arcade2", bootReset: true },
  tmht22pe: { title: "터틀즈 인 타임 (2인 유럽판)", players: 2, layout: "arcade2", bootReset: true },
  tmnt: { title: "닌자거북이 (4인)", players: 4, layout: "arcade2", bootReset: true },
  vendetta: { title: "벤데타 (4인)", players: 4, layout: "arcade2", bootReset: true },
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

// 연결 설정. 연결 중개(신호)는 PeerJS 공개 서버를 쓴다.
// PeerJS 기본 TURN(eu-0/us-0.turn.peerjs.com)은 주소가 사라져 쓸 수 없으므로 ICE 설정을 직접 넣는다.
// STUN(공인 주소 확인)은 공개 서버, TURN(중계)은 js/turn.js 에서 넣는다.
const STUN_SERVERS = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];
let iceCache = null; // { servers, hasTurn, until }

function normalizeIce(list) {
  const out = [];
  for (const s of Array.isArray(list) ? list : list ? [list] : []) {
    if (!s || !s.urls) continue;
    // 브라우저가 막는 53번 포트 주소는 뺀다(시간만 끈다)
    const urls = (Array.isArray(s.urls) ? s.urls : [s.urls])
      .filter(u => typeof u === "string" && /^(stun|turns?):/i.test(u) && !/:53(\?|$)/.test(u));
    if (!urls.length) continue;
    const e = { urls };
    if (s.username) e.username = String(s.username);
    if (s.credential) e.credential = String(s.credential);
    out.push(e);
  }
  return out;
}

async function turnServers() {
  if (iceCache && iceCache.until > Date.now()) return iceCache.servers;
  let servers = normalizeIce(window.ZARCADE_TURN);
  let fetched = true;
  const url = window.ZARCADE_TURN_URL;
  if (url) {
    fetched = false;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5000);
    try {
      const r = await fetch(url, { signal: ctl.signal, cache: "no-store" });
      if (r.ok) {
        const j = await r.json();
        servers = servers.concat(normalizeIce(j && j.iceServers !== undefined ? j.iceServers : j));
        fetched = true;
      }
    } catch (e) { console.warn("TURN 설정을 받지 못함", e); }
    clearTimeout(timer);
  }
  const hasTurn = servers.some(s => s.urls.some(u => /^turns?:/i.test(u)));
  // 받기에 실패했으면 1분 뒤 다시 시도, 성공했으면 30분 동안 재사용
  iceCache = { servers, hasTurn, until: Date.now() + (fetched ? 30 * 60e3 : 60e3) };
  return servers;
}
function turnReady() { return !!(iceCache && iceCache.hasTurn); }

async function peerOptions() {
  const servers = await turnServers();
  return { debug: 1, config: { iceServers: STUN_SERVERS.concat(servers), sdpSemantics: "unified-plan" } };
}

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
  // zip·7z 는 확장자로 기종을 알 수 없으므로 4인 게임 목록(games4p.js)의 콘솔 게임 이름과 먼저 맞춰 본다
  if (ext === "zip" || ext === "7z") {
    const g = typeof GAMES_4P !== "undefined" ? GAMES_4P : {};
    const base = fileBase(fileName);
    for (const k of ["snes", "nes", "md"]) if (consolePreset(g[k], base)) return k;
  }
  for (const [k, s] of Object.entries(SYSTEMS)) if (s.exts.includes(ext)) return k;
  return "arcade";
}
// 파일 내용까지 보고 기종을 정한다. 콘솔 ROM 하나만 든 zip 은 안쪽 파일 확장자로 정해서,
// 슈퍼패미컴판과 메가 드라이브판 이름이 같은 게임(Street Racer 등)을 구분한다. 아케이드 zip 은 파일이 여럿이라 이름으로 추정
async function guessSystemFile(file) {
  if (fileExt(file.name) === "zip") {
    try {
      const names = await zipEntryNames(file);
      if (names.length === 1) {
        const ext = fileExt(names[0]);
        for (const [k, s] of Object.entries(SYSTEMS)) if (!s.exts.includes("zip") && s.exts.includes(ext)) return k;
      }
    } catch { /* 읽지 못하면 이름으로 추정 */ }
  }
  return guessSystem(file.name);
}
// zip 중앙 디렉터리에서 파일 이름 목록만 읽는다(압축은 풀지 않음)
async function zipEntryNames(file) {
  const tailLen = Math.min(file.size, 65557);
  const tail = new DataView(await file.slice(file.size - tailLen).arrayBuffer());
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return [];
  const count = tail.getUint16(eocd + 10, true), size = tail.getUint32(eocd + 12, true), offset = tail.getUint32(eocd + 16, true);
  const cd = new DataView(await file.slice(offset, offset + size).arrayBuffer());
  const dec = new TextDecoder(), names = [];
  for (let p = 0, n = 0; n < count && p + 46 <= cd.byteLength && cd.getUint32(p, true) === 0x02014b50; n++) {
    const nameLen = cd.getUint16(p + 28, true), extraLen = cd.getUint16(p + 30, true), commentLen = cd.getUint16(p + 32, true);
    const nm = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));
    if (!nm.endsWith("/")) names.push(nm);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}
// 게임 설정 최종 결정: { system, core, layoutKey, layout, players, title, selectLabel, startLabel }
// 콘솔 4인 주변기기를 켜는 RetroArch 설정(컨트롤러 포트 장치 번호는 각 코어 소스 기준)
//  multitap: snes9x 2번 포트에 슈퍼 멀티탭((1<<8)|JOYPAD = 257) → 2P~5P
//  fourscore: fceumm 3·4번 포트를 게임패드(SUBCLASS(JOYPAD,1) = 513)로 → NES 포스코어 켜짐
//  fc4: fceumm 확장 포트를 패미컴 4인 어댑터(SUBCLASS(JOYPAD,2) = 769)로. 3·4번 포트도 게임패드로 지정해야 3P·4P 입력을 읽는다
const DEVICE_CFG = {
  multitap: "input_libretro_device_p2 = 257\n",
  fourscore: "input_libretro_device_p3 = 513\ninput_libretro_device_p4 = 513\n",
  fc4: "input_libretro_device_p3 = 513\ninput_libretro_device_p4 = 513\ninput_libretro_device_p5 = 769\n",
  //  teamplayer: genesis_plus_gx 1번 포트에 세가 팀 플레이어(3버튼, SUBCLASS(JOYPAD,5) = 1537) → 1P~4P
  //  wayplay: genesis_plus_gx 에 EA 4-Way Play(3버튼, SUBCLASS(JOYPAD,3) = 1025). 두 포트를 함께 쓰는 어댑터라 1·2번 포트 모두 지정
  //  teamplayer2: 팀 플레이어를 2번 포트에 꽂는 게임용(1번 포트 일반 패드 = 1P, 팀 플레이어 = 2P~5P)
  //  (J-Cart 게임은 카트리지 안에 3P·4P 단자가 있어 코어가 알아서 켜므로 장치 설정이 필요 없다)
  teamplayer: "input_libretro_device_p1 = 1537\n",
  teamplayer2: "input_libretro_device_p2 = 1537\n",
  wayplay: "input_libretro_device_p1 = 1025\ninput_libretro_device_p2 = 1025\n",
};
// RetroArch 1.21(EmulatorJS)은 retroarch.cfg 의 input_libretro_device_pN 을 읽기만 하고 코어 포트에 적용하지 않는다.
// 같은 내용을 코어 리맵 파일(remaps/<코어 이름>/<코어 이름>.rmp)로 넣어야 실제로 적용된다(2026-12-05 슈퍼 봄버맨 2로 확인).
const REMAP_DIR = { snes9x: "Snes9x", fceumm: "FCEUmm", genesis_plus_gx: "Genesis Plus GX" };
function deviceRemap(core, preset) {
  const body = preset && DEVICE_CFG[preset.device];
  return body && REMAP_DIR[core] ? { dir: REMAP_DIR[core], body } : null;
}
function findPreset(system, base) {
  const g = typeof GAMES_4P !== "undefined" ? GAMES_4P : {};
  if (system === "arcade") return ARCADE_PRESETS[base] || (g.arcade || {})[base] || null;
  return consolePreset(g[system], base);
}
// 콘솔 게임 이름 찾기: 파일 이름 그대로 먼저, 없으면 지역·판 표시를 뗀 이름으로 찾는다.
// 예) "mega bomberman (europe, korea)", "(k) mega bomberman (usa)" → "mega bomberman"
function consolePreset(list, base) {
  if (!list) return null;
  const plain = base.replace(/^\(k\)\s*/, "").replace(/(\s*[([][^)\]]*[)\]])+$/, "").trim();
  return list[base] || list[plain] || null;
}
function resolveGameConfig(entry) {
  entry = Object.assign({}, entry, { system: normalizeSystem(entry.system) });
  const sys = SYSTEMS[entry.system] || SYSTEMS.arcade;
  const base = fileBase(entry.fileName);
  const preset = findPreset(entry.system, base);
  const layoutKey = entry.layout || (preset && preset.layout) || sys.layout;
  const cfg = {
    system: entry.system,
    core: sys.core,
    layoutKey,
    layout: LAYOUTS[layoutKey] || LAYOUTS[sys.layout],
    players: Math.max(1, Math.min(4, entry.players || (preset && preset.players) || sys.players)),
    title: entry.title || (preset && preset.title) || base,
    bootReset: !!(preset && preset.bootReset) && entry.system === "arcade",
    raCfg: "input_max_users = 8\n" + ((preset && DEVICE_CFG[preset.device]) || ""),
    raRemap: deviceRemap(sys.core, preset),
    selectLabel: sys.selectLabel,
    startLabel: sys.startLabel,
    // 시작 버튼이 실제로 누를 버튼(4인 기판은 시작 버튼이 없어 점프로 시작)
    startBits: (preset && preset.startBits) || [RP.START],
  };
  // 자리 고르기: 오락실 게임은 자리(1P~4P)마다 캐릭터가 정해진 경우가 많아, 방장·참가자가 직접 자리를 고른다
  cfg.seatSelect = SEAT_SELECT_SYSTEMS.includes(entry.system) && cfg.players > 1;
  return cfg;
}

// 방장·참가자가 자리를 직접 고르는 기종(콘솔은 지금처럼 자동 배정)
const SEAT_SELECT_SYSTEMS = ["arcade"];

// 각자 실행 모드(참가자 휴대폰도 게임을 직접 돌림)를 쓸 수 있는 기종.
// 오락실(FBNeo)은 0단계에서(docs/netplay-phase0.md), 슈퍼패미컴(snes9x)·패미컴(fceumm)·메가 드라이브(genesis_plus_gx)는
// 6단계에서(docs/netplay-phase6.md "콘솔") 결정론(같은 입력 → 같은 결과)과 상태 불러오기, 방장·참가자 해시 비교를 확인했다.
const LOCAL_RUN_SYSTEMS = ["arcade", "snes", "nes", "md"];

// EmulatorJS 전역 설정(EJS_*). 방장과 참가자가 완전히 같은 설정으로 에뮬레이터를 켜도록 한곳에서 만든다.
// game: resolveGameConfig 결과, file: 게임 파일(File), localRun: 각자 실행 모드
function emulatorGlobals(game, file, { localRun = false } = {}) {
  return {
    // 멀티탭·포스코어 같은 4인 주변기기 설정(tools/setup.mjs 가 EmulatorJS 에 연결해 둔 자리)
    // 각자 실행 모드는 롤백(넷플레이 6단계, js/rollback.js)이 되감는 동안 빨리 감기를 켜므로 빨리 감기 알림을 끄고 속도 제한을 없앤다.
    // 에뮬레이션 결과에는 영향이 없는 설정이며, 방장·참가자 모두 같은 값을 쓴다.
    ZARCADE_RA_CFG: (game.raCfg || "") + (localRun ? 'fastforward_ratio = "0.000000"\nnotification_show_fast_forward = "false"\n' : ""),
    ZARCADE_RA_REMAP: game.raRemap,
    EJS_player: "#game",
    EJS_core: game.core,
    EJS_gameUrl: file,
    EJS_gameName: fileBase(file.name),
    EJS_pathtodata: "vendor/emulatorjs/",
    EJS_startOnLoaded: true,
    EJS_language: "ko-KO",
    EJS_color: "#ff1f7a",
    EJS_backgroundColor: "#000",
    EJS_volume: 0.6,
    EJS_threads: false,
    // 키보드는 Z-Arcade 패드가 직접 처리하므로 에뮬레이터 자체 키 설정은 비운다
    EJS_defaultControls: { 0: {}, 1: {}, 2: {}, 3: {} },
    // 각자 실행 모드에서는 이 브라우저에 저장된 EmulatorJS 자체 설정(코어 옵션·키·게임패드 배치)을 읽지 않는다.
    // 휴대폰마다 저장된 값이 달라 결과가 갈라지거나, 저장된 키가 프레임 경계 밖에서 입력을 넣는 일을 막는다.
    EJS_disableLocalStorage: !!localRun,
  };
}

// 결과에 영향을 주는 설정만 모은 값. 방장이 참가자에게 보내고, 참가자는 직접 계산한 값과 같은지 확인한다
// (Z-Arcade 버전이 달라 게임 프리셋이 다르면 같은 게임도 다르게 돌아가므로).
function emulatorFingerprint(game) {
  return JSON.stringify([game.system, game.core, game.raCfg, game.raRemap, game.bootReset, game.players]);
}

// 자리 고르기 버튼을 그린다. seats: [{ slot, sub, taken, current }], onPick(slot)
// 이름 같은 받은 값은 textContent 로만 넣는다.
function renderSeatButtons(box, seats, onPick) {
  box.textContent = "";
  for (const s of seats) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "seat-btn" + (s.current ? " current" : "");
    b.style.setProperty("--pc", PLAYER_COLORS[s.slot] || "#888");
    b.disabled = !!s.taken;
    const big = document.createElement("b");
    big.textContent = (s.slot + 1) + "P";
    const small = document.createElement("small");
    small.textContent = s.sub || "";
    b.append(big, small);
    b.onclick = () => onPick(s.slot);
    box.appendChild(b);
  }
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

// 소리를 영상과 다른 스트림으로 표시한다(SDP 의 소리 구간 msid 의 스트림 이름만 바꿈).
// 같은 스트림이면 받는 쪽 브라우저가 소리 재생 시점에 맞추려고 영상을 버퍼에 붙잡아 두어(립싱크) 화면 지연이 크게 늘어난다.
// 게임에서는 입력 반응이 중요하므로 립싱크를 끈다.
function splitAvSync(sdp) {
  try {
    const parts = sdp.split(/\r\n(?=m=)/);
    for (let i = 0; i < parts.length; i++) {
      if (!parts[i].startsWith("m=audio")) continue;
      parts[i] = parts[i]
        .replace(/^a=msid:\S+ /gm, "a=msid:zarcade-sound ")
        .replace(/^(a=ssrc:\d+ msid:)\S+ /gm, "$1zarcade-sound ");
    }
    return parts.join("\r\n");
  } catch { return sdp; }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
