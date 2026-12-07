# M4 beep→record 테스트 (M5Stack CoreS3, Moddable SDK)

## 무엇을 확인하나

스피커를 한 번 쓴 뒤에도 마이크가 깨끗하게 녹음되는지 본다.
CoreS3는 스피커(AW88298)와 마이크(ES7210)가 같은 I2S 포트를 같이 쓴다.
Moddable에서 스피커를 쓴 뒤 마이크 입력이 0이나 같은 값으로 굳는 문제가 보고된 적이 있다
(Moddable issue #1439, PR #1681). 원격 바디가 "말하고 → 듣기"를 반복하려면 이게 먼저 안전해야 한다.

동작 (10회 반복):

1. 스피커를 16 kHz로 열고 1 kHz 비프음 0.3초를 낸 뒤 닫는다.
2. 마이크를 16 kHz · 모노 · 16비트로 열고 1.0초 녹음한 뒤 닫는다.
3. 녹음마다 RMS, peak, 정확히 0인 샘플 수, 같은 값이 50샘플 넘게 이어진 샘플 수를 계산하고 이상 여부를 판정한다.

입력과 출력을 둘 다 16 kHz로 맞춘 것이 설계 문서의 완화책이다. 한쪽을 닫은 뒤 다른 쪽을 여는 순서는
Moddable `ChatAudioIO.js`와 stack-chan을 따랐다. 튜닝 값은 `main.js` 맨 위 상수에 있다.

## 빌드만 (플래시 안 함)

```bash
source ~/Projects/moddable-env.sh
cd /Users/jiyeonlee/Documents/study/reachy-mini-cores3/m4-beep-record
mcconfig -d -m -p esp32/m5stack_cores3 -t build
```

`-t build`는 컴파일·링크만 하고 포트에 손대지 않는다. 결과물은
`$MODDABLE/build/bin/esp32/m5stack_cores3/debug/m4-beep-record/`에 생긴다.

## 플래시하고 결과 보기

CoreS3를 USB로 연결한 뒤 (다른 작업이 포트를 쓰고 있지 않은지 먼저 확인):

```bash
source ~/Projects/moddable-env.sh
cd /Users/jiyeonlee/Documents/study/reachy-mini-cores3/m4-beep-record
mcconfig -d -m -p esp32/m5stack_cores3
```

- `-d`(디버그 빌드)라서 플래시가 끝나면 xsbug가 자동으로 열리고 `trace` 출력이 xsbug 콘솔에 나온다.
  안 열리면 `open $MODDABLE/build/bin/mac/release/xsbug.app`.
- 포트를 못 찾으면 앞에 `UPLOAD_PORT=/dev/cu.usbmodem101`처럼 붙인다 (`ls /dev/cu.usbmodem*`로 확인).
- 업로드가 안 되면 화면의 안내대로 버튼을 눌러 다운로드 모드로 넣는다.

## 결과 읽는 법

화면과 콘솔에 녹음마다 한 줄씩 나온다.

```
#3 rms=412 pk=3120 z=2 st=0 ok
```

| 항목 | 뜻 |
| :--- | :--- |
| `rms` | 평균 크기. 조용한 방이면 작고, 매번 비슷해야 한다 |
| `pk` | 가장 큰 샘플 절댓값 |
| `z` | 정확히 0인 샘플 수 (1초 = 16000샘플 중) |
| `st` | 같은 값이 50샘플 넘게 이어진 샘플 수 (값이 굳었는지) |
| `ok` / `BAD ...` | 판정과 이유 |

`BAD` 이유: `all-zero`(전부 0), `constant`(전부 같은 값), `stuck`(절반 넘게 굳음), `silent`(RMS<1),
`short`(1초를 다 못 받음), `rms-high`/`rms-low`(첫 정상 녹음보다 4배 넘게 크거나 작음).

마지막 줄 `N/10 clean`이 결과다. 기준은 **10/10** (제안값). 한 번이라도 `BAD`면 #1439 문제가 아직 있는 것으로 본다.

## 텍스트로 결과 받기 (xsbug 없이, 2026-12-05 실행 방식)

`-d` 없이 릴리스로 빌드하면 `trace()`가 USB 시리얼(`/dev/cu.usbmodem101`, 115200)로 그대로 나온다.

```bash
mcconfig -m -p esp32/m5stack_cores3 -t build
cd $MODDABLE/build/tmp/esp32/m5stack_cores3/release/m4-beep-record/xsProj-esp32s3/build
python -m esptool --chip esp32s3 -p /dev/cu.usbmodem101 -b 460800 --before default-reset --after hard-reset write-flash "@flash_args"
```

시리얼은 pyserial로 DTR=0 상태에서 RTS를 잠깐 1→0으로 바꿔 리셋하고(일반 부팅) 약 40초 읽는다.
라운드마다 `trace`로만 나오는 줄이 더 있다: 50 ms 단위 peak, 스피커 닫힘→마이크 첫 데이터 시간(ms),
처음 100 ms와 나머지의 통계.

## 2026-12-05 결과 요약

- 마이크를 열 때마다 처음 몇 ms가 ±32768로 꽉 찬다. 2~10회차는 6 ms 안에 끝나지만,
  부팅 후 첫 회차는 약 150 ms 동안 남는다. 그래서 `MIC_SETTLE_MS`를 0 → 200으로 바꿨다 (100으로는 첫 회차에 남음).
- 스피커를 쓴 뒤 0이나 같은 값으로 굳은 녹음은 한 번도 없었다 (모든 회차 `st=0`, `z`는 16000 중 100개 안팎).
- 마이크를 연 뒤 첫 데이터까지 약 49 ms 걸린다.
- `rms-high`/`rms-low` 판정은 첫 정상 녹음과 비교하므로, 방에서 말소리 같은 소리가 나면 깨끗한 녹음도 BAD가 된다.
  조용한 방에서 돌려야 한다.

## 원래 펌웨어로 되돌리기

다른 에이전트가 만든 CoreS3 전체 백업이 있다. 방법은
`/Users/jiyeonlee/Documents/study/remote-body-experiments/backup/README.md`를 따른다.
