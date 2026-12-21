import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TestTlsCert {
	dir: string;
	certPem: string;
	keyPem: string;
	cleanup(): void;
}

/** Generates a short-lived self-signed certificate for local HTTPS tests. */
export function generateTestTlsCert(hostname: string): TestTlsCert {
	const dir = mkdtempSync(join(tmpdir(), "dsdk-cimd-tls-"));
	const certPath = join(dir, "cert.pem");
	const keyPath = join(dir, "key.pem");
	const result = spawnSync(
		"openssl",
		[
			"req",
			"-x509",
			"-newkey",
			"rsa:2048",
			"-nodes",
			"-keyout",
			keyPath,
			"-out",
			certPath,
			"-days",
			"2",
			"-subj",
			`/CN=${hostname}`,
			"-addext",
			`subjectAltName=DNS:${hostname}`,
		],
		{ encoding: "utf-8" },
	);
	if (result.status !== 0) {
		rmSync(dir, { recursive: true, force: true });
		throw new Error(
			`openssl failed generating test certificate: ${result.stderr}`,
		);
	}
	return {
		dir,
		certPem: readFileSync(certPath, "utf-8"),
		keyPem: readFileSync(keyPath, "utf-8"),
		cleanup() {
			rmSync(dir, { recursive: true, force: true });
		},
	};
}
