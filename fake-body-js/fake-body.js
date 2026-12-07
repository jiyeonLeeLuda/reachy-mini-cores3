// SPDX-License-Identifier: Apache-2.0
// 가짜 몸체 (M3b): 진짜 CoreS3 대신 맥미니 앱의 /body WebSocket에 붙어서
// 원격 몸체 계약 v1(설계 문서 2.4~2.9절)을 그대로 말한다.
// 목적은 두 가지다. (1) 펌웨어를 쓰기 전에 계약을 손으로 확인한다.
// (2) 나중에 CoreS3 펌웨어(같은 JavaScript)를 짤 때 이 파일을 뼈대로 읽는다.
//
// 실행: node fake-body.js --host 127.0.0.1 --port 7860 --token <토큰> [--name fakejs] [--wav 파일.wav] [--mic]

import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import WebSocket from "ws";
import { readPcm16kMono, writePcm16kMono } from "./wav.js";

// ---------------------------------------------------------------------------
// 튜닝 상수 — 실험할 때는 여기만 바꾼다
// ---------------------------------------------------------------------------
const CONTRACT_VERSION = 1; // 서버가 이 숫자가 아니면 1008로 끊는다 (2.4절)
const BODY_PATH = "/body";
const FRAME_MS = 20; // 프레임 하나의 길이 (2.5절)
const FRAME_BYTES = 640; // 16 kHz × 0.02 s × 2바이트 = 640. 바꿔 보기 실험 3번 대상
const RECONNECT_FIRST_MS = 1000; // 끊긴 뒤 첫 재시도까지 (2.9절)
const RECONNECT_MAX_MS = 10000; // 재시도 간격은 두 배씩 늘되 여기서 멈춘다 (2.9절)
const MUTE_MIC_WHILE_PLAYING = true; // CoreS3는 스피커를 켜면 마이크를 못 쓴다 (2.8절). 폰 몸체라면 false
const RECONNECT_WHEN_REPLACED = false; // 아래 onClose의 설명 참고
const ANSWERS_DIR = "answers";

// ---------------------------------------------------------------------------
// 명령줄
// ---------------------------------------------------------------------------
const { values: args } = parseArgs({
  options: {
    host: { type: "string", default: "127.0.0.1" },
    port: { type: "string", default: "7860" },
    token: { type: "string" },
    name: { type: "string", default: "fakejs" },
    wav: { type: "string" },
    mic: { type: "boolean", default: false },
  },
});

// 토큰을 환경변수로도 받는 이유: 명령줄 인자는 `ps`나 셸 기록에 남는다.
const TOKEN = args.token ?? process.env.REMOTE_BODY_TOKEN ?? "";
if (!TOKEN) {
  console.error("토큰이 없다. --token 또는 환경변수 REMOTE_BODY_TOKEN을 준다.");
  process.exit(2);
}
if (args.mic) {
  // 진짜 마이크는 sox(rec) 같은 외부 프로그램 없이는 Node만으로 열 수 없다.
  // 이 프로젝트는 네이티브 의존성을 늘리지 않기로 했으므로 기능을 비워 둔다. README 참고.
  console.error("--mic는 아직 없다 (sox가 없어 건너뜀). --wav로 녹음 파일을 마이크 대신 쓴다.");
  process.exit(2);
}
const URL = `ws://${args.host}:${args.port}${BODY_PATH}`;
const wavPcm = args.wav ? readPcm16kMono(args.wav) : null;
const HAS_AFPLAY = spawnSync("which", ["afplay"]).status === 0;

// ---------------------------------------------------------------------------
// 타임라인 출력 — 시작 후 경과 초를 앞에 붙여 "언제 무엇이" 오갔는지 한눈에 본다
// ---------------------------------------------------------------------------
const t0 = Date.now();
function log(message) {
  const s = ((Date.now() - t0) / 1000).toFixed(3).padStart(8);
  console.log(`[${s}s] ${message}`);
}
const beep = () => process.stdout.write("\x07"); // 진짜 몸체의 "뚜뚜"/"띵"을 터미널 벨로 흉내

// ---------------------------------------------------------------------------
// 몸체 상태 — 연결이 바뀌어도 유지되는 것과 연결마다 새로 시작하는 것을 나눠 둔다
// ---------------------------------------------------------------------------
let ws = null;
let listening = true; // 듣기 스위치. 재접속해도 기억한다 (2.7절: 전원을 껐다 켜도 기억)
let reconnectDelay = RECONNECT_FIRST_MS;
let wasDisconnected = false; // 재접속 성공 때 "띵"을 낼지 정하려고
let quitting = false;

let playing = false; // play_start ~ play_end
let speakerBusy = false; // play_start ~ play_done (반이중: 이 동안 마이크를 보내지 않는다)
let answerChunks = [];
let answerBytes = 0;
let answerCount = 0;
let playStartAt = 0;
let playEndAt = 0;
let player = null; // afplay 프로세스
let skipNextPlayDone = false; // d 키

// WAV "마이크"의 재생 위치
let wavOffset = null; // null이면 아직 시작 전 또는 끝남
let wavLastFrameAt = null; // 발화가 끝난 시각 — 지연 KPI(말 끝 → 답 시작)의 출발점

// ---------------------------------------------------------------------------
// 접속과 인증 (2.4절)
// ---------------------------------------------------------------------------
function connect() {
  log(`접속 시도 ${URL}`);
  ws = new WebSocket(URL);
  ws.binaryType = "nodebuffer";

  ws.on("open", () => {
    log("연결됨");
    // 서버는 2초 안에 hello가 없으면 끊는다. 그래서 열리자마자 보낸다.
    sendJson({ type: "hello", token: TOKEN, name: args.name, version: CONTRACT_VERSION });
    log(`hello 보냄 (name=${args.name}, version=${CONTRACT_VERSION})`); // 토큰은 찍지 않는다
    // listen은 hello 바로 뒤에 보낸다. 서버는 이걸 받기 전까지 "켜짐"으로 친다.
    sendListen();
  });

  ws.on("message", (data, isBinary) => (isBinary ? onAudio(data) : onControl(data.toString())));
  ws.on("close", (code, reason) => onClose(code, reason.toString()));
  ws.on("error", (err) => log(`오류: ${err.code ?? err.message}`)); // 곧 close가 따라온다
}

function sendJson(message) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

function sendListen() {
  sendJson({ type: "listen", value: listening ? "on" : "off" });
  log(`listen ${listening ? "on" : "off"} 보냄`);
}

// ---------------------------------------------------------------------------
// 끊김 처리 (2.9절)
// ---------------------------------------------------------------------------
function onClose(code, reason) {
  ws = null;
  stopPlayback(); // 스피커 버퍼를 비운다: 끊긴 답의 나머지는 다시 오지 않는다
  if (quitting) return;
  if (!wasDisconnected) beep(); // "뚜뚜"는 처음 끊길 때 한 번만. 재시도가 실패할 때는 조용히 (2.9절)
  log(`끊김 code=${code}${reason ? ` reason="${reason}"` : ""}`);

  if (code === 1008) {
    // 토큰·버전이 틀려서 거절당했다. 같은 hello로 다시 붙어도 또 거절되므로 멈춘다.
    log("앱이 hello를 거절했다. 토큰/버전을 확인하고 다시 실행한다.");
    process.exit(1);
  }
  if (reason === "replaced" && !RECONNECT_WHEN_REPLACED) {
    // 설계표(2.9절)대로면 밀려난 몸체도 "끊김"으로 보고 재접속한다. 그런데 몸체 둘이 다 살아
    // 있으면 서로를 1초마다 밀어내는 핑퐁이 된다. 진짜로는 몸체가 하나라 문제없지만,
    // 가짜 몸체 둘을 띄워 실험할 때 헷갈리지 않도록 여기서 멈춘다.
    log("다른 몸체가 자리를 가져갔다. 재접속하지 않고 끝낸다.");
    process.exit(0);
  }
  wasDisconnected = true;
  log(`${(reconnectDelay / 1000).toFixed(0)}초 뒤 재접속`);
  setTimeout(connect, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
}

// ---------------------------------------------------------------------------
// 제어 메시지 (2.6절) — 내용은 "value" 필드에 온다
// ---------------------------------------------------------------------------
function onControl(text) {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    log(`알 수 없는 텍스트 무시: ${text.slice(0, 40)}`);
    return;
  }
  switch (message.type) {
    case "state":
      // 첫 state는 "hello가 통과됐다"는 뜻이기도 하다. 그래서 재접속 간격을 여기서 되돌린다.
      // (open 때 되돌리면 토큰이 틀려 바로 끊기는 경우에도 1초 간격으로 계속 두드리게 된다.)
      reconnectDelay = RECONNECT_FIRST_MS;
      if (wasDisconnected) {
        beep(); // 재접속 성공 "띵"
        wasDisconnected = false;
      }
      log(`state ${message.value}${message.value === "awake" ? " → 이제 말해도 된다" : ""}`);
      if (wavPcm && wavOffset === null && wavLastFrameAt === null) startWav();
      break;
    case "play_start":
      onPlayStart();
      break;
    case "play_end":
      onPlayEnd();
      break;
    default:
      log(`모르는 제어 메시지 무시: ${message.type}`); // 계약이 늘어도 몸체가 죽지 않게
  }
}

// ---------------------------------------------------------------------------
// 답 소리 받기와 "재생" (2.6절 play_start/play_end/play_done, 2.8절 반이중)
// ---------------------------------------------------------------------------
function onPlayStart() {
  playing = true;
  speakerBusy = true; // CoreS3라면 여기서 마이크를 끄고 스피커를 켠다
  answerChunks = [];
  answerBytes = 0;
  playStartAt = Date.now();
  let latency = "";
  if (wavLastFrameAt !== null) {
    latency = ` (WAV 마지막 프레임 → play_start ${((playStartAt - wavLastFrameAt) / 1000).toFixed(2)}s)`;
    wavLastFrameAt = null; // 한 발화에 한 번만 잰다
  }
  log(`play_start${latency}`);
}

function onAudio(data) {
  if (!playing) {
    log(`play_start 밖에서 소리 ${data.length}B 받음 — 버림`);
    return;
  }
  answerChunks.push(data);
  answerBytes += data.length;
}

function onPlayEnd() {
  playing = false;
  playEndAt = Date.now();
  const seconds = answerBytes / 2 / 16000;
  log(`play_end 받음: ${answerBytes}B = ${seconds.toFixed(2)}s 분량, 전송 ${((playEndAt - playStartAt) / 1000).toFixed(2)}s 걸림`);

  fs.mkdirSync(ANSWERS_DIR, { recursive: true });
  answerCount += 1;
  const file = path.join(ANSWERS_DIR, `answer_${answerCount}.wav`);
  writePcm16kMono(file, Buffer.concat(answerChunks));
  answerChunks = [];
  log(`저장 ${file}`);

  // play_end는 "맥(앱)이 다 보냈다"일 뿐이다. 진짜 몸체는 스피커가 마지막 소리까지 내고,
  // 마이크를 다시 켠 뒤에야 play_done을 보낸다 (2.6절). 그래서 재생이 끝날 때까지 기다린다.
  if (HAS_AFPLAY && answerBytes > 0) {
    player = spawn("afplay", [file], { stdio: "ignore" });
    player.on("exit", () => {
      player = null;
      finishPlayback();
    });
  } else {
    // afplay가 없으면 재생 길이만큼 기다리는 것으로 흉내 낸다
    player = setTimeout(() => {
      player = null;
      finishPlayback();
    }, seconds * 1000);
  }
}

function finishPlayback() {
  if (!speakerBusy) return; // 그사이 연결이 끊겨 이미 정리됐다
  speakerBusy = false; // CoreS3라면 여기서 스피커를 끄고 마이크를 켠다
  if (skipNextPlayDone) {
    skipNextPlayDone = false;
    log("재생 끝. play_done을 일부러 안 보냄 → 앱 로그에 2초 제한 경고가 떠야 한다");
    return;
  }
  sendJson({ type: "play_done" });
  log(`play_done 보냄 (play_end 후 ${((Date.now() - playEndAt) / 1000).toFixed(2)}s)`);
}

function stopPlayback() {
  if (player?.kill) player.kill();
  else if (player) clearTimeout(player);
  player = null;
  playing = false;
  speakerBusy = false;
  answerChunks = [];
}

// ---------------------------------------------------------------------------
// 마이크 (2.5절, 2.7절) — 20ms마다 640바이트를 보낸다
// ---------------------------------------------------------------------------
const SILENCE = Buffer.alloc(FRAME_BYTES); // 0으로 채워진 무음

function startWav() {
  wavOffset = 0;
  wavLastFrameAt = null;
  log(`WAV 마이크 시작 (${path.basename(args.wav)},${(wavPcm.length / 32000).toFixed(2)}s)`);
}

// 이번 20ms에 마이크가 "들은" 소리. WAV가 끝나면 무음으로 돌아간다.
function nextMicFrame() {
  if (wavPcm === null || wavOffset === null) return SILENCE;
  const frame = Buffer.alloc(FRAME_BYTES); // 마지막 조각이 짧으면 나머지는 0으로 남는다
  wavPcm.copy(frame, 0, wavOffset, wavOffset + FRAME_BYTES);
  wavOffset += FRAME_BYTES;
  if (wavOffset >= wavPcm.length) {
    wavOffset = null;
    wavLastFrameAt = Date.now();
    log("WAV 끝 → 이후 무음. 답이 오면 지연을 잰다");
  }
  return frame;
}

// setInterval은 조금씩 늦어지며 오차가 쌓인다. 그러면 1분에 수백 ms씩 소리가 밀린다.
// 그래서 "시작 시각 + n × 20ms"를 목표로 매번 다음 타이머를 다시 맞춘다.
const micStart = Date.now();
let micTick = 0;
function micLoop() {
  // 마이크는 연결·스위치와 상관없이 계속 "듣는다" (WAV도 계속 흘러간다).
  // 스위치가 꺼졌거나 재생 중이면 보내지만 않는다 — 소리가 기기 밖으로 나가지 않는 것이 핵심 (2.7절)
  const frame = nextMicFrame();
  const canSend = ws?.readyState === WebSocket.OPEN && listening && !(MUTE_MIC_WHILE_PLAYING && speakerBusy);
  if (canSend) ws.send(frame);

  micTick += 1;
  let wait = micStart + micTick * FRAME_MS - Date.now();
  if (wait < -1000) {
    // 컴퓨터가 잠들었다 깨는 등으로 1초 넘게 밀렸으면 몰아서 보내지 말고 지금부터 다시 센다
    micTick = Math.floor((Date.now() - micStart) / FRAME_MS);
    wait = 0;
  }
  setTimeout(micLoop, Math.max(0, wait));
}

// ---------------------------------------------------------------------------
// 키보드 — CoreS3의 터치 화면 대신
// ---------------------------------------------------------------------------
function onKey(key) {
  if (key === "l") {
    listening = !listening;
    sendListen(); // 바뀔 때마다 보낸다 (2.6절). 연결이 없으면 재접속 때 보낸다
  } else if (key === "d") {
    skipNextPlayDone = true;
    log("다음 답의 play_done을 한 번 건너뛴다");
  } else if (key === "w" && wavPcm) {
    startWav();
  } else if (key === "q" || key === "\u0003") {
    quitting = true;
    log("끝냄");
    stopPlayback();
    if (ws) ws.close(1000, "bye");
    setTimeout(() => process.exit(0), 200);
  }
}

// 터미널이면 엔터 없이 한 글자씩 받는다. 파이프로 받을 때(자동 시험)도 글자마다 처리한다.
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => [...chunk].forEach(onKey));

log(`가짜 몸체 시작. 키: l=듣기 토글, d=play_done 한 번 건너뛰기, ${wavPcm ? "w=WAV 처음부터, " : ""}q=끝`);
connect();
micLoop();
