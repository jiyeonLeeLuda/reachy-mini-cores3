// SPDX-License-Identifier: Apache-2.0
/*
 * volume.js — 스피커 소리 크기 (몸체 안에서만 쓰는 설정. 맥과 주고받지 않는다)
 *
 * CoreS3의 앰프(AW88298)는 Moddable 시작 코드가 globalThis.amp로 만들어 두고 부팅 때 250으로 맞춘다.
 * 250은 너무 커서, 여기서 저장해 둔 값으로 바로 다시 맞춘다 (main.js가 시작될 때는 시작 코드가 이미 끝났다).
 *
 * amp.volume(0~256)은 레지스터 0x0C 위쪽 바이트에 (256 - 값)으로 들어간다. 그 바이트는
 * 위 4비트 = 6 dB씩 줄임, 아래 4비트 = 0.5 dB씩 줄임으로 읽힌다 (Zephyr aw88298 드라이버의
 * dB → 레지스터 변환에서 확인. 제조사 데이터시트 PDF는 잠겨 있어 직접 확인하지 못했다).
 * 그래서 16씩 움직이면 정확히 6 dB씩 바뀌고, 16의 배수로만 두면 아래 4비트가 0이라 애매한 값
 * (아래 4비트 12~15, Zephyr 변환이 쓰지 않는 값)을 쓰지 않는다.
 *
 *   값   256  240  224  208  192  176  160  144  128
 *   dB     0   -6  -12  -18  -24  -30  -36  -42  -48   (부팅 기본 250은 -3 dB)
 */

import Preference from "preference";

// ---- 조정값 ----
const VOLUME_MIN = 128;		// -48 dB. 0으로 내려가지 않게 해서 언제든 무언가는 들리게 한다
const VOLUME_MAX = 256;		// 0 dB (앰프 최대)
const VOLUME_STEP = 16;		// 한 칸 = 6 dB. (MAX - MIN)이 이 값으로 나누어떨어져야 한다
const VOLUME_DEFAULT = 192;	// -24 dB. 저장된 값이 없을 때. 9칸 중 가운데
const PREF_DOMAIN = "body";	// listenSwitch와 같은 이름 공간 (15자 이하)
const PREF_KEY = "volume";

export default class Volume {
	#value;

	constructor() {
		const saved = Preference.get(PREF_DOMAIN, PREF_KEY);
		this.#value = snap((typeof saved === "number") ? saved : VOLUME_DEFAULT);
		this.#apply();
	}

	// 화면에 "소리 N/M"으로 보일 칸 번호 (1부터)
	get level() {
		return ((this.#value - VOLUME_MIN) / VOLUME_STEP) + 1;
	}
	get levels() {
		return ((VOLUME_MAX - VOLUME_MIN) / VOLUME_STEP) + 1;
	}

	// direction: +1 = 한 칸 크게, -1 = 한 칸 작게. 이미 끝이면 false.
	step(direction) {
		const next = snap(this.#value + (direction * VOLUME_STEP));
		if (next === this.#value)
			return false;
		this.#value = next;
		this.#apply();
		Preference.set(PREF_DOMAIN, PREF_KEY, next);
		return true;
	}

	#apply() {
		const amp = globalThis.amp;
		if (amp)
			amp.volume = this.#value;
		else
			trace("앰프 없음 (시뮬레이터?): 소리 크기는 화면에만 보인다\n");
		trace(`소리 크기 ${this.#value} (${this.level}/${this.levels})\n`);
	}
}

// 범위 안으로 넣고 MIN에서 STEP 간격인 값에 맞춘다 (조정값을 바꾼 뒤 옛 저장값이 와도 칸에 맞게).
function snap(value) {
	const clamped = Math.min(VOLUME_MAX, Math.max(VOLUME_MIN, value));
	return VOLUME_MIN + (Math.round((clamped - VOLUME_MIN) / VOLUME_STEP) * VOLUME_STEP);
}
