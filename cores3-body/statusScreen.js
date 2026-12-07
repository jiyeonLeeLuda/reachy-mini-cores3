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

// 아래 상태 줄. 바뀐 것이 없으면 다시 그리지 않는다 (줄 칸만 보내므로 빠르다).
export function showLine(text, color) {
	if ((text === shownLine.text) && (color === shownLine.color))
		return;
	shownLine = { text, color };
	render.begin(0, LINE_TOP, render.width, lineHeight);
	render.fillRectangle(background, 0, LINE_TOP, render.width, lineHeight);
	drawCentered(text, lineFont, color, LINE_TOP + LINE_PAD);
	render.end();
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

function drawCentered(text, font, color, y) {
	if (!text)
		return;
	const width = render.getTextWidth(text, font);
	const x = Math.max(0, (render.width - width) >> 1);
	render.drawText(text, font, color, x, y, render.width);
}
