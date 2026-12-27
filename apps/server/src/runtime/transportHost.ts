import type {
	TransportHost,
	TransportRefusal,
	TransportSession,
} from "@devicesdk/core";
import { WS_MAX_PAYLOAD_BYTES } from "@devicesdk/core";
import { isDeviceTokenActive } from "../foundation/deviceToken";
import { hashToken } from "../foundation/tokenHash";
import type { Env } from "../types";
import type { DeviceMeta } from "./types";

type Services = Pick<Env, "qb" | "DEVICE" | "config">;

/**
 * Checks a device token that arrived outside HTTP and finds the session of its
 * device. The same rules as the WebSocket route, but only device tokens: they
 * are bound to one device.
 */
export async function authenticateTransport(
	services: Services,
	transport: string,
	credentials: { projectSlug: string; deviceSlug: string; token: string },
): Promise<TransportSession | TransportRefusal> {
	const { db } = services.qb;
	const row = db
		.query(
			`SELECT t.id AS token_id, p.id AS project_id, p.user_id, d.id AS device_id,
			        s.version_id, s.entrypoint
			 FROM tokens t
			 JOIN devices d ON d.id = t.device_id
			 JOIN projects p ON p.id = t.project_id AND p.id = d.project_id
			 LEFT JOIN device_scripts s
			        ON s.device_id = d.id AND s.version_id = d.current_version_id
			 WHERE t.token_hash = ?1 AND t.scope LIKE '%device%'
			   AND (t.expires_at IS NULL OR t.expires_at > ?2)
			   AND p.project_slug = ?3 AND d.device_slug = ?4`,
		)
		.get(
			await hashToken(credentials.token, services.config.apiTokenSecret),
			Date.now(),
			credentials.projectSlug,
			credentials.deviceSlug,
		) as {
		token_id: string;
		project_id: string;
		user_id: string;
		device_id: string;
		version_id: string | null;
		entrypoint: string | null;
	} | null;
	if (!row) return "unauthorized";
	if (!row.version_id) return "no_script";

	const meta: DeviceMeta = {
		userId: row.user_id,
		projectId: row.project_id,
		deviceId: row.device_id,
		projectSlug: credentials.projectSlug,
		deviceSlug: credentials.deviceSlug,
		versionId: row.version_id,
		entrypointName: row.entrypoint ?? "",
		transport,
	};
	const session = services.DEVICE.get(meta.projectId, meta.deviceId);
	return {
		open: (connection) => {
			// The token can be revoked between the check above and now.
			if (
				!isDeviceTokenActive(db, row.token_id, meta.projectId, meta.deviceId)
			) {
				return false;
			}
			session.handleDeviceOpen(connection, meta);
			return true;
		},
		message: (connection, message) =>
			session.handleDeviceMessage(connection, message),
		close: (connection, reason) =>
			session.handleDeviceClose(connection, 1000, reason),
	};
}

export function createTransportHost(
	services: Services,
	transport: string,
	options: Pick<TransportHost, "tls" | "port" | "log">,
): TransportHost {
	return {
		...options,
		maxMessageBytes: WS_MAX_PAYLOAD_BYTES,
		authenticate: (credentials) =>
			authenticateTransport(services, transport, credentials),
	};
}
