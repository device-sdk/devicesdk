.PHONY: build build-all test-emulator test-host clean flash build-and-flash help

help:
	@echo "Available targets:"
	@echo "  make build           - Clean build, configure with CMake, and compile with Ninja"
	@echo "  make build-all       - Build both boards into dist/, with update images and checksums"
	@echo "  make test-emulator   - Build both boards and start the bootloader in an emulator"
	@echo "  make test-host       - Run the application on Linux with a real server (after build-all)"
	@echo "  make clean           - Remove build directory"
	@echo "  make flash           - Flash the compiled firmware to the device"
	@echo "  make build-and-flash - Build and flash in one command"
	@echo ""
	@echo "Use pnpm scripts for higher-level workflows:"
	@echo "  pnpm build:all       - Build firmwares for all boards into dist/"

build: clean
	cmake -S . -B build -G "Ninja"
	ninja -C build

build-all:
	bash scripts/build-boards.sh

test-emulator:
	bash scripts/build-boards.sh -DDEVICESDK_BOOT_TESTS=ON
	cd test/emulator && npm ci --ignore-scripts && npm test

test-host:
	cmake -S test/host -B build/host -DPICO_W_BUILD=$(CURDIR)/build/pico_w
	cmake --build build/host -j$$(nproc)
	python3 test/host/run.py build/pico_w build/host

clean:
	rm -rf build

flash:
	picotool load build/devicesdk-client.uf2 -fx

build-and-flash: build flash
