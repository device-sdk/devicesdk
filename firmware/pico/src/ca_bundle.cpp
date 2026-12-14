#include "ca_bundle.h"
#include <string.h>

size_t pico_build_ca_bundle(const char *slot0, size_t cap0,
                            const char *slot1, size_t cap1,
                            char *out, size_t out_cap) {
    if (!slot0 || !slot1 || !out || out_cap < 2) return 0;
    size_t n0 = strnlen(slot0, cap0);
    size_t n1 = strnlen(slot1, cap1);
    if (n0 + n1 + 1 > out_cap) return 0;
    memcpy(out, slot0, n0);
    memcpy(out + n0, slot1, n1);
    out[n0 + n1] = '\0';
    return n0 + n1 + 1;
}
