// 휴대폰 터치 패드: 8방향 십자키 + 기종별 버튼 + 동전/시작(+L/R)
// 여러 손가락 동시 입력, 버튼 사이 미끄러지기, 진동 피드백, PC 키보드 입력을 지원한다.
"use strict";

function createPad({ root, layout, selectLabel = "SELECT", startLabel = "START", startBits = [RP.START], onChange }) {
  root.innerHTML = "";
  root.classList.add("pad");

  const dpad = el("div", "pad-dpad");
  const knob = el("div", "pad-knob");
  const ring = el("div", "pad-ring");
  ["up", "down", "left", "right"].forEach(d => ring.appendChild(el("span", "pad-arrow " + d)));
  dpad.append(ring, knob);

  const right = el("div", "pad-buttons");
  for (const b of layout.buttons) {
    const btn = el("button", "pad-btn");
    btn.style.setProperty("--s", b.size || layout.size || 0.44);
    btn.type = "button";
    btn.textContent = b.label;
    btn.dataset.bits = b.bits.join(",");
    btn.dataset.group = "main";
    btn.style.setProperty("--c", b.color || "#888");
    btn.style.left = (b.pos[0] * 100) + "%";
    btn.style.top = (b.pos[1] * 100) + "%";
    right.appendChild(btn);
  }

  const sys = el("div", "pad-sys");
  const mk = (label, bits, cls) => {
    const b = el("button", "pad-sysbtn " + (cls || ""));
    b.type = "button";
    b.textContent = label;
    b.dataset.bits = bits.join(",");
    b.dataset.group = "sys";
    return b;
  };
  sys.append(mk(selectLabel, [RP.SELECT], "select"), mk(startLabel, startBits, "start"));

  const left = el("div", "pad-left");
  const rightWrap = el("div", "pad-right");
  left.appendChild(dpad);
  rightWrap.appendChild(right);
  if (layout.shoulders) {
    const lb = mk(layout.shoulders[0].label, layout.shoulders[0].bits, "shoulder l");
    const rb = mk(layout.shoulders[1].label, layout.shoulders[1].bits, "shoulder r");
    lb.dataset.group = "sh"; rb.dataset.group = "sh";
    left.appendChild(lb);
    rightWrap.appendChild(rb);
  }
  root.append(left, sys, rightWrap);

  // ----- 상태 -----
  const pointers = new Map(); // pointerId → { kind: 'dpad' } | { kind: 'btn', el, group }
  let dirMask = 0;
  let keyMask = 0;
  let gpMask = 0; // 블루투스·USB 게임패드
  let mask = 0;
  let enabled = true;
  const DIR_BITS = (1 << RP.UP) | (1 << RP.DOWN) | (1 << RP.LEFT) | (1 << RP.RIGHT);

  function bitsOf(elm) {
    let m = 0;
    if (elm && elm.dataset.bits) for (const s of elm.dataset.bits.split(",")) m |= 1 << Number(s);
    return m;
  }
  function recompute() {
    let m = dirMask | keyMask | gpMask;
    for (const p of pointers.values()) if (p.kind === "btn" && p.el) m |= bitsOf(p.el);
    if (!enabled) m = 0;
    const held = keyMask | gpMask;
    root.querySelectorAll("[data-bits]").forEach(b => {
      const bm = bitsOf(b);
      b.classList.toggle("down", [...pointers.values()].some(p => p.kind === "btn" && p.el === b) || ((held & bm) === bm && bm !== 0));
    });
    if (m !== mask) {
      const pressedNew = m & ~mask;
      mask = m;
      if (pressedNew) {
        // 진동은 메뉴에서 켠 쪽(조이스틱/버튼)만, 새로 눌린 순간에 한 번
        const v = Vibe.get();
        if ((v.stick && (pressedNew & DIR_BITS)) || (v.buttons && (pressedNew & ~DIR_BITS))) Vibe.buzz(8);
      }
      onChange && onChange(mask);
    }
  }

  // 십자키: 중심 기준 각도로 8방향 판정
  function updateDpad(x, y) {
    const r = dpad.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const dx = x - cx, dy = y - cy;
    const rad = r.width / 2;
    const dist = Math.hypot(dx, dy);
    let m = 0;
    if (dist > rad * 0.16) {
      const ang = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360; // 0=오른쪽, 90=아래
      const sector = Math.round(ang / 45) % 8;
      const dirs = [
        [RP.RIGHT], [RP.RIGHT, RP.DOWN], [RP.DOWN], [RP.DOWN, RP.LEFT],
        [RP.LEFT], [RP.LEFT, RP.UP], [RP.UP], [RP.UP, RP.RIGHT],
      ][sector];
      for (const d of dirs) m |= 1 << d;
    }
    const k = Math.min(dist, rad * 0.55) / (dist || 1);
    knob.style.transform = `translate(calc(-50% + ${dx * k}px), calc(-50% + ${dy * k}px))`;
    dpad.classList.toggle("active", m !== 0);
    dirMask = m;
  }
  function releaseDpad() {
    dirMask = 0;
    knob.style.transform = "translate(-50%, -50%)";
    dpad.classList.remove("active");
  }

  function buttonAt(x, y, group) {
    const e = document.elementFromPoint(x, y);
    const b = e && e.closest ? e.closest("[data-bits]") : null;
    if (!b || !root.contains(b)) return null;
    if (group && b.dataset.group !== group) return null;
    return b;
  }

  // 십자키는 처음 닿은 손가락 하나만 담당한다(두 손가락이 섞여 방향이 남는 것 방지)
  let dpadPointer = null;
  const onDown = e => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    try { e.target.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
    if (dpad.contains(e.target) || (left.contains(e.target) && !e.target.closest("[data-bits]"))) {
      if (dpadPointer !== null) return;
      dpadPointer = e.pointerId;
      pointers.set(e.pointerId, { kind: "dpad" });
      updateDpad(e.clientX, e.clientY);
    } else {
      const b = buttonAt(e.clientX, e.clientY);
      pointers.set(e.pointerId, { kind: "btn", el: b, group: b ? b.dataset.group : "main" });
    }
    recompute();
  };
  const onMove = e => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    e.preventDefault();
    if (p.kind === "dpad") updateDpad(e.clientX, e.clientY);
    else if (p.group === "main") p.el = buttonAt(e.clientX, e.clientY, "main"); // 공격↔점프 미끄러지기
    recompute();
  };
  const end = e => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    pointers.delete(e.pointerId);
    if (p.kind === "dpad") { dpadPointer = null; releaseDpad(); }
    recompute();
  };
  const noMenu = e => e.preventDefault();
  root.addEventListener("pointerdown", onDown, { passive: false });
  root.addEventListener("pointermove", onMove, { passive: false });
  root.addEventListener("pointerup", end);
  root.addEventListener("pointercancel", end);
  root.addEventListener("lostpointercapture", end);
  root.addEventListener("contextmenu", noMenu);

  // PC 키보드(시험·PC 방장용): 방향키, Z=B, X=A, A=Y, S=X, Q=L, W=R, Enter=START, Shift/V=SELECT
  const KEYMAP = {
    ArrowUp: RP.UP, ArrowDown: RP.DOWN, ArrowLeft: RP.LEFT, ArrowRight: RP.RIGHT,
    KeyZ: RP.B, KeyX: RP.A, KeyA: RP.Y, KeyS: RP.X, KeyQ: RP.L, KeyW: RP.R,
    Enter: RP.START, ShiftLeft: RP.SELECT, ShiftRight: RP.SELECT, KeyV: RP.SELECT,
  };
  const onKey = down => e => {
    if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    const bit = KEYMAP[e.code];
    if (bit === undefined) return;
    e.preventDefault();
    if (down) keyMask |= 1 << bit; else keyMask &= ~(1 << bit);
    recompute();
  };
  const kd = onKey(true), ku = onKey(false);
  window.addEventListener("keydown", kd);
  window.addEventListener("keyup", ku);

  // 블루투스·USB 게임패드(Gamepad API). 표준 배치에서 버튼 위치가 RetroPad 와 같다:
  // 0 아래=B, 1 오른쪽=A, 2 왼쪽=Y, 3 위=X, 4·6 왼쪽 어깨·트리거=L, 5·7 오른쪽=R, 8 Select=동전, 9 Start=시작, 12~15 십자키
  const bit = n => 1 << n;
  const maskOf = list => list.reduce((m, n) => m | bit(n), 0);
  const usedBits = new Set();
  for (const b of layout.buttons) for (const n of b.bits) usedBits.add(n);
  for (const b of layout.shoulders || []) for (const n of b.bits) usedBits.add(n);
  // 2버튼 오락실처럼 Y·X 를 안 쓰는 배치는 그 버튼을 동시누르기(필살) 버튼으로 쓴다
  const combo = layout.buttons.find(b => b.bits.length > 1);
  const faceMask = n => (!usedBits.has(n) && combo) ? maskOf(combo.bits) : bit(n);
  const GP_MAP = {
    0: bit(RP.B), 1: bit(RP.A), 2: faceMask(RP.Y), 3: faceMask(RP.X),
    4: bit(RP.L), 6: bit(RP.L), 5: bit(RP.R), 7: bit(RP.R),
    8: bit(RP.SELECT), 9: maskOf(startBits),
    12: bit(RP.UP), 13: bit(RP.DOWN), 14: bit(RP.LEFT), 15: bit(RP.RIGHT),
  };
  const STICK = 0.5; // 왼쪽 스틱을 방향으로 볼 기울기
  function readGamepad(gp) {
    let m = 0;
    gp.buttons.forEach((b, i) => {
      if (GP_MAP[i] && b && (b.pressed || b.value > 0.5)) m |= GP_MAP[i];
    });
    const x = gp.axes[0] || 0, y = gp.axes[1] || 0;
    if (x < -STICK) m |= bit(RP.LEFT); else if (x > STICK) m |= bit(RP.RIGHT);
    if (y < -STICK) m |= bit(RP.UP); else if (y > STICK) m |= bit(RP.DOWN);
    return m;
  }
  let gpRaf = 0;
  function pollGamepads() {
    gpRaf = 0;
    let m = 0, any = false;
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const gp of pads) {
      if (!gp || !gp.connected) continue;
      any = true;
      m |= readGamepad(gp);
    }
    if (m !== gpMask) { gpMask = m; recompute(); }
    if (any) gpRaf = requestAnimationFrame(pollGamepads);
  }
  const startPoll = () => { if (!gpRaf) gpRaf = requestAnimationFrame(pollGamepads); };
  const onGpConnect = e => {
    if (typeof toast === "function") toast("🎮 게임패드 연결됨" + (e.gamepad && e.gamepad.id ? ": " + String(e.gamepad.id).split("(")[0].trim().slice(0, 30) : ""));
    startPoll();
  };
  const onGpDisconnect = () => {
    if (typeof toast === "function") toast("게임패드 연결이 끊겼어요");
    startPoll();
  };
  window.addEventListener("gamepadconnected", onGpConnect);
  window.addEventListener("gamepaddisconnected", onGpDisconnect);
  try { if (navigator.getGamepads && [...navigator.getGamepads()].some(Boolean)) startPoll(); } catch { /* 지원 안 함 */ }

  const blur = () => { keyMask = 0; gpMask = 0; pointers.clear(); dpadPointer = null; releaseDpad(); recompute(); };
  const onVis = () => { if (document.hidden) blur(); };
  window.addEventListener("blur", blur);
  document.addEventListener("visibilitychange", onVis);

  return {
    get mask() { return mask; },
    setEnabled(v) { enabled = !!v; root.classList.toggle("disabled", !enabled); recompute(); },
    // 터보가 걸린 버튼 표시(모든 비트가 터보인 버튼에 "turbo" 클래스). 동전·시작 줄은 표시하지 않는다
    setTurbo(tmask) {
      root.querySelectorAll("[data-bits]").forEach(b => {
        if (b.dataset.group === "sys") return;
        const bm = bitsOf(b);
        b.classList.toggle("turbo", bm !== 0 && (bm & tmask) === bm);
      });
    },
    // 모든 입력을 뗀 상태로 만든 뒤 이벤트를 모두 해제한다
    destroy() {
      keyMask = 0; gpMask = 0; pointers.clear(); dpadPointer = null; dirMask = 0;
      if (gpRaf) { cancelAnimationFrame(gpRaf); gpRaf = 0; }
      if (mask !== 0) { mask = 0; onChange && onChange(0); }
      window.removeEventListener("keydown", kd);
      window.removeEventListener("keyup", ku);
      window.removeEventListener("gamepadconnected", onGpConnect);
      window.removeEventListener("gamepaddisconnected", onGpDisconnect);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", onVis);
      root.removeEventListener("pointerdown", onDown);
      root.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerup", end);
      root.removeEventListener("pointercancel", end);
      root.removeEventListener("lostpointercapture", end);
      root.removeEventListener("contextmenu", noMenu);
      root.innerHTML = "";
    },
  };

  function el(tag, cls) { const e = document.createElement(tag); if (cls) e.className = cls; return e; }
}
