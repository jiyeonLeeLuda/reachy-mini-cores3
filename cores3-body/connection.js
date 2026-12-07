// SPDX-License-Identifier: Apache-2.0
/*
 * connection.js — 맥(앱)과의 WebSocket 연결: 접속, hello, 끊기면 다시 접속
 *
 * 왜 ECMA-419 WebSocket 클라이언트(embedded:network/websocket/client)를 쓰나:
 * - 옛 "websocket" 모듈은 ping에 답하는 pong을 마스크 없이 보낸다. 맥(앱)의 uvicorn 서버는
 *   20초마다 ping을 보내고, 마스크 없는 클라이언트 프레임은 규약 위반이라 연결을 끊는다.
 * - 옛 모듈은 프레임이 TCP 조각으로 나뉘어 도착하는 경우를 다루지 못한다. 답 소리는
 *   쉬지 않고 몰려오므로 이 경우가 흔하다. 새 클라이언트는 조각을 나눠서 넘겨준다.
 *
 * 계약(설계 2.4, 2.9):
 * - ws://<host>:<port>/body 에 접속하고 첫 메시지로 hello(토큰, 이름, 버전 1, play_rate)를 보낸다.
 * - play_rate(정수, 24000)는 스피커를 여는 속도다. 앱은 답 소리를 이 속도로 보낸다. 몸체가
 *   알려 주어야 앱이 24 kHz 목소리를 16 kHz로 줄이지 않고 그대로 보낼 수 있다(소리 품질).
 * - play_highpass_hz(정수, 250)는 스피커가 못 내는 낮은 소리의 경계다. 앱이 그 아래를 걸러
 *   보내야 작은 스피커가 큰 "오" 소리에서 찌그러지지 않는다. 0이면 필드를 빼서 "끔"을 뜻한다.
 * - 서버가 hello를 받아 주면 곧바로 state를 보낸다. 그래서 "첫 메시지를 받은 때"를
 *   "받아들여짐(ready)"으로 본다. 토큰이 틀리면 첫 메시지 없이 닫힌다.
 * - 끊기면 1초 뒤 다시 시도하고, 실패할 때마다 간격을 두 배로 늘려 최대 10초.
 */

import Timer from "timer";
import { PLAY_RATE, PLAY_HIGHPASS_HZ } from "audio";

// ---- 조정값 ----
const PATH = "/body";
const BODY_NAME = "cores3";
const CONTRACT_VERSION = 1;		// play_rate, play_highpass_hz를 더해도 버전은 1 그대로 (2026-12-06 결정)
const CONNECT_TIMEOUT_MS = 5000;	// 이 안에 WebSocket 핸드셰이크가 안 끝나면 실패로 본다
const RETRY_FIRST_MS = 1000;		// 계약 2.9: 1초 뒤 재접속
const RETRY_MAX_MS = 10000;			// 계약 2.9: 최대 10초
const WS_HEADER_BYTES = 8;			// 640바이트 프레임의 머리말(길이 4 + 마스크 4)
// 서버가 "다른 몸체가 새로 접속해서 너를 끊는다"(닫기 코드 1000, 이유 "replaced")고 하면
// 다시 접속하지 않는다. 쫓겨난 몸체가 곧바로 다시 붙으면 두 몸체가 1초마다 서로를
// 밀어내는 일이 생긴다(M3b 가짜 몸체로 확인). 사용자가 화면을 한 번 두드려야 다시 붙는다.
const RECONNECT_WHEN_REPLACED = false;
// 닫기 코드 1008(토큰 틀림, hello 없음, 버전 다름)도 마찬가지다. 설정이 틀린 것이라
// 다시 시도해도 저절로 낫지 않는다.
const RECONNECT_WHEN_REJECTED = false;
const CLOSE_NORMAL = 1000;
const CLOSE_POLICY = 1008;

export default class Connection {
	#options;
	#ws;
	#open = false;		// 핸드셰이크 끝 (보낼 수 있음)
	#ready = false;		// 서버가 hello를 받아 줌 (첫 메시지를 받음)
	#writable = 0;
	#textQueue = [];
	#textPiece = "";
	#closeInfo;			// 서버가 보낸 닫기 코드와 이유. 있으면 닫히는 중이라 더 보내지 않는다
	#retryMs = RETRY_FIRST_MS;
	#retryTimer;
	#connectTimer;
	stopReason;			// "replaced" | "rejected" | undefined: 자동 재접속을 멈춘 이유

	// options: host, port, token, onOpen(), onReady(), onLost(wasReady), onRetry(ms),
	//          onStopped(reason), onMessage(object), onAudio(ArrayBuffer)
	constructor(options) {
		this.#options = options;
	}

	get ready() {
		return this.#ready;
	}

	start() {
		this.#connect();
	}

	// 멈춘 상태(replaced/rejected)에서 사용자가 화면을 한 번 두드렸을 때
	retryNow() {
		if (this.#ws || (this.#retryTimer !== undefined))
			return;
		this.stopReason = undefined;
		this.#retryMs = RETRY_FIRST_MS;
		this.#connect();
	}

	// 제어 메시지(JSON 텍스트). 보낼 자리가 없으면 줄 세워 두었다가 보낸다.
	sendJSON(message) {
		if (!this.#open || this.#closeInfo)
			return;
		this.#textQueue.push(JSON.stringify(message));
		this.#flushText();
	}

	// 마이크 프레임(바이너리). 실시간 소리라 자리가 없으면 기다리지 않고 버린다.
	sendAudio(frame) {
		if (!this.#ready || this.#closeInfo || this.#textQueue.length || (this.#writable < frame.byteLength + WS_HEADER_BYTES))
			return false;
		try {
			this.#writable = this.#ws.write(frame);
			return true;
		}
		catch {
			return false;
		}
	}

	#connect() {
		this.#retryTimer = undefined;
		const { host, port } = this.#options;
		let ws;
		try {
			ws = new device.network.ws.io({
				...device.network.ws,
				host,
				port,
				path: PATH,
				onWritable: count => this.#onWritable(ws, count),
				onReadable: (count, info) => this.#onReadable(ws, count, info),
				onControl: (opcode, data) => this.#onControl(ws, opcode, data),
				onClose: () => this.#lost(ws),
				onError: () => this.#lost(ws),
			});
		}
		catch {
			this.#scheduleRetry();
			return;
		}
		this.#ws = ws;
		this.#connectTimer = Timer.set(() => {
			this.#connectTimer = undefined;
			if (!this.#open) {
				try { ws.close(); } catch { /* 이미 닫힘 */ }
				this.#lost(ws);
			}
		}, CONNECT_TIMEOUT_MS);
	}

	#onWritable(ws, count) {
		if (ws !== this.#ws)
			return;
		this.#writable = count;
		if (!this.#open) {
			this.#open = true;
			Timer.clear(this.#connectTimer);
			this.#connectTimer = undefined;
			// 계약 2.4: 첫 메시지는 반드시 hello
			const hello = { type: "hello", token: this.#options.token, name: BODY_NAME, version: CONTRACT_VERSION, play_rate: PLAY_RATE };
			// 0은 "끔"이다. 앱은 필드가 없으면 끔으로 보므로 아예 넣지 않는다.
			// 정수로 보낸다: 앱은 정수가 아니거나 범위(약 20~2000) 밖이면 1008로 닫을 수 있다.
			if (PLAY_HIGHPASS_HZ > 0)
				hello.play_highpass_hz = Math.round(PLAY_HIGHPASS_HZ);
			this.#textQueue.push(JSON.stringify(hello));
			this.#options.onOpen();
		}
		this.#flushText();
	}

	#flushText() {
		while (this.#textQueue.length) {
			const bytes = ArrayBuffer.fromString(this.#textQueue[0]);
			if (this.#writable < bytes.byteLength + WS_HEADER_BYTES)
				return;		// 다음 onWritable 때 마저 보낸다
			try {
				this.#writable = this.#ws.write(bytes, { binary: false });
			}
			catch {
				return;
			}
			this.#textQueue.shift();
		}
	}

	// 메시지가 TCP 조각으로 나뉘어 오면 info.more가 true다.
	// 소리는 바이트 흐름이라 조각째 넘기고, JSON은 다 모은 뒤 해석한다.
	#onReadable(ws, count, info) {
		if (ws !== this.#ws)
			return;
		const data = ws.read(count);
		if (!this.#ready) {
			this.#ready = true;
			this.#retryMs = RETRY_FIRST_MS;
			this.#options.onReady();
		}
		if (info.binary) {
			this.#options.onAudio(data);
			return;
		}
		this.#textPiece += String.fromArrayBuffer(data);
		if (info.more)
			return;
		const text = this.#textPiece;
		this.#textPiece = "";
		let message;
		try {
			message = JSON.parse(text);
		}
		catch {
			trace(`이상한 제어 메시지 무시: ${text}\n`);
			return;
		}
		this.#options.onMessage(message);
	}

	// 닫기 프레임(opcode 8)에는 코드와 이유가 들어 있다. 연결이 실제로 끊길 때 쓴다.
	#onControl(ws, opcode, data) {
		if ((ws !== this.#ws) || (8 !== opcode))
			return;
		const bytes = new Uint8Array(data);
		const code = (bytes.length >= 2) ? ((bytes[0] << 8) | bytes[1]) : 0;
		const reason = (bytes.length > 2) ? String.fromArrayBuffer(data.slice(2)) : "";
		this.#closeInfo = { code, reason };
		trace(`서버가 연결을 닫음: ${code} ${reason}\n`);
	}

	#lost(ws) {
		if (ws !== this.#ws)
			return;		// 이미 정리한 옛 연결
		Timer.clear(this.#connectTimer);
		this.#connectTimer = undefined;
		this.#ws = undefined;
		const wasReady = this.#ready;
		this.#open = this.#ready = false;
		this.#writable = 0;
		this.#textQueue = [];
		this.#textPiece = "";

		const close = this.#closeInfo;
		this.#closeInfo = undefined;
		if (close && (close.code === CLOSE_NORMAL) && (close.reason === "replaced") && !RECONNECT_WHEN_REPLACED)
			this.stopReason = "replaced";
		else if (close && (close.code === CLOSE_POLICY) && !RECONNECT_WHEN_REJECTED)
			this.stopReason = "rejected";

		this.#options.onLost(wasReady);
		if (this.stopReason)
			this.#options.onStopped(this.stopReason);
		else
			this.#scheduleRetry();
	}

	#scheduleRetry() {
		const delay = this.#retryMs;
		this.#retryMs = Math.min(this.#retryMs * 2, RETRY_MAX_MS);
		trace(`${delay / 1000}초 뒤 다시 접속\n`);
		this.#options.onRetry(delay);
		this.#retryTimer = Timer.set(() => this.#connect(), delay);
	}
}
