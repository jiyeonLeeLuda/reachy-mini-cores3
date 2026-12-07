// SPDX-License-Identifier: Apache-2.0
/*
 * faceState.js — 지금 상태로 어떤 얼굴과 어떤 아래 줄을 보일지 고르는 계산 (그리기 없음)
 *
 * Moddable 모듈을 하나도 쓰지 않는다. 그래서 맥의 Node로 시험할 수 있다 (tools/test_face.mjs).
 * 그리기는 face.js(얼굴)와 statusScreen.js(아래 줄, 겹쳐 보이는 알림)가 한다.
 *
 * 이 파일의 일부는 stack-chan(https://github.com/stack-chan/stack-chan, Apache-2.0,
 * Copyright 2021 Shinya Ishikawa)에서 가져와 고쳤다.
 *   - blinkOpenness(): firmware/host/modules/ui/components/face/motions/blink.ts 의 linearInEaseOut
 *   - nextGaze():      firmware/host/modules/ui/components/face/motions/saccade.ts
 *   - normRand(), randomBetween(): firmware/host/modules/util/stackchan-util.ts
 *   - EMOTIONS:        firmware/host/modules/ui/state/face-state.ts 의 Emotion 이름
 * 고친 점: TypeScript → JavaScript, 매 틱마다 얼굴 상태를 바꾸는 방식 대신 "다음 사건 시각"을
 * 정하는 함수로 바꿈, 시선은 픽셀 단위로 크게(아래 GAZE_*), 난수를 넣어 줄 수 있게(시험용).
 * 전문 라이선스: LICENSES/stack-chan-LICENSE, 출처 정리: NOTICE.
 */

// ---- 조정값 ----
// 깜빡임 간격. stack-chan 기본은 0.4~5초인데, 몸체에서는 "3~6초에 한 번"으로 정했다(덜 산만하고 덜 그린다).
export const BLINK_GAP_MIN_MS = 3000;
export const BLINK_GAP_MAX_MS = 6000;
// 한 번 깜빡이는 데 걸리는 시간 (stack-chan과 같다: 0.2~0.4초)
export const BLINK_CLOSE_MIN_MS = 200;
export const BLINK_CLOSE_MAX_MS = 400;
// 깜빡일 때 가장 많이 감긴 정도 (stack-chan: 0.2 = 20%만 열림)
export const BLINK_MIN_OPEN = 0.2;
// 시선 옮기기 간격. stack-chan은 0.3~2초마다 아주 조금(1픽셀 미만) 움직인다.
// 몸체에서는 "가끔, 눈에 보이게"로 바꿨다: 1.5~4초마다, 표준편차 GAZE_SD_PX 픽셀.
export const GAZE_GAP_MIN_MS = 1500;
export const GAZE_GAP_MAX_MS = 4000;
export const GAZE_SD_PX = 2.5;
// 눈을 감은 정도를 몇 단계로 나눌지. 같은 단계면 다시 그리지 않아 그리는 횟수가 준다 (stack-chan shape-cache와 같은 생각).
export const OPEN_STEPS = 8;

// 얼굴 모양 네 가지. 눈: open(뜬 눈) / closed(가로줄). 입: closed(다문 입) / small(작은 입) / talk(말할 때 여닫음).
// blink, gaze: 이 얼굴에서 깜빡임·시선 옮기기를 할지. 말하는 중에는 소리가 먼저라 시선 옮기기를 쉰다.
export const FACE_MODES = Object.freeze({
	awake: Object.freeze({ eyes: "open", mouth: "closed", blink: true, gaze: true }),
	talk: Object.freeze({ eyes: "open", mouth: "talk", blink: true, gaze: false }),
	asleep: Object.freeze({ eyes: "closed", mouth: "small", blink: false, gaze: false }),
	neutral: Object.freeze({ eyes: "open", mouth: "closed", blink: true, gaze: false }),
});

// 앱이 보낼 감정 표정의 이름 (나중 일). stack-chan의 Emotion 이름을 그대로 쓴다.
export const EMOTIONS = Object.freeze(["neutral", "angry", "sad", "happy", "sleepy", "doubtful", "cold", "hot"]);

/*
 * 몸체가 이미 아는 사실로 화면을 고른다. 위에 있는 조건이 먼저다.
 *   facts = { configured, stopReason, ready, everLost, retryInMs, answering, listenOn, appState }
 * 돌려주는 값:
 *   face  — FACE_MODES의 이름
 *   line  — 아래 한 줄 { text, tone }  (tone: green | gray | yellow | red)
 *   alert — 얼굴 위에 잠깐 겹쳐 보일 알림 { key, title, detail, tone } 또는 null.
 *           key가 바뀔 때만 main.js가 띄운다 (같은 오류가 이어지는 동안 다시 띄우지 않는다).
 */
export function chooseScreen(facts) {
	const { configured, stopReason, ready, everLost, retryInMs, answering, listenOn, appState } = facts;
	if (!configured)
		return {
			face: "neutral",
			line: { text: "설정 없음 · host/token", tone: "red" },
			alert: { key: "noconfig", title: "설정 없음", detail: "host와 token을 빌드 때 넣어 주세요", tone: "red" },
		};
	if (stopReason === "replaced")
		return {
			face: "neutral",
			line: { text: "다른 기기 연결됨 · 두드려 재연결", tone: "red" },
			alert: { key: "replaced", title: "다른 기기가 연결됨", detail: "한 번 두드리면 다시 연결", tone: "red" },
		};
	if (stopReason === "rejected")
		return {
			face: "neutral",
			line: { text: "토큰/버전 오류 · 두드려 재연결", tone: "red" },
			alert: { key: "rejected", title: "토큰/버전 오류", detail: "한 번 두드리면 다시 연결", tone: "red" },
		};
	if (!ready) {
		if (everLost && retryInMs)
			return {
				face: "neutral",
				line: { text: "연결 끊김 · 다시 시도 중", tone: "red" },
				alert: { key: "lost", title: "연결 끊김", detail: `다시 시도 중 (${retryInMs / 1000}초 간격)`, tone: "red" },
			};
		return { face: "neutral", line: { text: "연결 중…", tone: "yellow" }, alert: null };
	}
	// 여기부터는 연결됨. 아래 줄은 듣기 스위치만 보여 준다 (말하는 중인지는 입이 보여 준다).
	const line = listenOn
		? { text: "연결됨 · 듣는 중", tone: "green" }
		: { text: "연결됨 · 듣기 꺼짐", tone: "gray" };
	let face;
	if (answering)
		face = "talk";
	else if (!listenOn)
		face = "neutral";
	else if (appState === "awake")
		face = "awake";
	else if (appState === "asleep")
		face = "asleep";
	else
		face = "neutral";		// 앱이 아직 상태를 안 알려 줌
	return { face, line, alert: null };
}

// stack-chan blink.ts의 linearInEaseOut: 깜빡임 시작부터 지난 비율(0~1) → 눈 뜬 정도(BLINK_MIN_OPEN~1).
// 앞 25%는 빠르게 감고, 나머지는 천천히 뜬다.
export function blinkOpenness(fraction) {
	const f = Math.min(1, Math.max(0, fraction));
	const curve = (f < 0.25) ? (1 - (f * 4)) : (((f - 0.25) ** 2) * 16 / 9);
	return BLINK_MIN_OPEN + (curve * (1 - BLINK_MIN_OPEN));
}

// 0~1 → OPEN_STEPS 단계로 자른 값. 같은 단계면 face.js가 다시 그리지 않는다.
export function quantizeOpen(open) {
	return Math.round(Math.min(1, Math.max(0, open)) * OPEN_STEPS) / OPEN_STEPS;
}

export function randomBetween(min, max, rand = Math.random) {
	return min + ((max - min) * rand());
}

// 정규분포 난수 (stackchan-util.ts의 normRand와 같은 Box-Muller 방식)
export function normRand(mean, sd, rand = Math.random) {
	const a = 1 - rand();
	const b = 1 - rand();
	const c = Math.sqrt(-2 * Math.log(a));
	if ((0.5 - rand()) > 0)
		return (c * Math.sin(Math.PI * 2 * b) * sd) + mean;
	return (c * Math.cos(Math.PI * 2 * b) * sd) + mean;
}

// 다음 시선 위치(픽셀). 두 눈이 같이 움직인다 (stack-chan saccade.ts처럼). 눈동자가 눈 칸 밖으로
// 나가지 않게 maxPx로 자르고, 정수로 맞춘다 (화면은 픽셀 단위라 소수는 그려 봐야 같은 그림).
export function nextGaze(maxPx, rand = Math.random) {
	const clamp = v => Math.max(-maxPx, Math.min(maxPx, Math.round(v)));
	return { x: clamp(normRand(0, GAZE_SD_PX, rand)), y: clamp(normRand(0, GAZE_SD_PX, rand)) };
}
