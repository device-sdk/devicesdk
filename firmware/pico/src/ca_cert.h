#ifndef CA_CERT_H
#define CA_CERT_H

// Inert pinned-CA slots (plans/017 P4). The server patches two CA PEMs during
// `devicesdk flash`; unpatched markers are not certificates, so TLS fails
// closed. Slots are separate C/C++ arrays (no C99 designated jumps).
#define PICO_CA_SLOT_SIZE 2048

static const char pico_ca_slot0[PICO_CA_SLOT_SIZE] = "PICO-CA0\n";
static const char pico_ca_slot1[PICO_CA_SLOT_SIZE] = "PICO-CA1\n";

#endif
