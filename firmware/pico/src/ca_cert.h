#ifndef CA_CERT_H
#define CA_CERT_H

// Inert pinned-CA slots (plans/017 P4). The server patches two CA PEMs into
// these fixed 2 KiB slots during `devicesdk flash`; an unpatched build fails
// closed because the marker is not a certificate. There is no public root.
#define PICO_CA_SLOT_SIZE 2048
#define PICO_CA_SLOT_COUNT 2

static const char ca_cert_pem[PICO_CA_SLOT_SIZE * PICO_CA_SLOT_COUNT] = {
    'P', 'I', 'C', 'O', '-', 'C', 'A', '0', '\n',
    [PICO_CA_SLOT_SIZE] = 'P', 'I', 'C', 'O', '-', 'C', 'A', '1', '\n',
};

#endif
