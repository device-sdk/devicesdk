#ifndef HEX_H
#define HEX_H

#include <stddef.h>
#include <stdint.h>
#include <string>

// Strictly parse a hex byte ("0x3C" or "3C"). Returns false for empty input,
// trailing garbage, overflow, or values outside 0x00-0xFF - unlike bare
// strtol, which silently truncates "0x100" to 0x00 and "0x70junk" to 0x70.
bool parse_hex_byte(const std::string& s, uint8_t* out);

// Decodes "0a1B..." into bytes. Returns the count, or 0 when the text is not
// valid or does not fit.
size_t hex_to_bytes(const char* text, uint8_t* out, size_t cap);

#endif // HEX_H
