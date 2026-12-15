#include "ca_cert.h"

// `used` keeps the inert slots in the linked image even though only the
// server-side patcher reads them at flash time.
__attribute__((used)) const char pico_ca_slot0[PICO_CA_SLOT_SIZE] = "PICO-CA0\n";
__attribute__((used)) const char pico_ca_slot1[PICO_CA_SLOT_SIZE] = "PICO-CA1\n";
