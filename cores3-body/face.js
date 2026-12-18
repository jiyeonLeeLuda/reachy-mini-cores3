// SPDX-License-Identifier: Apache-2.0
/*
 * face.js — 화면에 얼굴(눈 두 개 + 입)을 그리고, 깜빡임·시선·말할 때 입 움직임을 돌린다
 *
 * 이 파일은 stack-chan(https://github.com/stack-chan/stack-chan, Apache-2.0,
 * Copyright 2021 Shinya Ishikawa)의 기본 얼굴(SimpleFace)을 순수 JavaScript로 옮겨 고친 것이다.
 *   - 배치(얼굴 200×120, 눈 위치, 입 위치): firmware/host/modules/ui/components/face/behaviors/face.ts 의 SimpleFace
 *   - 눈(동그란 눈동자 + 위에서 내려오는 눈꺼풀, 눈 칸 = 반지름×3):
 *       firmware/host/modules/ui/components/face/parts/eye.ts
 *   - 입(열수록 좁고 높아지는 네모): firmware/host/modules/ui/components/face/parts/mouth.ts
 * 고친 점:
 *   - Piu(화면 부품 틀)와 Outline(벡터 도형) 대신 Poco로 직접 그린다. 동그라미는 가로 막대를
 *     줄마다 하나씩 쌓아 그린다(눈동자 반지름만큼). C 코드나 TypeScript 빌드 도구가 필요 없다.
 *   - 화면을 더 채우도록 FACE_SCALE배로 키웠다.
 *   - 매 33 ms마다 얼굴 전체를 다시 계산하던 방식 대신, 사건(깜빡임, 시선, 입)이 있을 때만
 *     그 부분(눈 칸, 입 칸)만 다시 그린다. 숨쉬기(얼굴 전체가 위아래로 움직임)는 매번 얼굴 전체를
 *     다시 그려야 해서 뺐다.
 *   - 잠든 얼굴(감은 눈 = 가로줄, 작은 입)은 이 몸체를 위해 새로 넣었다.
 * 전문 라이선스: LICENSES/stack-chan-LICENSE, 출처 정리: NOTICE.
 *
 * 왜 Poco begin(x, y, w, h)인가: 화면으로 보내는 픽셀 수가 곧 CPU 시간이다. 답 소리를 재생하는
 * 동안 그리기가 길어지면 AudioOut의 onWritable이 늦어져 소리가 끊길 수 있다. 그래서 바뀐 칸만 보낸다.
 */

import Timer from "timer";
import {
	FACE_MODES, EMOTIONS,
	BLINK_GAP_MIN_MS, BLINK_GAP_MAX_MS, BLINK_CLOSE_MIN_MS, BLINK_CLOSE_MAX_MS,
	GAZE_GAP_MIN_MS, GAZE_GAP_MAX_MS,
	blinkOpenness, quantizeOpen, randomBetween, nextGaze,
} from "faceState";

// ---- 조정값 ----
const FACE_SCALE = 1.4;			// stack-chan 원래 크기(200×120)의 몇 배로 그릴지. 1.4면 280×168
// 아래 BASE_* 값은 stack-chan SimpleFace의 숫자 그대로다 (원래 크기 기준). 모양을 바꾸려면 여기를 고친다.
const BASE_FACE_W = 200;
const BASE_FACE_H = 120;
const BASE_EYE_RADIUS = 8;
const BASE_LEFT_EYE = { cx: 30, cy: 33 };	// 두 눈 높이가 3픽셀 다른 것도 stack-chan 그대로 (일부러 살짝 비뚤게)
const BASE_RIGHT_EYE = { cx: 170, cy: 36 };
const BASE_MOUTH = { cx: 100, cy: 88, minW: 50, maxW: 90, minH: 8, maxH: 58 };
// 몸체에서 새로 정한 모양 (원래 크기 기준)
const BASE_CLOSED_EYE_THICK = 3;	// 잠들었을 때 감은 눈(가로줄) 두께
const BASE_SLEEP_MOUTH_W = 30;		// 잠들었을 때 작은 입
const BASE_SLEEP_MOUTH_H = 6;
// 움직임 빠르기. 낮은 프레임으로 둔다 (소리가 먼저다).
const TALK_FRAME_MS = 150;		// 말할 때 입을 여닫는 간격 (≈ 6.7 fps). 소리 크기는 보지 않는다
const TALK_OPEN = 0.6;			// 말할 때 열린 입의 정도 (0 = 다문 입, 1 = 가장 크게)
const BLINK_FRAME_MS = 50;		// 깜빡이는 동안만 쓰는 간격 (0.2~0.4초 동안 4~8장)
// 색 (stack-chan 기본: 흰 얼굴 부품, 검은 바탕)
const FACE_RGB = [255, 255, 255];
const BACK_RGB = [0, 0, 0];

const s = v => Math.round(v * FACE_SCALE);

export default class Face {
	#render;
	#fg;
	#bg;
	#areaW;
	#areaH;
	#eyes;			// [{ cx, cy, box }] 화면 좌표
	#radius;
	#spans;			// 눈동자 동그라미의 줄별 [왼쪽 x, 너비] (반지름이 정해지면 한 번만 계산)
	#mouth;			// 화면 좌표의 입 정보
	#gazeMax;
	#mode = FACE_MODES.neutral;
	#modeName;			// 처음에는 비워 둔다. 첫 setMode()가 얼굴을 그리고 움직임을 켠다
	#emotion = "neutral";
	#open = 1;			// 눈 뜬 정도 (단계로 자른 값)
	#gaze = { x: 0, y: 0 };
	#mouthOpen = 0;
	#mouthRect;		// 마지막으로 그린 입 네모 [x, y, w, h]. 다음에 이것과 새 네모를 합친 칸만 다시 그린다
	#paused = false;
	#blinkTimer;
	#gazeTimer;
	#talkTimer;

	// render: statusScreen의 Poco. areaHeight: 얼굴이 쓸 화면 위쪽 높이 (아래 한 줄은 상태 줄)
	constructor(render, areaHeight) {
		this.#render = render;
		this.#areaW = render.width;
		this.#areaH = areaHeight;
		this.#fg = render.makeColor(...FACE_RGB);
		this.#bg = render.makeColor(...BACK_RGB);

		const left = (this.#areaW - s(BASE_FACE_W)) >> 1;
		const top = Math.max(0, (this.#areaH - s(BASE_FACE_H)) >> 1);
		this.#radius = s(BASE_EYE_RADIUS);
		const box = this.#radius * 3;		// stack-chan eye.ts: 눈꺼풀 칸 = 반지름 × 3
		this.#eyes = [BASE_LEFT_EYE, BASE_RIGHT_EYE].map(e => ({ cx: left + s(e.cx), cy: top + s(e.cy), box }));
		this.#gazeMax = (box >> 1) - this.#radius;	// 눈동자가 눈 칸 밖으로 나가지 않는 만큼
		this.#spans = [];
		const r = this.#radius;
		for (let row = 0; row < 2 * r; row++) {
			const dy = row + 0.5 - r;
			const half = Math.round(Math.sqrt(Math.max(0, (r * r) - (dy * dy))));
			this.#spans.push([r - half, 2 * half]);
		}
		const m = BASE_MOUTH;
		this.#mouth = {
			cx: left + s(m.cx), cy: top + s(m.cy),
			minW: s(m.minW), maxW: s(m.maxW), minH: s(m.minH), maxH: s(m.maxH),
		};
	}

	get mode() {
		return this.#modeName;
	}

	// 얼굴 모양을 바꾼다 (faceState.FACE_MODES의 이름). 같으면 아무것도 안 한다.
	setMode(name) {
		const mode = FACE_MODES[name];
		if (!mode || (name === this.#modeName))
			return;
		this.#modeName = name;
		this.#mode = mode;
		this.#open = 1;
		this.#gaze = { x: 0, y: 0 };		// 시선 옮기기를 안 하는 얼굴은 가운데를 본다
		this.#mouthOpen = 0;
		this.#stopTimers();
		if (this.#paused)
			return;			// 알림이 덮고 있다. resume()이 새 얼굴로 그린다
		this.drawAll();
		this.#startTimers();
	}

	// 앱이 감정을 보내 줄 때 쓸 자리 (아직 쓰지 않는다. 계약에 face 메시지가 생기면 main.js에서 부른다).
	// 그때는 stack-chan eye.ts의 감정별 눈꺼풀 모양(화남·슬픔: 비스듬히, 졸림: 반쯤, 기쁨: 아래서 올라옴)을
	// #drawEye에 옮겨 오면 된다. 지금은 이름만 기억한다.
	setEmotion(name) {
		if (!EMOTIONS.includes(name))
			return false;
		this.#emotion = name;
		return true;
	}

	get emotion() {
		return this.#emotion;
	}

	// 알림(소리 크기, 오류)이 얼굴을 덮는 동안: 그리지도, 타이머를 돌리지도 않는다 (덮은 그림을 지우지 않게).
	pause() {
		if (this.#paused)
			return;
		this.#paused = true;
		this.#stopTimers();
	}

	// 알림·자막이 끝나면 얼굴 칸 전체를 다시 그리고 움직임을 다시 켠다.
	// 멈춰 있지 않았어도 다시 그린다: 자막이 얼굴 위에 그려진 뒤 순서가 엇갈려
	// resume()이 먼저 지나갔으면, 멈춤 상태가 아니라는 이유로 건너뛰면 자막 글자만 남는다.
	resume() {
		this.#paused = false;
		this.#stopTimers();	// 이미 돌고 있으면 겹치지 않게 먼저 끈다
		this.drawAll();
		this.#startTimers();
	}

	// 얼굴 칸(아래 상태 줄 위) 전체. 얼굴을 바꿀 때와 알림이 끝날 때만 쓴다.
	drawAll() {
		const render = this.#render;
		render.begin(0, 0, this.#areaW, this.#areaH);
		render.fillRectangle(this.#bg, 0, 0, this.#areaW, this.#areaH);
		for (const eye of this.#eyes)
			this.#drawEye(eye, false);
		this.#mouthRect = this.#mouthShape();
		this.#fillRect(this.#mouthRect);
		render.end();
	}

	// ---- 움직임 ----

	#startTimers() {
		if (this.#mode.blink)
			this.#scheduleBlink();
		if (this.#mode.gaze)
			this.#scheduleGaze();
		if (this.#mode.mouth === "talk")
			this.#talkTimer = Timer.set(() => this.#talkStep(), TALK_FRAME_MS);
	}

	// 한 번만 도는 타이머는 콜백 첫 줄에서 변수를 비운다. 그래서 여기서는 아직 안 돈 타이머만 지운다.
	#stopTimers() {
		for (const id of [this.#blinkTimer, this.#gazeTimer, this.#talkTimer]) {
			if (id !== undefined)
				Timer.clear(id);
		}
		this.#blinkTimer = undefined;
		this.#gazeTimer = undefined;
		this.#talkTimer = undefined;
	}

	#scheduleBlink() {
		const wait = randomBetween(BLINK_GAP_MIN_MS, BLINK_GAP_MAX_MS);
		this.#blinkTimer = Timer.set(() => {
			this.#blinkTimer = undefined;
			this.#blinkFrame(0, randomBetween(BLINK_CLOSE_MIN_MS, BLINK_CLOSE_MAX_MS));
		}, wait);
	}

	// 깜빡이는 동안만 BLINK_FRAME_MS마다 한 장. 끝나면 다음 깜빡임을 예약한다.
	#blinkFrame(elapsed, duration) {
		if (elapsed >= duration) {
			this.#setOpen(1);
			this.#scheduleBlink();
			return;
		}
		this.#setOpen(blinkOpenness(elapsed / duration));
		this.#blinkTimer = Timer.set(() => {
			this.#blinkTimer = undefined;
			this.#blinkFrame(elapsed + BLINK_FRAME_MS, duration);
		}, BLINK_FRAME_MS);
	}

	#setOpen(open) {
		const next = quantizeOpen(open);
		if (next === this.#open)
			return;			// 같은 단계면 화면이 같다. 보내지 않는다
		this.#open = next;
		this.#drawEyes();
	}

	#scheduleGaze() {
		const wait = randomBetween(GAZE_GAP_MIN_MS, GAZE_GAP_MAX_MS);
		this.#gazeTimer = Timer.set(() => {
			this.#gazeTimer = undefined;
			const next = nextGaze(this.#gazeMax);
			if ((next.x !== this.#gaze.x) || (next.y !== this.#gaze.y)) {
				this.#gaze = next;
				this.#drawEyes();
			}
			this.#scheduleGaze();
		}, wait);
	}

	#talkStep() {
		this.#talkTimer = undefined;
		this.#mouthOpen = (this.#mouthOpen > 0) ? 0 : TALK_OPEN;
		this.#drawMouth();
		this.#talkTimer = Timer.set(() => this.#talkStep(), TALK_FRAME_MS);
	}

	// ---- 그리기 ----

	// 두 눈은 멀리 떨어져 있어 한 칸으로 묶으면 사이의 빈 곳까지 보낸다. 눈마다 따로 보낸다.
	#drawEyes() {
		for (const eye of this.#eyes)
			this.#drawEye(eye, true);
	}

	#drawEye(eye, own) {
		const render = this.#render;
		const box = eye.box;
		const x0 = eye.cx - (box >> 1);
		const y0 = eye.cy - (box >> 1);
		if (own)
			render.begin(x0, y0, box, box);
		render.fillRectangle(this.#bg, x0, y0, box, box);
		const r = this.#radius;
		if (this.#mode.eyes === "closed") {
			const thick = Math.max(1, s(BASE_CLOSED_EYE_THICK));
			render.fillRectangle(this.#fg, eye.cx - r, eye.cy - (thick >> 1), 2 * r, thick);
		}
		else {
			// stack-chan eye.ts: 눈꺼풀은 눈 칸 맨 위에서 (1 - 뜬 정도) × 칸 높이만큼 내려온다.
			// 눈꺼풀을 따로 칠하지 않고, 눈꺼풀 아래에 있는 눈동자 줄만 그린다 (같은 그림, 더 적은 명령).
			const lidBottom = y0 + Math.round(box * (1 - this.#open));
			const left = eye.cx - r + this.#gaze.x;
			const top = eye.cy - r + this.#gaze.y;
			const spans = this.#spans;
			for (let row = 0; row < spans.length; row++) {
				const y = top + row;
				if (y < lidBottom)
					continue;
				const [dx, w] = spans[row];
				if (w)
					render.fillRectangle(this.#fg, left + dx, y, w, 1);
			}
		}
		if (own)
			render.end();
	}

	// 지난번 입 네모와 새 입 네모를 합친 칸만 보낸다 (입 칸 전체 126×81보다 작다).
	#drawMouth() {
		const next = this.#mouthShape();
		const prev = this.#mouthRect ?? next;
		const x = Math.min(prev[0], next[0]);
		const y = Math.min(prev[1], next[1]);
		const w = Math.max(prev[0] + prev[2], next[0] + next[2]) - x;
		const h = Math.max(prev[1] + prev[3], next[1] + next[3]) - y;
		const render = this.#render;
		render.begin(x, y, w, h);
		render.fillRectangle(this.#bg, x, y, w, h);
		this.#fillRect(next);
		render.end();
		this.#mouthRect = next;
	}

	// 지금 입 모양의 네모 [x, y, w, h]. stack-chan mouth.ts: 열수록 높이는 커지고 너비는 줄어든다.
	#mouthShape() {
		const m = this.#mouth;
		let w, h;
		if (this.#mode.mouth === "small") {
			w = s(BASE_SLEEP_MOUTH_W);
			h = s(BASE_SLEEP_MOUTH_H);
		}
		else {
			const open = this.#mouthOpen;
			h = Math.round(m.minH + ((m.maxH - m.minH) * open));
			w = Math.round(m.minW + ((m.maxW - m.minW) * (1 - open)));
		}
		return [m.cx - (w >> 1), m.cy - (h >> 1), w, h];
	}

	#fillRect([x, y, w, h]) {
		this.#render.fillRectangle(this.#fg, x, y, w, h);
	}
}
