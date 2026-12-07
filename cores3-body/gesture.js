// SPDX-License-Identifier: Apache-2.0
/*
 * gesture.js — 터치 시각만 보고 "한 번 / 두 번 두드리기 / 길게 누르기"를 가른다
 *
 * 왜 따로 떼었나: 시간 계산만 하고 터치 장치·타이머·저장소를 전혀 모르게 해 두면,
 * 맥의 Node에서 가짜 시각을 넣어 시험할 수 있다 (tools/test_gesture.mjs).
 * 실제 터치 장치와 타이머는 listenSwitch.js가 붙인다.
 *
 * 쓰는 법:
 *   touch(now, down, y) — 터치 값을 읽을 때마다. down = 손가락이 닿아 있는지, y = 닿은 높이
 *   tick(now)           — nextDeadline() 시각이 되면
 *   둘 다 일어난 일 목록을 돌려준다: { type: "single" } / { type: "double" } / { type: "hold", zone: "top" | "bottom" }
 *
 * 규칙:
 * - 두 번 두드리기: 앞선 짧은 누름이 "닿은 순간"부터 DOUBLE_TAP_MS 안에 또 닿고, 그 누름도 짧게 끝나면.
 *   예전에는 두 번째가 닿는 순간 바로 바꿨지만, 이제는 그 누름이 길게 누르기인지 알아야 하므로 뗄 때 정한다.
 * - 한 번 두드리기: 짧게 누르고 뗐는데 DOUBLE_TAP_MS가 지나도 두 번째가 없으면.
 * - 길게 누르기: LONG_PRESS_MS 넘게 누르고 있으면 한 번, 계속 누르고 있으면 HOLD_REPEAT_MS마다 또.
 *   길게 누른 것은 한 번·두 번 두드리기로 세지 않는다. 짧게 한 번 누른 직후 길게 누르면
 *   앞의 한 번 두드리기도 버린다 (소리를 바꾸려던 것이지 다시 연결하려던 것이 아니라고 본다).
 * - 위·아래는 "닿은 순간"의 높이로 정한다. 누르는 동안 손가락이 미끄러져도 방향이 바뀌지 않게 하려고.
 */

// ---- 조정값 ----
export const DOUBLE_TAP_MS = 400;	// 두 번 두드리기로 볼 최대 간격 (닿은 순간끼리)
export const LONG_PRESS_MS = 600;	// 이만큼 누르고 있으면 길게 누르기
export const HOLD_REPEAT_MS = 400;	// 길게 누른 채로 있으면 이 간격마다 한 번 더

export default class Gesture {
	#doubleTapMs;
	#longPressMs;
	#repeatMs;
	#splitY;
	#touching = false;
	#pressStart = 0;
	#pressZone = "top";
	#pressIsSecond = false;		// 이 누름이 두 번 두드리기의 두 번째 후보인지
	#held = false;				// 이 누름이 이미 길게 누르기가 되었는지
	#nextRepeatAt = 0;
	#tapStart;					// 짧게 끝난 앞선 누름이 닿은 시각 (한 번인지 두 번인지 아직 모름)

	constructor({ splitY, doubleTapMs = DOUBLE_TAP_MS, longPressMs = LONG_PRESS_MS, repeatMs = HOLD_REPEAT_MS }) {
		this.#splitY = splitY;
		this.#doubleTapMs = doubleTapMs;
		this.#longPressMs = longPressMs;
		this.#repeatMs = repeatMs;
	}

	touch(now, down, y) {
		const events = [];
		if (down && !this.#touching)
			this.#press(now, y, events);
		else if (!down && this.#touching)
			this.#release(now, events);
		this.#check(now, events);
		return events;
	}

	tick(now) {
		const events = [];
		this.#check(now, events);
		return events;
	}

	// 다음에 tick을 불러야 할 시각. 기다릴 것이 없으면 undefined.
	nextDeadline() {
		if (this.#touching)
			return this.#held ? this.#nextRepeatAt : this.#pressStart + this.#longPressMs;
		if (this.#tapStart !== undefined)
			return this.#tapStart + this.#doubleTapMs;
		return undefined;
	}

	#press(now, y, events) {
		this.#touching = true;
		this.#pressStart = now;
		this.#pressZone = (y < this.#splitY) ? "top" : "bottom";
		this.#held = false;
		this.#pressIsSecond = false;
		if (this.#tapStart !== undefined) {
			if ((now - this.#tapStart) <= this.#doubleTapMs)
				this.#pressIsSecond = true;
			else {
				// tick이 늦어 아직 못 알린 한 번 두드리기
				this.#tapStart = undefined;
				events.push({ type: "single" });
			}
		}
	}

	#release(now, events) {
		this.#touching = false;
		if (this.#held)
			return;		// 길게 누르기의 끝. 두드리기로 세지 않는다
		if (this.#pressIsSecond) {
			this.#tapStart = undefined;
			events.push({ type: "double" });
			return;
		}
		this.#tapStart = this.#pressStart;
		// 천천히 눌러서 뗄 때 이미 기다리는 시간이 지났으면 바로 한 번 두드리기
		if ((now - this.#tapStart) >= this.#doubleTapMs) {
			this.#tapStart = undefined;
			events.push({ type: "single" });
		}
	}

	#check(now, events) {
		if (this.#touching) {
			if (!this.#held) {
				if ((now - this.#pressStart) < this.#longPressMs)
					return;
				this.#held = true;
				this.#tapStart = undefined;		// 앞선 짧은 누름은 버린다 (위 "규칙" 참고)
				this.#nextRepeatAt = now + this.#repeatMs;
				events.push({ type: "hold", zone: this.#pressZone });
			}
			else if (now >= this.#nextRepeatAt) {
				// 늦게 불려도 한 번만 낸다. 밀린 만큼 몰아서 내면 소리가 한꺼번에 여러 칸 바뀐다.
				this.#nextRepeatAt = now + this.#repeatMs;
				events.push({ type: "hold", zone: this.#pressZone });
			}
			return;
		}
		if ((this.#tapStart !== undefined) && ((now - this.#tapStart) >= this.#doubleTapMs)) {
			this.#tapStart = undefined;
			events.push({ type: "single" });
		}
	}
}
