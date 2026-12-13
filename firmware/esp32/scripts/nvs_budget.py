#!/usr/bin/env python3
"""NVS budget for the two-slot trust store (plans/017 §10, P1b).

The 4 MB layout keeps `nvs 0x6000` (24 KB) and the 8 MB layout has 0x8000
(32 KB). The trust store needs two A/B blobs; an update temporarily holds the
old and new copy. This script computes the worst case for the full store
(2 OTA keys, 3 CAs of <=1536 B) and the 4 MB profile (1 key, 2 CAs of <=1024 B)
and fails when a profile exceeds 50% of the partition.
"""
import sys

HEADER = 16
KEY_SLOT = 96
KEY_PAD = 2
CA_PAD = 2
CRC = 4
NVS_4MB = 0x6000
NVS_8MB = 0x8000

# Conservative NVS framing overhead per blob: one blob-index entry plus up to
# 64 bytes of chunk/header alignment. Real usage is lower.
BLOB_OVERHEAD = 64


def record_size(keys, ca_bytes, cas):
    body = keys * (KEY_PAD + KEY_SLOT) + cas * (CA_PAD + ca_bytes)
    return HEADER + body + CRC


def peak_bytes(record):
    # Two live blobs plus the copy being written while the old slot is still
    # in the log (three blob-sized allocations).
    return 3 * (record + BLOB_OVERHEAD)


def check(label, partition, record):
    peak = peak_bytes(record)
    pct = 100.0 * peak / partition
    status = "OK" if pct <= 50.0 else "TOO TIGHT"
    print(
        f"{label}: record={record} B, two blobs={2 * (record + BLOB_OVERHEAD)} B, "
        f"rewrite peak={peak} B ({pct:.1f}% of {partition} B) [{status}]"
    )
    return pct <= 50.0


ok = True
ok &= check("4mb profile (1 key, 2 CAs x 1024)", NVS_4MB, record_size(1, 1024, 2))
ok &= check("8mb profile (2 keys, 3 CAs x 1536)", NVS_8MB, record_size(2, 1536, 3))

# Evidence for the decision: the full store does not fit the 4 MB budget.
full_4mb = 100.0 * peak_bytes(record_size(2, 1536, 3)) / NVS_4MB
print(f"full store on 4 MB would use {full_4mb:.1f}% (rejected)")
if full_4mb <= 50.0:
    print("unexpected: full store now fits the 4 MB budget; revisit the profile")
    ok = False

sys.exit(0 if ok else 1)
