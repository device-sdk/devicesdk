#!/usr/bin/env python3
"""Print the two otadata entries (read-only).

The otadata partition holds the two 32-byte entries at offsets 0x0 and 0x1000,
not adjacent.

Usage: ota_state.py <esptool> <port> <chip> <baud>
"""
import os
import struct
import subprocess
import sys
import tempfile

esptool, port, chip, baud = sys.argv[1:5]

fd, tmp = tempfile.mkstemp(prefix="otadata.")
os.close(fd)
try:
    subprocess.run(
        [esptool, "-p", port, "-c", chip, "-b", baud,
         "read-flash", "0x11000", "0x2000", tmp],
        check=True, capture_output=True)
    with open(tmp, "rb") as fh:
        blob = fh.read()
finally:
    os.unlink(tmp)

STATES = {0: "NEW", 1: "PENDING_VERIFY", 2: "VALID", 3: "INVALID",
          4: "ABORTED", 0xFFFFFFFF: "ERASED"}


def ota_select_crc(data: bytes) -> int:
    """Reflected CRC-32, init 0, xorout 0xFFFFFFFF (IDF bootloader CRC)."""
    crc = 0
    for byte in data:
        crc ^= byte
        for _ in range(8):
            crc = (crc >> 1) ^ 0xEDB88320 if crc & 1 else crc >> 1
    return crc ^ 0xFFFFFFFF


for index in range(2):
    start = index * 0x1000
    entry = blob[start:start + 32]
    ota_seq, = struct.unpack_from("<I", entry, 0)
    state, crc = struct.unpack_from("<II", entry, 24)
    valid = crc == ota_select_crc(entry[:4]) and ota_seq != 0xFFFFFFFF
    print(f"entry {index}: seq={ota_seq} state={STATES.get(state, hex(state))} "
          f"crc_ok={valid}")
