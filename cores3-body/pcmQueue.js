// SPDX-License-Identifier: Apache-2.0
/*
 * pcmQueue.js — 받은 답 소리(PCM 바이트)를 재생할 때까지 쌓아 두는 줄(큐)
 *
 * 왜 이렇게 만드나:
 * - 맥(앱)은 답 소리를 "만드는 대로 바로" 보낸다(속도 조절 없음). 30초 답이면 24 kHz에서 약 1.4 MB가
 *   재생보다 훨씬 빨리 도착할 수 있다.
 * - 하나의 ArrayBuffer를 계속 키우면 매번 통째로 복사해야 하고, XS 기본 힙(약 78 KB)에는
 *   들어가지도 않는다.
 * - 그래서 1초짜리 블록 여러 개를 줄 세워 쓴다. SharedArrayBuffer는 XS 힙이 아니라 C malloc으로
 *   잡히고, CoreS3 설정(CONFIG_SPIRAM_USE_MALLOC)에서는 큰 할당이 PSRAM(8 MB)으로 간다.
 * - 다 읽은 블록은 버리지 않고 "여분"으로 돌려 다시 쓴다. 메모리를 새로 잡는 일이 줄어든다.
 */

// ---- 조정값 ----
// 블록 하나 = 1초. 1초의 바이트 수는 재생 속도에 달려 있어 audio.js가 만들 때 넘긴다
// (24 kHz × 2바이트 × 모노 = 48000바이트). audio.js를 여기서 import하면 서로를 import하는
// 고리가 생겨, 이 파일이 먼저 실행될 때 PLAY_RATE를 아직 읽을 수 없다.
// 최대 60초까지 쌓는다(24 kHz에서 60 × 48000 = 약 2.9 MB, PSRAM 8 MB 안). 넘치는 소리는 버리고 dropped에 센다.
const MAX_BLOCKS = 60;

export default class PcmQueue {
	#blockBytes;	// 블록 하나(1초)의 바이트 수
	#blocks = [];	// 아직 다 재생하지 않은 블록, 오래된 것부터
	#spare = [];	// 다 읽어서 다시 쓸 수 있는 블록
	#made = 0;		// 지금까지 만든 블록 수
	#length = 0;	// 쌓여 있는 바이트 수
	dropped = 0;	// 자리가 없어 버린 바이트 수 (화면 표시용)

	// bytesPerSecond: 재생 속도 × 2바이트(모노 int16). int16 조각이 짝수 바이트로만 오가므로 짝수여야 한다.
	constructor(bytesPerSecond) {
		this.#blockBytes = bytesPerSecond & ~1;
	}

	get length() {
		return this.#length;
	}

	// bytes: Uint8Array. 뒤에 이어 붙인다.
	push(bytes) {
		let offset = 0;
		while (offset < bytes.byteLength) {
			let block = this.#blocks[this.#blocks.length - 1];
			if (!block || (block.end === this.#blockBytes)) {
				block = this.#newBlock();
				if (!block) {
					this.dropped += bytes.byteLength - offset;
					return;
				}
				this.#blocks.push(block);
			}
			const use = Math.min(this.#blockBytes - block.end, bytes.byteLength - offset);
			block.bytes.set(bytes.subarray(offset, offset + use), block.end);
			block.end += use;
			offset += use;
			this.#length += use;
		}
	}

	// 앞에서 최대 max 바이트를 꺼낸다. 돌려주는 값은 블록 안을 가리키는 view라서
	// 다음 take() 전에 바로 써야 한다 (스피커 write는 그 자리에서 복사하므로 괜찮다).
	take(max) {
		let block = this.#blocks[0];
		// 다 읽은 "꽉 찬" 블록은 여분으로 돌린다. 덜 찬 마지막 블록은 아직 채우는 중이라 남긴다.
		while (block && (block.start === block.end) && (block.end === this.#blockBytes)) {
			this.#blocks.shift();
			this.#spare.push(block);
			block = this.#blocks[0];
		}
		if (!block)
			return undefined;
		// int16 샘플이 반으로 잘리지 않게 짝수 바이트만 꺼낸다
		const use = Math.min(max, block.end - block.start) & ~1;
		if (!use)
			return undefined;
		const view = block.bytes.subarray(block.start, block.start + use);
		block.start += use;
		this.#length -= use;
		return view;
	}

	// 끊김 등으로 남은 소리를 모두 버린다. 블록은 여분으로 남겨 다시 쓴다.
	clear() {
		for (const block of this.#blocks)
			this.#spare.push(block);
		this.#blocks = [];
		this.#length = 0;
	}

	#newBlock() {
		let block = this.#spare.pop();
		if (!block) {
			if (this.#made >= MAX_BLOCKS)
				return undefined;
			this.#made++;
			block = { bytes: new Uint8Array(new SharedArrayBuffer(this.#blockBytes)) };
		}
		block.start = 0;
		block.end = 0;
		return block;
	}
}
