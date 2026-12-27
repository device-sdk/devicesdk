import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceResponse, DeviceSenderInterface } from "../../src/index.js";
import { NextionDisplay } from "../../src/nextion/NextionDisplay.js";

type Call = { method: string; args: unknown[] };

/** Captures every call made through the DEVICE bridge. */
function makeDevice() {
	const calls: Call[] = [];
	const recorder = {
		uartConfigure: vi.fn(async (...args: unknown[]) => {
			calls.push({ method: "uartConfigure", args });
		}),
		uartWrite: vi.fn(async (...args: unknown[]) => {
			calls.push({ method: "uartWrite", args });
		}),
		uartListen: vi.fn(async (...args: unknown[]) => {
			calls.push({ method: "uartListen", args });
		}),
		uartStopListening: vi.fn(async (...args: unknown[]) => {
			calls.push({ method: "uartStopListening", args });
		}),
		uartRead: vi.fn(async (...args: unknown[]): Promise<DeviceResponse> => {
			calls.push({ method: "uartRead", args });
			return {
				id: "reply",
				type: "uart_read_result",
				payload: { port: 2, data: [], bytes_read: 0 },
			};
		}),
	};
	return { device: recorder as unknown as DeviceSenderInterface, calls };
}

/** Queue uart_read replies; a final empty reply stands in for a quiet bus. */
function queueReplies(
	device: DeviceSenderInterface,
	...replies: Array<{ data: string[]; bytes_read?: number }>
) {
	const uartRead = device.uartRead as ReturnType<typeof vi.fn>;
	for (const reply of replies) {
		uartRead.mockResolvedValueOnce({
			id: "reply",
			type: "uart_read_result",
			payload: {
				port: 2,
				data: reply.data,
				bytes_read: reply.bytes_read ?? reply.data.length,
			},
		});
	}
}

const BASE = { port: 2, txPin: 17, rxPin: 16 };

describe("NextionDisplay", () => {
	describe("touch", () => {
		const message = (data: string[], port = 2): DeviceResponse => ({
			id: "",
			type: "uart_data",
			payload: { port, data, text: "" },
		});

		it("reads a press and a release, and nothing else", () => {
			const display = new NextionDisplay(makeDevice().device, BASE);
			expect(display.touch(message(["0x65", "0x00", "0x03", "0x01"]))).toEqual({
				page: 0,
				component: 3,
				pressed: true,
			});
			expect(
				display.touch(message(["0x65", "0x00", "0x03", "0x00"]))?.pressed,
			).toBe(false);
			expect(display.touch(message(["0x1A"]))).toBeNull();
			expect(
				display.touch(message(["0x65", "0x00", "0x03", "0x01"], 1)),
			).toBeNull();
			expect(display.touch({ type: "pong" } as never)).toBeNull();
		});

		it("get stops listening, also when it fails", async () => {
			const { device, calls } = makeDevice();
			const display = new NextionDisplay(device, {
				...BASE,
				getTimeoutMs: 1,
			});
			await display.connect();
			await display.listen();
			await expect(display.get("n0")).rejects.toThrow(/no reply/);
			expect(calls.map(({ method }) => method)).toEqual([
				"uartConfigure",
				"uartListen",
				"uartStopListening",
				"uartWrite",
				"uartRead",
				"uartListen",
			]);
		});
	});

	describe("byte encoding", () => {
		it("encodes ASCII text as hex-string bytes", () => {
			expect(NextionDisplay.toBytes("AB")).toEqual(["0x41", "0x42"]);
			expect(NextionDisplay.toBytes("")).toEqual([]);
		});

		it("encodes non-ASCII as UTF-8", () => {
			expect(NextionDisplay.toBytes("°C")).toEqual(["0xC2", "0xB0", "0x43"]);
		});

		it("decodes hex-string bytes back to text", () => {
			expect(NextionDisplay.bytesToAscii(["0x68", "0x69"])).toBe("hi");
			expect(NextionDisplay.bytesToAscii(["0xC2", "0xB0", "0x43"])).toBe("°C");
		});

		it("rejects malformed hex strings", () => {
			expect(() => NextionDisplay.bytesToAscii(["0xGG"])).toThrow(
				"Invalid hex byte",
			);
		});

		it("frameEnd is the three-byte terminator", () => {
			expect(NextionDisplay.frameEnd()).toEqual(["0xFF", "0xFF", "0xFF"]);
		});
	});

	describe("constructor validation", () => {
		it("rejects invalid ports, pins, baud rate and get options", () => {
			expect(
				() => new NextionDisplay({} as never, { ...BASE, port: -1 }),
			).toThrow("port");
			expect(
				() => new NextionDisplay({} as never, { ...BASE, txPin: 100 }),
			).toThrow("txPin");
			expect(
				() => new NextionDisplay({} as never, { ...BASE, rxPin: 1.5 }),
			).toThrow("rxPin");
			expect(
				() => new NextionDisplay({} as never, { ...BASE, baudRate: 0 }),
			).toThrow("baudRate");
			expect(
				() => new NextionDisplay({} as never, { ...BASE, getBufferSize: 0 }),
			).toThrow("getBufferSize");
			expect(
				() => new NextionDisplay({} as never, { ...BASE, getTimeoutMs: -1 }),
			).toThrow("getTimeoutMs");
		});
	});

	describe("instruction encoding", () => {
		const { device, calls } = makeDevice();
		const display = new NextionDisplay(device, {
			...BASE,
			baudRate: 115200,
		});
		beforeEach(async () => {
			calls.length = 0;
			await display.connect();
		});

		it("connect configures the UART port", () => {
			expect(calls[0]).toEqual({
				method: "uartConfigure",
				args: [2, 17, 16, 115200],
			});
		});

		it("appends the frame terminator to every instruction", async () => {
			await display.setPage(0);
			const data = calls.at(-1)!.args[1] as string[];
			expect(NextionDisplay.bytesToAscii(data.slice(0, -3))).toBe("page 0");
			expect(data.slice(-3)).toEqual(["0xFF", "0xFF", "0xFF"]);
		});

		it("setText strips quotes, escapes backslashes and \\r, drops control chars", async () => {
			await display.setText("tTitle", 'say "hi"');
			expect(
				NextionDisplay.bytesToAscii(
					(calls.at(-1)!.args[1] as string[]).slice(0, -3),
				),
			).toBe('tTitle.txt="say hi"');

			await display.setText("tPath", "C:\\temp");
			expect(
				NextionDisplay.bytesToAscii(
					(calls.at(-1)!.args[1] as string[]).slice(0, -3),
				),
			).toBe('tPath.txt="C:\\\\temp"');

			await display.setText("tMulti", "a\rb\nc");
			expect(
				NextionDisplay.bytesToAscii(
					(calls.at(-1)!.args[1] as string[]).slice(0, -3),
				),
			).toBe('tMulti.txt="a\\rbc"');
		});

		it("encodes numbers, visibility, colors and refresh", async () => {
			await display.setNumber("nTemp", 215);
			expect(
				NextionDisplay.bytesToAscii(
					(calls.at(-1)!.args[1] as string[]).slice(0, -3),
				),
			).toBe("nTemp.val=215");

			await display.setVisible("btn1", false);
			expect(
				NextionDisplay.bytesToAscii(
					(calls.at(-1)!.args[1] as string[]).slice(0, -3),
				),
			).toBe("vis btn1,0");

			await display.setTextColor("tTemp", 63488);
			expect(
				NextionDisplay.bytesToAscii(
					(calls.at(-1)!.args[1] as string[]).slice(0, -3),
				),
			).toBe("tTemp.pco=63488");

			await display.setBackgroundColor("tTemp", 1024);
			expect(
				NextionDisplay.bytesToAscii(
					(calls.at(-1)!.args[1] as string[]).slice(0, -3),
				),
			).toBe("tTemp.bco=1024");

			await display.refresh("tTemp");
			expect(
				NextionDisplay.bytesToAscii(
					(calls.at(-1)!.args[1] as string[]).slice(0, -3),
				),
			).toBe("ref tTemp");
		});

		it("sendRaw writes the raw instruction", async () => {
			await display.sendRaw("dim=50");
			const data = calls.at(-1)!.args[1] as string[];
			expect(NextionDisplay.bytesToAscii(data.slice(0, -3))).toBe("dim=50");
			expect(data.slice(-3)).toEqual(["0xFF", "0xFF", "0xFF"]);
		});

		it("rejects numbers with decimals and invalid colors", async () => {
			for (const value of [Number.NaN, Number.POSITIVE_INFINITY, 21.5]) {
				await expect(display.setNumber("nTemp", value)).rejects.toThrow(
					"integer",
				);
			}
			await expect(display.setTextColor("tTemp", 70000)).rejects.toThrow(
				"color",
			);
		});
	});

	describe("connect guard", () => {
		it("blocks commands before connect()", async () => {
			const { device } = makeDevice();
			const display = new NextionDisplay(device, BASE);
			await expect(display.setPage(0)).rejects.toThrow("connect()");
			await expect(display.get("nTemp")).rejects.toThrow("connect()");
			await expect(display.sendRaw("dim=50")).rejects.toThrow("connect()");
		});
	});

	describe("get", () => {
		/** Bytes of a frame, as numbers, in the hex text of `uart_read`. */
		const hex = (...bytes: number[]) =>
			bytes.map((b) => `0x${b.toString(16).padStart(2, "0")}`);
		const END = [0xff, 0xff, 0xff];

		async function connected(
			options: object,
			...replies: string[][]
		): Promise<{ display: NextionDisplay; calls: Call[] }> {
			const { device, calls } = makeDevice();
			queueReplies(device, ...replies.map((data) => ({ data })));
			const display = new NextionDisplay(device, { ...BASE, ...options });
			await display.connect();
			return { display, calls };
		}

		it("reads a text, also when it arrives in parts", async () => {
			const { display, calls } = await connected(
				{},
				hex(0x70, 0x41),
				hex(0x42, ...END),
			);
			await expect(display.get("tTitle", "txt")).resolves.toBe("AB");
			const write = calls.find((c) => c.method === "uartWrite");
			expect(
				NextionDisplay.bytesToAscii((write?.args[1] as string[]).slice(0, -3)),
			).toBe("get tTitle.txt");
		});

		it("reads numbers, also when they look like the end of a frame", async () => {
			const { display } = await connected(
				{},
				hex(0x71, 0x01, 0x02, 0, 0, ...END),
				hex(0x71, 0xff, 0xff, 0xff, 0xff, ...END),
				hex(0x71, 0xff, 0xff, 0xff),
				hex(0x00, ...END),
			);
			await expect(display.getNumber("nTemp")).resolves.toBe(513);
			await expect(display.getNumber("nTemp")).resolves.toBe(-1);
			await expect(display.get("nTemp")).resolves.toBe("16777215");
		});

		it("drops other messages of the panel before the answer", async () => {
			const { display } = await connected(
				{},
				hex(0, 0, 0, ...END, 0x88, ...END, 0x01, ...END),
				hex(0x65, 0, 0xff, 0xff, ...END, 0x71, 7, 0, 0, 0, ...END),
			);
			await expect(display.getNumber("nTemp")).resolves.toBe(7);
		});

		it("throws when the panel reports an error", async () => {
			for (const code of [0x00, 0x1a]) {
				const { display } = await connected({}, hex(code, ...END));
				await expect(display.get("nope")).rejects.toThrow("reported error");
			}
		});

		it("throws when the answer is missing, incomplete or too long", async () => {
			const short = { getTimeoutMs: 50 };
			const none = await connected(short);
			await expect(none.display.get("n")).rejects.toThrow("no reply");
			const cut = await connected(short, hex(0x71, 1));
			await expect(cut.display.get("n")).rejects.toThrow("did not end");
			const long = await connected({ getBufferSize: 4 }, hex(0x70, 65, 65, 65));
			await expect(long.display.get("n")).rejects.toThrow("exceeded 4 bytes");
		});

		it("surfaces command errors", async () => {
			const { device } = makeDevice();
			(device.uartRead as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
				id: "reply",
				type: "command_error",
				payload: { command_type: "uart_read", error: "UART read failed" },
			});
			const display = new NextionDisplay(device, BASE);
			await display.connect();
			await expect(display.get("nTemp")).rejects.toThrow("UART read failed");
		});

		it("getNumber refuses a text", async () => {
			const { display } = await connected({}, hex(0x70, 0x41, ...END));
			await expect(display.getNumber("tTitle")).rejects.toThrow("not a number");
		});
	});
});
