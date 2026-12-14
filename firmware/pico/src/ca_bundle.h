#pragma once
#include <stddef.h>
#ifdef __cplusplus
extern "C" {
#endif

/** Concatenates two fixed CA slots (NUL-terminated PEMs) into one PEM bundle.
 *  Returns the byte length INCLUDING the final NUL, as mbedTLS PEM parsing
 *  requires buf[len-1] == '\0'. */
size_t pico_build_ca_bundle(const char *slot0, size_t cap0,
                            const char *slot1, size_t cap1,
                            char *out, size_t out_cap);

#ifdef __cplusplus
}
#endif
