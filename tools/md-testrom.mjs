// 메가 드라이브 패드 시험용 ROM 을 만든다(개발·시험 전용, 직접 짠 68000 기계어).
// 1P 6버튼 패드를 읽어 누른 버튼에 따라 화면 배경색을 바꾼다.
//   아무것도 안 누름=검정, A=빨강, B=초록, C=파랑, X=노랑, Y=자홍, Z=청록, MODE=회색, START=흰색, 위=어두운 빨강
// 사용: node tools/md-testrom.mjs  →  roms/test/md-padtest.md
// 시험: http://localhost:8080/host.html?rom=/dev-roms/test/md-padtest.md&system=md&nonet
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "roms", "test", "md-padtest.md");

const code = [];
const w = (...words) => { for (const x of words) code.push(x & 0xffff); };
const l = v => w(v >>> 16, v);
const DATA1 = 0xa10003, CTRL1 = 0xa10009, VDP_DATA = 0xc00000, VDP_CTRL = 0xc00004;
const moveBImm = (imm, addr) => { w(0x13fc, imm); l(addr); };   // move.b #imm,(addr).l
const moveWImm = (imm, addr) => { w(0x33fc, imm); l(addr); };   // move.w #imm,(addr).l
const readTo = (dn, addr) => { w(0x1039 | (dn << 9)); l(addr); }; // move.b (addr).l,dn
const nop = () => w(0x4e71);
// btst #bit,dn 후 0 이면 다음 move.w #color,d2(4바이트)를 건너뛴다
const ifBit = (dn, bit, color) => { w(0x0800 | dn, bit, 0x6704, 0x343c, color); };

w(0x46fc, 0x2700);                                   // move.w #$2700,sr (인터럽트 끔)
w(0x1039); l(0xa10001);                              // move.b $A10001,d0 (기종 버전)
w(0x0200, 0x000f);                                   // andi.b #$0F,d0
w(0x670a);                                           // beq.s +10 (TMSS 없는 기종)
w(0x23fc); l(0x53454741); l(0xa14000);               // move.l #'SEGA',$A14000 (TMSS 해제)
moveWImm(0x8004, VDP_CTRL);                          // VDP 레지스터 0
moveWImm(0x8144, VDP_CTRL);                          // 레지스터 1: 화면 켜기, 모드 5
moveWImm(0x8700, VDP_CTRL);                          // 레지스터 7: 배경색 = 팔레트 0번
moveBImm(0x40, CTRL1);                               // 1P 포트 TH 핀을 출력으로
const loop = code.length * 2;
// 6버튼 패드 카운터가 초기화되도록 약 2ms 기다림
w(0x383c, 3000);                                     // move.w #3000,d4
w(0x51cc, 0xfffe);                                   // dbra d4,*
moveBImm(0x40, DATA1); nop(); nop(); readTo(0, DATA1);   // TH=1: ? 1 C B R L D U
moveBImm(0x00, DATA1); nop(); nop(); readTo(1, DATA1);   // TH=0: ? 0 S A 0 0 D U
moveBImm(0x40, DATA1); nop();
moveBImm(0x00, DATA1); nop();
moveBImm(0x40, DATA1); nop();
moveBImm(0x00, DATA1); nop();
moveBImm(0x40, DATA1); nop(); nop(); readTo(3, DATA1);   // 4번째 TH=1: ? 1 C B M X Y Z
moveBImm(0x00, DATA1); nop();
moveBImm(0x40, DATA1);
w(0x4600, 0x4601, 0x4603);                           // not.b d0/d1/d3 (눌림=1)
w(0x7400);                                           // moveq #0,d2 (검정)
ifBit(0, 0, 0x0006);                                 // 위: 어두운 빨강
ifBit(1, 4, 0x000e);                                 // A: 빨강
ifBit(0, 4, 0x00e0);                                 // B: 초록
ifBit(0, 5, 0x0e00);                                 // C: 파랑
ifBit(3, 2, 0x00ee);                                 // X: 노랑
ifBit(3, 1, 0x0e0e);                                 // Y: 자홍
ifBit(3, 0, 0x0ee0);                                 // Z: 청록
ifBit(3, 3, 0x0888);                                 // MODE: 회색
ifBit(1, 5, 0x0eee);                                 // START: 흰색
w(0x23fc); l(0xc0000000); l(VDP_CTRL);               // CRAM 0번 쓰기 주소
w(0x33c2); l(VDP_DATA);                              // move.w d2,(VDP 데이터)
w(0x6000, (loop - (code.length * 2 + 2)) & 0xffff);  // bra.w loop (분기 기준은 명령 주소+2)

const rom = Buffer.alloc(0x20000, 0);
rom.writeUInt32BE(0x00fffe00, 0);                    // 스택 포인터
for (let v = 1; v < 64; v++) rom.writeUInt32BE(0x200, v * 4); // 시작 주소와 나머지 벡터
const str = (off, len, s) => rom.write(s.padEnd(len, " ").slice(0, len), off, "latin1");
str(0x100, 16, "SEGA MEGA DRIVE ");
str(0x110, 16, "(C)ZARC 2026.DEC");
str(0x120, 48, "Z-ARCADE PAD TEST");
str(0x150, 48, "Z-ARCADE PAD TEST");
str(0x180, 14, "GM 00000000-00");
str(0x190, 16, "J6");
rom.writeUInt32BE(0, 0x1a0); rom.writeUInt32BE(rom.length - 1, 0x1a4);
rom.writeUInt32BE(0xff0000, 0x1a8); rom.writeUInt32BE(0xffffff, 0x1ac);
str(0x1f0, 16, "JUE");
code.forEach((x, i) => rom.writeUInt16BE(x, 0x200 + i * 2));
let sum = 0;
for (let i = 0x200; i < rom.length; i += 2) sum = (sum + rom.readUInt16BE(i)) & 0xffff;
rom.writeUInt16BE(sum, 0x18e);

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, rom);
console.log(`[md-testrom] ${path.relative(root, out)} (${code.length * 2}바이트 코드)`);
