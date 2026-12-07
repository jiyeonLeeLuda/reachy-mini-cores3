// SPDX-License-Identifier: Apache-2.0
// gesture.js 시간 계산 시험 (맥의 Node로, 가짜 시각을 넣어서).
//   node tools/test_gesture.mjs
// 펌웨어 빌드에는 들어가지 않는다 (manifest.json에 없음).
// 실제 기기처럼 nextDeadline() 시각마다 tick을 불러 주는 작은 흉내를 쓴다.

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const { default: Gesture, DOUBLE_TAP_MS, LONG_PRESS_MS, HOLD_REPEAT_MS } = await import(join(here, "..", "gesture.js"));

const SPLIT_Y = 120;
const TOP = 40;
const BOTTOM = 200;

// steps: [시각 ms, "down" | "up", y]. 끝나면 untilMs까지 타이머만 돈다.
function run(steps, untilMs = 3000) {
	const g = new Gesture({ splitY: SPLIT_Y });
	const seen = [];
	const record = (now, events) => events.forEach(e => seen.push({ at: now, ...e }));
	const queue = steps.slice();
	let now = 0;
	while (true) {
		const deadline = g.nextDeadline();
		const next = queue[0];
		if ((deadline !== undefined) && (!next || deadline < next[0]) && (deadline <= untilMs)) {
			now = deadline;
			record(now, g.tick(now));
			continue;
		}
		if (!next)
			break;
		queue.shift();
		now = next[0];
		record(now, g.touch(now, next[1] === "down", next[2] ?? TOP));
	}
	return seen;
}
const kinds = seen => seen.map(e => (e.zone ? `${e.type}:${e.zone}` : e.type));

const tests = {
	"한 번 두드리기는 400 ms 뒤에": () => {
		const seen = run([[0, "down"], [80, "up"]]);
		assert.deepEqual(kinds(seen), ["single"]);
		assert.equal(seen[0].at, DOUBLE_TAP_MS);
	},
	"두 번 두드리기 (닿은 순간끼리 400 ms 안)": () => {
		const seen = run([[0, "down"], [80, "up"], [300, "down"], [380, "up"]]);
		assert.deepEqual(kinds(seen), ["double"]);
	},
	"두 번째가 400 ms를 넘겨 닿으면 한 번 + 한 번": () => {
		const seen = run([[0, "down"], [80, "up"], [450, "down"], [520, "up"]]);
		assert.deepEqual(kinds(seen), ["single", "single"]);
	},
	"천천히 눌러 450 ms에 떼면 뗄 때 한 번": () => {
		const seen = run([[0, "down"], [450, "up"]]);
		assert.deepEqual(kinds(seen), ["single"]);
		assert.equal(seen[0].at, 450);
	},
	"위쪽 길게 누르기 한 번 (두드리기로 세지 않음)": () => {
		const seen = run([[0, "down", TOP], [LONG_PRESS_MS + 100, "up"]]);
		assert.deepEqual(kinds(seen), ["hold:top"]);
		assert.equal(seen[0].at, LONG_PRESS_MS);
	},
	"아래쪽 길게 누른 채 있으면 400 ms마다 반복": () => {
		const seen = run([[0, "down", BOTTOM], [LONG_PRESS_MS + 2 * HOLD_REPEAT_MS + 50, "up"]]);
		assert.deepEqual(kinds(seen), ["hold:bottom", "hold:bottom", "hold:bottom"]);
		assert.deepEqual(seen.map(e => e.at), [600, 1000, 1400]);
	},
	"방향은 닿은 순간의 높이로 정한다": () => {
		// 위에서 닿고 손가락이 아래로 미끄러져도 "위"
		const seen = run([[0, "down", TOP], [100, "down", BOTTOM], [LONG_PRESS_MS + 10, "up"]]);
		assert.deepEqual(kinds(seen), ["hold:top"]);
	},
	"짧게 한 번 누른 직후 길게 누르면 소리만 (한 번·두 번 없음)": () => {
		const seen = run([[0, "down"], [80, "up"], [300, "down", BOTTOM], [300 + LONG_PRESS_MS + 50, "up"]]);
		assert.deepEqual(kinds(seen), ["hold:bottom"]);
	},
	"길게 누른 뒤 곧바로 두 번 두드리기는 그대로 동작": () => {
		const seen = run([[0, "down"], [700, "up"], [800, "down"], [850, "up"], [1000, "down"], [1050, "up"]]);
		assert.deepEqual(kinds(seen), ["hold:top", "double"]);
	},
	"tick이 늦어도 반복은 한 번에 한 칸만": () => {
		const g = new Gesture({ splitY: SPLIT_Y });
		g.touch(0, true, TOP);
		assert.deepEqual(kinds(g.tick(2000)), ["hold:top"]);
		assert.deepEqual(kinds(g.tick(2000)), []);
		assert.equal(g.nextDeadline(), 2000 + HOLD_REPEAT_MS);
	},
	"기다릴 것이 없으면 nextDeadline은 undefined": () => {
		const g = new Gesture({ splitY: SPLIT_Y });
		assert.equal(g.nextDeadline(), undefined);
		g.touch(0, true, TOP);
		g.touch(50, false, 0);
		g.tick(DOUBLE_TAP_MS);
		assert.equal(g.nextDeadline(), undefined);
	},
};

let failed = 0;
for (const [name, test] of Object.entries(tests)) {
	try {
		test();
		console.log(`ok   ${name}`);
	}
	catch (error) {
		failed++;
		console.log(`FAIL ${name}\n     ${error.message.split("\n").join("\n     ")}`);
	}
}
console.log(failed ? `${failed}개 실패` : `${Object.keys(tests).length}개 모두 통과`);
process.exit(failed ? 1 : 0);
