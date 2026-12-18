// SPDX-License-Identifier: Apache-2.0
/*
 * main.js — CoreS3 원격 몸체: 모듈들을 이어 붙이고 화면 상태를 정한다
 *
 *   connection.js  맥(앱)과 WebSocket (hello, 재접속)
 *   audio.js       마이크 ↔ 스피커 전환, 답 재생, 알림음
 *   listenSwitch.js 두 번 두드리기 = 듣기 ON/OFF (저장됨), 한 번 = 다시 연결,
 *                   세 번 = 번역 모드 켜기/끄기 요청, 길게 누르기 = 소리 크기
 *   gesture.js     두드리기/길게 누르기를 시각만으로 가르는 계산 (Node로 시험 가능)
 *   volume.js      스피커 소리 크기 (저장됨, 몸체 안에서만 쓰는 설정)
 *   statusScreen.js 화면 나누기, 아래 상태 줄, 겹쳐 보이는 알림 (이름이 "screen"이면 Moddable의 내장 screen 모듈과 겹친다)
 *   face.js        얼굴 그리기와 움직임 (stack-chan 기본 얼굴을 옮김, NOTICE 참고)
 *   faceState.js   지금 사실로 얼굴·아래 줄·알림을 고르는 계산 (Node로 시험 가능)
 *
 * 설정(와이파이, 맥 주소, 토큰)은 파일에 적지 않고 빌드할 때 넘긴다 (README 참고).
 *   mcconfig ... ssid=... password=... host=<맥 IP> port=7860 token=...
 * 넘긴 값은 "mc/config"로 읽는다. 값은 모두 문자열로 들어온다.
 */

import config from "mc/config";
import Timer from "timer";
import Connection from "connection";
import BodyAudio, { PLAY_RATE } from "audio";
import ListenSwitch from "listenSwitch";
import Volume from "volume";
import { render, LINE_TOP, showLine, showAlert, showVolume, colors, setDisplayText, scrollDisplayText, showMutedMic } from "statusScreen";
import Face from "face";
import { chooseScreen } from "faceState";

// ---- 조정값 ----
// 보낸·받은 프레임 수는 화면 대신 trace(시리얼, xsbug)로 낸다. 화면은 얼굴이 쓰고, 매초 글자를 다시
// 그리면 그만큼 CPU를 쓴다. 바뀌었을 때만 이 간격으로 한 줄 낸다.
const INFO_TRACE_MS = 5000;
// 받은 답 바이트를 "프레임 수"로 바꿔 보여 줄 때 쓰는 단위. 답은 24 kHz라 20 ms = 960바이트다
// (마이크 프레임 640바이트와 다르다). 그래서 spk 숫자는 지금도 "20 ms 조각 수"를 뜻한다.
const SPK_FRAME_BYTES = PLAY_RATE * 2 * 20 / 1000;
const VOLUME_SHOW_MS = 1500;	// 소리 크기를 바꾼 뒤 "소리 N/M"을 보여 주는 시간
const ALERT_SHOW_MS = 3000;		// 오류 알림을 얼굴 위에 보여 주는 시간. 그 뒤에는 아래 줄에만 남는다

const HOST = config.host;
const PORT = Number(config.port || 7860);
const TOKEN = config.token;

const counters = { micSent: 0, micDropped: 0, answerBytes: 0 };
let turnId = null;
let seq= -1;
let appState;		// "awake" | "asleep" | undefined (아직 모름)
let retryInMs = 0;	// 재접속 대기 중이면 그 간격
let everLost = false;

function main() {
	// 부팅 때 앰프가 250(너무 큼)으로 맞춰져 있다. 설정이 없어 접속하지 않을 때도 바로 낮춘다.
	const volume = new Volume();
	const face = new Face(render, LINE_TOP);
	let overlayTimer;	// 알림(소리 크기, 오류)이 얼굴을 덮는 동안만 있음
	let alertKey = null;	// 지금 이어지는 오류. 바뀔 때만 알림을 띄운다
	let translationMode = false;	// 앱이 translation_mode로 알려 준 상태
	let translationModeKnown = false;	// 앱과 상태를 맞춘 뒤에만 꺼진 상태의 늦은 자막을 버린다
	let lastCaptionText = "";		// 알림이 덮었다 사라진 뒤 자막을 다시 그릴 때 쓴다

	function clearOverlay() {
		if (overlayTimer !== undefined)
			Timer.clear(overlayTimer);
		overlayTimer = undefined;
	}

	// 얼굴 위에 잠깐 알림을 덮는다. 그동안 얼굴은 그리지 않고, 끝나면 얼굴이나 자막을 다시 그린다.
	function showOverlay(draw, ms) {
		face.pause();
		draw();
		clearOverlay();
		overlayTimer = Timer.set(() => {
			overlayTimer = undefined;
			if (translationMode)
				setDisplayText(lastCaptionText);	// 표정은 계속 숨기고 자막으로 돌아간다
			else
				face.resume();
		}, ms);
	}

	// 앱이 알려 준 번역 모드 상태를 화면에 반영한다. 켜면 표정을 숨기고, 끄면 되돌린다.
	function setTranslationMode(enabled) {
		translationMode = enabled;
		listen.setDragEnabled(enabled);	// 드래그는 번역 모드 자막 스크롤에만 쓴다
		translationModeKnown = true;
		lastCaptionText = "";
		turnId = null;
		seq = -1;
		clearOverlay();
		showMutedMic(false);
		if (enabled) {
			face.pause();
			lastCaptionText = "번역 모드를 시작합니다";
			setDisplayText(lastCaptionText);	// 첫 자막이 오면 이 문구를 덮는다
		}
		else
			face.resume();
	}

	// 몸체가 아는 사실 → 얼굴 모양, 아래 줄, 알림 (고르는 규칙은 faceState.js)
	function applyScreen(facts) {
		const chosen = chooseScreen(facts);
		face.setMode(chosen.face);
		showLine(chosen.line.text, colors[chosen.line.tone]);
		const key = chosen.alert?.key ?? null;
		if (key && (key !== alertKey)) {
			const { title, detail, tone } = chosen.alert;
			showOverlay(() => showAlert(title, colors[tone], detail), ALERT_SHOW_MS);
		}
		alertKey = key;
	}

	if (!HOST || !TOKEN) {
		applyScreen({ configured: false });
		trace("host/token 설정이 없다. README의 빌드 명령을 보라.\n");
		return;
	}

	const audio = new BodyAudio({
		onMicFrame(frame) {
			if (connection.sendAudio(frame))
				counters.micSent++;
			else
				counters.micDropped++;
		},
		onAnswerDone() {
			// 계약 2.6: 재생이 끝나고 마이크를 다시 연 뒤에 보낸다
			connection.sendJSON({ type: "play_done" });
			refresh();
		},
	});

	const listen = new ListenSwitch({
		onChange(on) {
			connection.sendJSON({ type: "listen", value: on ? "on" : "off" });
			updateMic();
			refresh();
		},
		onSingleTap() {
			if (connection.stopReason) {
				trace("한 번 두드림: 다시 연결\n");
				connection.retryNow();
				refresh();
			}
		},
		onTripleTap() {
			// 켜짐/꺼짐은 앱이 정한다. 몸체는 요청만 보내고 translation_mode 답을 기다린다.
			trace("세 번 두드림: 번역 모드 켜기/끄기 요청\n");
			connection.sendJSON({ type: "translation_toggle", trigger: "triple_tap" });
		},
		onDrag(dy) {
			if (translationMode)
				scrollDisplayText(dy);	// 긴 자막 위아래로 읽기 (7줄 이하에서는 아무 일도 없다)
		},
		onLongPress(zone) {
			volume.step((zone === "top") ? +1 : -1);
			showOverlay(() => showVolume(volume.level, volume.levels), VOLUME_SHOW_MS);
			// 답을 재생하는 중이면 그 소리로 크기를 들을 수 있으니 틱을 섞지 않는다.
			// 쉬고 있을 때만 새 크기로 짧은 틱을 낸다 (끝이라 안 바뀌었어도 낸다: 끝이라는 것을 들려준다).
			if (!audio.answering)
				audio.playChime("tick");
		},
	});

	const connection = new Connection({
		host: HOST,
		port: PORT,
		token: TOKEN,
		onOpen() {
			// hello는 connection이 먼저 넣어 두었다. 그 뒤에 듣기 스위치 상태를 알린다.
			connection.sendJSON({ type: "listen", value: listen.on ? "on" : "off" });
			refresh();
		},
		onReady() {
			retryInMs = 0;
			audio.playChime("connected");		// "띵": 맥이 연결을 받아 줌
			updateMic();
			refresh();
		},
		onLost(wasReady) {
			appState = undefined;
			if (translationMode) {
				// 다시 붙으면 앱이 지금 상태를 translation_mode로 다시 알려 준다.
				translationMode = false;
				listen.setDragEnabled(false);
				lastCaptionText = "";
				turnId = null;
				seq = -1;
				clearOverlay();
				showMutedMic(false);
				face.resume();
			}
			translationModeKnown = false;
			audio.dropAll();					// 남은 답 소리는 버린다 (계약 2.9)
			updateMic();
			if (wasReady) {
				everLost = true;
				audio.playChime("lost");		// "뚜뚜" 한 번. 재시도 중에는 소리 없음
			}
		},
		onRetry(ms) {
			retryInMs = ms;
			refresh();
		},
		onStopped(reason) {
			everLost = true;
			retryInMs = 0;
			// 토큰이 틀려 거절되면 받아들여진 적이 없어 onLost에서 소리를 안 냈다. 여기서 한 번 낸다.
			if (reason === "rejected")
				audio.playChime("lost");
			refresh();
		},
		onMessage(message) {
			handleMessage(message);
		},
		onAudio(buffer) {
			if (audio.pushAnswer(buffer))
				counters.answerBytes += buffer.byteLength;
		},
	});

	function handleMessage(message) {
		switch (message?.type) {
			case "play_start":
				audio.startAnswer();
				break;
			case "play_end":
				audio.endAnswer();
				break;
			case "state":
				if ((message.value === "awake") && (appState !== "awake") && !audio.answering)
					audio.playChime("awake");		// "이제 말해도 돼"
				appState = message.value;
				break;
			case "translation_mode":
				setTranslationMode(message.enabled === true);
				break;
			case "translation_wait":
				if (message.show === true) {
					if (translationModeKnown && !translationMode)
						break;	// 끈 뒤 늦게 온 표시가 아이콘을 다시 켜지 않게
					translationMode = true;	// 상태 메시지를 놓쳐도 번역 화면으로 맞춘다
					listen.setDragEnabled(true);
					face.pause();
					showMutedMic(true);
				}
				else
					showMutedMic(false);
				break;
			case "translation_caption":
				if (translationModeKnown && !translationMode)
					break;	// 끈 뒤 늦게 온 자막이 표정을 다시 숨기지 않게
				translationMode = true;	// 상태 메시지를 놓쳐도 자막 화면으로 맞춘다
				listen.setDragEnabled(true);
				if(message.turn_id !== turnId){
					seq = -1;
					turnId =  message.turn_id;
				};
				if(message.seq <= seq)
					break;
				seq = message.seq;
				lastCaptionText = message.text ?? "";
				face.pause();
				setDisplayText(lastCaptionText);
				break;
			default:
				trace(`모르는 메시지 무시: ${message?.type}\n`);
				return;
		}
		refresh();
	}

	// 마이크는 "받아들여짐 && 듣기 ON"일 때만. 스피커를 쓰는 동안은 audio가 알아서 닫아 둔다.
	function updateMic() {
		audio.setMicWanted(connection.ready && listen.on);
	}

	// 지금 사실을 모아 화면(얼굴, 아래 줄, 알림)을 고른다. 여러 번 불러도 바뀐 것만 그린다.
	function refresh() {
		applyScreen({
			configured: true,
			stopReason: connection.stopReason,
			ready: connection.ready,
			everLost,
			retryInMs,
			answering: audio.answering,
			listenOn: listen.on,
			appState,
		});
	}

	let lastInfo = "";
	function traceInfo() {
		const answerFrames = Math.floor(counters.answerBytes / SPK_FRAME_BYTES);
		let text = `${HOST}:${PORT}  mic ${counters.micSent}  spk ${answerFrames}`;
		if (counters.micDropped)
			text += `  mic-drop ${counters.micDropped}`;
		if (audio.dropped)
			text += `  spk-drop ${Math.floor(audio.dropped / SPK_FRAME_BYTES)}`;
		if (text === lastInfo)
			return;
		lastInfo = text;
		trace(`${text}\n`);
	}

	refresh();
	Timer.repeat(traceInfo, INFO_TRACE_MS);
	connection.start();
}

main();
