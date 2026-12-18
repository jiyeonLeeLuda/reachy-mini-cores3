# reachy-mini-cores3

Reachy Mini 대화 앱(`reachy_mini_conversation_app`)의 **원격 몸체**를 M5Stack CoreS3로 만드는 저장소다.
CoreS3는 Wi-Fi로 앱의 `/body` WebSocket에 붙어 마이크 소리를 보내고, 앱의 답을 스피커로 재생하고,
화면에 상태 얼굴을 그린다. 메시지 계약(v1)은 이 저장소가 아니라 앱 저장소의 설계 문서
`oss_plan/2026-12-05-remote-body-design.md` 2.4~2.9절에 있다.

> Pollen Robotics의 공식 프로젝트가 아니다. "Reachy Mini"는 Pollen Robotics의 제품 이름이다.

> **현재 상태 (2026-12):** 앱 쪽 `/body` 서버와 메시지 계약 설계 문서는 아직 공개되지 않았다(앱 저장소의 로컬 브랜치).
> 그래서 이 펌웨어만으로는 대화가 되지 않는다. 구조와 측정 결과 소개는 팀 저장소의 `docs/CORES3_REMOTE_BODY.md`를 본다.

## 폴더

| 폴더 | 내용 |
| :--- | :--- |
| [`cores3-body/`](cores3-body/README.md) | CoreS3 원격 몸체 펌웨어 (Moddable SDK, JavaScript) |
| [`m4-beep-record/`](m4-beep-record/README.md) | 스피커를 쓴 뒤에도 마이크가 깨끗하게 녹음되는지 보는 테스트 펌웨어 |
| [`fake-body-js/`](fake-body-js/README.md) | CoreS3 없이 맥 터미널에서 돌리는 Node.js 가짜 몸체 |

## 토큰 파일

- 토큰은 앱 `.env`의 `REMOTE_BODY_TOKEN`과 같은 값이다. 16진수 32글자.
- 처음 만들 때는 저장소 맨 위에서 아래 순서로 한다.

  ```bash
  cd ~/Documents/study/reachy-mini-cores3
  openssl rand -hex 16 > .body-token
  chmod 600 .body-token
  ```

  그다음 `.body-token`의 값을 앱 `.env`의 `REMOTE_BODY_TOKEN`에도 같은 값으로 넣는다.
  토큰을 새로 만들면 앱 `.env`도 같이 바꾸고, 펌웨어를 다시 플래시한다.
- 저장소 맨 위의 `.body-token` 파일에 한 줄로 넣고 권한은 600으로 둔다 (`chmod 600 .body-token`).
- 이 파일은 `.gitignore`에 들어 있어 커밋되지 않는다. 다른 파일에 토큰을 적지 않는다.
- 명령에서는 `token="$(cat ~/Documents/study/reachy-mini-cores3/.body-token)"`로 읽는다.
- Wi-Fi 이름·비밀번호와 맥 주소·포트는 저장소 맨 위의 `.flash-env`에 두고 빌드 명령에서 읽는다.
  처음에는 `.flash-env.example`을 복사해 채운다. `.flash-env`는 `.gitignore`에 들어 있어 커밋되지 않는다.
  토큰은 `.flash-env`에 넣지 않고 `.body-token` 한 곳에만 둔다(두 곳에 적으면 바꿀 때 어긋날 수 있다).

## 빌드와 플래시

[`cores3-body/README.md`](cores3-body/README.md)의 "빌드만"과 "플래시" 절을 따른다.

## 라이선스

- 이 저장소는 [Apache License 2.0](LICENSE)으로 배포한다. 출처 표시는 [`NOTICE`](NOTICE)에 있다.
- `cores3-body/face.js`, `cores3-body/faceState.js`는 [stack-chan](https://github.com/stack-chan/stack-chan)
  (Copyright 2021 Shinya Ishikawa, Apache License 2.0)의 기본 얼굴을 JavaScript로 옮겨 고친 것이다.
  이 부분도 Apache-2.0이다. 파일별 출처는 [`cores3-body/NOTICE`](cores3-body/NOTICE)를 본다.
- `cores3-body/assets/`의 한글 비트맵 글꼴(`Korean-20.*`, `Korean-32.*`)은 Noto Sans KR에서 만든 것이라
  SIL Open Font License 1.1을 따른다. 전문은 [`cores3-body/LICENSES/`](cores3-body/LICENSES/)에 있다.
