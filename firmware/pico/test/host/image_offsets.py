#!/usr/bin/env python3
"""Prints where the image of each slot has the values that the server writes."""

import re
import subprocess
import sys

build = sys.argv[1]
print("#pragma once\nstruct image_offsets_t {")
rows = []
for slot in "ab":
    elf = f"{build}/devicesdk-client-{slot}.elf"
    symbols = dict(
        (name, int(address, 16))
        for address, name in re.findall(
            r"^([0-9a-f]+) \w (\w+)$",
            subprocess.run(["nm", elf], capture_output=True, text=True, check=True).stdout,
            re.M,
        )
    )
    start = symbols["__flash_binary_start"]
    rows.append({n: a - start for n, a in sorted(symbols.items()) if n.startswith("image_")})
print("\n".join(f"    unsigned {name};" for name in rows[0]))
print("};\nstatic const image_offsets_t OFFSETS[2] = {")
for row in rows:
    print("    {" + ", ".join(map(str, row.values())) + "},")
print("};")
