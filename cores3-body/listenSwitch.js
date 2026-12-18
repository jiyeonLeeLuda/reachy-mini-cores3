// SPDX-License-Identifier: Apache-2.0
/*
 * listenSwitch.js — 화면 터치: 듣기 스위치(두 번) + 한 번·세 번 두드리기 알림 + 길게 누르기 알림
 *
 * 설계 2.7:
 * - 두 번 두드리면 듣기 ON/OFF가 바뀐다. OFF면 마이크 소리를 하나도 보내지 않는다.
 * - 전원을 껐다 켜도 기억한다 → Preference(ESP32 NVS)에 저장한다.
 * 한 번 두드리기: 다른 기기에 밀려났거나 토큰이 틀려 멈췄을 때 "다시 연결"에 쓴다.
 * 세 번 두드리기: 번역 모드 켜기/끄기를 앱에 요청한다 (main.js가 처리).
 * 길게 누르기: 화면 위쪽이면 소리 크게, 아래쪽이면 작게 (main.js가 volume.js로 처리).
 * 드래그: 번역 모드에서만 켜서(setDragEnabled) 긴 자막을 위아래로 스크롤한다 (main.js가 처리).
 *
 * 어떤 동작인지 가르는 시간 계산은 gesture.js에 있다 (Node로 시험할 수 있게 따로 뺐다).
 * 이 파일은 터치 장치를 읽고, gesture.js가 다음에 봐 달라는 시각에 타이머를 건다.
 */

import Preference from "preference";
import Timer from "timer";
import Gesture from "gesture";

// ---- 조정값 ----
const PREF_DOMAIN = "body";		// Preference 이름은 15자 이하
const PREF_KEY = "listen";		// 저장값: true = ON, false = OFF
const DEFAULT_ON = true;		// 한 번도 저장한 적 없을 때
const SCREEN_HEIGHT = 240;		// 화면 높이를 모를 때. 이 절반보다 위면 "위쪽"

export default class ListenSwitch {
	#on;
	#touch;
	#gesture;
	#timer;
	#onChange;
	#onSingleTap;
	#onTripleTap;
	#onLongPress;
	#onDrag;

	constructor({ onChange, onSingleTap, onTripleTap, onLongPress, onDrag }) {
		this.#onChange = onChange;
		this.#onSingleTap = onSingleTap;
		this.#onTripleTap = onTripleTap;
		this.#onLongPress = onLongPress;
		this.#onDrag = onDrag;
		const saved = Preference.get(PREF_DOMAIN, PREF_KEY);
		this.#on = (saved === undefined) ? DEFAULT_ON : Boolean(saved);

		const Touch = globalThis.device?.sensor?.Touch;
		if (!Touch) {
			trace("터치 장치 없음 (시뮬레이터?): 듣기 스위치는 저장된 값으로 고정\n");
			return;
		}
		const height = globalThis.screen?.height ?? SCREEN_HEIGHT;
		this.#gesture = new Gesture({ splitY: height / 2 });
		// CoreS3의 터치 드라이버는 터치 칩이 새 값을 알릴 때(인터럽트) onSample을 부른다.
		this.#touch = new Touch({
			onSample: () => this.#onSample(),
			onError: error => trace(`터치 오류: ${error}\n`),
		});
	}

	get on() {
		return this.#on;
	}

	// 번역 모드에서만 드래그를 자막 스크롤로 쓴다. 꺼져 있으면 미끄러짐이 탭·길게 누르기를 방해하지 않는다.
	setDragEnabled(enabled) {
		this.#gesture?.setDragEnabled(enabled);
	}

	#onSample() {
		const points = this.#touch.sample();
		const down = (points !== undefined) && (points.length > 0);
		const y = down ? points[0].y : 0;
		this.#handle(this.#gesture.touch(Date.now(), down, y));
	}

	// 손가락을 대고 가만히 있으면 터치 칩이 새 값을 안 알릴 수 있다. 그래서 길게 누르기와
	// 한 번 두드리기의 기다림은 터치 알림이 아니라 이 타이머로 확인한다.
	#onTimer() {
		this.#timer = undefined;
		// 뗀 알림을 놓쳤다면 길게 누르기가 끝없이 반복된다. 타이머 때마다 지금 닿아 있는지 직접 읽어 확인한다.
		this.#onSample();
		this.#handle(this.#gesture.tick(Date.now()));
	}

	#handle(events) {
		for (const event of events) {
			if (event.type === "double")
				this.#toggle();
			else if (event.type === "single")
				this.#onSingleTap();
			else if (event.type === "triple")
				this.#onTripleTap?.();	// 옛 호출자가 안 넘겨도 깨지지 않게
			else if (event.type === "hold")
				this.#onLongPress(event.zone);
			else if (event.type === "drag")
				this.#onDrag?.(event.dy);
		}
		this.#schedule();
	}

	#schedule() {
		if (this.#timer !== undefined) {
			Timer.clear(this.#timer);
			this.#timer = undefined;
		}
		const deadline = this.#gesture.nextDeadline();
		if (deadline === undefined)
			return;
		this.#timer = Timer.set(() => this.#onTimer(), Math.max(0, deadline - Date.now()));
	}

	#toggle() {
		this.#on = !this.#on;
		Preference.set(PREF_DOMAIN, PREF_KEY, this.#on);
		this.#onChange(this.#on);
	}
}
