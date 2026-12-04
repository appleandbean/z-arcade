// TURN(중계) 서버 설정.
// 두 휴대폰이 직접 연결되지 않는 네트워크(휴대폰 데이터, 손님용 Wi‑Fi, 일부 공유기)에서는 중계 서버가 있어야 연결된다.
// 비워 두면 직접 연결만 시도한다. 둘 중 하나(또는 둘 다)를 채운다. 자세한 방법은 README 의 "중계(TURN) 서버" 참고.
//
// 1) 임시 계정 발급 주소: GET 으로 [{urls, username, credential}, ...] 또는 {iceServers: [...]} 를 돌려주는 주소
//    예) Metered: "https://<앱이름>.metered.live/api/v1/turn/credentials?apiKey=<키>"
//    (Metered 의 apiKey 는 웹페이지에 넣도록 만든 키다. 계정 비밀 키 secretKey 는 절대 넣지 않는다.)
window.ZARCADE_TURN_URL = "https://zarcade.metered.live/api/v1/turn/credentials?apiKey=8e1fe76f2bdccff231c2997ecb3250b734d8";
//
// 2) 고정 계정(이 파일은 공개되므로 누구나 볼 수 있다는 점에 주의)
//    예) [{ urls: ["turn:example.com:3478", "turns:example.com:443?transport=tcp"], username: "...", credential: "..." }]
window.ZARCADE_TURN = [];
