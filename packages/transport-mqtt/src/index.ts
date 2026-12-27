import net from "node:net";
import tls from "node:tls";
import type {
	TransportConnection,
	TransportHandle,
	TransportHost,
	TransportPlugin,
	TransportSession,
} from "@devicesdk/core";
import { Aedes, type AuthenticateError, type Client } from "aedes";

/** Return codes of a refused CONNECT, MQTT 3.1.1 section 3.2.2.3. */
const SERVER_UNAVAILABLE = 3;
const NOT_AUTHORIZED = 5;

/** Room for the topic and the header of a message with the largest payload. */
const PACKET_OVERHEAD_BYTES = 1024;
const TLS_HANDSHAKE_TIMEOUT_MS = 15_000;

/** One device: who it is, and its connection once the broker accepted it. */
interface Peer {
	up: string;
	down: string;
	session: TransportSession;
	connection: TransportConnection;
}

function refuse(message: string, returnCode: number): AuthenticateError {
	return Object.assign(new Error(message), { returnCode });
}

/** `project/device`, the user name and client id of a device. */
export function parseIdentity(
	value: string,
): { projectSlug: string; deviceSlug: string } | null {
	const [projectSlug, deviceSlug, ...rest] = value.split("/");
	if (!projectSlug || !deviceSlug || rest.length > 0) return null;
	// Part of the topics, where these are wildcards.
	if (/[+#]/.test(value)) return null;
	return { projectSlug, deviceSlug };
}

async function start(host: TransportHost): Promise<TransportHandle> {
	const peers = new WeakMap<Client, Peer>();

	const broker = await Aedes.createBroker({
		maximumPacketSize: host.maxMessageBytes + PACKET_OVERHEAD_BYTES,
		connectTimeout: 15_000,
		// A device has one subscription.
		maxSubscriptions: 4,

		authenticate: (client, username, password, done) => {
			const identity = parseIdentity(username ?? "");
			// A second connection with the same client id closes the first one, so
			// nobody may use the id of another device.
			if (!identity || client.id !== username) {
				const error = "The client id and the user name must be project/device";
				host.log.warn("MQTT connection refused", { client: client.id, error });
				done(refuse(error, NOT_AUTHORIZED), false);
				return;
			}
			host
				.authenticate({ ...identity, token: password?.toString() ?? "" })
				.then((session) => {
					if (session === "unauthorized" || session === "no_script") {
						host.log.warn("MQTT connection refused", {
							client: client.id,
							error: session,
						});
						const code =
							session === "no_script" ? SERVER_UNAVAILABLE : NOT_AUTHORIZED;
						done(refuse(session, code), false);
						return;
					}
					const down = `devicesdk/${username}/down`;
					peers.set(client, {
						up: `devicesdk/${username}/up`,
						down,
						session,
						connection: {
							send: (message) => {
								if (client.closed) throw new Error("Device not connected");
								client.publish(
									{
										cmd: "publish",
										topic: down,
										payload: message,
										qos: 0,
										retain: false,
										dup: false,
									},
									() => {},
								);
							},
							// The broker writes a message in the next turn of the event loop.
							close: () => setImmediate(() => client.close()),
						},
					});
					done(null, true);
				})
				.catch((error) => {
					host.log.error(error, "MQTT login failed");
					done(refuse("Server error", SERVER_UNAVAILABLE), false);
				});
		},

		authorizeSubscribe: (client, subscription, done) => {
			const own = subscription.topic === peers.get(client)?.down;
			done(null, own ? { ...subscription, qos: 0 } : null);
		},

		authorizePublish: (client, packet, done) => {
			const peer = client && peers.get(client);
			if (!peer || packet.topic !== peer.up) {
				done(new Error(`Not allowed to publish to ${packet.topic}`));
				return;
			}
			peer.session.message(peer.connection, packet.payload.toString());
			// Nobody subscribes to this topic; a retained copy would only use memory.
			packet.retain = false;
			done(null);
		},
	});

	broker.on("client", (client) => {
		const peer = peers.get(client);
		if (peer && !peer.session.open(peer.connection)) client.close();
	});
	broker.on("clientDisconnect", (client) => {
		const peer = peers.get(client);
		peers.delete(client);
		peer?.session.close(peer.connection, "MQTT connection closed");
	});
	broker.on("clientError", (client, error) => {
		// A refused login is in the log already.
		if (!peers.has(client)) return;
		host.log.warn("MQTT client error", {
			client: client.id,
			error: error.message,
		});
	});

	const server = host.tls
		? tls.createServer(
				{ ...host.tls, handshakeTimeout: TLS_HANDSHAKE_TIMEOUT_MS },
				(socket) => broker.handle(socket),
			)
		: net.createServer((socket) => broker.handle(socket));

	try {
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(host.port, () => {
				server.off("error", reject);
				resolve();
			});
		});
	} catch (error) {
		broker.close();
		throw error;
	}
	server.on("error", (error) => host.log.error(error, "MQTT port failed"));
	host.log.info("MQTT broker ready", {
		port: (server.address() as net.AddressInfo).port,
		tls: host.tls !== null,
	});

	return {
		stop: async () => {
			const closed = new Promise<void>((resolve) =>
				server.close(() => resolve()),
			);
			await new Promise<void>((resolve) => broker.close(() => resolve()));
			// A connection that never finished its login is not known to the broker.
			await Promise.race([closed, new Promise((r) => setTimeout(r, 1000))]);
		},
	};
}

const plugin: TransportPlugin = { name: "mqtt", start };
export default plugin;
