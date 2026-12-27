#!/usr/bin/env python3
"""NVS page budget for the two-slot trust store (plans/017 §10, P1b).

NVS is log-structured and page based: a 4 KB page holds 32-byte header, a
32-byte entry bitmap and 126 entries. A blob costs one BLOB_IDX entry plus one
entry per chunk plus one entry per 32 data bytes (a chunk is at most
126-1 entries = 4000 B because it cannot span pages). NVS keeps one free page
for garbage collection, which is why `used pages + 1` is compared with the
partition.

The peak is three blobs: trust_a, trust_b and the copy being written before
the old index is retired. Small keys (namespace, cfg_hash, build floor, seed
attempts) add a few entries.

Every layout has the same NVS partition.
"""
import math
import sys

PAGE = 4096
ENTRY = 32
ENTRIES_PER_PAGE = 126
CHUNK_MAX = ENTRY * (ENTRIES_PER_PAGE - 1)  # 4000 bytes
SMALL_KEYS_ENTRIES = 5  # namespace + cfg_hash + build_floor + seed_tries
NVS_PAGES = 0x8000 // PAGE


def record_size(keys, ca_bytes, cas):
    return 16 + keys * (2 + 96) + cas * (2 + ca_bytes) + 4


def blob_entries(size):
    chunks = max(1, math.ceil(size / CHUNK_MAX))
    data_entries = math.ceil(size / ENTRY)
    return 1 + chunks + data_entries


def peak(record):
    # Each of the three blobs (trust_a, trust_b and the copy being written)
    # starts at a page boundary for budgeting: NVS cannot prove that their
    # chunk tails interleave perfectly, so reserve one page per blob.
    entries = 3 * blob_entries(record) + SMALL_KEYS_ENTRIES
    blob_pages = 3 * math.ceil(blob_entries(record) / ENTRIES_PER_PAGE)
    return entries, blob_pages + 1  # + one free page for GC


def check(label, pages, record):
    entries, required = peak(record)
    print(
        f"{label}: record={record} B, peak entries={entries}, "
        f"pages={required}/{pages} (incl. 1 GC page)"
    )
    return required <= pages


sys.exit(
    0 if check("2 keys, 3 CAs x 1536", NVS_PAGES, record_size(2, 1536, 3)) else 1
)
