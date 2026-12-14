import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getApiUrl } from "../api/shared.js";
import { tlsStatus } from "../api/tls.js";
import { requireAuth } from "../credentials.js";
import { EXIT } from "../exitCodes.js";
import { emitJsonSuccess, isJsonMode } from "../output.js";

interface TlsOptions {
	json?: boolean;
	insecure?: boolean;
}

const knownHosts = () => join(homedir(), ".devicesdk", "known_hosts.json");

function hostKey(url: string): string {
	return new URL(url).host;
}

function readKnown(): Record<string, string> {
	try {
		return JSON.parse(readFileSync(knownHosts(), "utf-8")) as Record<
			string,
			string
		>;
	} catch {
		return {};
	}
}

function saveKnown(host: string, fingerprint: string): void {
	mkdirSync(join(homedir(), ".devicesdk"), { recursive: true, mode: 0o700 });
	const all = readKnown();
	all[host] = fingerprint;
	writeFileSync(knownHosts(), `${JSON.stringify(all, null, 2)}\n`, {
		mode: 0o600,
	});
	chmodSync(knownHosts(), 0o600);
}

async function status(options: TlsOptions): Promise<void> {
	const token = await requireAuth();
	const status = await tlsStatus(token);
	const host = hostKey(await getApiUrl());
	const known = readKnown();
	if (!options.insecure) {
		if (!known[host]) {
			saveKnown(host, status.fingerprint);
			console.error(`Pinned ${host} CA (TOFU): ${status.fingerprint}`);
		} else if (known[host] !== status.fingerprint) {
			const message = `CA fingerprint changed for ${host}: ${known[host]} -> ${status.fingerprint}`;
			console.error(`✗ ${message}`);
			console.error(
				"  Review the rotation; use --insecure only for a deliberate change.",
			);
			process.exit(EXIT.DEPLOY_ERROR);
		}
	}
	if (isJsonMode(options)) {
		emitJsonSuccess({ tls: status, fingerprint: status.fingerprint });
		return;
	}
	console.log(`enabled        : ${status.enabled}`);
	console.log(`plaintext      : ${status.allow_plaintext}`);
	console.log(`CA fingerprint : ${status.fingerprint}`);
	console.log(`leaf not after : ${status.not_after}`);
	console.log(
		`SANs           : ${[...status.sans.dns, ...status.sans.ips].join(", ")}`,
	);
	if (status.pinned_ca_file)
		console.log(`pinned CA file : ${status.pinned_ca_file}`);
}

export async function tlsStatusCommand(options: TlsOptions): Promise<void> {
	await status(options);
}

export async function tlsFingerprintCommand(
	options: TlsOptions,
): Promise<void> {
	const token = await requireAuth();
	const status = await tlsStatus(token);
	if (isJsonMode(options)) {
		emitJsonSuccess({ fingerprint: status.fingerprint });
		return;
	}
	console.log(status.fingerprint);
}
