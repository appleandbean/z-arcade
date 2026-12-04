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
  let mask = 0;
  let enabled = true;
  const DIR_BITS = (1 << RP.UP) | (1 << RP.DOWN) | (1 << RP.LEFT) | (1 << RP.RIGHT);

  function bitsOf(elm) {
    let m = 0;
    if (elm && elm.dataset.bits) for (const s of elm.dataset.bits.split(",")) m |= 1 << Number(s);
    return m;
  }
  function recompute() {
    let m = dirMask | keyMask;
    for (const p of pointers.values()) if (p.kind === "btn" && p.el) m |= bitsOf(p.el);
    if (!enabled) m = 0;
    root.querySelectorAll("[data-bits]").forEach(b => {
      const bm = bitsOf(b);
      b.classList.toggle("down", [...pointers.values()].some(p => p.kind === "btn" && p.el === b) || ((keyMask & bm) === bm && bm !== 0));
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
  const blur = () => { keyMask = 0; pointers.clear(); dpadPointer = null; releaseDpad(); recompute(); };
  const onVis = () => { if (document.hidden) blur(); };
  window.addEventListener("blur", blur);
  document.addEventListener("visibilitychange", onVis);

  return {
    get mask() { return mask; },
    setEnabled(v) { enabled = !!v; root.classList.toggle("disabled", !enabled); recompute(); },
    // 모든 입력을 뗀 상태로 만든 뒤 이벤트를 모두 해제한다
    destroy() {
      keyMask = 0; pointers.clear(); dpadPointer = null; dirMask = 0;
      if (mask !== 0) { mask = 0; onChange && onChange(0); }
      window.removeEventListener("keydown", kd);
      window.removeEventListener("keyup", ku);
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
