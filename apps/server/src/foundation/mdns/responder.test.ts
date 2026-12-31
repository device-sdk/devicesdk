import { afterEach, describe, expect, test } from "bun:test";
import dgram from "node:dgram";
import {
	CLASS_IN,
	encodeName,
	parseQuery,
	TYPE_A,
	TYPE_ANY,
	TYPE_PTR,
	TYPE_SRV,
	TYPE_TXT,
} from "./dnsPacket";
import {
	type Advertisement,
	buildResponseForQuery,
	localIpv4Addresses,
	type MdnsResponder,
	startMdnsResponder,
} from "./responder";

function buildQuery(name: string, type: number): Uint8Array {
	const nameBytes = encodeName(name);
	const buf = new Uint8Array(12 + nameBytes.length + 4);
	const view = new DataView(buf.buffer);
	view.setUint16(0, 0x4242);
	view.setUint16(4, 1); // QDCOUNT
	buf.set(nameBytes, 12);
	const offset = 12 + nameBytes.length;
	view.setUint16(offset, type);
	view.setUint16(offset + 2, CLASS_IN);
	return buf;
}

const AD: Advertisement = {
	hostname: "devicesdk",
	addresses: ["192.168.1.42"],
	servicePort: 8443,
	tls: true,
};

/** The type of each record, and whether it has the cache-flush bit. */
function records(packet: Uint8Array | null): [number, boolean][] {
	if (!packet) return [];
	const view = new DataView(packet.buffer, packet.byteOffset);
	const out: [number, boolean][] = [];
	let offset = 12;
	for (let i = 0; i < view.getUint16(6); i++) {
		while (packet[offset] !== 0) offset += packet[offset] + 1;
		offset++;
		out.push([
			view.getUint16(offset),
			(view.getUint16(offset + 2) & 0x8000) !== 0,
		]);
		offset += 10 + view.getUint16(offset + 8);
	}
	return out;
}

describe("buildResponseForQuery", () => {
	test("answers an A query for our name", () => {
		const res = buildResponseForQuery(
			buildQuery("devicesdk.local", TYPE_A),
			AD,
		);
		expect(res).not.toBeNull();
		const parsed = new DataView((res as Uint8Array).buffer);
		expect(parsed.getUint16(6)).toBe(1); // one answer
	});

	test("answers an ANY query for our name", () => {
		const res = buildResponseForQuery(
			buildQuery("devicesdk.local", TYPE_ANY),
			AD,
		);
		expect(res).not.toBeNull();
	});

	test("matches case-insensitively", () => {
		const res = buildResponseForQuery(
			buildQuery("DEVICESDK.LOCAL", TYPE_A),
			AD,
		);
		expect(res).not.toBeNull();
	});

	test("ignores queries for other names", () => {
		const res = buildResponseForQuery(buildQuery("other.local", TYPE_A), AD);
		expect(res).toBeNull();
	});

	test("ignores non-A/ANY question types (e.g. AAAA)", () => {
		const res = buildResponseForQuery(
			buildQuery("devicesdk.local", 28 /* AAAA */),
			AD,
		);
		expect(res).toBeNull();
	});

	test("ignores responses (QR set)", () => {
		const query = buildQuery("devicesdk.local", TYPE_A);
		new DataView(query.buffer).setUint16(2, 0x8400); // mark as response
		expect(buildResponseForQuery(query, AD)).toBeNull();
	});

	test("returns null when there are no addresses", () => {
		const res = buildResponseForQuery(buildQuery("devicesdk.local", TYPE_A), {
			...AD,
			addresses: [],
		});
		expect(res).toBeNull();
	});

	test("answers a search for servers with everything needed to connect", () => {
		const reply = buildResponseForQuery(
			buildQuery("_DeviceSDK._tcp.local", TYPE_PTR),
			AD,
		);
		// The PTR is shared with other servers, so it does not flush caches.
		expect(records(reply)).toEqual([
			[TYPE_PTR, false],
			[TYPE_SRV, true],
			[TYPE_TXT, true],
			[TYPE_A, true],
		]);
		const text = Buffer.from(reply as Uint8Array).toString("latin1");
		expect(text).toContain("tls=1");
		expect(text).toContain("\x20\xfb"); // 8443
	});

	test("answers for the instance and in the list of services", () => {
		const types = (name: string, type: number) =>
			records(buildResponseForQuery(buildQuery(name, type), AD)).map(
				([found]) => found,
			);
		expect(types("devicesdk._devicesdk._tcp.local", TYPE_SRV)).toEqual([
			TYPE_SRV,
			TYPE_TXT,
			TYPE_A,
		]);
		expect(types("_services._dns-sd._udp.local", TYPE_PTR)).toEqual([TYPE_PTR]);
		expect(types("_http._tcp.local", TYPE_PTR)).toEqual([]);
	});

	test("returns null on a malformed packet", () => {
		expect(buildResponseForQuery(new Uint8Array(3), AD)).toBeNull();
	});
});

describe("localIpv4Addresses", () => {
	test("returns dotted-quad strings without loopback", () => {
		for (const addr of localIpv4Addresses()) {
			expect(addr).toMatch(/^\d{1,3}(\.\d{1,3}){3}$/);
			expect(addr).not.toBe("127.0.0.1");
		}
	});
});

describe("startMdnsResponder (socket)", () => {
	let responder: MdnsResponder | undefined;
	let client: dgram.Socket | undefined;

	afterEach(() => {
		responder?.stop();
		responder = undefined;
		client?.close();
		client = undefined;
	});

	test("replies unicast to a query on a fixed test port", async () => {
		// Bind a known port and a fixed test address so the result does not
		// depend on the host's real interfaces or multicast delivery - we send
		// the query unicast straight at the responder.
		const PORT = 53531;
		responder = startMdnsResponder({
			hostname: "devicesdk",
			servicePort: 8080,
			tls: true,
			port: PORT,
			getAddresses: () => ["192.168.1.42"],
		});

		client = dgram.createSocket({ type: "udp4", reuseAddr: true });
		const got = new Promise<Uint8Array>((resolve) => {
			client?.on("message", (msg) => resolve(new Uint8Array(msg)));
		});
		await new Promise<void>((resolve) => client?.bind(0, resolve));

		const query = buildQuery("devicesdk.local", TYPE_A);
		client.send(query, PORT, "127.0.0.1");

		const reply = await Promise.race([
			got,
			new Promise<null>((r) => setTimeout(() => r(null), 2000)),
		]);
		expect(reply).not.toBeNull();
		const parsed = parseQuery(reply as Uint8Array);
		// It's a response with an answer; our parser reads the header bits.
		expect(parsed?.isResponse).toBe(true);
		const view = new DataView((reply as Uint8Array).buffer);
		expect(view.getUint16(6)).toBe(1); // one A answer
	});
});
