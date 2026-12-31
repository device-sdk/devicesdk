// Multicast-DNS responder advertising this server as `<hostname>.local`.
//
// Self-hosted devices (ESP32/Pico) can then be flashed with a stable hostname
// like `devicesdk.local:8080` and resolve the server's current LAN IP over
// mDNS - no static IP required. The advertised name is configurable so several
// DeviceSDK servers can coexist on one network (`devicesdk.local`,
// `devicesdk-2.local`, …).
//
// It also announces the service `_devicesdk._tcp` (DNS-SD, RFC 6763) with the
// port and whether it uses TLS, so the CLI finds servers with any name or port.
//
// Zero dependencies: a tiny hand-rolled responder over `node:dgram` (Bun's
// multicast support is verified working). We only answer for our own names. There
// is no probing for name conflicts and no known-answer suppression.

import dgram from "node:dgram";
import { networkInterfaces } from "node:os";
import { logger } from "../logger";
import { isVirtualInterface } from "../networkInterfaces";
import {
	type DnsRecord,
	encodeName,
	encodeResponse,
	encodeSrvRdata,
	encodeTxtRdata,
	parseIpv4,
	parseQuery,
	TYPE_A,
	TYPE_ANY,
	TYPE_PTR,
	TYPE_SRV,
	TYPE_TXT,
} from "./dnsPacket";

const MDNS_ADDRESS = "224.0.0.251";
const MDNS_PORT = 5353;
export const SERVICE_TYPE = "_devicesdk._tcp.local";
/** The name that lists every service type of a network. */
const SERVICE_LIST = "_services._dns-sd._udp.local";
const HOST_TTL = 120;
const SERVICE_TTL = 4500;

export interface MdnsResponder {
	/** The fully-qualified advertised name, e.g. `devicesdk.local`. */
	readonly fqdn: string;
	/** Stop announcing (sends a TTL-0 goodbye) and close the socket. */
	stop(): void;
}

export interface StartMdnsOptions {
	/** Short hostname without the `.local` suffix, e.g. `devicesdk`. */
	hostname: string;
	/** Port of the API and the dashboard. */
	servicePort: number;
	tls: boolean;
	/** UDP port to bind; defaults to the standard mDNS port 5353. Injectable for tests. */
	port?: number;
	/** Override the advertised IPv4 addresses; defaults to live LAN interfaces. */
	getAddresses?: () => string[];
}

/** IPv4 addresses that other computers can reach, recomputed each call. */
export function localIpv4Addresses(): string[] {
	const out: string[] = [];
	for (const [name, addrs] of Object.entries(networkInterfaces())) {
		if (!addrs || isVirtualInterface(name)) continue;
		for (const addr of addrs) {
			// `family` is "IPv4" on Node 18+/Bun (older Node used the number 4).
			const isV4 = addr.family === "IPv4" || (addr.family as unknown) === 4;
			if (isV4 && !addr.internal) out.push(addr.address);
		}
	}
	return out;
}

export interface Advertisement {
	hostname: string;
	addresses: string[];
	servicePort: number;
	tls: boolean;
}

/** Every record of this server. */
function allRecords(ad: Advertisement): DnsRecord[] {
	const host = `${ad.hostname}.local`;
	const instance = `${ad.hostname}.${SERVICE_TYPE}`;
	const unique = { ttl: HOST_TTL, cacheFlush: true };
	const shared = { type: TYPE_PTR, ttl: SERVICE_TTL, cacheFlush: false };
	return [
		{ ...shared, name: SERVICE_LIST, rdata: encodeName(SERVICE_TYPE) },
		{ ...shared, name: SERVICE_TYPE, rdata: encodeName(instance) },
		{
			...unique,
			name: instance,
			type: TYPE_SRV,
			rdata: encodeSrvRdata(ad.servicePort, host),
		},
		{
			...unique,
			name: instance,
			type: TYPE_TXT,
			rdata: encodeTxtRdata(["txtvers=1", `tls=${ad.tls ? 1 : 0}`]),
		},
		...ad.addresses.map((address) => ({
			...unique,
			name: host,
			type: TYPE_A,
			rdata: parseIpv4(address),
		})),
	];
}

/**
 * Pure core: the response to one inbound packet, or `null` if it asks nothing
 * about this server. Free of I/O so that it can be tested without sockets.
 */
export function buildResponseForQuery(
	packet: Uint8Array,
	ad: Advertisement,
): Uint8Array | null {
	if (ad.addresses.length === 0) return null;
	const parsed = parseQuery(packet);
	if (!parsed || parsed.isResponse) return null;
	const all = allRecords(ad);
	const answers = new Set<DnsRecord>();
	for (const { name, type } of parsed.questions) {
		for (const record of all) {
			if (record.name.toLowerCase() !== name) continue;
			if (type !== TYPE_ANY && type !== record.type) continue;
			answers.add(record);
			// Whoever asks for the service gets its host, port and address too.
			if (name === SERVICE_LIST) continue;
			for (const more of all) {
				const follows =
					more.type === TYPE_A ||
					(record.type !== TYPE_A && more.type !== TYPE_PTR);
				if (follows) answers.add(more);
			}
		}
	}
	return answers.size > 0 ? encodeResponse([...answers], parsed.id) : null;
}

/**
 * Start the responder. Binds the mDNS multicast group, answers matching
 * queries and sends a gratuitous announcement on
 * start so caches populate before the first query.
 */
export function startMdnsResponder(options: StartMdnsOptions): MdnsResponder {
	const fqdn = `${options.hostname}.local`;
	const port = options.port ?? MDNS_PORT;
	const getAddresses = options.getAddresses ?? localIpv4Addresses;
	const advertisement = (): Advertisement => ({
		...options,
		addresses: getAddresses(),
	});
	const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
	let closed = false;

	socket.on("error", (err) => {
		logger.error(err, "mDNS responder socket error", { fqdn });
		socket.close();
	});

	socket.on("message", (msg, rinfo) => {
		if (closed) return;
		try {
			const response = buildResponseForQuery(msg, advertisement());
			if (!response) return;
			socket.send(response, rinfo.port, rinfo.address);
			// A full mDNS client asks from port 5353 and listens to the group.
			// The direct reply above is for one-shot resolvers (lwIP, the CLI).
			if (rinfo.port === MDNS_PORT) {
				socket.send(response, MDNS_PORT, MDNS_ADDRESS);
			}
		} catch (err) {
			logger.error(err, "mDNS responder failed handling query", { fqdn });
		}
	});

	socket.on("listening", () => {
		try {
			socket.addMembership(MDNS_ADDRESS);
		} catch (err) {
			// Multicast join can fail in containers without a multicast route;
			// the responder still answers unicast queries, so log and continue.
			logger.warn("mDNS multicast join failed; unicast-only", {
				fqdn,
				errorMessage: (err as Error).message,
			});
		}
		try {
			announce();
		} catch (err) {
			logger.error(err, "mDNS responder failed sending announcement", {
				fqdn,
			});
		}
		logger.info("mDNS responder advertising", {
			fqdn,
			addresses: getAddresses(),
		});
	});

	function announce({ goodbye = false } = {}) {
		const ad = advertisement();
		if (ad.addresses.length === 0) return;
		let records = allRecords(ad);
		if (goodbye) {
			records = records
				// The type may still have other servers.
				.filter(({ name }) => name !== SERVICE_LIST)
				.map((record) => ({ ...record, ttl: 0 }));
		}
		socket.send(encodeResponse(records), MDNS_PORT, MDNS_ADDRESS);
	}

	socket.bind(port);

	return {
		fqdn,
		stop() {
			if (closed) return;
			closed = true;
			// RFC 6762 §10.1 goodbye: re-announce with TTL 0 so caches evict us.
			try {
				announce({ goodbye: true });
			} catch {
				// best-effort on shutdown
			}
			socket.close();
		},
	};
}
