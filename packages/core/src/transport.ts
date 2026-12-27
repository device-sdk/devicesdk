/**
 * The contract between the server and a device transport: the code that accepts
 * the connections of the boards. The WebSocket is built into the server; MQTT
 * and the files in `DATA_DIR/plugins` are transport plugins.
 */

export const TRANSPORT_NAMES = ["websocket", "mqtt"] as const;
export type TransportName = (typeof TRANSPORT_NAMES)[number];

/** One live connection. The transport keeps one object for each connection. */
export interface TransportConnection {
	/** Sends one JSON message to the device. */
	send(message: string): void;
	close(code?: number, reason?: string): void;
}

/** What a transport calls while one device is connected. */
export interface TransportSession {
	/**
	 * The device is connected. Returns false when its token was revoked in the
	 * meantime: close the connection.
	 */
	open(connection: TransportConnection): boolean;
	/** One JSON message from the device, as text. */
	message(connection: TransportConnection, message: string): void;
	close(connection: TransportConnection, reason: string): void;
}

/** Why a device cannot connect. */
export type TransportRefusal = "unauthorized" | "no_script";

/** What the server gives to a transport. */
export interface TransportHost {
	/** Checks the token of a device and finds its session. */
	authenticate(credentials: {
		projectSlug: string;
		deviceSlug: string;
		token: string;
	}): Promise<TransportSession | TransportRefusal>;
	/** The certificate of the server; null when the server runs without TLS. */
	tls: { cert: string; key: string } | null;
	/** Largest message that a device may send, in bytes. */
	maxMessageBytes: number;
	/** The port from the server settings; 0 for a plugin in `DATA_DIR/plugins`. */
	port: number;
	log: {
		info(message: string, context?: Record<string, unknown>): void;
		warn(message: string, context?: Record<string, unknown>): void;
		error(
			error: unknown,
			message: string,
			context?: Record<string, unknown>,
		): void;
	};
}

/** A running transport. */
export interface TransportHandle {
	/** Closes the port and every connection. */
	stop(): Promise<void>;
}

/** The default export of a transport plugin. */
export interface TransportPlugin {
	/** Short name for the log, for example "mqtt". */
	name: string;
	/**
	 * Opens the port. The server stops and starts the plugin again when its
	 * certificate changes.
	 */
	start(host: TransportHost): Promise<TransportHandle>;
}
