import dgram from "node:dgram";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	chooseServer,
	discoverServers,
	parseResponse,
	serversIn,
} from "./mdnsDiscovery.js";

const TYPE_A = 1;
const CLASS_IN = 1;

function encodeName(name: string): Uint8Array {
	const labels = name.split(".").filter((label) => label.length > 0);
	let size = 1;
	for (const label of labels) size += 1 + label.length;
	const out = new Uint8Array(size);
	let offset = 0;
	for (const label of labels) {
		out[offset++] = label.length;
		for (let i = 0; i < label.length; i++) {
			out[offset++] = label.charCodeAt(i);
		}
	}
	out[offset] = 0;
	return out;
}

function buildARecordResponse(name: string, ip: string): Uint8Array {
	const nameBytes = encodeName(name);
	const octets = ip.split(".").map(Number);
	const buf = new Uint8Array(12 + nameBytes.length + 2 + 2 + 4 + 2 + 4);
	const view = new DataView(buf.buffer);
	view.setUint16(0, 0); // ID
	view.setUint16(2, 0x8400); // QR=1, AA=1
	view.setUint16(4, 0); // QDCOUNT
	view.setUint16(6, 1); // ANCOUNT
	view.setUint16(8, 0); // NSCOUNT
	view.setUint16(10, 0); // ARCOUNT
	let offset = 12;
	buf.set(nameBytes, offset);
	offset += nameBytes.length;
	view.setUint16(offset, TYPE_A);
	offset += 2;
	view.setUint16(offset, CLASS_IN | 0x8000); // cache-flush
	offset += 2;
	view.setUint32(offset, 120); // TTL
	offset += 4;
	view.setUint16(offset, 4); // RDLENGTH
	offset += 2;
	for (let i = 0; i < 4; i++) {
		buf[offset++] = octets[i];
	}
	return buf;
}

function buildQueryPacket(): Uint8Array {
	// Not used by parseAResponses directly, but useful for tests that need a
	// query-shaped packet.
	const nameBytes = encodeName("devicesdk.local");
	const buf = new Uint8Array(12 + nameBytes.length + 4);
	const view = new DataView(buf.buffer);
	view.setUint16(2, 0); // query, not response
	view.setUint16(4, 1); // QDCOUNT
	let offset = 12;
	buf.set(nameBytes, offset);
	offset += nameBytes.length;
	view.setUint16(offset, TYPE_A);
	view.setUint16(offset + 2, CLASS_IN);
	return buf;
}

/** What a server with the service answers. The SRV target is compressed. */
function buildServiceResponse(
	name: string,
	{ ip = "192.168.1.42", port = 8443, tls = true, ttl = 120 } = {},
): Uint8Array {
	const instance = `${name}._devicesdk._tcp.local`;
	const record = (owner: string, type: number, rdata: number[]) => [
		...encodeName(owner),
		...[0, type, 0x80, 1, 0, 0, 0, ttl, 0, rdata.length],
		...rdata,
	];
	const host = `${name}.local`;
	const text = `tls=${tls ? 1 : 0}`;
	const header = [0, 0, 0x84, 0, 0, 0, 0, 4, 0, 0, 0, 0];
	return Uint8Array.from([
		...header,
		...record(host, 1, ip.split(".").map(Number)),
		...record("_devicesdk._tcp.local", 12, [...encodeName(instance)]),
		...record(instance, 33, [0, 0, 0, 0, port >> 8, port & 255, 0xc0, 12]),
		...record(instance, 16, [text.length, ...Buffer.from(text)]),
	]);
}

describe("parseResponse", () => {
	it("ignores queries and packets too short to be DNS", () => {
		expect(parseResponse(new Uint8Array(10))).toEqual([]);
		expect(parseResponse(buildQueryPacket())).toEqual([]);
	});

	it("never throws on a truncated packet", () => {
		const packet = buildServiceResponse("lab");
		for (let size = 0; size < packet.length; size++) {
			expect(() => serversIn(packet.slice(0, size))).not.toThrow();
		}
	});
});

describe("serversIn", () => {
	it("reads the address, the port and TLS of a server", () => {
		expect(serversIn(buildServiceResponse("lab"))).toEqual([
			{ name: "lab", url: "https://192.168.1.42:8443" },
		]);
		expect(serversIn(buildServiceResponse("Dev", { tls: false }))).toEqual([
			{ name: "dev", url: "http://192.168.1.42:8443" },
		]);
	});

	it("skips a server that says goodbye", () => {
		expect(serversIn(buildServiceResponse("lab", { ttl: 0 }))).toEqual([]);
	});
});

describe("chooseServer", () => {
	afterEach(() => vi.unstubAllEnvs());
	const [main, lab, shed] = ["devicesdk", "lab", "shed"].map((name) => ({
		name,
		url: `https://${name}`,
	}));

	it("takes the default name or the only one, and never guesses", () => {
		expect(chooseServer([lab, main])).toBe(main);
		expect(chooseServer([lab])).toBe(lab);
		expect(chooseServer([lab, shed])).toBeNull();
		expect(chooseServer([])).toBeNull();
	});

	it("takes only the name in DEVICESDK_MDNS_HOSTNAME", () => {
		vi.stubEnv("DEVICESDK_MDNS_HOSTNAME", "Shed.local");
		expect(chooseServer([main, lab, shed])).toBe(shed);
		expect(chooseServer([main])).toBeNull();
	});
});

describe("discoverServers", () => {
	const originalEnv = { ...process.env };
	let socketEmitter: EventEmitter & {
		bind: () => typeof socketEmitter;
		send: (
			_msg: unknown,
			_port: unknown,
			_address: unknown,
			callback?: (err: Error | null) => void,
		) => typeof socketEmitter;
		close: () => typeof socketEmitter;
		addMembership: () => void;
	};
	let sendCount = 0;

	beforeEach(() => {
		sendCount = 0;
		vi.useFakeTimers({ shouldAdvanceTime: true });
		process.env = { ...originalEnv };
		delete process.env.DEVICESDK_MDNS_HOSTNAME;
		delete process.env.DEVICESDK_MDNS_PORT;

		vi.spyOn(dgram, "createSocket").mockImplementation((() => {
			const emitter = new EventEmitter();
			socketEmitter = Object.assign(emitter, {
				bind() {
					process.nextTick(() => emitter.emit("listening"));
					return socketEmitter;
				},
				send(
					_msg: unknown,
					_port: unknown,
					_address: unknown,
					callback?: (err: Error | null) => void,
				) {
					sendCount++;
					process.nextTick(() => callback?.(null));
					return socketEmitter;
				},
				close() {
					return socketEmitter;
				},
				addMembership() {
					/* no-op */
				},
			});
			return socketEmitter;
		}) as unknown as typeof dgram.createSocket);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		process.env = originalEnv;
	});

	it("uses port 8080 for an older server that only has an address", async () => {
		const promise = discoverServers({ timeoutMs: 1000 });

		// Wait for the socket to be "listening" and the query sent.
		await vi.advanceTimersByTimeAsync(10);

		socketEmitter.emit(
			"message",
			buildARecordResponse("devicesdk.local", "192.168.1.100"),
		);

		await expect(promise).resolves.toEqual([
			{ name: "devicesdk", url: "http://192.168.1.100:8080" },
		]);
	});

	it("honours DEVICESDK_MDNS_HOSTNAME and DEVICESDK_MDNS_PORT", async () => {
		process.env.DEVICESDK_MDNS_HOSTNAME = "myserver";
		process.env.DEVICESDK_MDNS_PORT = "9000";

		const promise = discoverServers({ timeoutMs: 1000 });
		await vi.advanceTimersByTimeAsync(10);

		socketEmitter.emit(
			"message",
			buildARecordResponse("myserver.local", "10.0.0.5"),
		);

		await expect(promise).resolves.toEqual([
			{ name: "myserver", url: "http://10.0.0.5:9000" },
		]);
	});

	it("waits for a second server, and lists each one once", async () => {
		const promise = discoverServers({ timeoutMs: 1000 });
		await vi.advanceTimersByTimeAsync(10);
		socketEmitter.emit("message", buildServiceResponse("shed"));
		await vi.advanceTimersByTimeAsync(100);
		socketEmitter.emit("message", buildServiceResponse("devicesdk"));
		socketEmitter.emit("message", buildServiceResponse("shed"));
		await vi.advanceTimersByTimeAsync(300);
		expect((await promise).map(({ name }) => name)).toEqual([
			"devicesdk",
			"shed",
		]);
	});

	it("finds nothing when no response arrives before the timeout", async () => {
		const promise = discoverServers({ timeoutMs: 500 });
		await vi.advanceTimersByTimeAsync(10);
		await vi.advanceTimersByTimeAsync(600);
		await expect(promise).resolves.toEqual([]);
	});

	it("re-sends the query so a single dropped multicast packet does not fail discovery", async () => {
		// No response arrives, but the query must be sent multiple times
		// inside the window (multicast UDP is lossy).
		const promise = discoverServers({ timeoutMs: 1500 });
		await vi.advanceTimersByTimeAsync(10); // listening + first query
		await vi.advanceTimersByTimeAsync(1600); // retries + overall timeout
		await expect(promise).resolves.toEqual([]);
		expect(sendCount).toBeGreaterThanOrEqual(3);
	});

	it("finds nothing when socket.bind() throws", async () => {
		// A synchronous bind failure must not escape as an unhandled rejection.
		socketEmitter.bind = () => {
			throw new Error("EADDRINUSE");
		};
		await expect(discoverServers({ timeoutMs: 500 })).resolves.toEqual([]);
	});
});
