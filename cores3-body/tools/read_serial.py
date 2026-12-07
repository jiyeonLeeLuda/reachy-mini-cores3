# SPDX-License-Identifier: Apache-2.0
"""CoreS3 릴리스 빌드의 trace() 출력을 USB 시리얼에서 읽어 줄 단위로 출력한다.

사용법 (pyserial이 있는 파이썬):
    ~/.platformio/penv/bin/python tools/read_serial.py [포트]
포트 기본값은 /dev/cu.usbmodem101. Ctrl+C로 끝낸다.

DTR=1, RTS=0으로 연다. 이 상태로 열면 보드를 리셋하지 않고 지금 도는 펌웨어의 출력을 그대로 읽는다.
보드가 리셋되거나 USB가 잠깐 끊기면 다시 열어서 이어 읽는다.
"""

import sys
import time

import serial

# ---- 조정값 ----
DEFAULT_PORT = "/dev/cu.usbmodem101"
BAUD = 115200
REOPEN_WAIT_S = 0.5


def open_port(port: str) -> serial.Serial:
    s = serial.Serial()
    s.port = port
    s.baudrate = BAUD
    s.timeout = 0.2
    s.dtr = True
    s.rts = False
    s.open()
    return s


def main() -> None:
    port = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_PORT
    ser = None
    pending = b""
    try:
        while True:
            if ser is None:
                try:
                    ser = open_port(port)
                except (serial.SerialException, OSError):
                    time.sleep(REOPEN_WAIT_S)
                    continue
            try:
                data = ser.read(4096)
            except (serial.SerialException, OSError):
                ser.close()
                ser = None
                time.sleep(REOPEN_WAIT_S)
                continue
            if not data:
                continue
            pending += data
            *lines, pending = pending.split(b"\n")
            for line in lines:
                print(line.rstrip(b"\r").decode("utf-8", "replace"), flush=True)
    except KeyboardInterrupt:
        pass
    finally:
        if ser is not None:
            ser.close()


if __name__ == "__main__":
    main()
