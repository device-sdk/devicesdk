/** Listener material served by one TLS generation. */
export interface TlsServeMaterial {
	leafPem: string;
	keyPem: string;
	chainPem: string;
}

interface RotateOptions<T> {
	server: T;
	current: TlsServeMaterial;
	next: TlsServeMaterial;
	serve: (material: TlsServeMaterial) => T;
	stop: (server: T) => void;
	onRotated: (material: TlsServeMaterial) => void;
	onFallback: (error: unknown, current: TlsServeMaterial) => void;
}

/**
 * Restarts the TLS listener only when the in-memory served leaf changes.
 * The disk copy is not authoritative: another process may write it, but this
 * listener keeps serving what it actually loaded. If the new bind fails
 * (e.g. EADDRINUSE), the old leaf is served again instead of leaving the
 * server down; active WebSocket clients are dropped by the restart and the
 * firmware reconnect ladder brings them back.
 */
export function rotateTlsListener<T>({
	server,
	current,
	next,
	serve,
	stop,
	onRotated,
	onFallback,
}: RotateOptions<T>): {
	server: T;
	active: TlsServeMaterial;
	rotated: boolean;
} {
	if (next.leafPem === current.leafPem) {
		return { server, active: current, rotated: false };
	}
	stop(server);
	try {
		const started = serve(next);
		onRotated(next);
		return { server: started, active: next, rotated: true };
	} catch (error) {
		const resumed = serve(current);
		onFallback(error, current);
		return { server: resumed, active: current, rotated: false };
	}
}
