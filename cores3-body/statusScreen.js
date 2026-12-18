// SPDX-License-Identifier: Apache-2.0
/*
 * statusScreen.js — 화면 나누기, 아래 상태 줄, 얼굴 위에 잠깐 겹치는 알림 (320×240)
 *
 *   ┌──────────────────────────────┐
 *   │      ●                 ●     │
 *   │                              │  ← 얼굴 (face.js가 그린다. 0 ~ LINE_TOP)
 *   │           ▬▬▬▬▬▬             │
 *   │      연결됨 · 듣는 중         │  ← 아래 상태 줄 한 줄 (한글 20px)
 *   └──────────────────────────────┘
 *
 * 소리 크기("소리 N/9" + 칸 막대)와 오류는 얼굴 가운데에 테두리 있는 판으로 잠깐 겹쳐 보인다.
 * 언제 걷어 내고 얼굴을 다시 그릴지는 main.js가 정한다 (face.pause()/resume()).
 *
 * 한글 글꼴은 tools/make_korean_font.py가 이 폴더의 *.js에 나온 한글만 모아 만든다.
 * 여기에 새 한글 문구를 넣으면 그 스크립트를 다시 돌려야 글자가 보인다.
 */

import Poco from "commodetto/Poco";
import parseBMF from "commodetto/parseBMF";
import Resource from "Resource";

// ---- 조정값 ----
const LINE_PAD = 4;			// 아래 상태 줄 글자 위아래 여백
const PANEL_W = 316;		// 겹쳐 보이는 알림 판 크기 (가장 긴 작은 줄 "host와 token을…"이 약 295px)
const PANEL_H = 110;
const PANEL_BORDER = 3;		// 판 테두리 두께 (알림 색으로 칠한다)
const DETAIL_GAP = 10;		// 판 안 큰 줄과 작은 줄 사이
const BAR_CELL_W = 22;		// 소리 크기 막대 한 칸의 너비
const BAR_CELL_H = 20;		// 소리 크기 막대 높이
const BAR_GAP = 4;			// 칸 사이
const CAPTION_PAD = 8;      // 자막공간 여백
const CAPTION_VISIBLE_LINES = 7;	// 한 화면에 보이는 자막 줄 수. 넘으면 전체 줄을 보관하고 드래그로 스크롤한다
const MUTED_MIC_W = 28;     // 재생 중 마이크 묵음 아이콘 크기 (아래 상태 줄 오른쪽)
const MUTED_MIC_H = 32;

// 그리기 명령을 모아 두는 공간. 2048이면 한글 글꼴 줄 몇 개만 그려도 "display list overflow"로
// 멈춘다(m4-beep-record에서 글자 줄 약 6개일 때 실측). 얼굴 전체 그리기는 눈 줄(눈마다 반지름×2개)과
// 입 몇 개라 1~2 KB 안팎이고, 알림 판은 글자 줄 두 개다. 한 번의 begin~end에 둘이 같이 들어가지
// 않으므로 8192면 넉넉하다.
const render = new Poco(screen, { displayListLength: 8192 });
const titleFont = parseBMF(new Resource("Korean-32.bf4"));
const lineFont = parseBMF(new Resource("Korean-20.bf4"));
const background = render.makeColor(0, 0, 0);
const detailColor = render.makeColor(220, 220, 220);
const barOnColor = render.makeColor(90, 160, 255);
const barOffColor = render.makeColor(60, 60, 60);

export const colors = {
	white: render.makeColor(255, 255, 255),
	green: render.makeColor(60, 220, 90),
	blue: render.makeColor(90, 160, 255),
	yellow: render.makeColor(255, 210, 60),
	red: render.makeColor(255, 80, 80),
	gray: render.makeColor(140, 140, 140),
};

const lineHeight = lineFont.height + (2 * LINE_PAD);
export const LINE_TOP = render.height - lineHeight;	// 얼굴은 0 ~ LINE_TOP을 쓴다
export { render };

let shownLine = { text: "", color: undefined };
let mutedMicShown = false;
let captionText = "";			// 지금 자막 원문 (이어지는 청크인지 가릴 때 쓴다)
let captionLines = [];			// 자막 전체 줄. 7줄을 넘어도 버리지 않는다
let captionScrollLine = 0;		// 보이는 첫 줄 번호 (0 = 맨 위)
let captionDragRemainder = 0;	// 한 줄 높이만큼 끌기 전까지 모으는 드래그 픽셀

// 아래 상태 줄. 바뀐 것이 없으면 다시 그리지 않는다 (줄 칸만 보내므로 빠르다).
// 상태 줄을 다시 그릴 때도 묵음 아이콘은 위에 다시 얹는다.
export function showLine(text, color) {
	if ((text === shownLine.text) && (color === shownLine.color))
		return;
	shownLine = { text, color };
	render.begin(0, LINE_TOP, render.width, lineHeight);
	render.fillRectangle(background, 0, LINE_TOP, render.width, lineHeight);
	drawCentered(text, lineFont, color, LINE_TOP + LINE_PAD);
	if (mutedMicShown)
		drawMutedMic();
	render.end();
}

// 영어 음성 재생 중 화면 하단 오른쪽 마이크 묵음 아이콘(빗금). 앱의 translation_wait가 정한다.
export function showMutedMic(show) {
	if (show === mutedMicShown)
		return;
	mutedMicShown = show;
	const x = render.width - MUTED_MIC_W - 4;
	const y = LINE_TOP + Math.max(0, (lineHeight - MUTED_MIC_H) >> 1);
	render.begin(x, y, MUTED_MIC_W, MUTED_MIC_H);
	render.fillRectangle(background, x, y, MUTED_MIC_W, MUTED_MIC_H);
	if (show)
		drawMutedMic();
	else if (shownLine.text)
		drawCentered(shownLine.text, lineFont, shownLine.color, LINE_TOP + LINE_PAD);
	render.end();
}

// begin~end 안에서만 부른다. Poco 네모만으로 마이크 모양과 빨간 빗금을 그린다.
function drawMutedMic() {
	const x = render.width - MUTED_MIC_W - 4;
	const y = LINE_TOP + Math.max(0, (lineHeight - MUTED_MIC_H) >> 1);
	const white = colors.white;
	render.fillRectangle(white, x + 11, y + 2, 6, 13);       // 마이크 몸통
	render.fillRectangle(white, x + 7, y + 8, 2, 8);         // 받침 왼쪽
	render.fillRectangle(white, x + 19, y + 8, 2, 8);        // 받침 오른쪽
	render.fillRectangle(white, x + 9, y + 16, 10, 2);       // 받침 아래
	render.fillRectangle(white, x + 13, y + 18, 2, 6);       // 기둥
	render.fillRectangle(white, x + 8, y + 24, 12, 2);       // 바닥
	for (let i = 0; i <= 18; i += 2)                          // 빗금
		render.fillRectangle(colors.red, x + 4 + i, y + 3 + i, 3, 3);
}

// 오류 알림: 판 안에 큰 줄 + 작은 줄.
export function showAlert(title, color, detail = "") {
	const top = beginPanel(color);
	drawCentered(title, titleFont, color, top);
	drawCentered(detail, lineFont, detailColor, top + titleFont.height + DETAIL_GAP);
	render.end();
}

// 소리 크기: 판 안에 "소리 N/M", 그 아래에 칸 막대.
export function showVolume(level, levels) {
	const top = beginPanel(colors.white);
	drawCentered(`소리 ${level}/${levels}`, titleFont, colors.white, top);
	const barWidth = (levels * BAR_CELL_W) + ((levels - 1) * BAR_GAP);
	let x = Math.max(0, (render.width - barWidth) >> 1);
	const y = top + titleFont.height + DETAIL_GAP;
	for (let i = 1; i <= levels; i++) {
		render.fillRectangle((i <= level) ? barOnColor : barOffColor, x, y, BAR_CELL_W, BAR_CELL_H);
		x += BAR_CELL_W + BAR_GAP;
	}
	render.end();
}

// 얼굴 칸 가운데에 판을 그리기 시작한다. 판 칸만 보낸다. 돌려주는 값 = 판 안 첫 줄의 y.
function beginPanel(borderColor) {
	const w = Math.min(PANEL_W, render.width);
	const h = Math.min(PANEL_H, LINE_TOP);
	const x = (render.width - w) >> 1;
	const y = (LINE_TOP - h) >> 1;
	render.begin(x, y, w, h);
	render.fillRectangle(borderColor, x, y, w, h);
	render.fillRectangle(background, x + PANEL_BORDER, y + PANEL_BORDER, w - (2 * PANEL_BORDER), h - (2 * PANEL_BORDER));
	const contentH = titleFont.height + DETAIL_GAP + lineFont.height;
	return y + ((h - contentH) >> 1);
}

export function setDisplayText(text) {
	const maxWidth = render.width - CAPTION_PAD * 2;
	const fits = (value) => render.getTextWidth(value, lineFont) < maxWidth;
	let line = "";
	let lines = [];
	for (const word of text.split(" ")) {
		const candidate = line ? line + " " + word : word;
		if (!fits(candidate)) {
			const isLongWord = !fits(word);
			if (isLongWord) {
				if (line) {
					lines.push(line);
				}
				let longWordLine = "";
				for (const char of word) {
					const candidateChar = longWordLine + char;
					if (!fits(candidateChar)) {
						lines.push(longWordLine);
						longWordLine = char;
					} else {
						longWordLine = candidateChar;
					}
				}
				line = longWordLine;
			} else {		
			lines.push(line);
			line = word;
			}
		}else{
			line = candidate;
		}
	}
	lines.push(line)

	// 전체 줄을 보관한다. 맨 아래를 보고 있었거나 새 자막이면 맨 아래(최신 줄)로 맞추고,
	// 위로 올려 읽는 중에 같은 자막이 이어져 오면 보던 자리를 지킨다.
	const wasAtBottom = captionScrollLine >= maxCaptionScrollLine();
	const isExtension = (captionText !== "") && text.startsWith(captionText);
	captionText = text;
	captionLines = lines;
	captionScrollLine = (wasAtBottom || !isExtension)
		? maxCaptionScrollLine()
		: Math.min(captionScrollLine, maxCaptionScrollLine());
	captionDragRemainder = 0;
	drawCaption();
}

function maxCaptionScrollLine() {
	return Math.max(0, captionLines.length - CAPTION_VISIBLE_LINES);
}

// 손가락 드래그(dy 픽셀, 아래로 끌면 +)로 자막을 스크롤한다. 아래로 끌면 앞줄이, 위로 끌면 뒷줄이 보인다.
// 한 줄 높이만큼 끌 때마다 한 줄씩 움직인다. 움직였으면 true.
export function scrollDisplayText(dy) {
	const maxScroll = maxCaptionScrollLine();
	if (maxScroll === 0)
		return false;
	captionDragRemainder += dy;
	let next = captionScrollLine;
	while (captionDragRemainder >= lineFont.height) {
		next--;
		captionDragRemainder -= lineFont.height;
	}
	while (captionDragRemainder <= -lineFont.height) {
		next++;
		captionDragRemainder += lineFont.height;
	}
	next = Math.max(0, Math.min(maxScroll, next));
	if ((next === 0) || (next === maxScroll))
		captionDragRemainder = 0;	// 끝에 닿으면 남은 드래그를 버려 반대 방향이 바로 먹게 한다
	if (next === captionScrollLine)
		return false;
	captionScrollLine = next;
	drawCaption();
	return true;
}

function drawCaption() {
	const visible = Math.min(CAPTION_VISIBLE_LINES, captionLines.length);
	const totalHeight = visible * lineFont.height;
	const startY = (LINE_TOP - totalHeight) / 2;
	render.begin(0, 0, render.width, LINE_TOP);
	render.fillRectangle(background, 0, 0, render.width, LINE_TOP);
	for (let index = 0; index < visible; index++)
		drawCentered(captionLines[captionScrollLine + index], lineFont, colors.white, startY + (index * lineFont.height));
	if (captionLines.length > CAPTION_VISIBLE_LINES) {
		// 오른쪽 스크롤 막대: 지금 어디를 보고 있는지, 더 있는지 알려 준다.
		const trackH = LINE_TOP - 8;
		const thumbH = Math.max(18, Math.floor(trackH * CAPTION_VISIBLE_LINES / captionLines.length));
		const thumbY = 4 + Math.floor((trackH - thumbH) * captionScrollLine / maxCaptionScrollLine());
		render.fillRectangle(colors.gray, render.width - 5, 4, 3, trackH);
		render.fillRectangle(colors.white, render.width - 5, thumbY, 3, thumbH);
	}
	render.end();
}

function drawCentered(text, font, color, y) {
	if (!text)
		return;
	const width = render.getTextWidth(text, font);
	const x = Math.max(0, (render.width - width) >> 1);
	render.drawText(text, font, color, x, y, render.width);
}
