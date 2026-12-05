// 메가 드라이브 패드 시험용 ROM 두 개를 만든다(개발·시험 전용, 직접 짠 68000 기계어).
// 1) roms/test/md-padtest.md : 1P 6버튼 패드를 읽어 누른 버튼에 따라 배경색을 바꾼다.
//    아무것도 안 누름=검정, A=빨강, B=초록, C=파랑, X=노랑, Y=자홍, Z=청록, MODE=회색, START=흰색, 위=어두운 빨강
// 2) roms/test/md-4ptest.md : 4인 어댑터를 알아보고, 버튼을 누른 플레이어에 따라 배경색을 바꾼다.
//    어댑터 없음=검정, 팀 플레이어(1번 포트)=어두운 회색, EA 4-Way Play=더 어두운 회색
//    1P=빨강, 2P=초록, 3P=파랑, 4P=노랑(아무 버튼이나 방향)
// 사용: node tools/md-testrom.mjs
// 시험: http://localhost:8080/host.html?rom=/dev-roms/test/md-padtest.md&system=md&nonet
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA1 = 0xa10003, DATA2 = 0xa10005, CTRL1 = 0xa10009, CTRL2 = 0xa1000b;
const VDP_DATA = 0xc00000, VDP_CTRL = 0xc00004, BUF = 0xff0000;

// 아주 작은 어셈블러: 명령 단어를 쌓고, 라벨 분기(.w)는 마지막에 채운다
function asm() {
  const code = [], labels = {}, fix = [];
  const a = {
    code,
    w: (...words) => { for (const x of words) code.push(x & 0xffff); },
    l: v => a.w(v >>> 16, v),
    at: name => { labels[name] = code.length * 2; },
    // 분기(.w): 기준은 변위 단어의 주소
    br: (op, name) => { a.w(op); fix.push([code.length, name]); a.w(0); },
    dbra: (dn, name) => a.br(0x51c8 | dn, name),
    moveBImm: (imm, addr) => { a.w(0x13fc, imm); a.l(addr); }, // move.b #imm,(addr).l
    moveWImm: (imm, addr) => { a.w(0x33fc, imm); a.l(addr); }, // move.w #imm,(addr).l
    readTo: (dn, addr) => { a.w(0x1039 | (dn << 9)); a.l(addr); }, // move.b (addr).l,dn
    nop: () => a.w(0x4e71),
    // d0 의 mask 비트가 하나라도 0(눌림)이면 d2 = color
    ifLow: (mask, color) => a.w(0x0200, mask, 0x0c00, mask, 0x6704, 0x343c, color),
    done() {
      for (const [i, name] of fix) {
        if (labels[name] === undefined) throw new Error("라벨 없음: " + name);
        code[i] = (labels[name] - i * 2) & 0xffff;
      }
      return code;
    },
  };
  return a;
}

// 공통 시작 부분: 인터럽트 끔, TMSS 해제, VDP 화면 켜기(배경색 = 팔레트 0번)
function boot(a) {
  a.w(0x46fc, 0x2700);                       // move.w #$2700,sr
  a.readTo(0, 0xa10001);                     // move.b $A10001,d0 (기종 버전)
  a.w(0x0200, 0x000f);                       // andi.b #$0F,d0
  a.w(0x670a);                               // beq.s +10 (TMSS 없는 기종)
  a.w(0x23fc); a.l(0x53454741); a.l(0xa14000); // move.l #'SEGA',$A14000
  a.moveWImm(0x8004, VDP_CTRL);
  a.moveWImm(0x8144, VDP_CTRL);              // 화면 켜기, 모드 5
  a.moveWImm(0x8700, VDP_CTRL);              // 배경색 = 팔레트 0번
}
// d2 의 색을 팔레트 0번에 쓴다
function show(a) {
  a.w(0x23fc); a.l(0xc0000000); a.l(VDP_CTRL); // CRAM 0번 쓰기 주소
  a.w(0x33c2); a.l(VDP_DATA);                  // move.w d2,(VDP 데이터)
}
// 6버튼 패드 카운터가 초기화되도록 약 2ms 기다림
function delay(a) {
  a.w(0x383c, 3000);                         // move.w #3000,d4
  a.w(0x51cc, 0xfffe);                       // dbra d4,*
}

function padTest() {
  const a = asm();
  boot(a);
  a.moveBImm(0x40, CTRL1);                   // 1P 포트 TH 핀을 출력으로
  a.at("loop");
  delay(a);
  a.moveBImm(0x40, DATA1); a.nop(); a.nop(); a.readTo(0, DATA1); // TH=1: ? 1 C B R L D U
  a.moveBImm(0x00, DATA1); a.nop(); a.nop(); a.readTo(1, DATA1); // TH=0: ? 0 S A 0 0 D U
  for (let i = 0; i < 2; i++) { a.moveBImm(0x40, DATA1); a.nop(); a.moveBImm(0x00, DATA1); a.nop(); }
  a.moveBImm(0x40, DATA1); a.nop(); a.nop(); a.readTo(3, DATA1); // 4번째 TH=1: ? 1 C B M X Y Z
  a.moveBImm(0x00, DATA1); a.nop();
  a.moveBImm(0x40, DATA1);
  a.w(0x4600, 0x4601, 0x4603);               // not.b d0/d1/d3 (눌림=1)
  a.w(0x7400);                               // moveq #0,d2 (검정)
  const ifBit = (dn, bit, color) => a.w(0x0800 | dn, bit, 0x6704, 0x343c, color); // btst 후 0 이면 건너뜀
  ifBit(0, 0, 0x0006);                       // 위: 어두운 빨강
  ifBit(1, 4, 0x000e);                       // A: 빨강
  ifBit(0, 4, 0x00e0);                       // B: 초록
  ifBit(0, 5, 0x0e00);                       // C: 파랑
  ifBit(3, 2, 0x00ee);                       // X: 노랑
  ifBit(3, 1, 0x0e0e);                       // Y: 자홍
  ifBit(3, 0, 0x0ee0);                       // Z: 청록
  ifBit(3, 3, 0x0888);                       // MODE: 회색
  ifBit(1, 5, 0x0eee);                       // START: 흰색
  show(a);
  a.br(0x6000, "loop");
  return { code: a.done(), name: "Z-ARCADE PAD TEST", io: "J6" };
}

function fourPlayerTest() {
  const COLORS = [0x000e, 0x00e0, 0x0e00, 0x00ee]; // 1P 빨강, 2P 초록, 3P 파랑, 4P 노랑
  const a = asm();
  boot(a);
  a.w(0x43f9); a.l(DATA1);                   // lea DATA1,a1
  a.w(0x45f9); a.l(DATA2);                   // lea DATA2,a2
  a.at("loop");
  delay(a);
  a.w(0x7400);                               // moveq #0,d2 (검정 = 어댑터 없음)

  // ── 팀 플레이어(1번 포트): TH·TR 핸드셰이크. 매번 핀이 바뀔 때마다 카운터가 올라가며 다음 4비트를 내준다
  //    0: 0011, 1: 1111, 2·3: 0000, 4~7: 패드 종류, 8~: 1P RLDU, 1P SACB, 2P RLDU, ... (3버튼 패드 기준)
  a.moveBImm(0x60, CTRL1);                   // TH·TR 출력
  a.w(0x41f9); a.l(BUF);                     // lea BUF,a0
  a.w(0x12bc, 0x60); a.nop(); a.nop(); a.w(0x10d1); // move.b #$60,(a1) / move.b (a1),(a0)+
  a.w(0x7a20);                               // moveq #$20,d5
  a.w(0x7c0e);                               // moveq #14,d6
  a.at("tp");
  a.w(0x1285); a.nop(); a.nop(); a.w(0x10d1); // move.b d5,(a1) / move.b (a1),(a0)+
  a.w(0x0a05, 0x0020);                       // eori.b #$20,d5 (TR 토글)
  a.dbra(6, "tp");
  a.w(0x12bc, 0x60);                         // TH=1 → 카운터 초기화
  a.w(0x41f9); a.l(BUF);                     // lea BUF,a0
  const bufTo0 = off => a.w(0x1028, off);    // move.b (off,a0),d0
  const expect = (off, val) => { bufTo0(off); a.w(0x0200, 0x0f, 0x0c00, val); a.br(0x6600, "notTP"); };
  expect(0, 0x03); expect(1, 0x0f); expect(2, 0x00);
  a.w(0x343c, 0x0444);                       // 팀 플레이어 인식: 어두운 회색
  for (let p = 0; p < 4; p++) for (const off of [8 + 2 * p, 9 + 2 * p]) { bufTo0(off); a.ifLow(0x0f, COLORS[p]); }
  a.br(0x6000, "show");

  // ── EA 4-Way Play: 2번 포트로 플레이어(0~3)를 고르고 1번 포트로 읽는다. 4번을 고르면 1번 포트 아래 2비트가 0
  a.at("notTP");
  a.moveBImm(0x40, CTRL1);
  a.moveBImm(0x73, CTRL2);                   // 2번 포트 TH·TR·TL + 위·아래 출력(위·아래가 0 일 때만 플레이어 선택이 걸린다)
  a.w(0x14bc, 0x40);                         // move.b #$40,(a2) (4번 = 확인용)
  a.w(0x12bc, 0x40); a.nop(); a.nop(); a.w(0x1011); // move.b #$40,(a1) / move.b (a1),d0
  a.w(0x0200, 0x03); a.br(0x6600, "notWP");  // andi.b #3,d0 / bne
  a.w(0x343c, 0x0222);                       // 4-Way Play 인식: 더 어두운 회색
  for (let p = 0; p < 4; p++) {
    a.w(0x14bc, p << 4);                     // move.b #p<<4,(a2)
    a.w(0x12bc, 0x40); a.nop(); a.nop(); a.w(0x1011); // TH=1 → d0: ? 1 C B R L D U
    a.w(0x12bc, 0x00); a.nop(); a.nop(); a.w(0x1211); // TH=0 → d1: ? 0 S A 0 0 D U
    a.w(0x12bc, 0x40);
    a.ifLow(0x3f, COLORS[p]);
    a.w(0x1001);                             // move.b d1,d0
    a.ifLow(0x30, COLORS[p]);
  }
  a.br(0x6000, "show");

  // ── 어댑터 없음: 1번·2번 포트의 보통 패드
  a.at("notWP");
  a.moveBImm(0x40, CTRL2);
  for (const [areg, p] of [[1, 0], [2, 1]]) {
    const wr = imm => a.w(0x10bc | (areg << 9), imm);      // move.b #imm,(aN)
    const rd = dn => a.w(0x1010 | (dn << 9) | areg);       // move.b (aN),dn
    wr(0x40); a.nop(); a.nop(); rd(0);
    wr(0x00); a.nop(); a.nop(); rd(1);
    wr(0x40);
    a.ifLow(0x3f, COLORS[p]);
    a.w(0x1001);
    a.ifLow(0x30, COLORS[p]);
  }
  a.at("show");
  show(a);
  a.br(0x6000, "loop");
  return { code: a.done(), name: "Z-ARCADE 4P TEST", io: "J4" };
}

function writeRom(file, { code, name, io }) {
  const rom = Buffer.alloc(0x20000, 0);
  rom.writeUInt32BE(0x00fffe00, 0);                  // 스택 포인터
  for (let v = 1; v < 64; v++) rom.writeUInt32BE(0x200, v * 4); // 시작 주소와 나머지 벡터
  const str = (off, len, s) => rom.write(s.padEnd(len, " ").slice(0, len), off, "latin1");
  str(0x100, 16, "SEGA MEGA DRIVE ");
  str(0x110, 16, "(C)ZARC 2026.DEC");
  str(0x120, 48, name);
  str(0x150, 48, name);
  str(0x180, 14, "GM 00000000-00");
  str(0x190, 16, io);
  rom.writeUInt32BE(0, 0x1a0); rom.writeUInt32BE(rom.length - 1, 0x1a4);
  rom.writeUInt32BE(0xff0000, 0x1a8); rom.writeUInt32BE(0xffffff, 0x1ac);
  str(0x1f0, 16, "JUE");
  code.forEach((x, i) => rom.writeUInt16BE(x, 0x200 + i * 2));
  let sum = 0;
  for (let i = 0x200; i < rom.length; i += 2) sum = (sum + rom.readUInt16BE(i)) & 0xffff;
  rom.writeUInt16BE(sum, 0x18e);
  const out = path.join(root, "roms", "test", file);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, rom);
  console.log(`[md-testrom] ${path.relative(root, out)} (${code.length * 2}바이트 코드)`);
}

writeRom("md-padtest.md", padTest());
writeRom("md-4ptest.md", fourPlayerTest());
