#ifndef IMAGE_SETTINGS_H
#define IMAGE_SETTINGS_H

// The places of the image where the server writes the settings of the board
// when the user downloads it (downloadFirmware.ts). In their own file, so that
// the compiler never assumes that they still have the values from the build.

#define IMAGE_CA_SIZE 2048
#define IMAGE_KEYS_SIZE 256

extern const char image_ssid[33];
extern const char image_password[64];
extern const char image_token[33];
extern const char image_host[33];
extern const char image_project_id[33];
extern const char image_device_id[33];
extern const char image_transport[33];
// "DEVICESDK_UNPATCHED_IMG", or empty after the server wrote the settings. An
// update over the network still has the text.
extern const char image_unpatched[24];
extern const char image_ca0[IMAGE_CA_SIZE];
extern const char image_ca1[IMAGE_CA_SIZE];
extern const char image_keys[IMAGE_KEYS_SIZE];

#endif  // IMAGE_SETTINGS_H
