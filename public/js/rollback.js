// 롤백(되감기) 기본 기능: 상태를 저장해 두었다가, 예측이 틀리면 그 상태로 돌아가 여러 프레임을 한 번에 다시 계산한다.
// 6단계 측정으로 확인한 방법(docs/netplay-phase6.md):
// - tools/setup.mjs 가 코어 JS 를 고쳐 Emscripten MainLoop(window.ZARCADE_MAINLOOP)과 Asyncify(window.ZARCADE_ASYNCIFY)를
//   드러내고, window.ZARCADE_AL_DROP 이 켜져 있는 동안 OpenAL 에 넣는 소리 버퍼를 재생하지 않고 곧바로 돌려준다(소리 버리기).
// - 다시 계산은 메인 루프 훅(preMainLoop) 안에서 MainLoop.func() 를 직접 여러 번 부른다.
//   불러오기(load_state)는 RetroArch 작업 대기열로 처리되어, 부른 뒤 첫 루프 한 번이 불러오기에 쓰인다(그 루프 끝 = 불러온 상태).
// - 다시 계산하는 동안은 빨리 감기(EmulatorJS toggleFastForward)를 켠다. 그러면 RetroArch 가 소리 출력을 "기다리지 않음"으로 바꿔,
//   소리 버퍼가 차도 emscripten_sleep 으로 멈추지 않는다(멈춘 채 루프를 또 부르면 실행이 꼬여 메모리 오류가 난다).
//   빨리 감기 속도 제한(fastforward_ratio)은 0(제한 없음)이어야 잠들지 않는다 → resimulate 가 매번 0 으로 맞춘다
//   (RA_CFG 에도 넣지만 EmulatorJS 가 게임 시작 때 자기 기본값 3 으로 덮어쓴다).
// - EmulatorJS gameManager.getState() 는 코어가 매번 새로 할당한 메모리를 돌려주지 않아 81KB 씩 샌다 → saveState() 를 쓴다.
const Rollback = (() => {
  // 게임을 켤 때 RetroArch 설정에 덧붙일 줄(빨리 감기 속도 제한 없음, 빨리 감기 알림 끔)
  const RA_CFG = 'fastforward_ratio = "0.000000"\nnotification_show_fast_forward = "false"\n';

  const ml = () => window.ZARCADE_MAINLOOP;
  const as = () => window.ZARCADE_ASYNCIFY;
  const gm = () => window.EJS_emulator && window.EJS_emulator.gameManager;

  // 이 코어에서 롤백을 쓸 수 있는가(코어 JS 패치가 모두 들어갔고 메인 루프가 돌고 있음)
  function available() {
    const m = ml(), g = gm();
    return !!(window.ZARCADE_CORE_PATCHED && m && typeof m.func === "function" && as() && g && g.functions && g.functions.toggleFastForward);
  }

  // 코어가 잠들기(emscripten_sleep)로 멈춘 채 이어 가기를 기다리는 중인가. 이때는 루프도 상태 저장도 부르면 안 된다.
  function suspended() { const a = as(); return !!(a && (a.currData || a.state !== 0)); }

  // 상태 저장(코어 메모리를 복사한 뒤 바로 돌려준다)
  function saveState() {
    const g = gm(), M = g.Module;
    const info = g.functions.saveStateInfo().split("|");
    if (info[2] !== "1") throw new Error("상태 저장 실패: " + info[0]);
    const size = parseInt(info[0], 10), ptr = parseInt(info[1], 10);
    const out = new Uint8Array(size);
    out.set(M.HEAPU8.subarray(ptr, ptr + size));
    M._free(ptr);
    return out;
  }

  // 불러오기 요청만 한다(다음 루프 한 번이 불러오기에 쓰인다). EmulatorJS loadState 와 달리 5초 뒤 파일 지우기 타이머를 남기지 않는다.
  function requestLoad(state) {
    const g = gm();
    try { g.FS.unlink("/game.state"); } catch { /* 없음 */ }
    g.FS.writeFile("/game.state", state);
    g.functions.loadState("game.state", 0);
  }

  // state 로 돌아가 frames 프레임을 다시 계산한다. 반드시 메인 루프 훅(preMainLoop) 안에서, 그 루프가 진행될 때만 부른다
  // (빨리 감기 끄기는 이어지는 원래 루프에서 반영된다).
  // beforeFrame(i): i 번째(0부터) 다시 계산할 프레임 직전에 입력을 넣는 함수.
  // 반환: { ok, ms, loadMs(불러오기 루프까지), done } — ok 가 false 면 중간에 멈춤이 생겨 그만둔 것(상태가 어긋났을 수 있으니 상태를 다시 받아야 한다).
  function resimulate(state, frames, beforeFrame) {
    const m = ml(), g = gm();
    const t0 = performance.now();
    if (suspended()) return { ok: false, ms: 0, done: -1, why: "suspended" };
    let done = -1, ok = true, why = "", loadMs = 0;
    window.ZARCADE_AL_DROP = true;
    try {
      // EmulatorJS 가 게임 시작 때 자기 설정(기본 3배속)으로 비율을 덮어쓰므로 매번 0(제한 없음)으로 맞춘다.
      // 제한이 있으면 빨리 감기 중에도 속도를 맞추려고 잠들어 실행이 꼬인다.
      g.functions.setFastForwardRatio(0);
      g.functions.toggleFastForward(1);
      requestLoad(state);
      m.func();                        // 불러오기 루프
      loadMs = performance.now() - t0;
      if (suspended()) { ok = false; why = "load"; }
      for (let i = 0; ok && i < frames; i++) {
        if (beforeFrame) beforeFrame(i);
        m.func();
        done = i;
        if (suspended()) { ok = false; why = "frame " + i; }
      }
    } catch (e) {
      ok = false; why = String(e && e.message || e);
    } finally {
      try { g.functions.toggleFastForward(0); } catch { /* 무시 */ }
      window.ZARCADE_AL_DROP = false;
    }
    return { ok, ms: performance.now() - t0, loadMs, done, why };
  }

  return { RA_CFG, available, suspended, saveState, requestLoad, resimulate };
})();
