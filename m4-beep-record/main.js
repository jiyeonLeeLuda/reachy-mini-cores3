// SPDX-License-Identifier: Apache-2.0
/*
 * M4 beep -> record test (M5Stack CoreS3, Moddable SDK)
 *
 * Checks whether the microphone still records cleanly after the speaker
 * has been used (known risk: Moddable PR #1681 / issue #1439).
 * Speaker and mic share I2S port 1 on CoreS3, so each direction is closed
 * before the other is opened (same pattern as ChatAudioIO.js).
 */

import AudioIn from "embedded:io/audio/in";
import AudioOut from "embedded:io/audio/out";
import Timer from "timer";
import Poco from "commodetto/Poco";
import parseBMF from "commodetto/parseBMF";
import Resource from "Resource";

// ---- tuning constants ----
const ROUNDS = 10;               // beep->record cycles
const PASS_CRITERION = 10;       // clean takes needed to pass (proposed value)
const SAMPLE_RATE = 16000;       // Hz, both directions (design mitigation)
const BEEP_HZ = 1000;            // beep tone
const BEEP_MS = 300;             // beep length
const BEEP_AMPLITUDE = 8000;     // int16 peak of the beep (max 32767)
const BEEP_DRAIN_MS = 150;       // wait after last write so the DMA can finish
const RECORD_MS = 1000;          // recording length
const MIC_SETTLE_MS = 200;        // discard this much audio after mic start (ChatAudioIO uses 500)
const RECORD_TIMEOUT_MS = 3000;  // give up if the mic delivers nothing in time
const GAP_MS = 300;              // pause between steps
const STUCK_RUN = 50;            // a run of identical samples longer than this counts as "stuck"
const STUCK_MAX_RATIO = 0.5;     // stuck samples / total above this -> corrupted
const RMS_RATIO_MAX = 4;         // RMS more than 4x (or less than 1/4) of the first clean take -> corrupted
const RMS_MIN = 1;               // RMS below this is treated as dead silence
const HEAD_MS = 100;             // trace-only: stats of the first 100 ms vs the rest (startup spike check)

// trace-only timing (ms, Date.now()): speaker closed, mic object created, first mic data
const timing = { speakerClosed: 0, micOpened: 0, firstData: 0 };

// ---- screen ----
const render = new Poco(screen, { displayListLength: 8192 });
const font = parseBMF(new Resource("OpenSans-Regular-16.bf4"));
const black = render.makeColor(0, 0, 0);
const white = render.makeColor(255, 255, 255);
const green = render.makeColor(0, 220, 0);
const red = render.makeColor(255, 60, 60);
const lines = [];

function show(text, color = white) {
	lines.push({ text, color });
	const lineHeight = font.height;
	const maxLines = Math.floor(render.height / lineHeight);
	while (lines.length > maxLines)
		lines.splice(1, 1);			// keep the title line, scroll the rest
	render.begin();
	render.fillRectangle(black, 0, 0, render.width, render.height);
	lines.forEach((line, i) => render.drawText(line.text, font, line.color, 2, i * lineHeight, render.width - 4));
	render.end();
}

function log(text, color) {
	trace(text + "\n");
	show(text, color);
}

function sleep(ms) {
	return new Promise(resolve => Timer.set(resolve, ms));
}

// ---- speaker ----
function makeBeep() {
	const count = Math.round(SAMPLE_RATE * BEEP_MS / 1000);
	const samples = new Int16Array(count);
	for (let i = 0; i < count; i++)
		samples[i] = Math.round(BEEP_AMPLITUDE * Math.sin(2 * Math.PI * BEEP_HZ * i / SAMPLE_RATE));
	return new Uint8Array(samples.buffer);
}

function playBeep(bytes) {
	return new Promise(resolve => {
		let position = 0;
		let finished = false;
		const out = new AudioOut({
			sampleRate: SAMPLE_RATE,
			channels: 1,
			bitsPerSample: 16,
			onWritable(size) {
				if (finished)
					return;
				let use = bytes.byteLength - position;
				if (use > size)
					use = size;
				if (use > 0) {
					this.write(bytes.subarray(position, position + use));
					position += use;
				}
				if (position >= bytes.byteLength) {
					finished = true;
					Timer.set(() => {
						out.stop();
						out.close();
						timing.speakerClosed = Date.now();
						resolve();
					}, BEEP_DRAIN_MS);
				}
			}
		});
		out.start();
	});
}

// ---- microphone ----
function record() {
	return new Promise(resolve => {
		const total = Math.round(SAMPLE_RATE * RECORD_MS / 1000);
		const samples = new Int16Array(total);
		const bytes = new Uint8Array(samples.buffer);
		let offset = 0;
		let done = false;
		const settleUntil = Date.now() + MIC_SETTLE_MS;
		let timer;
		timing.firstData = 0;
		timing.micOpened = Date.now();
		const mic = new AudioIn({
			sampleRate: SAMPLE_RATE,
			channels: 1,
			bitsPerSample: 16,
			onReadable(size) {
				if (done)
					return;
				if (!timing.firstData)
					timing.firstData = Date.now();
				if (Date.now() < settleUntil) {
					this.read();		// drop everything available
					return;
				}
				let use = bytes.byteLength - offset;
				if (use > size)
					use = size;
				use &= ~1;
				if (use > 0) {
					this.read(bytes.subarray(offset, offset + use));
					offset += use;
				}
				if (offset >= bytes.byteLength)
					finish();
			}
		});
		function finish() {
			if (done)
				return;
			done = true;
			Timer.clear(timer);
			mic.close();
			resolve(samples.subarray(0, offset >> 1));
		}
		timer = Timer.set(finish, MIC_SETTLE_MS + RECORD_MS + RECORD_TIMEOUT_MS);
		mic.start();
	});
}

// ---- analysis ----
function analyze(samples) {
	const n = samples.length;
	let sumSquares = 0, peak = 0, zeros = 0, stuck = 0;
	let min = 32767, max = -32768;
	let run = 1;
	for (let i = 0; i < n; i++) {
		const v = samples[i];
		sumSquares += v * v;
		const a = v < 0 ? -v : v;
		if (a > peak) peak = a;
		if (v < min) min = v;
		if (v > max) max = v;
		if (v === 0) zeros++;
		if (i > 0 && v === samples[i - 1])
			run++;
		else {
			if (run > STUCK_RUN) stuck += run;
			run = 1;
		}
	}
	if (n && run > STUCK_RUN) stuck += run;
	const rms = n ? Math.sqrt(sumSquares / n) : 0;
	return { n, rms, peak, zeros, stuck, constant: n > 0 && min === max };
}

function judge(stats, expected, referenceRms) {
	const reasons = [];
	if (stats.n < expected) reasons.push("short");
	if (stats.n > 0 && stats.zeros === stats.n) reasons.push("all-zero");
	else if (stats.constant) reasons.push("constant");
	if (stats.n > 0 && stats.stuck / stats.n > STUCK_MAX_RATIO) reasons.push("stuck");
	if (stats.rms < RMS_MIN) reasons.push("silent");
	if (referenceRms !== undefined && referenceRms > 0) {
		const ratio = stats.rms / referenceRms;
		if (ratio > RMS_RATIO_MAX) reasons.push("rms-high");
		if (ratio < 1 / RMS_RATIO_MAX) reasons.push("rms-low");
	}
	return reasons;
}

// ---- main ----
async function main() {
	trace("beep→record test\n");
	show("beep->record test");
	const beep = makeBeep();
	const expected = Math.round(SAMPLE_RATE * RECORD_MS / 1000);
	let referenceRms;
	let clean = 0;
	for (let round = 1; round <= ROUNDS; round++) {
		await playBeep(beep);
		await sleep(GAP_MS);
		const samples = await record();
		const stats = analyze(samples);
		const reasons = judge(stats, expected, referenceRms);
		const ok = reasons.length === 0;
		const headCount = Math.round(SAMPLE_RATE * HEAD_MS / 1000);
		const head = analyze(samples.subarray(0, headCount));
		const rest = analyze(samples.subarray(headCount));
		const seg = Math.round(SAMPLE_RATE * 50 / 1000), segPeaks = [];
		for (let i = 0; i < samples.length; i += seg)
			segPeaks.push(analyze(samples.subarray(i, i + seg)).peak);
		let lastBig = -1;
		for (let i = 0; i < samples.length; i++)
			if (samples[i] >= 1000 || samples[i] <= -1000) lastBig = i;
		trace(`  last |v|>=1000 at sample ${lastBig} (${(lastBig / SAMPLE_RATE * 1000).toFixed(1)} ms); first 8: ${Array.from(samples.subarray(0, 8)).join(",")}\n`);
		trace(`  pk/50ms #${round}: ${segPeaks.join(" ")}\n`);
		trace(`  timing #${round}: spkClose->micOpen=${timing.micOpened - timing.speakerClosed} micOpen->firstData=${timing.firstData - timing.micOpened} spkClose->firstData=${timing.firstData - timing.speakerClosed} ms\n`);
		trace(`  head${HEAD_MS}ms #${round}: rms=${head.rms.toFixed(0)} pk=${head.peak} z=${head.zeros} st=${head.stuck} | rest: rms=${rest.rms.toFixed(0)} pk=${rest.peak} z=${rest.zeros} st=${rest.stuck}\n`);
		if (ok) {
			clean++;
			if (referenceRms === undefined)
				referenceRms = stats.rms;
		}
		log(`#${round} rms=${stats.rms.toFixed(0)} pk=${stats.peak} z=${stats.zeros} st=${stats.stuck} ${ok ? "ok" : "BAD " + reasons.join(",")}`, ok ? green : red);
		await sleep(GAP_MS);
	}
	const pass = clean >= PASS_CRITERION;
	log(`${clean}/${ROUNDS} clean ${pass ? "PASS" : "FAIL"}`, pass ? green : red);
}

main().catch(e => log("error: " + e, red));
