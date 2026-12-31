// Finds DeviceSDK servers on the local network. Used when the CLI has no
// `--host`, no DEVICESDK_API_URL and no stored credentials.
//
// It browses for the DNS-SD service `_devicesdk._tcp`, which gives the port and
// whether the server uses TLS. A server older than that only answers for its
// name, `<hostname>.local`, so the same packet asks for that too.
//
// Dependency-free: Node's `dgram` and a tiny DNS wire codec.

import dgram from "node:dgram";

const MDNS_ADDRESS = "224.0.0.251";
const MDNS_PORT = 5353;
const DEFAULT_SERVER_PORT = 8080;
const DEFAULT_TIMEOUT_MS = 1500;
/** After the first answer, how long other servers have to answer too. */
const MORE_SERVERS_MS = 300;
const SERVICE_TYPE = "_devicesdk._tcp.local";

const TYPE_A = 1;
const TYPE_PTR = 12;
const TYPE_TXT = 16;
const TYPE_SRV = 33;
const CLASS_IN = 1;

export interface MdnsDiscoveryOptions {
	/** How long to wait for the first answer in ms (default 1500). */
	timeoutMs?: number;
}

export interface DiscoveredServer {
	/** Its `MDNS_HOSTNAME`, for example `devicesdk`. */
	name: string;
	url: string;
}

/** The name to look for, without `.local`. */
function wantedName(): string {
	return (process.env.DEVICESDK_MDNS_HOSTNAME?.trim() || "devicesdk")
		.toLowerCase()
		.replace(/\.local$/, "");
}

/** The port that the user chose, if any. */
function chosenPort(): number | undefined {
	const port = Number(process.env.DEVICESDK_MDNS_PORT);
	return Number.isInteger(port) && port > 0 ? port : undefined;
}

function encodeName(name: string): Uint8Array {
	const labels = name.split(".").filter((label) => label.length > 0);
	let size = 1; // terminating zero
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

function encodeQuery(questions: [name: string, type: number][]): Uint8Array {
	const header = [0, 0, 0, 0, 0, questions.length, 0, 0, 0, 0, 0, 0];
	return Uint8Array.from([
		...header,
		...questions.flatMap(([name, type]) => [
			...encodeName(name),
			...[0, type, 0, CLASS_IN],
		]),
	]);
}

function readName(
	buf: Uint8Array,
	start: number,
): { name: string; offset: number } | null {
	const labels: string[] = [];
	let offset = start;
	let jumped = false;
	let nextOffset = start;
	let guard = 0;

	while (true) {
		if (offset >= buf.length) return null;
		if (guard++ > 128) return null; // pointer loop / pathological input
		const len = buf[offset];
		if (len === 0) {
			if (!jumped) nextOffset = offset + 1;
			break;
		}
		if ((len & 0xc0) === 0xc0) {
			// Compression pointer: top two bits set, 14-bit offset follows.
			if (offset + 1 >= buf.length) return null;
			if (!jumped) nextOffset = offset + 2;
			offset = ((len & 0x3f) << 8) | buf[offset + 1];
			jumped = true;
			continue;
		}
		if ((len & 0xc0) !== 0) return null; // reserved label type
		const labelStart = offset + 1;
		if (labelStart + len > buf.length) return null;
		labels.push(
			String.fromCharCode(...buf.subarray(labelStart, labelStart + len)),
		);
		offset = labelStart + len;
	}
	return { name: labels.join("."), offset: nextOffset };
}

function parseIpv4(octets: Uint8Array, start: number): string {
	return `${octets[start]}.${octets[start + 1]}.${octets[start + 2]}.${octets[start + 3]}`;
}

interface DnsAnswer {
	name: string;
	type: number;
	/** Address of an A, target of a PTR or SRV, pairs of a TXT. */
	value: string;
	/** Only of an SRV. */
	port: number;
}

/** The records of an mDNS response; empty for anything else. */
export function parseResponse(packet: Uint8Array): DnsAnswer[] {
	if (packet.length < 12) return [];
	const view = new DataView(
		packet.buffer,
		packet.byteOffset,
		packet.byteLength,
	);
	const isResponse = (view.getUint16(2) & 0x8000) !== 0;
	if (!isResponse) return [];

	let offset = 12;
	for (let i = 0; i < view.getUint16(4); i++) {
		const parsed = readName(packet, offset);
		if (!parsed) return [];
		offset = parsed.offset + 4; // type + class
	}

	const answers: DnsAnswer[] = [];
	const count = view.getUint16(6) + view.getUint16(8) + view.getUint16(10);
	for (let i = 0; i < count; i++) {
		const parsed = readName(packet, offset);
		if (!parsed || parsed.offset + 10 > packet.length) break;
		offset = parsed.offset;
		const type = view.getUint16(offset);
		const ttl = view.getUint32(offset + 4);
		const length = view.getUint16(offset + 8);
		offset += 10;
		if (offset + length > packet.length) break;
		const name = parsed.name.toLowerCase();
		let value: string | undefined;
		let port = 0;
		if (type === TYPE_A && length === 4) {
			value = parseIpv4(packet, offset);
		} else if (type === TYPE_PTR) {
			value = readName(packet, offset)?.name.toLowerCase();
		} else if (type === TYPE_SRV && length > 6) {
			port = view.getUint16(offset + 4);
			value = readName(packet, offset + 6)?.name.toLowerCase();
		} else if (type === TYPE_TXT) {
			value = new TextDecoder().decode(
				packet.subarray(offset, offset + length),
			);
		}
		// TTL 0: the server is stopping.
		if (value !== undefined && ttl > 0) {
			answers.push({ name, type, value, port });
		}
		offset += length;
	}
	return answers;
}

/** The servers in one response. */
export function serversIn(packet: Uint8Array): DiscoveredServer[] {
	const answers = parseResponse(packet);
	const address = (host: string) =>
		answers.find(({ name, type }) => type === TYPE_A && name === host)?.value;
	const suffix = `.${SERVICE_TYPE}`;
	return answers.flatMap(({ name, type, value: host, port }) => {
		if (type !== TYPE_SRV || !name.endsWith(suffix)) return [];
		const tls = answers.some(
			(other) =>
				other.type === TYPE_TXT &&
				other.name === name &&
				other.value.includes("tls=1"),
		);
		return {
			name: name.slice(0, -suffix.length),
			// Not every system resolves `.local`, so the address comes first.
			url: `${tls ? "https" : "http"}://${address(host) ?? host}:${chosenPort() ?? port}`,
		};
	});
}

/** The server to use, or null when the user has to choose. */
export function chooseServer(
	servers: DiscoveredServer[],
): DiscoveredServer | null {
	const wanted = servers.find(({ name }) => name === wantedName());
	if (wanted) return wanted;
	return servers.length === 1 && !process.env.DEVICESDK_MDNS_HOSTNAME
		? servers[0]
		: null;
}

/** Every server that answers, sorted by name. */
export async function discoverServers(
	options?: MdnsDiscoveryOptions,
): Promise<DiscoveredServer[]> {
	const host = `${wantedName()}.local`;
	const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

	return new Promise((resolve) => {
		const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
		const found = new Map<string, DiscoveredServer>();
		/** From a server without the service: only its address is known. */
		let older: DiscoveredServer | undefined;
		let finished = false;
		const timers: ReturnType<typeof setTimeout>[] = [];

		function finish() {
			if (finished) return;
			finished = true;
			for (const timer of timers) clearTimeout(timer);
			try {
				socket.close();
			} catch {
				// best-effort
			}
			if (older && !found.has(older.name)) found.set(older.name, older);
			resolve([...found.values()].sort((a, b) => a.name.localeCompare(b.name)));
		}

		socket.on("error", finish);

		socket.on("message", (packet) => {
			const first = found.size === 0 && !older;
			for (const server of serversIn(packet)) {
				if (!found.has(server.name)) found.set(server.name, server);
			}
			const address = parseResponse(packet).find(
				({ name, type }) => type === TYPE_A && name === host,
			);
			if (address) {
				older ??= {
					name: wantedName(),
					url: `http://${address.value}:${chosenPort() ?? DEFAULT_SERVER_PORT}`,
				};
			}
			if (first && (found.size > 0 || older)) {
				timers.push(setTimeout(finish, MORE_SERVERS_MS));
			}
		});

		socket.on("listening", () => {
			try {
				socket.addMembership(MDNS_ADDRESS);
			} catch {
				// Multicast join can fail in restricted networks; the query may
				// still reach the local segment on some systems.
			}
			const query = encodeQuery([
				[SERVICE_TYPE, TYPE_PTR],
				[host, TYPE_A],
			]);
			const send = () => {
				socket.send(query, MDNS_PORT, MDNS_ADDRESS, (err) => {
					if (err) finish();
				});
			};
			// Multicast UDP is lossy, so ask a few times inside the window.
			const interval = Math.max(100, Math.floor(timeoutMs / 3));
			send();
			timers.push(setTimeout(send, interval), setTimeout(send, 2 * interval));
		});

		timers.push(setTimeout(finish, timeoutMs));
		try {
			socket.bind();
		} catch {
			// A synchronous bind failure must not escape as an unhandled
			// rejection: no server was found.
			finish();
		}
	});
}
