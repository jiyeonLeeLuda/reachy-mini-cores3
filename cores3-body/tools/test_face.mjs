// SPDX-License-Identifier: Apache-2.0
// faceState.js 시험 (맥의 Node로). 상태 → 얼굴·아래 줄·알림 고르기와 깜빡임·시선 계산을 본다.
//   node tools/test_face.mjs
// 펌웨어 빌드에는 들어가지 않는다 (manifest.json에 없음).

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const {
	chooseScreen, blinkOpenness, quantizeOpen, nextGaze, FACE_MODES, EMOTIONS, BLINK_MIN_OPEN,
} = await import(join(here, "..", "faceState.js"));

// 연결되어 듣고 있는 평소 상태. 시험마다 바꾸고 싶은 것만 덮어쓴다.
const base = {
	configured: true, stopReason: undefined, ready: true, everLost: false, retryInMs: 0,
	answering: false, listenOn: true, appState: "awake",
};
const pick = over => chooseScreen({ ...base, ...over });

let passed = 0;
function test(name, fn) {
	fn();
	passed++;
	console.log(`ok  ${name}`);
}

test("깨어 있음 → awake 얼굴, 초록 '연결됨 · 듣는 중'", () => {
	const s = pick({});
	assert.equal(s.face, "awake");
	assert.deepEqual(s.line, { text: "연결됨 · 듣는 중", tone: "green" });
	assert.equal(s.alert, null);
});

test("잠듦 → asleep 얼굴 (눈 감음, 작은 입, 깜빡임·시선 없음)", () => {
	const s = pick({ appState: "asleep" });
	assert.equal(s.face, "asleep");
	assert.deepEqual(FACE_MODES.asleep, { eyes: "closed", mouth: "small", blink: false, gaze: false });
});

test("말하는 중 → talk 얼굴. 잠듦·듣기 꺼짐보다 먼저다", () => {
	assert.equal(pick({ answering: true }).face, "talk");
	assert.equal(pick({ answering: true, appState: "asleep" }).face, "talk");
	assert.equal(pick({ answering: true, listenOn: false }).face, "talk");
	assert.equal(FACE_MODES.talk.gaze, false, "말하는 동안 시선 옮기기는 쉰다 (소리가 먼저)");
	assert.equal(FACE_MODES.talk.blink, true);
});

test("듣기 꺼짐 → neutral 얼굴, 회색 '연결됨 · 듣기 꺼짐'", () => {
	const s = pick({ listenOn: false });
	assert.equal(s.face, "neutral");
	assert.deepEqual(s.line, { text: "연결됨 · 듣기 꺼짐", tone: "gray" });
});

test("앱 상태를 아직 모름 → neutral", () => {
	assert.equal(pick({ appState: undefined }).face, "neutral");
});

test("처음 연결 중 → neutral, 노랑 '연결 중…', 알림 없음", () => {
	const s = pick({ ready: false });
	assert.equal(s.face, "neutral");
	assert.deepEqual(s.line, { text: "연결 중…", tone: "yellow" });
	assert.equal(s.alert, null);
});

test("끊겨서 다시 시도 → 알림 'lost' + 아래 줄 빨강. 간격이 바뀌어도 알림 key는 같다", () => {
	const a = pick({ ready: false, everLost: true, retryInMs: 1000 });
	const b = pick({ ready: false, everLost: true, retryInMs: 4000 });
	assert.equal(a.face, "neutral");
	assert.equal(a.line.tone, "red");
	assert.equal(a.alert.key, "lost");
	assert.equal(b.alert.key, "lost");
	assert.match(a.alert.detail, /1초 간격/);
});

test("다른 기기·토큰 오류는 연결 끊김보다 먼저다", () => {
	assert.equal(pick({ stopReason: "replaced", ready: false, everLost: true }).alert.key, "replaced");
	assert.equal(pick({ stopReason: "rejected", ready: false, everLost: true }).alert.key, "rejected");
	assert.equal(pick({ stopReason: "replaced", ready: false, answering: true }).face, "neutral");
});

test("설정 없음 → 알림 'noconfig'", () => {
	const s = chooseScreen({ configured: false });
	assert.equal(s.face, "neutral");
	assert.equal(s.alert.key, "noconfig");
});

test("모든 결과의 얼굴 이름은 FACE_MODES에 있다", () => {
	const flags = [true, false];
	for (const ready of flags) for (const answering of flags) for (const listenOn of flags)
		for (const appState of ["awake", "asleep", undefined]) for (const stopReason of [undefined, "replaced", "rejected"])
			assert.ok(FACE_MODES[pick({ ready, answering, listenOn, appState, stopReason, everLost: true, retryInMs: 1000 }).face]);
});

test("깜빡임 곡선: 시작·끝은 뜬 눈, 1/4 지점이 가장 감김 (stack-chan linearInEaseOut)", () => {
	assert.equal(blinkOpenness(0), 1);
	assert.equal(blinkOpenness(0.25), BLINK_MIN_OPEN);
	assert.ok(Math.abs(blinkOpenness(1) - 1) < 1e-9);
	assert.ok(blinkOpenness(0.1) > blinkOpenness(0.2), "앞부분은 감는 중");
	assert.ok(blinkOpenness(0.5) < blinkOpenness(0.8), "뒷부분은 뜨는 중");
});

test("뜬 정도는 단계로 잘린다 (같은 단계면 다시 안 그림)", () => {
	assert.equal(quantizeOpen(1.3), 1);
	assert.equal(quantizeOpen(-1), 0);
	assert.equal(quantizeOpen(0.51), quantizeOpen(0.49));
});

test("시선은 정수이고 maxPx를 넘지 않는다", () => {
	let seed = 1;
	const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
	for (let i = 0; i < 2000; i++) {
		const g = nextGaze(3, rand);
		assert.ok(Number.isInteger(g.x) && Number.isInteger(g.y));
		assert.ok(Math.abs(g.x) <= 3 && Math.abs(g.y) <= 3);
	}
});

test("감정 이름 목록 (나중에 쓸 setEmotion 자리)", () => {
	assert.ok(EMOTIONS.includes("happy") && EMOTIONS.includes("neutral"));
});

console.log(`\n${passed}개 모두 통과`);
