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

fs.rmSync(out, { recursive: true, force: true });

// 1) EmulatorJS 본체: 개별 소스를 loader.js 가 읽는 순서대로 이어 붙여 emulator.min.js 하나로 만든다.
const order = ["emulator.js", "nipplejs.js", "shaders.js", "storage.js", "gamepad.js",
  "GameManager.js", "socket.io.min.js", "compression.js"];
fs.mkdirSync(ejsOut, { recursive: true });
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
