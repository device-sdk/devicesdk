#include <gtest/gtest.h>

#include <cstring>
#include <random>
#include <set>
#include <vector>

#include "boot_state.h"

#define PICO_FLASH_SIZE_BYTES (2 * 1024 * 1024)
#include "flash_map.h"

namespace {

struct PowerCut {};

// How far the operation gets when the power fails in it.
enum class Cut { Before, FirstHalf, LastHalf, SomeBits, Unstable, After };
const Cut kCuts[] = {Cut::Before,   Cut::FirstHalf, Cut::LastHalf,
                     Cut::SomeBits, Cut::Unstable,  Cut::After};

// The boot state sectors plus the two slots. NOR flash: an erase sets bits, a
// program only clears them. `Unstable` bits read differently at each start.
struct Board {
    static constexpr size_t kSize = 2 * BOOT_STATE_SECTOR_SIZE;
    std::vector<uint8_t> cells = std::vector<uint8_t>(kSize, 0xFF);
    std::vector<uint8_t> unstable = std::vector<uint8_t>(kSize, 0);
    std::vector<uint8_t> seen;  // what this start reads
    std::mt19937 random{1};
    int operations = 0;
    int cut_at = -1;
    Cut cut = Cut::Before;

    // Slot images: the build, or 0 when the slot is not complete.
    int image[2] = {1, 0};
    std::set<int> committed = {1};
    std::set<int> tried;

    void power_on() {
        seen = cells;
        for (size_t i = 0; i < kSize; i++) {
            if (unstable[i]) seen[i] = (cells[i] & ~unstable[i]) | (random() & unstable[i]);
        }
    }

    // `wanted` has the bytes after a whole operation.
    void change(uint32_t offset, const std::vector<uint8_t>& wanted) {
        bool fails = operations++ == cut_at;
        size_t half = wanted.size() / 2;
        for (size_t i = 0; i < wanted.size(); i++) {
            uint8_t before = cells[offset + i];
            uint8_t mask = 0xFF;
            uint8_t weak = 0;
            if (fails) {
                switch (cut) {
                    case Cut::Before: mask = 0; break;
                    case Cut::FirstHalf: mask = i < half ? 0xFF : 0; break;
                    case Cut::LastHalf: mask = i < half ? 0 : 0xFF; break;
                    case Cut::SomeBits: mask = (uint8_t)random(); break;
                    case Cut::Unstable: weak = before ^ wanted[i]; break;
                    case Cut::After: break;
                }
            }
            cells[offset + i] = (before & ~mask) | (wanted[i] & mask);
            if (mask == 0xFF) unstable[offset + i] = weak;
            else unstable[offset + i] &= ~mask;
            seen[offset + i] = cells[offset + i];
        }
        if (fails) throw PowerCut{};
    }

    // One operation in a slot. It is incomplete from the first erase on.
    void slot_operation(int slot, int build_after) {
        bool fails = operations++ == cut_at;
        if (fails && cut == Cut::Before) throw PowerCut{};
        image[slot] = 0;
        if (fails && cut != Cut::After) throw PowerCut{};
        image[slot] = build_after;
        if (fails) throw PowerCut{};
    }
};

Board* s_board = nullptr;

const boot_state_io_t kIo = {
    [](uint32_t offset, void* data, size_t size) {
        memcpy(data, s_board->seen.data() + offset, size);
        return true;
    },
    [](uint32_t offset) {
        EXPECT_EQ(offset % BOOT_STATE_SECTOR_SIZE, 0u);
        s_board->change(offset, std::vector<uint8_t>(BOOT_STATE_SECTOR_SIZE, 0xFF));
        return true;
    },
    [](uint32_t offset, const uint8_t* page) {
        EXPECT_EQ(offset % BOOT_STATE_PAGE_SIZE, 0u);
        std::vector<uint8_t> wanted(page, page + BOOT_STATE_PAGE_SIZE);
        for (size_t i = 0; i < wanted.size(); i++) wanted[i] &= s_board->cells[offset + i];
        s_board->change(offset, wanted);
        return true;
    }};

class BootState : public ::testing::Test {
protected:
    Board board;
    boot_state_t state;

    void SetUp() override {
        s_board = &board;
        board.power_on();
    }

    // What the bootloader does, with the rules that must always hold.
    int start() {
        board.power_on();
        boot_choice_t choice = boot_state_choose(&kIo);
        int build = board.image[choice.slot];
        EXPECT_NE(build, 0) << "starts an incomplete slot " << (int)choice.slot;
        if (!board.committed.count(build)) {
            EXPECT_TRUE(choice.trial) << "build " << build << " runs without a trial";
            EXPECT_TRUE(board.tried.insert(build).second) << "second trial of build " << build;
        }
        return choice.slot;
    }

    // The application in `slot` installs a build in the other slot.
    void install(int slot, int build) {
        int other = 1 - slot;
        ASSERT_TRUE(boot_state_prepare_update(&kIo, slot));
        for (int i = 0; i < 3; i++) board.slot_operation(other, 0);
        board.slot_operation(other, build);
        ASSERT_TRUE(boot_state_start_update(&kIo, other, build, "nonce"));
    }

    void commit(int slot) {
        board.committed.insert(board.image[slot]);
        ASSERT_TRUE(boot_state_confirm(&kIo, slot));
    }

    // Two good updates, a bad one, a good one. A build that starts goes on from
    // where the board is, so the same code continues after a power cut.
    void life(int* next_build) {
        for (int step = 0; step < 4; step++) {
            int slot = start();
            if (boot_state_read(&kIo, &state) && boot_state_is_trial(&state, slot)) commit(slot);
            int build = ++*next_build;
            install(slot, build);
            int now = start();
            if (HasFailure()) return;
            if (board.image[now] == build && step != 2) commit(now);
        }
        start();
    }
};

TEST_F(BootState, EmptyFlashStartsSlotA) {
    EXPECT_FALSE(boot_state_read(&kIo, &state));
    boot_choice_t choice = boot_state_choose(&kIo);
    EXPECT_EQ(choice.slot, 0);
    EXPECT_FALSE(choice.trial);
    EXPECT_EQ(board.operations, 0);
    EXPECT_TRUE(boot_state_confirm(&kIo, 0));
    EXPECT_FALSE(boot_state_confirm(&kIo, 1));
}

TEST_F(BootState, TrialThenBackWithoutConfirmation) {
    install(0, 2);
    ASSERT_TRUE(boot_state_read(&kIo, &state));
    EXPECT_EQ(state.slot, 1);
    EXPECT_EQ(state.build, 2u);
    EXPECT_STREQ(state.nonce, "nonce");
    EXPECT_FALSE(state.tried);

    boot_choice_t choice = boot_state_choose(&kIo);
    EXPECT_EQ(choice.slot, 1);
    EXPECT_TRUE(choice.trial);
    boot_state_read(&kIo, &state);
    EXPECT_TRUE(boot_state_is_trial(&state, 1));
    EXPECT_FALSE(boot_state_is_trial(&state, 0));

    for (int i = 0; i < 3; i++) {
        choice = boot_state_choose(&kIo);
        EXPECT_EQ(choice.slot, 0);
        EXPECT_FALSE(choice.trial);
    }
    // The old application must not confirm the image that failed.
    EXPECT_FALSE(boot_state_confirm(&kIo, 0));
}

TEST_F(BootState, ConfirmedSlotStays) {
    install(0, 2);
    EXPECT_EQ(start(), 1);
    commit(1);
    EXPECT_TRUE(boot_state_confirm(&kIo, 1));
    for (int i = 0; i < 3; i++) EXPECT_EQ(start(), 1);
    install(1, 3);
    EXPECT_EQ(start(), 0);
    EXPECT_EQ(start(), 1);
}

TEST_F(BootState, HalfAConfirmationIsNone) {
    install(0, 2);
    EXPECT_EQ(start(), 1);
    std::vector<uint8_t> before = board.cells;
    EXPECT_TRUE(boot_state_confirm(&kIo, 1));
    size_t last = before.size() - 1;
    while (before[last] == board.cells[last]) last--;
    board.cells[last] = 0xFF;
    EXPECT_EQ(start(), 0);
}

TEST_F(BootState, NoUpdateDuringATrial) {
    install(0, 2);
    EXPECT_EQ(start(), 1);
    int before = board.operations;
    EXPECT_FALSE(boot_state_prepare_update(&kIo, 1));
    EXPECT_EQ(board.operations, before);
}

TEST_F(BootState, SecondDownloadBeforeTheRestart) {
    install(0, 2);
    // The slot has an update that waits. It must not start when it is half written.
    ASSERT_TRUE(boot_state_prepare_update(&kIo, 0));
    board.slot_operation(1, 0);
    EXPECT_EQ(start(), 0);
}

TEST_F(BootState, UpdateOfASlotThatTheBootloaderRefused) {
    install(0, 2);
    EXPECT_EQ(start(), 1);
    commit(1);
    // Slot B is confirmed but damaged, so the bootloader runs slot A.
    ASSERT_TRUE(boot_state_prepare_update(&kIo, 0));
    board.slot_operation(1, 0);
    EXPECT_EQ(start(), 0);
}

TEST_F(BootState, LongNonceIsWhole) {
    char nonce[BOOT_STATE_NONCE_SIZE + 1];
    memset(nonce, 'n', sizeof(nonce));
    nonce[BOOT_STATE_NONCE_SIZE] = 0;
    ASSERT_TRUE(boot_state_start_update(&kIo, 1, 7, nonce));
    ASSERT_TRUE(boot_state_read(&kIo, &state));
    EXPECT_EQ(memcmp(state.nonce, nonce, BOOT_STATE_NONCE_SIZE), 0);
    EXPECT_FALSE(boot_state_start_update(&kIo, 2, 7, nonce));
}

TEST_F(BootState, FlashThatDoesNotWriteNeverStartsATrial) {
    install(0, 2);
    boot_state_io_t broken = kIo;
    broken.program = [](uint32_t, const uint8_t*) { return true; };  // says yes, writes nothing
    boot_choice_t choice = boot_state_choose(&broken);
    EXPECT_EQ(choice.slot, 0);
    EXPECT_FALSE(choice.trial);
    EXPECT_FALSE(boot_state_start_update(&broken, 1, 3, "n"));
}

TEST_F(BootState, WholeLifeWithoutACut) {
    int build = 1;
    life(&build);
    EXPECT_EQ(build, 5);
}

// The power fails in each operation, in each way, and then once more in one of
// the operations that follow.
TEST_F(BootState, PowerCutAtEveryOperation) {
    int build = 1;
    life(&build);
    const int total = board.operations;
    ASSERT_GT(total, 40);

    for (Cut first : kCuts) {
        for (Cut second : kCuts) {
            for (int at = 0; at < total; at++) {
                // A second cut after each operation for the first life, then a few.
                for (int gap = 0; gap < (at < total / 2 ? 14 : 1); gap++) {
                    SCOPED_TRACE(testing::Message() << "cut " << (int)first << " at " << at
                                                    << ", then " << (int)second << " after " << gap);
                    board = Board();
                    board.random.seed(at * 1000 + gap * 10 + (int)first);
                    board.cut_at = at;
                    board.cut = first;
                    build = 1;
                    for (int cuts = 0;; cuts++) {
                        try {
                            life(&build);
                            break;
                        } catch (PowerCut&) {
                            board.cut_at = cuts == 0 ? board.operations + gap : -1;
                            board.cut = second;
                        }
                        if (HasFailure()) return;
                    }
                    if (HasFailure()) return;
                }
            }
        }
    }
}

// The same with many random cuts, among them unstable bits.
TEST_F(BootState, ManyRandomPowerCuts) {
    for (int seed = 0; seed < 1000; seed++) {
        SCOPED_TRACE(seed);
        board = Board();
        board.random.seed(seed);
        int build = 1;
        for (int cuts = 0; cuts < 25; cuts++) {
            board.cut_at = board.operations + board.random() % 30;
            board.cut = kCuts[board.random() % 6];
            try {
                life(&build);
            } catch (PowerCut&) {
            }
            if (HasFailure()) return;
        }
    }
}

TEST(FlashMap, PicoW) {
    EXPECT_EQ(SLOT_SIZE, 964 * 1024);
    EXPECT_EQ(SLOT_A_OFFSET, 0xA000);
    EXPECT_EQ(SLOT_B_OFFSET, 0xA000 + 964 * 1024);
    EXPECT_EQ(SETTINGS_OFFSET, 2 * 1024 * 1024 - 19 * 4096);
#undef PICO_FLASH_SIZE_BYTES
#define PICO_FLASH_SIZE_BYTES (4 * 1024 * 1024)
    EXPECT_EQ(SLOT_SIZE, 1988 * 1024);
    EXPECT_LE(SLOT_B_OFFSET + SLOT_SIZE, SETTINGS_OFFSET);
}

}  // namespace
