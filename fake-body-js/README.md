# fake-body-js — 손으로 돌리는 가짜 몸체 (M3b)

진짜 CoreS3 대신 맥북 터미널에서 돌리는 "몸체"다. 맥미니 앱의 `ws://<host>:7860/body`에
붙어서 원격 몸체 계약 v1(설계 문서 `oss_plan/2026-12-05-remote-body-design.md` 2.4~2.9절)을
그대로 말한다. (설계 문서에서는 앱을 "척수"라고 비유한다.)

- 마이크 대신: 무음 프레임, 또는 녹음해 둔 WAV 파일을 실시간(20ms 간격)으로 보낸다.
- 스피커 대신: 받은 답 소리를 `answers/answer_<n>.wav`로 저장하고 `afplay`로 튼다.
- 터치 화면 대신: 키보드 `l`, `d`, `w`, `q`.

나중에 CoreS3 펌웨어(Moddable, JavaScript)를 짤 때 이 코드를 뼈대로 읽고 고친다.

## 파일

| 파일 | 하는 일 |
| :--- | :--- |
| `fake-body.js` | 접속·hello·재접속, 제어 메시지, 답 받기/재생, 마이크 루프, 키보드. 맨 위에 튜닝 상수 |
| `wav.js` | 16 kHz 모노 16비트 WAV 읽기/쓰기 (형식이 다르면 변환하지 않고 에러) |
| `package.json` | ES 모듈 설정, 의존성 `ws` 하나 |

## 실행

```bash
cd /Users/jiyeonlee/Documents/study/reachy-mini-cores3/fake-body-js
npm install          # 처음 한 번 (node_modules/ws)

# 토큰은 환경변수로 주는 편이 낫다 (명령줄 인자는 셸 기록에 남는다)
export REMOTE_BODY_TOKEN=<맥미니 앱 .env의 REMOTE_BODY_TOKEN 값>

# 무음만 보내기
/Users/jiyeonlee/.nvm/versions/node/v24.22.2/bin/node fake-body.js --host 127.0.0.1 --port 7860

# 녹음 파일을 마이크로 쓰기
/Users/jiyeonlee/.nvm/versions/node/v24.22.2/bin/node fake-body.js --host 127.0.0.1 --port 7860 --name fakejs --wav 리치미니_날씨.wav
```

- `--token <t>`로 직접 줄 수도 있다. 토큰은 어디에도 출력하지 않는다.
- `--host`는 앱이 다른 컴퓨터에서 돌면 그 주소 (집에서는 `192.168.0.42`).
- `answers/` 폴더는 **실행한 폴더** 아래에 생긴다.
- WAV 만들기 (16 kHz 모노 16비트):
  - 내 목소리: QuickTime으로 녹음 → `afconvert -f WAVE -d LEI16@16000 -c 1 녹음.m4a 리치미니_날씨.wav`
  - 합성 음성: `say -v Yuna -o 리치미니_날씨.wav --file-format=WAVE --data-format=LEI16@16000 "리치미니, 오늘 날씨 어때?"`
- WAV는 앱이 첫 `state`를 보내면(= hello 통과) 재생을 시작하고, 끝나면 무음으로 돌아간다.

### `--mic`는 건너뜀

Node만으로는 맥의 마이크를 열 수 없다. `sox`(`rec`)를 띄우는 방법이 있지만 이 맥에는 sox가 없고,
네이티브 의존성을 늘리지 않기로 했으므로 넣지 않았다. `--mic`를 주면 안내만 하고 끝난다.
대신 `--wav`로 녹음 파일을 쓴다.

## 키

| 키 | 하는 일 | 진짜 몸체에서는 |
| :--- | :--- | :--- |
| `l` | 듣기 스위치 on/off 토글, 바뀔 때마다 `listen` 전송 | 터치 화면 두 번 두드리기 |
| `d` | 다음에 보낼 `play_done`을 한 번 건너뜀 → 앱의 2초 제한 경고를 볼 수 있다 | (고장 흉내) |
| `w` | WAV를 처음부터 다시 "말하기" (`--wav`일 때만) | 사용자가 다시 말함 |
| `q` / Ctrl-C | 연결을 닫고 끝냄 | 전원 끄기 |

## 타임라인 읽는 법

```
[   0.005s] 연결됨
[   0.005s] hello 보냄 (name=fakejs, version=1)
[   0.005s] listen on 보냄
[   0.006s] state asleep
[   2.221s] WAV 끝 → 이후 무음. 답이 오면 지연을 잰다
[   3.507s] play_start (WAV 마지막 프레임 → play_start 1.29s)   ← 지연 KPI의 재료
[   3.509s] play_end 받음: 32000B = 1.00s 분량, 전송 0.00s 걸림
[   5.461s] play_done 보냄 (play_end 후 1.95s)
```

끊기면 터미널 벨(`\x07`)이 한 번 울리고 `끊김 code=... reason=...`이 찍힌다.

## 계약과 코드의 대응

| 설계 절 | 계약 | 코드 위치 (`fake-body.js`) |
| :--- | :--- | :--- |
| 2.4 접속과 인증 | 열리자마자 `hello` (token, name, version 1), 2초 제한 | `connect()`의 `open` 핸들러 |
| 2.4 | 토큰이 틀리면 앱이 1008로 끊음 | `onClose()` — 1008이면 재시도하지 않고 종료 |
| 2.4 | 새 몸체가 오면 이전 몸체는 `replaced`로 끊김 | `onClose()` — `RECONNECT_WHEN_REPLACED` |
| 2.5 오디오 프레임 | 16 kHz 모노 int16, 20ms = 640바이트 바이너리 | `FRAME_BYTES`, `micLoop()`, `wav.js` |
| 2.6 제어 메시지 | `state`/`play_start`/`play_end` 받기, `listen`/`play_done` 보내기, 내용은 `value` | `onControl()`, `sendListen()`, `finishPlayback()` |
| 2.6 `play_done`의 뜻 | 재생이 다 끝나고 다시 들을 수 있을 때 | `onPlayEnd()` → afplay 종료 → `finishPlayback()` |
| 2.7 듣기 스위치 | OFF면 마이크 소리를 보내지 않음, 접속 직후와 바뀔 때 `listen` | `listening`, `micLoop()`의 `canSend`, `l` 키 |
| 2.8 반이중 | 재생 중에는 마이크를 보내지 않음 (CoreS3의 하드웨어 조건) | `speakerBusy`, `MUTE_MIC_WHILE_PLAYING` |
| 2.9 끊김 처리 | "뚜뚜" 한 번, 1초 뒤 재접속, 두 배씩 최대 10초, 재접속 성공 시 "띵" + hello·listen 재전송 | `onClose()`, `RECONNECT_*`, `onControl()`의 `state` |

### 설계 문서와 일부러 다르게 한 곳 하나

설계표(2.9절)대로면 `replaced`로 밀려난 몸체도 "끊김"으로 보고 재접속한다. 그런데 가짜 몸체 둘을
동시에 띄우면 서로를 1초마다 밀어내는 핑퐁이 된다. 실험이 헷갈리지 않도록 기본값
`RECONNECT_WHEN_REPLACED = false`로 두고, 밀려난 쪽은 끝낸다. 진짜 몸체에서 어떻게 할지는
설계 문서 2.10절(미정 항목)에 올려 볼 만하다.

## 고쳐 보기 (공부 계획 5일차)

각 실험은 **고치기 전에 결과를 먼저 적고** 돌린 뒤 앱 로그와 비교한다.
앱 로그에서 볼 줄: `grep "Remote body"`.

1. **play_done을 늦게 보내기**
   `finishPlayback()`의 `sendJson({ type: "play_done" })`을 `setTimeout(..., 3000)`으로 감싼다.
   - 예상해 볼 것: 앱 로그에 무엇이 찍히나? 3초 뒤에 도착한 `play_done`은 앱이 어떻게 다루나?
   - 힌트: `remote_body.py`의 `PLAY_DONE_TIMEOUT_S`, `_on_play_done()`의 첫 `if`.
   - (`d` 키는 "아예 안 보내기"다. 늦게 보내기와 결과가 어떻게 다른지도 비교해 본다.)

2. **듣기를 끄고 "리치미니" 말하기**
   `--wav`로 "리치미니, 오늘 날씨 어때?" 녹음을 주고, 실행하자마자 `l`을 눌러 끈다. 그다음 `l`로
   다시 켜고 `w`로 다시 말한다.
   - 예상해 볼 것: 꺼져 있을 때 웨이크 워드가 감지되나? 그 동안 WAV는 멈춰 있나, 흘러가나?
   - 힌트: `micLoop()`의 주석, `remote_body.py`의 `is_deaf()`.

3. **프레임 크기 바꾸기**
   맨 위 `FRAME_BYTES`를 `640` → `641`, 그다음 `1280`으로 바꿔 본다.
   - 예상해 볼 것: 앱이 연결을 끊나, 조용히 버리나, 그냥 받나? 641과 1280의 결과가 같을까?
   - 힌트: `remote_body.py`의 `_on_mic_bytes()` 첫 줄. 이 결과를 보고 "계약을 어긴 몸체를 앱이
     알아차리게 해야 하나?"를 한 줄로 적어 둔다.
