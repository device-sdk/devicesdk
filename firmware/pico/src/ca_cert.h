#ifndef CA_CERT_H
#define CA_CERT_H

// Inert pinned-CA slots (plans/017 P4). The server patches two CA PEMs during
// `devicesdk flash`; unpatched markers are not certificates, so TLS fails
// closed. Defined once in ca_cert.cpp (one copy per linked image).
#define PICO_CA_SLOT_SIZE 2048
#define PICO_CA_SLOT_COUNT 2

extern const char pico_ca_slot0[PICO_CA_SLOT_SIZE];
extern const char pico_ca_slot1[PICO_CA_SLOT_SIZE];

#endif
