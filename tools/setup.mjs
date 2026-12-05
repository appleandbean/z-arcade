// node_modules 에 설치된 에뮬레이터·라이브러리 중 필요한 파일만 public/vendor 로 복사한다.
// 배포(정적 호스팅) 폴더는 public/ 하나뿐이며, ROM 은 절대 포함하지 않는다.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nm = path.join(root, "node_modules");
const out = path.join(root, "public", "vendor");
const ejsSrc = path.join(nm, "@emulatorjs", "emulatorjs", "data");
const ejsOut = path.join(out, "emulatorjs");

// 사용할 코어: 오락실(FBNeo), 슈퍼패미컴(snes9x), 패미컴(fceumm), 메가 드라이브(genesis_plus_gx)
// MAME 2003+ 는 2026-12-05에 뺐다(public/js/common.js 의 RETIRED_SYSTEMS 참고).
const CORES = ["fbneo", "snes9x", "fceumm", "genesis_plus_gx"];

function copy(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}
function copyDir(src, dst, filter = () => true) {
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDir(s, d, filter);
    else if (filter(ent.name)) copy(s, d);
  }
}

// 1) EmulatorJS 본체: 개별 소스를 loader.js 가 읽는 순서대로 이어 붙여 emulator.min.js 하나로 만든다.
//    아래 연결 위치 검사가 실패해도 기존 public/vendor 가 남도록, 번들을 메모리에서 다 만든 뒤에 지우고 쓴다.
const order = ["emulator.js", "nipplejs.js", "shaders.js", "storage.js", "gamepad.js",
  "GameManager.js", "socket.io.min.js", "compression.js"];
let bundle = order.map(f => `/* ${f} */\n` + fs.readFileSync(path.join(ejsSrc, "src", f), "utf8")).join("\n;\n");
// Z-Arcade 가 게임별로 RetroArch 설정(멀티탭·포스코어 같은 컨트롤러 장치)을 덧붙일 수 있게 한다.
// host.js 가 게임 시작 전에 window.ZARCADE_RA_CFG 에 설정 줄을 넣는다(input_max_users 등).
const CFG_HOOK = `"savefile_directory = \\"/data/saves\\"\\n";`;
if (!bundle.includes(CFG_HOOK)) throw new Error("EmulatorJS 설정 생성 코드가 바뀌어 Z-Arcade 설정 연결을 넣지 못했습니다");
bundle = bundle.replace(CFG_HOOK, `"savefile_directory = \\"/data/saves\\"\\n" + (window.ZARCADE_RA_CFG || "");`);
// RetroArch 는 retroarch.cfg 의 input_libretro_device_pN 을 코어 포트에 적용하지 않으므로,
// 같은 장치 설정을 코어 리맵 파일(remaps/<코어>/<코어>.rmp)로도 써 넣는다. host.js 가 window.ZARCADE_RA_REMAP({dir, body})을 넣는다.
const REMAP_ANCHOR = `this.writeFile("/home/web_user/.config/retroarch/retroarch.cfg", this.getRetroArchCfg());`;
if (bundle.split(REMAP_ANCHOR).length !== 2) throw new Error("EmulatorJS 설정 파일 쓰기 코드가 바뀌어 Z-Arcade 리맵 연결을 넣지 못했습니다");
bundle = bundle.replace(REMAP_ANCHOR, REMAP_ANCHOR + `
        // Z-Arcade: 멀티탭·포스코어 같은 포트 장치는 코어 리맵 파일로 넣어야 적용된다
        if (window.ZARCADE_RA_REMAP) {
            const r = window.ZARCADE_RA_REMAP;
            this.writeFile("/home/web_user/retroarch/userdata/config/remaps/" + r.dir + "/" + r.dir + ".rmp", r.body);
        }`);
// 프레임 경계 훅: 코어의 Emscripten MainLoop 은 Module.preMainLoop/postMainLoop 를 "초기화 때 한 번만" 읽는다.
// 게임 시작 뒤 Module 에 넣으면 무시되므로 EJS_Runtime 초기화 설정에 넣어 둔다.
// 매 프레임 직전에 window.ZARCADE_PRE_FRAME(false 를 돌려주면 그 프레임을 건너뜀), 직후에 window.ZARCADE_POST_FRAME 을 부른다.
// public/js/netsync.js 가 이 둘을 채운다(docs/netplay-phase0.md 참고).
const RUNTIME_ANCHOR = `window.EJS_Runtime({\n            noInitialRun: true,`;
if (bundle.split(RUNTIME_ANCHOR).length !== 2) throw new Error("EmulatorJS 코어 초기화 코드가 바뀌어 Z-Arcade 프레임 훅을 넣지 못했습니다");
bundle = bundle.replace(RUNTIME_ANCHOR, RUNTIME_ANCHOR + `
            // Z-Arcade: 프레임 경계 훅(넷플레이 입력 동기화)
            preMainLoop: () => (window.ZARCADE_PRE_FRAME ? window.ZARCADE_PRE_FRAME() : undefined),
            postMainLoop: () => { if (window.ZARCADE_POST_FRAME) window.ZARCADE_POST_FRAME(); },`);
// 코어 JS 패치(넷플레이 6단계 롤백용, docs/netplay-phase6.md): 코어 JS 를 실행하기 직전에 텍스트를 바꾼다.
// - MainLoop: Emscripten 메인 루프 객체는 Module 에 드러나 있지 않다. window.ZARCADE_MAINLOOP 로 드러내
//   바깥에서 MainLoop.func(루프 한 번)를 직접 불러 여러 프레임을 한 번에 다시 계산한다.
// - Asyncify: 코어는 소리 대기 등에서 emscripten_sleep 으로 "멈췄다가 타이머로 이어 가기"를 한다.
//   멈춰 있는 동안 루프를 또 부르면 실행이 꼬이므로, window.ZARCADE_ASYNCIFY.currData 로 멈춤 여부를 본다.
// - OpenAL(_alBufferData·_alSourceQueueBuffers·_alGetSourcei·_alSourceUnqueueBuffers): window.ZARCADE_AL_DROP 이 켜져 있는 동안
//   RetroArch 가 넣는 소리 버퍼를 실제 재생 대기열에 넣지 않고 "곧바로 재생 끝남"으로 돌려준다(window.ZARCADE_AL_FAKE).
//   다시 계산한 프레임의 소리를 버리면서도 소리 대기열·재생 시간이 늘지 않아, 이어지는 원래 프레임이 소리 자리를 기다리며 잠들지 않는다.
//   (길이 0 버퍼만 넣는 방식은 버퍼가 다음 실제 버퍼 재생이 끝날 때까지 자리를 차지해 원래 프레임이 잠들었다.)
// 각 문자열이 코어에 정확히 한 번 나올 때만 바꾸고, 못 찾으면 그대로 둔다(그 코어는 롤백을 못 쓸 뿐 게임은 된다).
const CORE_JS_ANCHOR = `script.src = URL.createObjectURL(new Blob([js], { type: "application/javascript" }));`;
if (bundle.split(CORE_JS_ANCHOR).length !== 2) throw new Error("EmulatorJS 코어 실행 코드가 바뀌어 Z-Arcade 코어 패치를 넣지 못했습니다");
bundle = bundle.replace(CORE_JS_ANCHOR, `// Z-Arcade: 코어 JS 패치(롤백용 메인 루프·Asyncify 노출, 다시 계산한 소리 버리기)
        try {
            const text = new TextDecoder().decode(js);
            let t = text;
            const ok = [];
            for (const [k, v] of [
                ["var MainLoop={", "var MainLoop=window.ZARCADE_MAINLOOP={"],
                ["var Asyncify={", "var Asyncify=window.ZARCADE_ASYNCIFY={"],
                ["var _alBufferData=(bufferId,format,pData,size,freq)=>{", "var _alBufferData=(bufferId,format,pData,size,freq)=>{if(window.ZARCADE_AL_DROP)size=0;"],
                ["var _alSourceQueueBuffers=(sourceId,count,pBufferIds)=>{", "var _alSourceQueueBuffers=(sourceId,count,pBufferIds)=>{if(window.ZARCADE_AL_DROP){var zf=(window.ZARCADE_AL_FAKE||(window.ZARCADE_AL_FAKE={}));zf[sourceId]=zf[sourceId]||[];for(var zi=0;zi<count;zi++)zf[sourceId].push(HEAP32[pBufferIds+zi*4>>2]);return}"],
                ["var _alGetSourcei=(sourceId,param,pValue)=>{", "var _alGetSourcei=(sourceId,param,pValue)=>{if(param===4118&&pValue){var zf=window.ZARCADE_AL_FAKE;if(zf&&zf[sourceId]&&zf[sourceId].length){HEAP32[pValue>>2]=zf[sourceId].length;return}}"],
                ["var _alSourceUnqueueBuffers=(sourceId,count,pBufferIds)=>{", "var _alSourceUnqueueBuffers=(sourceId,count,pBufferIds)=>{var zf=window.ZARCADE_AL_FAKE;if(zf&&zf[sourceId]&&zf[sourceId].length>=count&&count>0){for(var zi=0;zi<count;zi++)HEAP32[pBufferIds+zi*4>>2]=zf[sourceId].shift();return}"],
            ]) {
                if (t.split(k).length === 2) { t = t.replace(k, v); ok.push(k.slice(4, 12)); }
            }
            window.ZARCADE_CORE_PATCHED = ok.length === 6;
            if (t !== text) js = new TextEncoder().encode(t);
        } catch (e) { window.ZARCADE_CORE_PATCHED = false; console.warn("Z-Arcade: 코어 JS 패치 실패", e); }
        ` + CORE_JS_ANCHOR);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(ejsOut, { recursive: true });
fs.writeFileSync(path.join(ejsOut, "emulator.min.js"), bundle);
copy(path.join(ejsSrc, "emulator.css"), path.join(ejsOut, "emulator.min.css"));
copy(path.join(ejsSrc, "loader.js"), path.join(ejsOut, "loader.js"));
copy(path.join(ejsSrc, "version.json"), path.join(ejsOut, "version.json"));
copyDir(path.join(ejsSrc, "compression"), path.join(ejsOut, "compression"), n => !n.endsWith(".md"));
for (const lang of ["ko-KO.json", "en-US.json"]) {
  copy(path.join(ejsSrc, "localization", lang), path.join(ejsOut, "localization", lang));
}
copy(path.join(nm, "@emulatorjs", "emulatorjs", "LICENSE"), path.join(ejsOut, "LICENSE.txt"));

// 2) 코어: 스레드 없는 일반판(WebGL2)과 구형 기기용(legacy)만 복사
let coreBytes = 0;
for (const core of CORES) {
  const dir = path.join(nm, "@emulatorjs", "core-" + core);
  for (const variant of ["-wasm.data", "-legacy-wasm.data"]) {
    const f = core + variant;
    copy(path.join(dir, f), path.join(ejsOut, "cores", f));
    coreBytes += fs.statSync(path.join(dir, f)).size;
  }
  copy(path.join(dir, "reports", core + ".json"), path.join(ejsOut, "cores", "reports", core + ".json"));
}

// 3) P2P 연결(PeerJS)과 QR 코드 생성기
copy(path.join(nm, "peerjs", "dist", "peerjs.min.js"), path.join(out, "peerjs.min.js"));
copy(path.join(nm, "qrcode-generator", "dist", "qrcode.js"), path.join(out, "qrcode.js"));

console.log(`[setup] vendor 준비 완료: 코어 ${CORES.join(", ")} (${(coreBytes / 1048576).toFixed(1)}MB) → ${path.relative(root, out)}`);
