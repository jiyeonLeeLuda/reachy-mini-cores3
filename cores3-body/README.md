# CoreS3 원격 몸체 펌웨어 (M4, Moddable SDK · JavaScript)

M5Stack CoreS3를 맥(맥북/맥미니)에서 도는 대화 앱의 마이크와 스피커 기기로 만든다.
마이크 소리를 맥(앱)으로 보내고, 앱이 보낸 답 소리를 스피커로 낸다.
이 폴더에서는 맥에서 도는 대화 앱을 그냥 "맥" 또는 "앱"이라고 쓴다.
계약(주고받는 규칙)의 원본은
`reachy_mini_conversation_app/oss_plan/2026-12-05-remote-body-design.md` 2.4~2.9절이고,
앱 쪽 구현은 `reachy_mini_conversation_app-remote-body/src/reachy_mini_conversation_app/audio/remote_body.py`다.

## 파일 구성

| 파일 | 하는 일 |
| :--- | :--- |
| `main.js` | 모듈을 이어 붙인다. 제어 메시지 처리, 화면에 띄울 상태 고르기 |
| `connection.js` | WebSocket 접속, `hello`, 끊기면 다시 접속(1초 → 최대 10초), 닫기 코드 처리 |
| `audio.js` | 마이크 ↔ 스피커 전환(반이중), 답 재생, 알림음(띵·뚜뚜·깨어남) |
| `pcmQueue.js` | 받은 답 소리를 재생 전까지 쌓는 줄. 1초짜리 블록(24 kHz에서 48000바이트) 여러 개(PSRAM) |
| `listenSwitch.js` | 화면 터치를 읽어 동작을 알린다 (아래 "화면 터치 동작") |
| `gesture.js` | 한 번·두 번·세 번 두드리기와 길게 누르기를 시각만으로 가르는 계산 (Node로 시험) |
| `volume.js` | 스피커 소리 크기. 앰프에 바로 적용하고 저장한다(전원을 꺼도 기억) |
| `statusScreen.js` | 화면 나누기, 아래 상태 줄 한 줄, 얼굴 위에 잠깐 겹치는 알림 판(소리 크기·오류) |
| `face.js` | 얼굴 그리기와 움직임(깜빡임·시선·말할 때 입). stack-chan 기본 얼굴을 옮김 (아래 "표정") |
| `faceState.js` | 지금 사실로 얼굴·아래 줄·알림을 고르는 계산 (Node로 시험) |
| `assets/Korean-*.fnt/.png` | 화면용 한글 글꼴 (아래 "한글 글꼴" 참고) |
| `tools/make_korean_font.py` | 한글 글꼴을 다시 만드는 스크립트 |
| `tools/test_gesture.mjs` | `gesture.js` 시험 (`node tools/test_gesture.mjs`, 빌드에는 안 들어감) |
| `tools/test_face.mjs` | `faceState.js` 시험 (`node tools/test_face.mjs`, 빌드에는 안 들어감) |
| `NOTICE`, `LICENSES/stack-chan-LICENSE` | stack-chan에서 가져온 부분의 출처와 Apache-2.0 전문 |
| `tools/read_serial.py` | 릴리스 빌드의 `trace` 출력을 USB 시리얼에서 읽는 스크립트 |

조정값(시간, 크기, 소리 모양)은 각 파일 맨 위 `// ---- 조정값 ----` 아래에 모여 있다.

## 설정은 파일에 적지 않는다

와이파이 이름·비밀번호, 맥 주소, 토큰은 이 폴더의 어떤 파일에도 쓰지 않는다.
플래시할 때 쓰는 값은 저장소 맨 위의 `.flash-env`(`.gitignore` 대상, 예시는 `.flash-env.example`)에 두고,
토큰만 `.body-token`에서 읽는다(아래 "플래시" 절).
빌드할 때 `이름=값`으로 넘기면 Moddable이 `mc/config`에 넣어 준다(명령줄 값이 `manifest.json`의
기본값보다 우선한다). `manifest.json`에는 빈 기본값만 있다. `host`나 `token`이 비어 있으면 화면에
"설정 없음"이 뜨고 아무 데도 접속하지 않는다.

| 이름 | 뜻 | 예 |
| :--- | :--- | :--- |
| `ssid`, `password` | 와이파이 (Moddable 표준) | |
| `host` | 맥의 고정 IP (`.local` 이름은 못 쓴다) | 맥의 LAN IP (공유기에서 고정 할당 권장) |
| `port` | 앱 웹 서버 포트 | `7860` (기본값) |
| `token` | 앱 `.env`의 `REMOTE_BODY_TOKEN`과 같은 값. 파일 `~/Documents/study/reachy-mini-cores3/.body-token`에서 읽는다 | 16진수 32글자 |

주의: 넘긴 값은 빌드 중간 파일 `$MODDABLE/build/tmp/esp32/m5stack_cores3/<debug|release>/cores3-body/mc.config.js`와
셸 기록(history)에 남는다. 이 폴더 밖이지만, 토큰을 바꿨다면 그 사실을 기억해 둔다.
명령 앞에 공백을 하나 두면(zsh `HIST_IGNORE_SPACE` 설정 시) 기록에 남지 않는다.

## 토큰은 파일에서 읽는다

토큰은 채팅이나 명령줄에 직접 치지 않는다. 한 줄짜리 파일
`~/Documents/study/reachy-mini-cores3/.body-token`에 넣어 두고(앱 `.env`의 `REMOTE_BODY_TOKEN`과 같은 값),
명령에서는 `token="$(cat ~/Documents/study/reachy-mini-cores3/.body-token)"`로 읽는다.
16진수 32글자 토큰은 `name=value`로 그대로 문자열이 되어 `mc/config`에 들어간다
(`0123...`처럼 숫자로 시작해도 숫자로 바뀌지 않는다. 2026-12-05 빌드의 `mc.config.js`로 확인).

## 빌드만 (플래시 안 함)

```bash
source ~/Projects/moddable-env.sh
cd /Users/jiyeonlee/Documents/study/reachy-mini-cores3/cores3-body
mcconfig -m -p esp32/m5stack_cores3 -t build ssid=dummy password=dummy host=<맥 IP> port=7860 token=0123456789abcdef0123456789abcdef
```

`-t build`는 컴파일만 하고 USB 포트를 건드리지 않는다. 디버그 빌드를 확인하려면 `-d`를 더한다.

## 플래시

CoreS3를 USB로 연결하고, 다른 작업이 포트를 쓰지 않는지 확인한 뒤 둘 중 하나로 빌드·플래시한다.
m4-beep-record 테스트는 2026-12-05에 통과했다(아래 "알려진 위험" 1).

와이파이 이름·비밀번호와 맥 주소·포트는 매번 치지 않고 저장소 맨 위의 `.flash-env` 파일에서 읽는다.
처음 한 번만 예시를 복사해 값을 채운다(`.flash-env`는 `.gitignore`에 들어 있어 커밋되지 않는다).

```bash
cd ~/Documents/study/reachy-mini-cores3
cp .flash-env.example .flash-env
# .flash-env를 열어 WIFI_SSID, WIFI_PASSWORD, BODY_HOST, BODY_PORT를 채운다
```

토큰은 `.flash-env`에 넣지 않는다. 토큰은 `.body-token` 한 곳에만 두고 명령에서 읽는다.
두 파일에 같은 토큰을 적으면 토큰을 바꿀 때 한쪽만 고쳐 어긋날 수 있기 때문이다.

### (가) 릴리스 빌드 — 기본

```bash
source ~/Projects/moddable-env.sh
source ~/Documents/study/reachy-mini-cores3/.flash-env
cd /Users/jiyeonlee/Documents/study/reachy-mini-cores3/cores3-body
mcconfig -m -p esp32/m5stack_cores3 ssid="$WIFI_SSID" password="$WIFI_PASSWORD" host="$BODY_HOST" port="$BODY_PORT" token="$(cat ~/Documents/study/reachy-mini-cores3/.body-token)"
```

- `-d`가 없으면 xsbug가 필요 없고, `trace()`가 USB 시리얼(`/dev/cu.usbmodem101`, 115200)로 나온다.
- 로그 읽기 (pyserial이 있는 PlatformIO 파이썬 사용, Ctrl+C로 끝냄):

  ```bash
  ~/.platformio/penv/bin/python tools/read_serial.py            # 기본 포트 /dev/cu.usbmodem101
  ~/.platformio/penv/bin/python tools/read_serial.py /dev/cu.usbmodem1101
  ```

  DTR=1, RTS=0으로 열어서 보드를 리셋하지 않고 줄 단위로 출력한다. 플래시하는 동안에는 포트를 쓰므로 끈다.
- 다른 맥으로 옮기면 `.flash-env`의 `BODY_HOST`만 그 맥의 IP로 바꾼다.

### (나) 디버그 빌드 (`-d`) — xsbug로 보기

```bash
source ~/Projects/moddable-env.sh
source ~/Documents/study/reachy-mini-cores3/.flash-env
cd /Users/jiyeonlee/Documents/study/reachy-mini-cores3/cores3-body
mcconfig -d -m -p esp32/m5stack_cores3 ssid="$WIFI_SSID" password="$WIFI_PASSWORD" host="$BODY_HOST" port="$BODY_PORT" token="$(cat ~/Documents/study/reachy-mini-cores3/.body-token)"
```

- 플래시가 끝나면 xsbug가 열리고 `trace` 출력과 오류가 xsbug 콘솔에 나온다. 중단점도 쓸 수 있다.
  안 열리면 `open $MODDABLE/build/bin/mac/release/xsbug.app`.
- 디버그 빌드는 xsbug 연결을 전제로 한 개발용이다. 맥 없이 혼자 동작시킬 때는 (가)를 쓴다.

공통:

- 포트를 못 찾으면 앞에 `UPLOAD_PORT=/dev/cu.usbmodem101`처럼 붙인다 (`ls /dev/cu.usbmodem*`).
- 앱은 `--no-robot`과 `REMOTE_BODY_TOKEN`을 주고 실행해야 `/body`가 열린다.
  토큰은 직접 치지 않고 `.body-token` 파일에서 읽어 준다. 앱 폴더에서 예를 들면:

  ```bash
  cd ~/Documents/study/reachy_mini_conversation_app
  REMOTE_BODY_TOKEN="$(cat ~/Documents/study/reachy-mini-cores3/.body-token)" \
    reachy-mini-conversation-app --no-robot
  ```

## 계약 대응표 (설계 2.4~2.9)

| 절 | 계약 | 펌웨어에서 |
| :--- | :--- | :--- |
| 2.4 | `ws://<IP>:7860/body`, 첫 메시지 `hello {token, name:"cores3", version:1, play_rate:24000, play_highpass_hz:250}` | `connection.js` `#onWritable` (핸드셰이크 직후 hello를 맨 앞에 넣음). `play_rate`는 `audio.js`의 `PLAY_RATE` |
| 2.4 | `play_highpass_hz`: 정수, 앱은 약 20~2000을 받음. 0이거나 없으면 끔. 앱은 답 소리를 보내기 전에 이 주파수 아래를 걸러 냄 | `audio.js`의 `PLAY_HIGHPASS_HZ = 250`. 0이면 hello에 필드를 넣지 않음. 앱이 이 값을 거절하면 1008로 닫혀 화면에 "토큰/버전 오류" |
| 2.4 | 토큰이 맞는 새 접속이 오면 옛 접속을 끊음 | 닫기 코드 1000 `replaced`를 받으면 **다시 접속하지 않음** (`RECONNECT_WHEN_REPLACED = false`) |
| 2.5 | 마이크(몸체 → 앱): 16 kHz 모노 int16, 640바이트(20 ms) 바이너리 프레임 | `audio.js` `#onMicReadable`이 640바이트씩 모아 보냄 (`MIC_RATE = 16000`) |
| 2.5 | 답(앱 → 몸체): `play_rate`(24 kHz) 모노 int16 LE, 20 ms = 960바이트 바이너리 프레임 | 프레임 크기를 가정하지 않고 받은 바이트를 그대로 큐에 쌓음(짝수 바이트로만 꺼내 int16을 자르지 않음). 스피커는 `PLAY_RATE = 24000`으로 열림 |
| 2.6 | `listen on/off` (접속 직후, 바꿀 때) | `main.js` `onOpen`, `listenSwitch` `onChange` |
| 2.6 | `state awake/asleep` | 얼굴로 표시(깨어 있음 / 잠든 얼굴, 아래 "표정"), `awake`로 바뀌면 "이제 말해도 돼" 알림음 (답 재생 중이면 생략) |
| 2.6 | `play_start` → 소리 → `play_end` → 몸체가 `play_done` | 마이크 닫고 스피커 열기 → 큐에 쌓으며 재생 → 큐가 비면 무음으로 밀어내고 기다림 → 스피커 닫기 → 마이크 열기 → `play_done` |
| 2.7 | 듣기 스위치: 두 번 두드리기, OFF면 소리를 하나도 안 보냄, 전원을 꺼도 기억 | `listenSwitch.js` (400 ms, `Preference` `body/listen`). OFF면 마이크 자체를 닫는다 |
| 2.8 | 반이중 | 마이크와 스피커를 절대 동시에 열지 않음. 재생 중에는 마이크 프레임이 없다 |
| 2.9 | 끊기면 버퍼 비우기, "뚜뚜" 한 번, "연결 끊김, 다시 시도 중", 1초→최대 10초, 재시도 중 무음, 재접속 시 "띵" + hello + listen | `main.js` `onLost`/`onReady`, `connection.js` `#scheduleRetry` |

**`play_rate` (2026-12-06, 계약 버전은 1 그대로)**

- 몸체가 hello에 스피커 속도를 정수로 알리고, 앱은 답 소리를 그 속도로 보낸다. 24 kHz면 앱은
  Gemini 목소리(24 kHz)를 줄이지 않고 그대로 보낸다. 예전에는 앱이 16 kHz로 거칠게 줄여 보내 소리가 나빴다.
- `play_start`, `play_end`, `play_done`은 그대로다. 마이크는 그대로 16 kHz, 640바이트다.
- 이 펌웨어는 `play_rate`를 읽는 앱과 함께 써야 한다. 옛 앱은 이 필드를 무시하고 16 kHz로 보내므로
  24 kHz 스피커에서 1.5배 빠르고 높게 들린다.
- 알림음(띵·뚜뚜·깨어남·틱)도 `PLAY_RATE`로 만들어 음높이가 그대로다.

**`play_highpass_hz` (2026-12-06, 계약 버전은 1 그대로)**

- 1 W 스피커는 큰 낮은 소리(예: 크게 말한 "오")에서 찌그러진다. 1 kHz 근처 알림음은 깨끗하다.
  그래서 몸체가 hello에 "이 아래는 못 낸다"는 경계(Hz)를 알리고, 앱이 답 소리를 보내기 전에 그 아래를 걸러 낸다.
- 몸체에서 거르지 않는 이유: XS JavaScript로 초당 24,000샘플을 거르면 CPU에 부담이 커서 받기·재생이 밀릴 수 있다.
  앱(맥)은 이 정도 계산이 가볍다.
- 0이면 끈다. 이때 hello에 필드를 넣지 않는다(앱은 없으면 끔으로 본다). 고치는 순서는 아래 "소리가 깨질 때".

**계약에 더한 펌웨어 규칙 (와이어 형식은 그대로)**

- "띵"은 핸드셰이크가 아니라 앱의 **첫 메시지(state)를 받았을 때** 낸다. 그때가 hello를 받아 준 때다.
  그래서 토큰이 틀리면 "띵"이 나지 않는다.
- 닫기 코드 **1008**(토큰 틀림·hello 없음·버전 다름)이나 **1000 `replaced`**(다른 기기가 연결됨)로 끊기면
  자동 재접속을 멈추고 "뚜뚜"를 한 번 낸다. 화면을 **한 번** 두드리면 다시 접속한다.
  - 이유: 밀려난 몸체가 곧바로 다시 붙으면 두 몸체가 1초마다 서로를 밀어낸다(M3b 가짜 몸체로 확인).
    1008은 설정이 틀린 것이라 다시 시도해도 낫지 않는다.
  - 그 밖의 끊김은 모두 1초 → 2 → 4 → 8 → 10초 간격으로 계속 시도한다.
- 앱의 `play_done` 제한 시간은 이제 `play_end`가 아니라 "답 재생이 끝날 예상 시각"부터 센다
  (앱 쪽 수정). 펌웨어는 그대로: 큐를 다 비우고 마이크를 다시 연 뒤 `play_done`을 보낸다.

## 화면 터치 동작

| 동작 | 하는 일 |
| :--- | :--- |
| 두 번 두드리기 (뗀 뒤 400 ms 안에 다시 닿기, 둘 다 짧게) | 듣기 ON/OFF. 전원을 꺼도 기억 (`Preference` `body/listen`) |
| 세 번 두드리기 (뗀 뒤 각 간격 400 ms 안, 모두 짧게) | 번역 모드 켜기/끄기를 앱에 요청 (`translation_toggle`). 앱이 `translation_mode`로 답하면 표정을 숨기거나 되돌린다 |
| 한 번 두드리기 | "다른 기기가 연결됨"·"토큰/버전 오류"로 멈췄을 때 다시 연결. 그 밖에는 아무 일 없음 |
| 화면 **위쪽 절반** 길게 누르기 (600 ms 이상) | 소리 한 칸 크게 |
| 화면 **아래쪽 절반** 길게 누르기 | 소리 한 칸 작게 |
| 길게 누른 채로 있기 | 400 ms마다 한 칸씩 더 |
| 번역 모드에서 위아래로 드래그 | 자막이 7줄을 넘으면 전체 줄을 보관하고, 아래로 끌면 앞줄·위로 끌면 뒷줄을 본다 (오른쪽 스크롤 막대). 드래그한 누름은 두드리기·길게 누르기로 세지 않는다 |

- 길게 누른 것은 두드리기로 세지 않는다. 짧게 누른 직후 길게 누르면 앞의 두드리기도 버린다.
- 두 번 두드리기는 세 번째가 오는지 기다린 뒤, 두 번째를 뗀 순간부터 400 ms가 지나면 바뀐다.
  세 번과 가르기 위한 지연이라 듣기 ON/OFF가 예전보다 최대 0.4초 늦다.
- 위·아래는 손가락이 처음 닿은 높이로 정한다(누르는 동안 미끄러져도 방향이 그대로).
- 소리를 바꾸면 얼굴 위에 "소리 N/9"와 칸 막대가 1.5초 겹쳐 보였다가 얼굴로 돌아온다.
  답을 재생하는 중이 아니면 새 크기로 짧은 "틱"(1 kHz, 40 ms)을 낸다. 답 재생 중에는 그 답 소리로
  크기를 들을 수 있으니 틱을 섞지 않는다. 끝 칸에서 더 누르면 값은 그대로지만 화면과 틱은 다시 나온다.
- 틱도 다른 알림음과 같은 스피커 길을 쓰므로 마이크가 약 1.0초(틱 40 ms + 무음 200 ms + 대기 572 ms
  + 마이크 안정 200 ms) 닫힌다. 길게 누른 채 반복하면 스피커가 계속 열려 있다가 손을 뗀 뒤 약 1.0초 뒤 마이크가 다시 열린다.
- 소리 크기는 몸체 안에서만 쓰는 설정이다. 맥과 주고받는 메시지는 없다(계약 그대로).

조정값: 시간은 `gesture.js` 맨 위(`DOUBLE_TAP_MS = 400`, `LONG_PRESS_MS = 600`, `HOLD_REPEAT_MS = 400`),
화면 표시 시간은 `main.js`의 `VOLUME_SHOW_MS = 1500`, 틱 모양은 `audio.js`의 `CHIMES.tick`.

### 소리 크기 값

Moddable 시작 코드가 앰프(AW88298)를 `globalThis.amp`로 만들고 부팅 때 `amp.volume = 250`으로 맞춘다(너무 큼).
`volume.js`가 `main.js` 시작 때 저장된 값(없으면 기본값)으로 바로 다시 맞춘다.

| 조정값 (`volume.js`) | 값 | 뜻 |
| :--- | :--- | :--- |
| `VOLUME_DEFAULT` | 192 | 저장된 값이 없을 때. -24 dB, 9칸 중 5번째 |
| `VOLUME_STEP` | 16 | 한 칸 = 6 dB |
| `VOLUME_MIN` | 128 | -48 dB. 0까지 내려가지 않아 언제든 무언가는 들린다 |
| `VOLUME_MAX` | 256 | 0 dB (앰프 최대) |
| 저장 | `Preference` `body/volume` | 듣기 스위치와 같은 이름 공간 |

`amp.volume = v`는 레지스터 0x0C 위쪽 바이트에 `256 - v`를 쓴다. 이 바이트는 위 4비트가 6 dB씩, 아래 4비트가
0.5 dB씩 줄이는 값이다(Zephyr `drivers/audio/aw88298.c`의 dB → 레지스터 변환 기준. 제조사 데이터시트 PDF는
암호가 걸려 있어 직접 읽지 못했다). 그래서 16의 배수로만 움직이면 아래 4비트가 늘 0이고 한 칸이 정확히 6 dB다.

| v | 256 | 240 | 224 | 208 | **192** | 176 | 160 | 144 | 128 |
| :--- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| dB | 0 | -6 | -12 | -18 | **-24** | -30 | -36 | -42 | -48 |
| 화면 | 9/9 | 8/9 | 7/9 | 6/9 | **5/9** | 4/9 | 3/9 | 2/9 | 1/9 |

(부팅 기본 250은 -3 dB.) 저장값이 범위 밖이거나 칸에 안 맞으면(조정값을 바꾼 뒤 등) 가장 가까운 칸으로 맞춘다.

## 소리가 깨질 때

1. 먼저 소리를 줄인다. 화면 **아래쪽 절반**을 길게 누르면 한 칸(6 dB)씩 작아진다.
2. 그래도 "오/우" 같은 낮은 모음이 지직거리면 `audio.js`의 `PLAY_HIGHPASS_HZ`를 올린다(예: 250 → 300).
   목소리가 너무 가늘게 들리면 내린다(예: 200). 0이면 끈다. 바꾼 뒤 다시 빌드하고 플래시한다.
3. 바꾼 뒤 화면에 "토큰/버전 오류"가 나오면 앱이 그 값을 받지 않은 것이다(약 20~2000 정수만 받음).

참고: 몸체에서 직접 거르는 방법은 버렸다. XS JavaScript로 초당 24,000샘플을 거르면 CPU에 부담이 커서,
거르는 일은 앱이 맡는다.

## 화면 읽는 법

화면은 거의 다 얼굴이 쓰고, 맨 아래 한 줄에 연결·듣기 상태가 나온다. 오류와 소리 크기는 얼굴 가운데에
테두리 있는 판으로 잠깐(오류 3초, 소리 1.5초) 겹쳐 보였다가 얼굴로 돌아온다.

```
      ●                 ●        ← 눈 (깜빡임, 가끔 시선 옮김)
           ▬▬▬▬▬▬                ← 입 (말할 때 여닫음)
       연결됨 · 듣는 중           ← 아래 상태 줄
```

| 아래 줄 | 뜻 | 겹쳐 보이는 알림 |
| :--- | :--- | :--- |
| 연결 중… (노랑) | 맥에 연결하는 중 (아직 받아들여지지 않음) | 없음 |
| 연결 끊김 · 다시 시도 중 (빨강) | 끊겨서 다시 시도하는 중 | "연결 끊김 / 다시 시도 중 (N초 간격)" |
| 다른 기기 연결됨 · 두드려 재연결 (빨강) | 다른 몸체에 밀려남. 한 번 두드리면 다시 연결 | "다른 기기가 연결됨" |
| 토큰/버전 오류 · 두드려 재연결 (빨강) | 앱이 hello를 거절(1008). 토큰을 확인하고 다시 빌드 | "토큰/버전 오류" |
| 연결됨 · 듣는 중 (초록) | 듣기 ON. 잠듦/깨어 있음/말하는 중은 얼굴로 보인다 | 없음 |
| 연결됨 · 듣기 꺼짐 (회색) | 마이크를 닫음. 두 번 두드리면 켜짐 | 없음 |
| 설정 없음 · host/token (빨강) | 빌드 때 `host`/`token`을 안 넣음 | "설정 없음" |

알림은 그 오류가 **새로 시작될 때 한 번** 뜬다. 같은 오류가 이어지는 동안(재시도 간격이 바뀌어도)은 다시 뜨지 않고 아래 줄에만 남는다.

보낸·받은 프레임 수는 화면에서 빼고 5초마다(바뀌었을 때만) trace로 낸다
(릴리스는 `tools/read_serial.py`, 디버그는 xsbug):

```
<맥 IP>:7860  mic 1520  spk 340
```

`mic N` = 보낸 마이크 프레임 수(640바이트 = 20 ms), `spk N` = 받은 답 소리를 20 ms 조각으로 센 수
(24 kHz라 960바이트 단위, `main.js` `SPK_FRAME_BYTES`). 둘 다 "20 ms 몇 개"라서 서로 견줄 수 있다.
`mic-drop`은 보낼 자리가 없어 버린 마이크 프레임, `spk-drop`은 60초 버퍼가 넘쳐 버린 답 소리(20 ms 단위)다.

## 표정

몸체가 이미 아는 사실(연결, 듣기 스위치, 앱이 보낸 `state`, 답 재생 중인지)만으로 얼굴을 고른다.
계약(주고받는 메시지)은 바꾸지 않았다. 고르는 규칙은 `faceState.js`의 `chooseScreen()`,
얼굴 모양 표는 `FACE_MODES`, 그리기는 `face.js`다.

| 상황 (위가 먼저) | 얼굴 | 눈 | 입 | 깜빡임 | 시선 옮김 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 설정 없음 / 다른 기기 / 토큰 오류 / 연결 중 / 연결 끊김 | `neutral` | 뜬 눈 | 다문 입 | 함 | 안 함 |
| 답 재생 중 (`play_start` ~ 재생 끝, `play_done` 보낼 때까지) | `talk` | 뜬 눈 | 150 ms마다 여닫음 | 함 | 안 함 (소리가 먼저) |
| 듣기 꺼짐 | `neutral` | 뜬 눈 | 다문 입 | 함 | 안 함 |
| `state: awake` | `awake` | 뜬 눈 | 다문 입 | 3~6초마다 | 1.5~4초마다 조금 |
| `state: asleep` | `asleep` | 감은 눈(가로줄) | 작은 입 | 안 함 | 안 함 |
| 앱이 아직 `state`를 안 보냄 | `neutral` | 뜬 눈 | 다문 입 | 함 | 안 함 |

- `state: awake`가 오면 전처럼 "이제 말해도 돼" 알림음이 난다 (바꾸지 않음).
- 말할 때 입은 소리 크기를 보지 않고 일정한 박자로 여닫는다. XS JavaScript로 소리 크기를 재면 CPU를 많이 써서다.
- 앱이 보내는 감정 표정(`face` 메시지)은 나중 일이다. `face.js`에 `setEmotion(name)` 자리만 만들어 두었다
  (지금은 이름만 기억하고 그림은 안 바꾼다. 이름 목록은 `faceState.js`의 `EMOTIONS`).

### 조정값

| 파일 | 값 | 기본 | 뜻 |
| :--- | :--- | :--- | :--- |
| `face.js` | `FACE_SCALE` | 1.4 | stack-chan 원래 크기(200×120)의 몇 배. 1.4면 280×168 |
| `face.js` | `BASE_*` | stack-chan 값 | 눈 반지름 8, 눈 위치 (30,33)·(170,36), 입 50~90 × 8~58 |
| `face.js` | `BASE_CLOSED_EYE_THICK`, `BASE_SLEEP_MOUTH_W/H` | 3, 30×6 | 잠든 얼굴의 감은 눈 두께와 작은 입 |
| `face.js` | `TALK_FRAME_MS`, `TALK_OPEN` | 150, 0.6 | 말할 때 입 박자와 열린 정도 |
| `face.js` | `BLINK_FRAME_MS` | 50 | 깜빡이는 0.2~0.4초 동안만 쓰는 그리기 간격 |
| `face.js` | `FACE_RGB`, `BACK_RGB` | 흰색, 검정 | 얼굴 색과 바탕 색 |
| `faceState.js` | `BLINK_GAP_MIN/MAX_MS` | 3000, 6000 | 깜빡임 사이 간격 |
| `faceState.js` | `BLINK_CLOSE_MIN/MAX_MS`, `BLINK_MIN_OPEN` | 200, 400, 0.2 | 한 번 깜빡이는 시간, 가장 감겼을 때 열린 정도 |
| `faceState.js` | `GAZE_GAP_MIN/MAX_MS`, `GAZE_SD_PX` | 1500, 4000, 2.5 | 시선 옮기는 간격과 크기(픽셀) |
| `faceState.js` | `FACE_MODES` | 위 표 | 상황별 눈·입 모양, 깜빡임·시선 켜기 |
| `statusScreen.js` | `PANEL_W/H`, `LINE_PAD` | 316×110, 4 | 알림 판 크기, 아래 줄 여백 |
| `main.js` | `ALERT_SHOW_MS`, `VOLUME_SHOW_MS` | 3000, 1500 | 알림이 얼굴을 덮는 시간 |

고치는 법: 값을 바꾼 뒤 `node tools/test_face.mjs`로 고르는 규칙을 확인하고, 위 "빌드만" 명령으로 빌드한다.
상황별 얼굴을 바꾸려면 `chooseScreen()`에서 고르는 이름을 바꾸거나 `FACE_MODES` 표를 고친다.
화면 문구(한글)를 바꾸면 아래 "한글 글꼴"대로 글꼴을 다시 만든다.

### 가볍게 그리는 방법

- 얼굴 전체는 얼굴을 바꿀 때와 알림이 걷힐 때만 그린다. 그 밖에는 바뀐 칸만 보낸다:
  깜빡임·시선은 눈 칸 두 개(각 33×33), 말할 때는 지난 입과 새 입을 합친 네모만(Poco `begin(x, y, w, h)`).
- 타이머는 사건이 있을 때만 돈다. 깜빡임 사이(3~6초)와 시선 사이에는 아무것도 그리지 않는다.
  가장 잦은 것은 말할 때 입(150 ms, ≈ 6.7 fps)이고, 깜빡이는 0.2~0.4초 동안만 50 ms 간격이다.
- 눈 뜬 정도는 8단계로 잘라 같은 단계면 다시 그리지 않는다 (stack-chan과 같은 생각).
- 말하는 동안은 시선 옮기기를 쉰다. 답 소리의 `onWritable`이 먼저다.
- 알림 판이 덮는 동안은 얼굴 타이머를 모두 멈춘다.
- 원래 있던 "1초마다 정보 줄 다시 그리기"는 없앴다 (trace로 옮김).
- `displayListLength`는 8192 그대로다. 한 번에 그리는 가장 큰 묶음은 얼굴 전체(바탕 1 + 눈 줄 22×2 + 입 1,
  약 50개 명령)나 알림 판(글자 두 줄)이라 넉넉하다.
- stack-chan의 숨쉬기(얼굴 전체가 위아래로 천천히 움직임)는 매번 얼굴 전체를 다시 보내야 해서 넣지 않았다.

### stack-chan에서 가져온 것과 라이선스

얼굴은 [stack-chan](https://github.com/stack-chan/stack-chan)(Copyright 2021 Shinya Ishikawa,
Apache License 2.0)의 기본 얼굴 `SimpleFace`를 순수 JavaScript로 옮겨 고친 것이다.
stack-chan 원본은 TypeScript + Piu(화면 부품 틀) + Outline(벡터 도형)으로 그리는데, 여기서는 같은 모양을
Poco 네모로 직접 그린다. 그래서 C 모듈이나 TypeScript 빌드 도구가 필요 없다.
(stack-chan에는 C로 된 `avatar-native` 렌더러도 있지만 기본 얼굴은 그것 없이 그려지므로 가져오지 않았다.)

| 이 폴더 | stack-chan 원본 (`firmware/host/modules/...`) | 가져온 것 |
| :--- | :--- | :--- |
| `face.js` | `ui/components/face/behaviors/face.ts` (`SimpleFace`) | 얼굴 200×120, 눈·입 위치 |
| `face.js` | `ui/components/face/parts/eye.ts` | 동그란 눈동자, 눈 칸 = 반지름×3, 위에서 내려오는 눈꺼풀 |
| `face.js` | `ui/components/face/parts/mouth.ts` | 열수록 좁고 높아지는 네모 입 (50~90 × 8~58) |
| `faceState.js` | `ui/components/face/motions/blink.ts` | 깜빡임 곡선(빨리 감고 천천히 뜸), 0.2~0.4초, 20%까지 감음 |
| `faceState.js` | `ui/components/face/motions/saccade.ts`, `util/stackchan-util.ts` | 두 눈이 같이 움직이는 시선, 정규분포 난수 |
| `faceState.js` | `ui/state/face-state.ts` | 감정 이름 목록 |

라이선스 처리:
- Apache-2.0 전문 사본: `LICENSES/stack-chan-LICENSE`
- 출처 정리: `NOTICE` (stack-chan 저장소 맨 위에는 NOTICE 파일이 없어 옮길 내용은 없다)
- `face.js`, `faceState.js` 맨 위 주석에 어느 stack-chan 파일에서 왔는지와 고쳤다는 것을 적었다.

## 한글 글꼴

Moddable 기본 글꼴에는 한글이 없다. `tools/make_korean_font.py`가 이 폴더 `*.js`의 **문자열 안에 쓴
한글과 ASCII가 아닌 부호(`·`, `…`)만** 모아 Noto Sans KR(SIL OFL, Moddable 저장소의 `contributed/first-run-moddable-four/fonts/`)로
32px·20px 비트맵 글꼴을 만든다. 화면 문구에 새 한글을 넣었다면 다시 돌린다.

```bash
# Pillow가 있는 파이썬이면 된다. 예: 대화 앱의 가상환경
/Users/jiyeonlee/Documents/study/reachy_mini_conversation_app/.venv/bin/python tools/make_korean_font.py
```

글꼴에 없는 글자는 화면에 빈칸으로 나온다.

## 알려진 위험

1. **스피커를 쓴 뒤 마이크가 깨질 수 있다** (Moddable issue #1439, 반영 안 된 PR #1681).
   이 펌웨어는 답마다, 알림음마다 스피커 → 마이크 전환을 한다. 2026-12-05 `../m4-beep-record` 실측에서는
   약 60번 녹음 중 한 번도 깨지지 않았다. 스피커 → 마이크 전환 자체는 약 50 ms(마이크를 열고 첫 데이터까지 49~50 ms).
   대신 마이크는 열 때마다 처음에 최대 크기로 튄다(부팅 후 첫 열기 약 150 ms, 그 뒤 1~6 ms).
   그래서 `audio.js`의 `MIC_SETTLE_MS`를 200 ms로 두어 매번 버린다.
   - **2026-12-06부터 마이크(16 kHz)와 스피커(24 kHz)가 서로 다른 속도로 같은 I2S 클럭 핀(BCK 34, LRCK 33,
     MCK 0)을 쓴다.** 위 실측은 둘 다 16 kHz일 때 한 것이다. 전환 때마다 클럭 속도가 바뀌므로 #1681(MCK 핀)
     문제가 다시 나타날 수 있다. **기기에서 다시 확인해야 한다**: 답을 몇 번 들은 뒤에도 마이크 소리가
     깨지지 않는지(앱이 웨이크 워드와 말을 계속 알아듣는지), 스피커 → 마이크 전환 뒤 튀는 소리가 200 ms 안에 끝나는지.
     깨지면 되돌리는 방법: `audio.js`의 `PLAY_RATE`를 16000으로 (앱은 hello의 `play_rate`를 따라 16 kHz로 보낸다).
   - 앰프(AW88298) 속도 레지스터는 스피커를 열 때만 바뀐다. 마이크가 16 kHz로 도는 동안 앰프 레지스터는
     24 kHz 그대로다(부팅 때도 Moddable이 24 kHz로 맞춰 두므로 예전과 같은 상황이다).
2. **전환 시간은 추정값이다.** 답 끝에 무음 200 ms(`TAIL_SILENCE_MS`, 24 kHz에서 9600바이트)를 더 쓰고
   약 572 ms(`DRAIN_MS`) 기다린 뒤 스피커를 닫는다. Moddable `audioout-esp32.c`의 DMA 버퍼
   6 × 4092바이트 = 24552바이트를 24 kHz(48바이트/ms)로 나눈 약 512 ms에 여유 60 ms를 더한 값이다
   (16 kHz 때는 700 ms). 버퍼가 바이트로 정해져 있어서 재생 속도가 빨라지면 기다리는 시간이 준다. 실측해서 줄일 수 있다.
   앱은 예상 재생 끝 + 2초까지 `play_done`을 기다린다.
3. **XS 힙이 작다** (CoreS3 기본 약 78 KB). 메모리 예산 (24 kHz):

   | 무엇 | 크기 | 어디에 |
   | :--- | :--- | :--- |
   | 답 큐 블록 (1초) | 48000바이트 (16 kHz 때 32000) | SharedArrayBuffer → C malloc. 16 KB를 넘어 PSRAM으로 감 (`CONFIG_SPIRAM_USE_MALLOC`, 기본 문턱 16 KB) |
   | 답 큐 최대 (`MAX_BLOCKS = 60`, 60초) | 약 2.9 MB (16 kHz 때 1.9 MB) | PSRAM 8 MB |
   | 꼬리 무음 | 9600바이트 | SharedArrayBuffer (C malloc, 내부 RAM) |
   | 알림음 한 개 (가장 긴 "뚜뚜" 440 ms) | 약 21 KB, 큐에 옮긴 뒤 버림 | SharedArrayBuffer (PSRAM) |
   | 받은 답 프레임 | 960바이트 (16 kHz 때 640) | XS 힙, 큐에 옮긴 뒤 버림 |
   | AudioOut DMA | 6 × 4092바이트 + 준비 버퍼 4092바이트 | 드라이버 (속도와 무관) |

   XS 힙에 남는 것은 받은 프레임 하나(960바이트)뿐이라 1.5배가 되어도 부담이 작다. 실기에서 "not enough
   memory"가 나면 `manifest.json`에 `creation.chunk.initial`을 키운다.
4. **와이파이 접속 실패를 따로 보여 주지 않는다.** 와이파이가 안 붙어도 앱은 시작되고 "연결 중/연결 끊김"이
   계속된다. `Wi-Fi ...` trace(릴리스는 `tools/read_serial.py`, 디버그는 xsbug)로 확인한다.
5. 마이크 프레임은 보낼 자리가 없으면 버린다(실시간 소리라 기다리지 않음). `mic-drop`이 늘면 와이파이 상태를 본다.

## 원래 펌웨어로 되돌리기

CoreS3 전체 백업과 되돌리는 방법:
`/Users/jiyeonlee/Documents/study/remote-body-experiments/backup/README.md`
