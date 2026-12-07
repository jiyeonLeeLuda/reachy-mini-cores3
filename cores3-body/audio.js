// SPDX-License-Identifier: Apache-2.0
/*
 * audio.js — 마이크와 스피커를 번갈아 쓰는 모듈 (반이중)
 *
 * 왜 번갈아 쓰나:
 * - CoreS3의 마이크와 스피커는 같은 I2S 포트(1번)와 클럭 핀을 함께 쓴다. 둘을 동시에 열 수 없다.
 * - 그래서 ChatAudioIO.js처럼 "한쪽을 닫은 뒤 다른 쪽을 연다".
 * - 마이크는 16 kHz, 스피커는 24 kHz로 연다(2026-12-06 결정). 앱이 Gemini 목소리(24 kHz)를
 *   16 kHz로 거칠게 줄여 보내면 소리가 나빠서, 몸체가 hello로 재생 속도를 알리고 앱이 그
 *   속도 그대로 보낸다. 그래서 전환 때마다 공유 클럭 핀의 속도가 바뀐다. 예전에는 둘 다
 *   16 kHz로 맞춰 이 변화를 피했으므로(Moddable PR #1681 완화책), 기기에서 다시 확인해야 한다.
 *
 * 흐름:
 *   마이크 열림 → (play_start) 마이크 닫고 스피커 열기 → 받은 소리를 큐에 쌓으며 재생
 *   → (play_end, 큐 비움) 무음으로 마지막 조각 밀어내기 → 잠시 기다림 → 스피커 닫기
 *   → 마이크 다시 열기 → onAnswerDone() (main이 play_done을 보낸다)
 * 알림음(띵, 뚜뚜, 깨어남 소리)도 같은 스피커 길을 쓴다. 다만 끝나도 play_done은 보내지 않는다.
 */

import AudioIn from "embedded:io/audio/in";
import AudioOut from "embedded:io/audio/out";
import Timer from "timer";
import PcmQueue from "pcmQueue";

// ---- 조정값 ----
// 스피커(답 재생) 속도. hello의 play_rate로 앱에 알리므로 connection.js도 이 값을 가져다 쓴다.
// 앱은 답 소리를 이 속도의 모노 int16으로 보낸다(20 ms = 960바이트). 프레임 크기는 가정하지 않고
// 받은 바이트를 그대로 큐에 쌓는다. 알림음도 이 속도로 만들어야 음높이가 맞는다.
export const PLAY_RATE = 24000;
// 이 스피커가 소화하지 못하는 낮은 소리의 경계(Hz). hello의 play_highpass_hz로 앱에 알리고,
// 앱이 답 소리를 보내기 전에 이 아래 성분을 걸러 낸다.
// 왜: 1 W 작은 스피커는 이보다 낮은 소리가 크게 들어오면 찌그러진다. 큰 "오" 소리는 깨지고
// 1 kHz 근처 알림음은 깨끗했다. 몸체(XS JavaScript)에서 초당 24,000샘플을 직접 거르면
// CPU에 부담이 크므로, 거르는 일은 앱이 맡고 몸체는 경계값만 알린다.
// 조정: "오/우"가 아직 지직거리면 올린다(예: 300). 목소리가 너무 가늘면 내린다(예: 200).
// 0이면 끈다(hello에 필드를 넣지 않는다). 앱은 약 20~2000의 정수만 받는다.
export const PLAY_HIGHPASS_HZ = 250;
const PLAY_BYTES_PER_MS = PLAY_RATE * 2 / 1000;	// 모노 int16 → 48바이트/ms
const MIC_RATE = 16000;			// 계약 2.5절: 마이크(몸체 → 앱)는 그대로 16 kHz 모노 int16
const FRAME_BYTES = 640;		// 계약 2.5절: 마이크 20 ms = 320샘플 = 640바이트
// 마이크를 연 직후 이만큼은 버린다. 마이크는 열릴 때마다 처음에 최대 크기(±32768)로 튀는 소리가 난다.
// 2026-12-05 실측(m4-beep-record): 부팅 후 첫 열기는 약 150 ms, 그 뒤 열기는 1~6 ms 동안 튄다.
// 100 ms로는 첫 열기에서 약 50 ms가 남아 peak ~2400이 새어 나갔다. 단순하게 매번 200 ms를 버린다
// (답마다 0.1초 더 걸리는 대신 첫 열기만 따로 다루지 않아도 된다).
const MIC_SETTLE_MS = 200;
// ESP32 AudioOut은 DMA 버퍼 하나(4092바이트, 24 kHz에서 약 85 ms)가 모여야 넘긴다. 답의 마지막
// 조각이 그 안에 갇히지 않도록, 끝에 무음을 이 시간만큼 더 써서 밀어낸다.
const TAIL_SILENCE_MS = 200;
const TAIL_SILENCE_BYTES = TAIL_SILENCE_MS * PLAY_BYTES_PER_MS;	// 24 kHz: 9600바이트
// DMA 버퍼 전체(Moddable audioout-esp32.c: 6개 × 4092바이트 = 24552바이트)가 실제로 소리 날 때까지
// 기다린 뒤 스피커를 닫는다. 바이트로 정해진 버퍼라 재생 속도가 빨라지면 기다릴 시간이 준다.
// 24 kHz: 24552 / 48 ≈ 512 ms + 여유 60 ms ≈ 572 ms (16 kHz 때는 700 ms였다).
// 라이브러리 설정에서 계산한 추정값이다. 실측하면 줄일 수 있다 (설계 2.10 "전환 시간").
const DMA_TOTAL_BYTES = 6 * 4092;
const DRAIN_MARGIN_MS = 60;
const DRAIN_MS = Math.ceil(DMA_TOTAL_BYTES / PLAY_BYTES_PER_MS) + DRAIN_MARGIN_MS;
const TONE_AMPLITUDE = 6000;	// 알림음 크기 (int16 최대 32767)
const TONE_FADE_MS = 5;			// 알림음 앞뒤를 부드럽게 (딸깍 소리 방지)
// 알림음: [주파수 Hz, 길이 ms] 목록. 주파수 0은 쉼.
const CHIMES = {
	awake: [[880, 90], [0, 50], [1320, 140]],		// "이제 말해도 돼"
	connected: [[1568, 150]],						// "띵" (맥이 연결을 받아 줌)
	lost: [[440, 160], [0, 120], [440, 160]],		// "뚜뚜" (연결 끊김)
	// "틱": 소리 크기를 바꿨을 때 새 크기를 들려준다. 짧을수록 마이크가 닫혀 있는 시간이 준다.
	// 그래도 스피커 길을 쓰므로 마이크는 약 (40 + 200 무음 + 572 대기 + 200 안정) ms ≈ 1.0초 닫힌다.
	tick: [[1000, 40]],
};

export default class BodyAudio {
	#mic;
	#speaker;
	#queue = new PcmQueue(PLAY_RATE * 2);	// 1초 블록 = 48000바이트 (PSRAM)
	// 24 kHz에서 무음은 9600바이트로 커졌다. XS 힙(약 78 KB)을 아끼려고 C malloc(SharedArrayBuffer)에 잡는다.
	#silence = new Uint8Array(new SharedArrayBuffer(TAIL_SILENCE_BYTES));
	#frame = new Uint8Array(FRAME_BYTES);
	#frameFill = 0;
	#micReadyAt = 0;
	#micWanted = false;		// main이 정한다: 연결됨 && 듣기 ON
	#answerOpen = false;	// play_start ~ play_end: 소리가 더 올 수 있음
	#answerPending = false;	// play_start ~ 재생 끝: 끝나면 play_done을 보내야 함
	#tailLeft = 0;
	#drainTimer;
	#onMicFrame;
	#onAnswerDone;

	constructor({ onMicFrame, onAnswerDone }) {
		this.#onMicFrame = onMicFrame;
		this.#onAnswerDone = onAnswerDone;
	}

	get speaking() {
		return this.#speaker !== undefined;
	}
	get answering() {
		return this.#answerPending;
	}
	get dropped() {
		return this.#queue.dropped;
	}

	// 마이크를 켜 둘지. 스피커를 쓰는 동안은 원해도 열지 않는다.
	setMicWanted(wanted) {
		this.#micWanted = wanted;
		this.#updateMic();
	}

	// play_start
	startAnswer() {
		this.#answerOpen = true;
		this.#answerPending = true;
		this.#openSpeaker();
	}

	// play_start와 play_end 사이의 바이너리 프레임. 그 밖에 온 소리는 버린다.
	pushAnswer(buffer) {
		if (!this.#answerOpen)
			return false;
		this.#queue.push(new Uint8Array(buffer));
		this.#keepPlaying();
		return true;
	}

	// play_end: 이제 더 오지 않는다. 큐가 비면 마무리한다.
	endAnswer() {
		this.#answerOpen = false;
	}

	playChime(name) {
		for (const [hz, ms] of CHIMES[name])
			this.#queue.push(makeTone(hz, ms));
		this.#openSpeaker();
	}

	// 연결이 끊기면 남은 답 소리를 버리고 스피커를 바로 닫는다 (계약 2.9).
	dropAll() {
		this.#queue.clear();
		this.#answerOpen = false;
		this.#answerPending = false;
		this.#closeSpeaker();
		this.#updateMic();
	}

	// ---- 스피커 ----

	#openSpeaker() {
		if (this.#speaker) {
			this.#keepPlaying();
			return;
		}
		this.#closeMic();		// 같은 I2S 포트: 마이크를 먼저 닫아야 한다
		this.#tailLeft = TAIL_SILENCE_BYTES;
		// CoreS3의 AudioOut 감싸개가 이 속도를 앰프(AW88298)에도 그대로 맞춘다 (24000 → 24 kHz 칸).
		this.#speaker = new AudioOut({
			sampleRate: PLAY_RATE,
			channels: 1,
			bitsPerSample: 16,
			onWritable: size => this.#fill(size),
		});
		this.#speaker.start();
	}

	// 마무리 대기 중에 새 소리가 오면 대기를 취소하고 계속 재생한다.
	#keepPlaying() {
		if (this.#drainTimer !== undefined) {
			Timer.clear(this.#drainTimer);
			this.#drainTimer = undefined;
		}
		this.#tailLeft = TAIL_SILENCE_BYTES;
	}

	// 스피커가 "size 바이트 더 받을 수 있다"고 알릴 때마다 불린다.
	// 쓸 것이 없으면 아무것도 안 써도 된다 (드라이버가 무음을 낸다, auto_clear).
	#fill(size) {
		const speaker = this.#speaker;
		if (!speaker || (this.#drainTimer !== undefined))
			return;
		while (size > 0) {
			const chunk = this.#queue.take(size);
			if (!chunk)
				break;
			speaker.write(chunk);
			size -= chunk.byteLength;
		}
		if (this.#queue.length || this.#answerOpen)
			return;		// 아직 올 소리가 있다

		// 끝: 무음으로 마지막 조각을 밀어낸 뒤, DMA가 다 내보낼 때까지 기다렸다 닫는다.
		if (this.#tailLeft > 0) {
			const use = Math.min(size, this.#tailLeft) & ~1;
			if (use > 0) {
				speaker.write(this.#silence.subarray(0, use));
				this.#tailLeft -= use;
			}
			if (this.#tailLeft > 0)
				return;
		}
		this.#drainTimer = Timer.set(() => this.#finishPlayback(), DRAIN_MS);
	}

	#finishPlayback() {
		this.#drainTimer = undefined;
		const wasAnswer = this.#answerPending;
		this.#answerPending = false;
		this.#closeSpeaker();
		this.#updateMic();			// 계약 순서: 스피커 닫기 → 마이크 열기 → play_done
		if (wasAnswer)
			this.#onAnswerDone();
	}

	#closeSpeaker() {
		if (this.#drainTimer !== undefined) {
			Timer.clear(this.#drainTimer);
			this.#drainTimer = undefined;
		}
		const speaker = this.#speaker;
		if (!speaker)
			return;
		this.#speaker = undefined;
		speaker.stop();
		speaker.close();
	}

	// ---- 마이크 ----

	#updateMic() {
		const want = this.#micWanted && !this.#speaker;
		if (want && !this.#mic)
			this.#openMic();
		else if (!want)
			this.#closeMic();
	}

	#openMic() {
		this.#frameFill = 0;
		this.#micReadyAt = Date.now() + MIC_SETTLE_MS;
		this.#mic = new AudioIn({
			sampleRate: MIC_RATE,
			channels: 1,
			bitsPerSample: 16,
			onReadable: size => this.#onMicReadable(size),
		});
		this.#mic.start();
	}

	#closeMic() {
		const mic = this.#mic;
		if (!mic)
			return;
		this.#mic = undefined;
		mic.close();
	}

	// 마이크가 내주는 크기는 일정하지 않다. 640바이트(20 ms)씩 모아서 한 프레임으로 넘긴다.
	#onMicReadable(size) {
		const mic = this.#mic;
		if (!mic)
			return;
		if (Date.now() < this.#micReadyAt) {
			mic.read();		// 안정될 때까지 받은 것은 모두 버린다
			return;
		}
		while (size >= 2) {
			const use = Math.min(size, FRAME_BYTES - this.#frameFill) & ~1;
			mic.read(this.#frame.subarray(this.#frameFill, this.#frameFill + use));
			this.#frameFill += use;
			size -= use;
			if (this.#frameFill === FRAME_BYTES) {
				this.#frameFill = 0;
				this.#onMicFrame(this.#frame);	// 받는 쪽은 바로 보내야 한다 (같은 버퍼를 다시 쓴다)
			}
		}
	}
}

// 사인파 한 토막 (hz 0이면 무음). 앞뒤 TONE_FADE_MS 동안 크기를 서서히 바꾼다.
// 스피커와 같은 PLAY_RATE로 만든다. 다른 속도로 만들면 음높이와 길이가 틀어진다.
function makeTone(hz, ms) {
	const count = Math.round(PLAY_RATE * ms / 1000);
	const fade = Math.round(PLAY_RATE * TONE_FADE_MS / 1000);
	// 24 kHz에서 "뚜뚜"는 약 21 KB다. 큐로 옮겨 담을 때까지만 쓰지만 XS 힙(약 78 KB)에 부담이 되니
	// SharedArrayBuffer(C malloc, 16 KB 넘으면 PSRAM)에 만든다.
	const samples = new Int16Array(new SharedArrayBuffer(count * 2));
	if (hz) {
		for (let i = 0; i < count; i++) {
			const edge = Math.min(1, i / fade, (count - 1 - i) / fade);
			samples[i] = Math.round(TONE_AMPLITUDE * edge * Math.sin(2 * Math.PI * hz * i / PLAY_RATE));
		}
	}
	return new Uint8Array(samples.buffer);
}
