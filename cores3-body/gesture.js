// SPDX-License-Identifier: Apache-2.0
/*
 * gesture.js — 터치 시각만 보고 "한 번 / 두 번 / 세 번 두드리기 / 길게 누르기"를 가른다
 *
 * 왜 따로 떼었나: 시간 계산만 하고 터치 장치·타이머·저장소를 전혀 모르게 해 두면,
 * 맥의 Node에서 가짜 시각을 넣어 시험할 수 있다 (tools/test_gesture.mjs).
 * 실제 터치 장치와 타이머는 listenSwitch.js가 붙인다.
 *
 * 쓰는 법:
 *   touch(now, down, y) — 터치 값을 읽을 때마다. down = 손가락이 닿아 있는지, y = 닿은 높이
 *   tick(now)           — nextDeadline() 시각이 되면
 *   둘 다 일어난 일 목록을 돌려준다:
 *   { type: "single" } / { type: "double" } / { type: "triple" } / { type: "hold", zone: "top" | "bottom" }
 *   { type: "drag", dy } — 드래그를 켠 동안에만. dy = 직전 위치에서 움직인 픽셀 (아래로 끌면 +)
 *
 * 규칙:
 * - 두드리기 간격은 앞선 짧은 누름을 "뗀 순간"부터 다음 누름이 닿을 때까지 DOUBLE_TAP_MS(400 ms)다.
 *   닿은 순간끼리로 재면 누르고 있는 시간까지 간격에 들어가, 실제 손가락으로는 세 번을
 *   400 ms 간격으로 잇기 어렵다 (실물에서 세 번 두드리기가 두 번으로만 잡혔다).
 * - 세 번 두드리기: 두 번째와 세 번째가 각각 앞선 누름을 뗀 순간부터 400 ms 안에 닿고,
 *   세 번째도 짧게 끝나면 뗄 때 바로 알린다. 번역 모드 켜기/끄기에 쓴다.
 * - 두 번 두드리기: 두 번째까지만 닿고, 두 번째를 뗀 순간부터 400 ms가 지나도 세 번째가 없으면.
 *   세 번과 가르기 위해 두 번째를 뗄 때 바로 알리지 않는다. 그래서 듣기 ON/OFF는 최대 400 ms 늦어진다.
 * - 한 번 두드리기: 짧게 누르고 뗐는데 뗀 순간부터 DOUBLE_TAP_MS가 지나도 두 번째가 없으면.
 * - 길게 누르기: LONG_PRESS_MS 넘게 누르고 있으면 한 번, 계속 누르고 있으면 HOLD_REPEAT_MS마다 또.
 *   길게 누른 것은 두드리기로 세지 않는다. 짧게 누른 직후 길게 누르면 앞의 두드리기도
 *   버린다 (소리를 바꾸려던 것이지 다시 연결하거나 번역 모드를 바꾸려던 것이 아니라고 본다).
 * - 위·아래는 "닿은 순간"의 높이로 정한다. 누르는 동안 손가락이 미끄러져도 방향이 바뀌지 않게 하려고.
 * - 드래그(setDragEnabled(true)일 때만, 번역 모드 자막 스크롤용): 닿은 자리에서
 *   DRAG_THRESHOLD_PX 넘게 움직이면 그 누름은 두드리기·길게 누르기가 아니라 드래그다.
 *   앞선 짧은 누름도 버린다. 드래그를 끈 동안에는 미끄러져도 길게 누르기 방향이 그대로다.
 */

// ---- 조정값 ----
export const DOUBLE_TAP_MS = 400;	// 이어지는 두드리기로 볼 최대 간격 (뗀 순간부터 다음 닿을 때까지). 세 번도 같은 간격
export const LONG_PRESS_MS = 600;	// 이만큼 누르고 있으면 길게 누르기
export const HOLD_REPEAT_MS = 400;	// 길게 누른 채로 있으면 이 간격마다 한 번 더
export const DRAG_THRESHOLD_PX = 14;	// 닿은 자리에서 이만큼 움직이면 드래그로 본다 (탭 중 작은 흔들림과 가르기)

export default class Gesture {
	#tapIntervalMs;
	#longPressMs;
	#repeatMs;
	#splitY;
	#touching = false;
	#pressStart = 0;
	#pressZone = "top";
	#pressTapCount = 0;			// 이 누름이 몇 번째 두드리기 후보인지 (1~3)
	#held = false;				// 이 누름이 이미 길게 누르기가 되었는지
	#nextRepeatAt = 0;
	#tapCount = 0;				// 짧게 끝났지만 다음 두드리기를 기다리는 누름 수 (0~2)
	#tapEnd;					// 그중 마지막 누름을 뗀 시각 (간격은 여기서부터 잰다)
	#dragEnabled = false;		// 번역 모드에서만 켠다 (main.js가 정한다)
	#dragThresholdPx;
	#pressY = 0;				// 닿은 순간의 높이 (드래그 시작 판정)
	#lastY = 0;					// 직전 터치 높이 (드래그 dy 계산)
	#dragging = false;			// 이 누름이 드래그가 되었는지 (두드리기·길게 누르기 아님)

	constructor({ splitY, doubleTapMs = DOUBLE_TAP_MS, longPressMs = LONG_PRESS_MS, repeatMs = HOLD_REPEAT_MS, dragThresholdPx = DRAG_THRESHOLD_PX }) {
		this.#splitY = splitY;
		this.#tapIntervalMs = doubleTapMs;
		this.#longPressMs = longPressMs;
		this.#repeatMs = repeatMs;
		this.#dragThresholdPx = dragThresholdPx;
	}

	// 드래그 도중에 꺼도 그 누름은 끝까지 두드리기·길게 누르기로 되살아나지 않는다.
	setDragEnabled(enabled) {
		this.#dragEnabled = Boolean(enabled);
	}

	touch(now, down, y) {
		const events = [];
		if (down && !this.#touching)
			this.#press(now, y, events);
		else if (down && this.#touching)
			this.#move(y, events);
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
		if (this.#touching) {
			if (this.#dragging)
				return undefined;	// 드래그는 터치 알림으로만 움직인다. 기다릴 시각이 없다
			return this.#held ? this.#nextRepeatAt : this.#pressStart + this.#longPressMs;
		}
		if (this.#tapCount > 0)
			return this.#tapEnd + this.#tapIntervalMs;
		return undefined;
	}

	#press(now, y, events) {
		this.#touching = true;
		this.#pressStart = now;
		this.#pressZone = (y < this.#splitY) ? "top" : "bottom";
		this.#pressY = y;
		this.#lastY = y;
		this.#dragging = false;
		this.#held = false;
		this.#pressTapCount = 1;
		if (this.#tapCount > 0) {
			if ((now - this.#tapEnd) <= this.#tapIntervalMs)
				this.#pressTapCount = this.#tapCount + 1;
			else
				this.#emitPendingTap(events);	// tick이 늦어 아직 못 알린 앞선 두드리기
		}
	}

	#move(y, events) {
		if (!this.#dragEnabled || this.#held)
			return;		// 드래그를 끈 동안의 미끄러짐과, 이미 길게 누르기가 된 뒤의 움직임은 무시
		if (!this.#dragging) {
			if (Math.abs(y - this.#pressY) < this.#dragThresholdPx)
				return;	// 탭 중 작은 흔들림
			this.#dragging = true;
			this.#tapCount = 0;		// 앞선 짧은 누름은 버린다 (스크롤하려던 것이지 두드리려던 것이 아니다)
			this.#tapEnd = undefined;
			events.push({ type: "drag", dy: y - this.#pressY });
		}
		else if (y !== this.#lastY)
			events.push({ type: "drag", dy: y - this.#lastY });
		this.#lastY = y;
	}

	#release(now, events) {
		this.#touching = false;
		if (this.#held || this.#dragging)
			return;		// 길게 누르기·드래그의 끝. 두드리기로 세지 않는다
		if (this.#pressTapCount >= 3) {
			this.#tapCount = 0;
			this.#tapEnd = undefined;
			events.push({ type: "triple" });
			return;
		}
		// 한 번·두 번은 다음 두드리기가 오는지 기다려야 가릴 수 있다.
		// 간격은 뗀 순간부터 잰다 (누르고 있던 시간은 빼고).
		this.#tapCount = this.#pressTapCount;
		this.#tapEnd = now;
	}

	#emitPendingTap(events) {
		if (this.#tapCount === 1)
			events.push({ type: "single" });
		else if (this.#tapCount === 2)
			events.push({ type: "double" });
		this.#tapCount = 0;
		this.#tapEnd = undefined;
	}

	#check(now, events) {
		if (this.#touching) {
			if (this.#dragging)
				return;		// 드래그 중에는 길게 누르기가 되지 않는다
			if (!this.#held) {
				if ((now - this.#pressStart) < this.#longPressMs)
					return;
				this.#held = true;
				this.#tapCount = 0;			// 앞선 짧은 누름은 버린다 (위 "규칙" 참고)
				this.#tapEnd = undefined;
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
		if ((this.#tapCount > 0) && ((now - this.#tapEnd) >= this.#tapIntervalMs))
			this.#emitPendingTap(events);
	}
}
