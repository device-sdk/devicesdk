import { describe, expect, test } from "bun:test";
import {
	CLASS_IN,
	encodeName,
	encodeResponse,
	encodeSrvRdata,
	encodeTxtRdata,
	FLAG_TOP_BIT,
	parseIpv4,
	parseQuery,
	TYPE_A,
	TYPE_ANY,
	TYPE_PTR,
} from "./dnsPacket";

/** Build a minimal DNS query buffer for a single question. */
function buildQuery(
	name: string,
	type: number,
	{ id = 0x1234, unicast = false }: { id?: number; unicast?: boolean } = {},
): Uint8Array {
	const nameBytes = encodeName(name);
	const buf = new Uint8Array(12 + nameBytes.length + 4);
	const view = new DataView(buf.buffer);
	view.setUint16(0, id);
	view.setUint16(2, 0x0000); // QR=0 query
	view.setUint16(4, 1); // QDCOUNT
	buf.set(nameBytes, 12);
	const offset = 12 + nameBytes.length;
	view.setUint16(offset, type);
	view.setUint16(offset + 2, CLASS_IN | (unicast ? FLAG_TOP_BIT : 0));
	return buf;
}

describe("encodeName", () => {
	test("encodes a multi-label name as length-prefixed labels", () => {
		expect([...encodeName("devicesdk.local")]).toEqual([
			9,
			...[..."devicesdk"].map((c) => c.charCodeAt(0)),
			5,
			...[..."local"].map((c) => c.charCodeAt(0)),
			0,
		]);
	});
});

describe("parseIpv4", () => {
	test("parses dotted quad", () => {
		expect([...parseIpv4("192.168.1.42")]).toEqual([192, 168, 1, 42]);
	});
	test("rejects malformed addresses", () => {
		expect(() => parseIpv4("192.168.1")).toThrow();
		expect(() => parseIpv4("256.0.0.1")).toThrow();
		expect(() => parseIpv4("a.b.c.d")).toThrow();
	});
});

describe("parseQuery", () => {
	test("decodes a single A question", () => {
		const parsed = parseQuery(buildQuery("devicesdk.local", TYPE_A));
		expect(parsed).not.toBeNull();
		expect(parsed?.isResponse).toBe(false);
		expect(parsed?.id).toBe(0x1234);
		expect(parsed?.questions).toEqual([
			{
				name: "devicesdk.local",
				type: TYPE_A,
				qclass: CLASS_IN,
				unicast: false,
			},
		]);
	});

	test("lower-cases the name and reads the QU bit", () => {
		const parsed = parseQuery(
			buildQuery("DeviceSDK.Local", TYPE_ANY, { unicast: true }),
		);
		expect(parsed?.questions[0]).toEqual({
			name: "devicesdk.local",
			type: TYPE_ANY,
			qclass: CLASS_IN,
			unicast: true,
		});
	});

	test("returns null for truncated input", () => {
		expect(parseQuery(new Uint8Array(4))).toBeNull();
	});

	test("returns null when a name runs off the end", () => {
		// QDCOUNT says 1 question but the buffer ends mid-name.
		const buf = new Uint8Array(12 + 2);
		const view = new DataView(buf.buffer);
		view.setUint16(4, 1);
		buf[12] = 9; // claims a 9-byte label with no bytes following
		expect(parseQuery(buf)).toBeNull();
	});
});

describe("encodeResponse", () => {
	test("writes the header and every record", () => {
		const packet = encodeResponse(
			[
				{
					name: "a.local",
					type: TYPE_A,
					ttl: 120,
					cacheFlush: true,
					rdata: parseIpv4("192.168.1.42"),
				},
				{
					name: "_x._tcp.local",
					type: TYPE_PTR,
					ttl: 4500,
					cacheFlush: false,
					rdata: encodeName("a"),
				},
			],
			7,
		);
		expect([...packet]).toEqual([
			...[0, 7, 0x84, 0, 0, 0, 0, 2, 0, 0, 0, 0],
			...encodeName("a.local"),
			...[0, 1, 0x80, 1, 0, 0, 0, 120, 0, 4, 192, 168, 1, 42],
			...encodeName("_x._tcp.local"),
			...[0, 12, 0, 1, 0, 0, 0x11, 0x94, 0, 3, 1, 97, 0],
		]);
	});

	test("encodes SRV and TXT data", () => {
		expect([...encodeSrvRdata(8080, "a")]).toEqual([
			0, 0, 0, 0, 0x1f, 0x90, 1, 97, 0,
		]);
		expect([...encodeTxtRdata(["t=1", "ab"])]).toEqual([
			3, 116, 61, 49, 2, 97, 98,
		]);
	});
});
