// SPDX-License-Identifier: Apache-2.0
// WAV 파일 읽기·쓰기. 계약(2.5절)의 소리 형식인 16 kHz 모노 16비트만 다룬다.
// 변환 기능을 일부러 넣지 않았다: 맥(앱)도 아무것도 변환하지 않으므로(2.5절),
// 형식이 다르면 조용히 고치지 말고 바로 알려 주는 편이 디버깅에 낫다.

import fs from "node:fs";

export const SAMPLE_RATE_HZ = 16000;
const CHANNELS = 1;
const BITS_PER_SAMPLE = 16;

// WAV 파일에서 PCM 바이트(헤더를 뺀 소리 데이터)만 꺼낸다.
// 헤더 길이를 44바이트로 가정하지 않고 청크를 하나씩 훑는 이유:
// 녹음 프로그램마다 "LIST" 같은 덤 청크를 끼워 넣어서 data 위치가 달라진다.
export function readPcm16kMono(path) {
  const buf = fs.readFileSync(path);
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error(`${path}: WAV 파일이 아니다 (RIFF/WAVE 머리말 없음)`);
  }
  let fmt = null;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt ") {
      fmt = {
        format: buf.readUInt16LE(body), // 1 = 압축 없는 PCM
        channels: buf.readUInt16LE(body + 2),
        rate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      if (!fmt) throw new Error(`${path}: fmt 청크보다 data 청크가 먼저 나왔다`);
      const ok =
        fmt.format === 1 && fmt.channels === CHANNELS && fmt.rate === SAMPLE_RATE_HZ && fmt.bits === BITS_PER_SAMPLE;
      if (!ok) {
        throw new Error(
          `${path}: ${fmt.rate} Hz, ${fmt.channels}채널, ${fmt.bits}비트 (형식 ${fmt.format}). ` +
            `16000 Hz 모노 16비트 PCM이어야 한다. 예: afconvert -f WAVE -d LEI16@16000 -c 1 in.m4a out.wav`,
        );
      }
      return buf.subarray(body, Math.min(body + size, buf.length));
    }
    offset = body + size + (size % 2); // 청크 길이가 홀수면 1바이트 덧붙임이 있다 (RIFF 규칙)
  }
  throw new Error(`${path}: data 청크를 찾지 못했다`);
}

// 받은 답 소리를 WAV로 저장한다. 맥(앱)이 보내는 것은 머리말 없는 PCM이라,
// 그대로 저장하면 재생기가 열지 못한다. 44바이트 머리말을 붙여 준다.
export function writePcm16kMono(path, pcm) {
  const header = Buffer.alloc(44);
  const byteRate = (SAMPLE_RATE_HZ * CHANNELS * BITS_PER_SAMPLE) / 8;
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // fmt 청크 길이
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(SAMPLE_RATE_HZ, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE((CHANNELS * BITS_PER_SAMPLE) / 8, 32); // 샘플 하나의 바이트 수
  header.writeUInt16LE(BITS_PER_SAMPLE, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(path, Buffer.concat([header, pcm]));
}
