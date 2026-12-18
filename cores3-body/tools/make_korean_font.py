# SPDX-License-Identifier: Apache-2.0
"""화면용 한글 비트맵 글꼴을 만든다 (BMFont 바이너리 .fnt + .png).

왜 필요한가: Moddable 기본 글꼴(OpenSans)에는 한글이 없다. Moddable의 글꼴 변환 도구(fontbm)는
따로 빌드해야 해서, 대신 이 스크립트로 "펌웨어에서 실제로 쓰는 글자만" 담은 작은 글꼴을 만든다.

쓰는 법 (Pillow가 있는 파이썬으로):
    python3 tools/make_korean_font.py
펌웨어 폴더의 *.js 파일을 훑어 한글 음절과 문장 부호(·, … 처럼 ASCII가 아닌 글자)를 모으고,
ASCII 글자와 합쳐 assets/ 아래에 크기별 글꼴을 쓴다.
화면 문구에 새 한글을 넣었다면 이 스크립트를 다시 돌려야 그 글자가 보인다.

원본 글꼴: Moddable 저장소에 들어 있는 Noto Sans KR (SIL Open Font License).
"""

import re
import struct
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

FIRMWARE_DIR = Path(__file__).resolve().parent.parent
ASSETS_DIR = FIRMWARE_DIR / "assets"
DEFAULT_FONT = Path.home() / "Projects/moddable/contributed/first-run-moddable-four/fonts/NotoSansKR-Regular.otf"
SIZES = (20,)  # 번역 자막용 전체 한글. 32px는 기존 부분집합을 유지한다 (덮어쓰지 않음)
ATLAS_WIDTH = 512
PADDING = 1


def collect_characters() -> list[str]:
    hangul: set[str] = set()
    for source in FIRMWARE_DIR.glob("*.js"):
        text = source.read_text(encoding="utf-8")
        # 주석은 빼고 문자열("...", `...`) 안의 한글만 모은다. 글꼴이 작아진다.
        text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
        text = re.sub(r"//[^\n]*", "", text)
        for literal in re.findall(r'"[^"\n]*"|`[^`\n]*`', text):
            # ASCII가 아닌 글자는 모두 모은다 (한글 음절 + "연결됨 · 듣는 중"의 가운뎃점, "연결 중…"의 말줄임표)
            hangul.update(ch for ch in literal if ord(ch) > 126)
    ascii_chars = {chr(c) for c in range(32, 127)}
    # 번역 자막은 어떤 음절이 올지 모르므로 한글 음절 전체(U+AC00~U+D7A3)를 담는다.
    all_hangul = {chr(c) for c in range(0xAC00, 0xD7A4)}
    return sorted(ascii_chars | hangul | all_hangul | {"·", "…"}, key=ord)


def build(font_path: Path, size: int, chars: list[str]) -> None:
    font = ImageFont.truetype(str(font_path), size)
    ascent, descent = font.getmetrics()
    glyphs = []
    for ch in chars:
        left, top, right, bottom = font.getbbox(ch, anchor="ls")
        width, height = max(0, right - left), max(0, bottom - top)
        glyphs.append(
            {"ch": ch, "left": left, "top": top, "w": width, "h": height, "adv": round(font.getlength(ch))}
        )

    # 줄 단위로 텍스처에 배치
    x = y = row_h = 0
    for g in glyphs:
        if x + g["w"] + PADDING > ATLAS_WIDTH:
            x, y, row_h = 0, y + row_h + PADDING, 0
        g["x"], g["y"] = x, y
        x += g["w"] + PADDING
        row_h = max(row_h, g["h"])
    atlas_h = y + row_h + PADDING

    alpha = Image.new("L", (ATLAS_WIDTH, atlas_h), 0)
    draw = ImageDraw.Draw(alpha)
    for g in glyphs:
        if g["w"] and g["h"]:
            draw.text((g["x"] - g["left"], g["y"] - g["top"]), g["ch"], font=font, fill=255, anchor="ls")
    image = Image.new("RGBA", (ATLAS_WIDTH, atlas_h), (0, 0, 0, 0))
    image.putalpha(alpha)

    name = f"Korean-{size}"
    image.save(ASSETS_DIR / f"{name}.png")

    def block(kind: int, data: bytes) -> bytes:
        return struct.pack("<BI", kind, len(data)) + data

    info = struct.pack("<hBBHBBBBBBBB", size, 0, 0, 100, 1, 0, 0, 0, 0, 0, 0, 0) + b"Korean\0"
    common = struct.pack("<HHHHHBBBBB", ascent + descent, ascent, ATLAS_WIDTH, atlas_h, 1, 0, 0, 4, 4, 4)
    pages = f"{name}.png\0".encode()
    char_data = b"".join(
        struct.pack(
            "<IHHHHhhhBB", ord(g["ch"]), g["x"], g["y"], g["w"], g["h"], g["left"], ascent + g["top"], g["adv"], 0, 15
        )
        for g in glyphs
    )
    fnt = b"BMF\x03" + block(1, info) + block(2, common) + block(3, pages) + block(4, char_data) + block(5, b"")
    (ASSETS_DIR / f"{name}.fnt").write_bytes(fnt)
    print(f"{name}: {len(glyphs)} glyphs, atlas {ATLAS_WIDTH}x{atlas_h}")


def main() -> None:
    font_path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_FONT
    ASSETS_DIR.mkdir(exist_ok=True)
    chars = collect_characters()
    for size in SIZES:
        build(font_path, size, chars)


if __name__ == "__main__":
    main()
