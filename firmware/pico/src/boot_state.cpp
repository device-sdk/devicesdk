#include "boot_state.h"

#include <string.h>

namespace {

constexpr uint32_t kMagic = 0x54534244;  // "DBST"
constexpr int kNone = -1;

enum page_t { PAGE_RECORD = 0, PAGE_TRIED = 1, PAGE_CONFIRMED = 2, PAGE_REJECTED = 3 };

struct record_t {
    uint32_t magic;
    uint32_t seq;
    uint32_t slot;
    uint32_t build;
    char nonce[BOOT_STATE_NONCE_SIZE];
    uint32_t crc;
};
static_assert(sizeof(record_t) == 60, "the bootloader of old boards reads this layout");

uint32_t crc32(const void* data, size_t size) {
    const uint8_t* bytes = static_cast<const uint8_t*>(data);
    uint32_t crc = 0xFFFFFFFFu;
    for (size_t i = 0; i < size; i++) {
        crc ^= bytes[i];
        for (int bit = 0; bit < 8; bit++) crc = (crc >> 1) ^ ((crc & 1) ? 0xEDB88320u : 0);
    }
    return ~crc;
}

uint32_t page_offset(int sector, page_t page) {
    return sector * BOOT_STATE_SECTOR_SIZE + page * BOOT_STATE_PAGE_SIZE;
}

bool read_record(const boot_state_io_t* io, int sector, record_t* record) {
    return io->read(page_offset(sector, PAGE_RECORD), record, sizeof(*record)) &&
           record->magic == kMagic && record->slot <= 1 &&
           record->crc == crc32(record, offsetof(record_t, crc));
}

// A page is whole when all its bytes are `value`.
bool page_is(const boot_state_io_t* io, int sector, page_t page, uint8_t value) {
    uint8_t part[32];
    for (uint32_t at = 0; at < BOOT_STATE_PAGE_SIZE; at += sizeof(part)) {
        if (!io->read(page_offset(sector, page) + at, part, sizeof(part))) return false;
        for (uint8_t byte : part) {
            if (byte != value) return false;
        }
    }
    return true;
}

bool write_mark(const boot_state_io_t* io, int sector, page_t page) {
    static const uint8_t zeros[BOOT_STATE_PAGE_SIZE] = {};
    return io->program(page_offset(sector, page), zeros) && page_is(io, sector, page, 0);
}

bool write_record(const boot_state_io_t* io, int sector, const record_t& record) {
    uint8_t page[BOOT_STATE_PAGE_SIZE];
    memset(page, 0xFF, sizeof(page));
    memcpy(page, &record, sizeof(record));
    record_t check;
    return io->program(page_offset(sector, PAGE_RECORD), page) &&
           read_record(io, sector, &check) && memcmp(&check, &record, sizeof(record)) == 0;
}

// Sector of the newest valid record, or kNone.
int newest(const boot_state_io_t* io, record_t* record) {
    record_t records[2];
    bool valid[2];
    for (int i = 0; i < 2; i++) valid[i] = read_record(io, i, &records[i]);
    if (!valid[0] && !valid[1]) return kNone;
    int sector = valid[1] && (!valid[0] || records[1].seq > records[0].seq) ? 1 : 0;
    *record = records[sector];
    return sector;
}

int read_state(const boot_state_io_t* io, boot_state_t* state, record_t* record) {
    memset(state, 0, sizeof(*state));
    int sector = newest(io, record);
    if (sector == kNone) return kNone;
    state->exists = true;
    state->slot = (uint8_t)record->slot;
    state->seq = record->seq;
    state->build = record->build;
    memcpy(state->nonce, record->nonce, sizeof(state->nonce));
    // A mark can be there in part, when the power failed. Then the slot that
    // worked before is the safe answer: a trial counts, a confirmation does not.
    state->tried = !page_is(io, sector, PAGE_TRIED, 0xFF);
    state->confirmed = page_is(io, sector, PAGE_CONFIRMED, 0);
    state->rejected = !page_is(io, sector, PAGE_REJECTED, 0xFF);
    return sector;
}

// Makes a new record in the sector that does not decide. The marks come first:
// the record counts only when everything is there. When the power fails during
// a write, the flash can have bits that read well only sometimes; so a sector is
// always erased again, also when it looks empty.
bool add_record(const boot_state_io_t* io, int current, uint32_t seq, uint8_t slot, uint32_t build,
                const char* nonce, bool confirmed) {
    int sector = current == 0 ? 1 : 0;
    if (current == kNone && !io->erase(BOOT_STATE_SECTOR_SIZE)) return false;
    if (!io->erase(sector * BOOT_STATE_SECTOR_SIZE)) return false;
    for (int page = PAGE_RECORD; page <= PAGE_REJECTED; page++) {
        if (!page_is(io, sector, (page_t)page, 0xFF)) return false;
    }
    if (confirmed && !(write_mark(io, sector, PAGE_TRIED) &&
                       write_mark(io, sector, PAGE_CONFIRMED))) {
        return false;
    }
    record_t record = {};
    record.magic = kMagic;
    record.seq = seq;
    record.slot = slot;
    record.build = build;
    for (size_t i = 0; nonce && i < sizeof(record.nonce) && nonce[i]; i++) {
        record.nonce[i] = nonce[i];
    }
    record.crc = crc32(&record, offsetof(record_t, crc));
    return write_record(io, sector, record);
}

}  // namespace

bool boot_state_read(const boot_state_io_t* io, boot_state_t* state) {
    record_t record;
    return read_state(io, state, &record) != kNone;
}

boot_choice_t boot_state_next(const boot_state_t* state) {
    if (!state->exists) return {0, false};
    if (state->rejected) return {(uint8_t)(1 - state->slot), false};
    if (state->confirmed) return {state->slot, false};
    if (!state->tried) return {state->slot, true};
    return {(uint8_t)(1 - state->slot), false};
}

boot_choice_t boot_state_choose(const boot_state_io_t* io) {
    boot_state_t state;
    record_t record;
    int sector = read_state(io, &state, &record);
    boot_choice_t choice = boot_state_next(&state);
    if (choice.trial && !write_mark(io, sector, PAGE_TRIED)) {
        return {(uint8_t)(1 - state.slot), false};
    }
    return choice;
}

bool boot_state_is_trial(const boot_state_t* state, uint8_t running_slot) {
    return state->exists && state->slot == running_slot && state->tried && !state->confirmed &&
           !state->rejected;
}

bool boot_state_prepare_update(const boot_state_io_t* io, uint8_t running_slot) {
    boot_state_t state;
    record_t record;
    int sector = read_state(io, &state, &record);
    if (boot_state_is_trial(&state, running_slot)) return false;
    // Always a new record: it also replaces an update that waits for a restart,
    // and a record or a mark that was cut and could read as valid later.
    bool same = state.exists && state.slot == running_slot;
    return add_record(io, sector, state.seq + 1, running_slot, same ? state.build : 0,
                      same ? state.nonce : nullptr, true);
}

bool boot_state_start_update(const boot_state_io_t* io, uint8_t slot, uint32_t build,
                             const char* nonce) {
    if (slot > 1) return false;
    boot_state_t state;
    record_t record;
    int sector = read_state(io, &state, &record);
    return add_record(io, sector, state.seq + 1, slot, build, nonce, false);
}

bool boot_state_confirm(const boot_state_io_t* io, uint8_t running_slot) {
    boot_state_t state;
    record_t record;
    int sector = read_state(io, &state, &record);
    if (sector == kNone) return running_slot == 0;
    if (state.slot != running_slot || state.rejected || !state.tried) return false;
    return state.confirmed || write_mark(io, sector, PAGE_CONFIRMED);
}
