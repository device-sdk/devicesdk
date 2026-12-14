#ifndef CA_CERT_H
#define CA_CERT_H

// Placeholder pinned CAs (plans/017 P4): active + standby DeviceSDK CAs.
// Replace both with the operator's CA PEMs at build/flash time. The public
// Google GTS root used before P4 is deliberately removed: production trusts
// only the self-hosted server CA. PEMs are concatenated and parsed by mbedTLS
// as a multi-CA bundle; SAN hostname/IP support depends on the pico-sdk
// mbedTLS build (hostname/SNI is always set in ws_client.cpp).
static const char ca_cert_pem[] =
    "-----BEGIN CERTIFICATE-----
"
    "MIIBTjCB9aADAgECAhB13i6+jNmOpE5YLWbflYWuMAoGCCqGSM49BAMCMBcxFTAT
"
    "BgNVBAMMDERldmljZVNESyBDQTAeFw0yNjEyMTQwMDQ5MzBaFw0zNjEyMTEwMDQ5
"
    "MzBaMBcxFTATBgNVBAMMDERldmljZVNESyBDQTBZMBMGByqGSM49AgEGCCqGSM49
"
    "AwEHA0IABCp81MWpRBVoZbQPblc7mk28Cl4JDCb0ygino3ZKWnLLtlzRxBT1MFR0
"
    "prEuj3OitzQwjSiP63QidvZFvNlNxm6jIzAhMA8GA1UdEwEB/wQFMAMBAf8wDgYD
"
    "VR0PAQH/BAQDAgEGMAoGCCqGSM49BAMCA0gAMEUCIQCx/kRZEEhQEHjB6hkgHYo4
"
    "4pOM9Z/NrBL20kDvwq+lMgIgdX3o141XPg0RZUgf+1qcIX7GMJtVGdj/ScVzH46P
"
    "Hnw=
"
    "-----END CERTIFICATE-----
"
    "-----BEGIN CERTIFICATE-----
"
    "MIIBXzCCAQWgAwIBAgIQQxTqTy7znIKB6ekAncG3ezAKBggqhkjOPQQDAjAfMR0w
"
    "GwYDVQQDDBREZXZpY2VTREsgU3RhbmRieSBDQTAeFw0yNjEyMTQwMDQ5MzBaFw0z
"
    "NjEyMTEwMDQ5MzBaMB8xHTAbBgNVBAMMFERldmljZVNESyBTdGFuZGJ5IENBMFkw
"
    "EwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEhDTrcKVOv/pcdzR9Czcq4b0v3UrPDUha
"
    "rTLQtAUsljNL9lZjGEwQewj9j61mRXi2Tf4q5ZCLWiEOWnG08ohm+qMjMCEwDwYD
"
    "VR0TAQH/BAUwAwEB/zAOBgNVHQ8BAf8EBAMCAQYwCgYIKoZIzj0EAwIDSAAwRQIg
"
    "UIO7KzCZX717ewFHk0sVQ6LiVWalBVXohmgLR3ueA/QCIQDUs5j4BzPb/GmXt41M
"
    "qm/ZtyEzvRGMbk70pFRkO8pMwQ==
"
    "-----END CERTIFICATE-----
"
    ;

static const size_t ca_cert_pem_len = sizeof(ca_cert_pem);

#endif
