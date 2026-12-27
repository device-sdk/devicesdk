#ifndef BOOT_STATE_H
#define BOOT_STATE_H

// Which of the two application slots starts. Pure logic with the flash behind
// an io struct, used by the bootloader, the application and the host tests.
//
// Two sectors, written in turns. Each has a record in its first page and one
// page for each mark, so that a mark is written once, without an erase. The
// newest valid record decides. The power can fail at every moment.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define BOOT_STATE_SECTOR_SIZE 4096
#define BOOT_STATE_PAGE_SIZE 256
#define BOOT_STATE_NONCE_SIZE 40

// Offsets start at the first of the two sectors. `program` writes one page.
typedef struct {
    bool (*read)(uint32_t offset, void* data, size_t size);
    bool (*erase)(uint32_t offset);
    bool (*program)(uint32_t offset, const uint8_t* page);
} boot_state_io_t;

typedef struct {
    bool exists;     // false: no record, slot A is the good one
    uint8_t slot;    // the slot of the newest update
    uint32_t seq;
    uint32_t build;  // BUILD_SEQ of the image in `slot`
    char nonce[BOOT_STATE_NONCE_SIZE];  // of the update, without a 0 when it is full
    bool tried;      // the bootloader started it once
    bool confirmed;  // the server accepted it
    bool rejected;   // reserved, counts like a trial that failed
} boot_state_t;

typedef struct {
    uint8_t slot;
    bool trial;  // the first and only start of an unconfirmed slot
} boot_choice_t;

// Newest record. False when there is none (`state->exists` is false too).
bool boot_state_read(const boot_state_io_t* io, boot_state_t* state);

// The slot that the next start uses, without writing anything.
boot_choice_t boot_state_next(const boot_state_t* state);

// Bootloader: chooses the slot. Writes `tried` before a trial, and there is no
// trial when that mark is not in the flash.
boot_choice_t boot_state_choose(const boot_state_io_t* io);

// Application: true during the trial of the running slot.
bool boot_state_is_trial(const boot_state_t* state, uint8_t running_slot);

// Application, before the first erase in the other slot: from now on no start
// uses that slot. False: do not write there (this slot is on trial, or the
// flash does not work).
bool boot_state_prepare_update(const boot_state_io_t* io, uint8_t running_slot);

// Application, after the whole image is in `slot` and verified: the next start
// tries it. The record goes to the sector that does not decide now.
bool boot_state_start_update(const boot_state_io_t* io, uint8_t slot, uint32_t build,
                             const char* nonce);

// Application, when the server commits: keep the running slot. True also when
// it is confirmed already. False when the newest record is about the other slot.
bool boot_state_confirm(const boot_state_io_t* io, uint8_t running_slot);

#endif  // BOOT_STATE_H
