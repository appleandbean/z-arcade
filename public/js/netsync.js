// 프레임 단위 입력(각자 실행 모드·넷플레이의 바탕).
// 에뮬레이터 입력을 "프레임 경계"에서만, 프레임마다 확정한 4자리 마스크로 넣는다.
//
// - tools/setup.mjs 가 EmulatorJS 코어 초기화 설정에 preMainLoop/postMainLoop 를 넣어 두었다.
//   매 프레임 직전에 window.ZARCADE_PRE_FRAME, 직후에 window.ZARCADE_POST_FRAME 이 불린다.
//   PRE_FRAME 이 false 를 돌려주면 그 프레임(에뮬레이션·화면)을 건너뛴다.
// - 프레임 번호는 getFrameNum() 이 아니라 여기서 센다. loadState() 는 다음 루프 한 번을 불러오기에만 쓰는데도
//   getFrameNum() 은 1 오르기 때문이다(docs/netplay-phase0.md). 상태는 반드시 NetSync.loadState 로 불러온다.
// - 입력은 PRE_FRAME 안에서만 바꾼다. 다른 시점에 바꾸면 같은 입력으로 다시 돌려도 결과가 어긋난다.
// - 게임에 영향을 주는 조작(다시 시작, 치트 켜기 등)도 NetSync.at(프레임, 함수)로 프레임 경계에서 한다.
//   넷플레이에서는 이 명령과 확정 입력을 함께 보내야 모든 기기가 같은 결과를 낸다.
"use strict";

const NetSync = (() => {
  const HISTORY = 1024;                       // 최근 프레임의 확정 입력을 보관할 개수
  const MAX_RETRY = 3;                        // 입력 넣기에 실패한 프레임을 다시 시도할 횟수(넘으면 멈추지 않도록 진행)
  const STRICT_MAX_RETRY = 120;               // 엄격 모드에서 다시 시도할 횟수(약 2초). 넘으면 onHalt 로 멈추거나, 없으면 진행하고 onGiveUp 을 부른다
  const applied = new Uint16Array(4);         // 에뮬레이터에 지금 들어가 있는 마스크
  const hist = new Uint16Array(HISTORY * 4);  // 프레임별 확정 입력(고리 버퍼)
  const commands = new Map();                 // 프레임 → [함수] (그 프레임 직전에 실행)
  let frame = 0;                              // 지금까지 실행한 프레임 수 = 다음에 실행할 프레임 번호
  let inputFor = null;                        // (frame) => [m0, m1, m2, m3] | null(아직 입력이 없으면 기다림)
  let onFrameEnd = null;                      // (완료한 프레임 수) => void
  let pending = null;                         // 이번 프레임에 넣을 확정 입력(프레임마다 한 번만 계산)
  let needFull = false;                       // 다음에 넣을 때 바뀐 버튼만이 아니라 모든 버튼을 다시 맞출지
  let retries = 0;
  let loadingTo = -1;                         // loadState 뒤 불러오기 루프가 끝나면 맞출 프레임 번호
  let errors = 0;
  // 엄격 모드(각자 실행): 입력 넣기에 실패하면 넣을 때까지 진행하지 않고, 프레임 명령이 실패하면 멈춘다(onHalt).
  // 다른 기기와 다른 입력·명령으로 한 프레임이라도 진행하면 그 뒤로 결과가 계속 갈라지기 때문이다.
  let strict = false;
  let onHalt = null;
  let onGiveUp = null;                        // (프레임) => void: 엄격 모드에서 입력을 끝내 넣지 못한 채 진행함(방장: 참가자를 다시 맞춘다)
  let onLoad = null;                          // (프레임) => void: loadState 로 부탁한 불러오기 루프가 끝남
  let halted = null;                          // 멈춘 이유(멈추지 않았으면 null)

  function gameManager() {
    const e = window.EJS_emulator;
    return e && e.gameManager;
  }
  function logError(e) { if (errors++ < 5) console.error("[NetSync]", e); }

  function runCommands(f) {
    const list = commands.get(f);
    if (!list) return;
    commands.delete(f);
    for (const fn of list) {
      try { fn(f); } catch (e) {
        logError(e);
        if (onHalt) { halt("프레임 명령 실패: " + (e && e.message ? e.message : e)); return; }
      }
    }
  }
  function nextFrame() { return loadingTo >= 0 ? loadingTo : pending !== null ? frame + 1 : frame; }
  function halt(why) {
    if (halted) return;
    halted = String(why);
    if (onHalt) { try { onHalt(halted); } catch (e) { logError(e); } }
  }

  // masks 를 에뮬레이터에 넣는다. 중간에 실패하면 예외를 그대로 던진다(호출한 쪽이 다시 시도).
  function applyMasks(gm, masks) {
    for (let p = 0; p < 4; p++) {
      const want = masks[p];
      const diff = needFull ? 0xffff : want ^ applied[p];
      if (!diff) continue;
      for (let bit = 0; bit < 16; bit++) if (diff & (1 << bit)) gm.simulateInput(p, bit, (want >> bit) & 1);
      applied[p] = want;
    }
    needFull = false;
  }

  // 훅 안에서 예외가 나면 에뮬레이터 메인 루프가 멈추므로 모두 잡는다
  function preFrame() {
    try {
      if (loadingTo >= 0) return undefined; // 불러오기에 쓰이는 루프: 입력을 건드리지 않는다
      if (!inputFor) return undefined;
      if (halted) return false;
      const gm = gameManager();
      // 입력을 넣을 수 없는 프레임은 진행하지 않는다(세지 않고 확정 입력도 없는 프레임이 생기지 않게)
      if (!gm) return false;
      if (pending === null) {
        const m = inputFor(frame);
        if (!m) return false; // 이 프레임의 입력이 아직 없다(넷플레이 대기)
        pending = [0, 1, 2, 3].map(p => (m[p] | 0) & 0xffff);
        runCommands(frame);
        if (halted) return false;
      }
      try {
        applyMasks(gm, pending);
      } catch (e) {
        // 일부 버튼만 들어갔을 수 있으므로 다음에는 모든 버튼을 다시 맞추고, 이 프레임은 건너뛰어 다시 시도한다
        needFull = true;
        logError(e);
        if (!strict) { if (++retries <= MAX_RETRY) return false; }
        else if (++retries <= STRICT_MAX_RETRY) return false;
        else if (onHalt) { halt("입력을 넣지 못함: " + (e && e.message ? e.message : e)); return false; }
        else if (onGiveUp) { try { onGiveUp(frame); } catch (e2) { logError(e2); } }
      }
      retries = 0;
      const base = (frame % HISTORY) * 4;
      for (let p = 0; p < 4; p++) hist[base + p] = pending[p];
      return undefined;
    } catch (e) {
      logError(e);
      return undefined;
    }
  }

  function postFrame() {
    if (loadingTo >= 0) {
      // 불러오기 루프는 프레임으로 세지 않는다. 불러온 상태의 프레임 번호로 맞춘다
      frame = loadingTo;
      loadingTo = -1;
      pending = null;
      if (onLoad) { try { onLoad(frame); } catch (e) { logError(e); } }
      return;
    }
    pending = null;
    frame++;
    if (onFrameEnd) { try { onFrameEnd(frame); } catch (e) { logError(e); } }
  }

  return {
    // 게임을 불러오기 전에 부른다(첫 프레임부터 세기 위해). 프레임 번호와 입력 기록을 처음으로 되돌린다.
    // strict: 엄격 모드(위 설명). onHalt(이유): 프레임 명령·입력 넣기가 실패해 멈췄을 때(주면 실패 시 멈춘다)
    // onGiveUp(프레임): onHalt 가 없는 엄격 모드에서 입력을 끝내 넣지 못하고 진행했을 때. onLoad(프레임): 불러오기가 끝났을 때
    start({ inputFor: fn, onFrameEnd: end, strict: st, onHalt: halt, onGiveUp: giveUp, onLoad: load }) {
      frame = 0;
      applied.fill(0);
      hist.fill(0);
      commands.clear();
      pending = null;
      needFull = false;
      retries = 0;
      loadingTo = -1;
      inputFor = fn;
      onFrameEnd = end || null;
      strict = !!st;
      onHalt = halt || null;
      onGiveUp = giveUp || null;
      onLoad = load || null;
      halted = null;
      window.ZARCADE_PRE_FRAME = preFrame;
      window.ZARCADE_POST_FRAME = postFrame;
    },
    // 게임 중에 엄격 모드를 바꾼다(방장이 연결 방식을 영상 ↔ 각자 실행으로 바꿀 때). 프레임 번호·기록은 그대로 둔다
    setStrict(st, giveUp) {
      strict = !!st;
      onGiveUp = giveUp || null;
    },
    // 지금까지 실행한 프레임 수(= 다음에 실행할 프레임 번호)
    frame() { return frame; },
    // 에뮬레이터에 지금 들어가 있는 player 자리의 마스크
    applied(player) { return applied[player] | 0; },
    // 이미 실행한 프레임 f 의 확정 입력 [m0..m3]. 보관 범위 밖이면 null
    masksAt(f) {
      if (!(f >= 0 && f < frame && frame - f <= HISTORY)) return null;
      const base = (f % HISTORY) * 4;
      return Array.from(hist.subarray(base, base + 4));
    },
    // 다음에 실행할 프레임 번호. 상태를 불러오는 중이면 불러온 뒤의 번호
    next: nextFrame,
    // 멈춘 이유(엄격 모드에서 프레임 명령이 실패함). 멈추지 않았으면 null
    halted() { return halted; },
    // 프레임 f 직전에 fn(f)를 실행한다. 이미 지난 프레임이면 다음 프레임 직전에 실행한다.
    // (이번 프레임의 명령을 이미 실행했는데 입력 넣기를 다시 시도하는 중이면 그다음 프레임)
    at(f, fn) {
      f = Math.max(nextFrame(), f | 0);
      if (!commands.has(f)) commands.set(f, []);
      commands.get(f).push(fn);
      return f;
    },
    // 상태를 불러와 그 상태의 프레임 번호(frameNo)부터 이어 간다. 다음 루프 하나는 불러오기에만 쓰인다.
    // 예약해 둔 프레임 명령은 불러오기 전의 흐름에 속하므로 모두 지운다(불러온 뒤의 명령은 다시 예약한다).
    loadState(state, frameNo) {
      const gm = gameManager();
      if (!gm) return false;
      gm.loadState(state);
      loadingTo = Math.max(0, frameNo | 0);
      commands.clear();
      halted = null; // 새 상태로 다시 시작하므로(엄격 모드 오류로 멈췄던 참가자가 다시 맞출 때)
      pending = null;
      needFull = true;
      retries = 0;
      return true;
    },
    // 롤백(6단계)용: inputFor 안에서(프레임 경계 훅 안에서만) 부른다.
    // advance(n): 훅 안에서 프레임 n 개를 직접 더 진행했다(Rollback.resimulate) → 프레임 번호를 n 올린다.
    //   inputFor 는 올린 뒤의 프레임 입력을 돌려준다. 건너뛴 프레임에 예약된 명령이 있으면 하지 않고 false.
    // dirty(): 훅 안에서 에뮬레이터 입력을 직접 바꿨다 → 이번에 넣을 때 모든 버튼을 다시 맞춘다.
    // setApplied(masks): 훅 안에서 에뮬레이터 입력을 직접 masks 로 바꿨다 → 이번에는 그 값과 다른 버튼만 넣는다.
    // appliedState(): 에뮬레이터에 지금 들어가 있는 4자리 마스크(모든 버튼을 다시 맞춰야 하면 null).
    //   상태를 불러와도 입력은 그대로 남으므로, 되감기 전에 이 값을 받아 바뀐 버튼만 넣을 수 있다.
    advance(n) {
      n = n | 0;
      if (n <= 0) return true;
      for (let f = frame; f < frame + n; f++) if (commands.has(f)) return false;
      frame += n;
      needFull = true;
      return true;
    },
    dirty() { needFull = true; },
    setApplied(masks) {
      for (let p = 0; p < 4; p++) applied[p] = (masks[p] | 0) & 0xffff;
      needFull = false;
    },
    appliedState() { return needFull ? null : Array.from(applied); },
  };
})();
