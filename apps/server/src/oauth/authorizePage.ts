import { getCookie, setCookie } from "hono/cookie";
import { html, raw } from "hono/html";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { clientIp } from "../foundation/rateLimit";
import {
	DEFAULT_OAUTH_SCOPES,
	isOauthScope,
	OAUTH_GRANTABLE_SCOPES,
	type OauthScope,
	SCOPE_DESCRIPTIONS,
	serializeScopes,
} from "../foundation/scopes";
import type { AppContext } from "../types";
import { isCimdClientIdCandidate } from "./cimd/clientId";
import { isLoopbackRedirectUri, matchCimdRedirectUri } from "./cimd/document";
import { canonicalHttpsIssuer } from "./issuer";
import { isValidRedirectUri } from "./register";
import {
	getClient,
	insertAuthCode,
	issueCimdAuthCode,
	type OauthClient,
} from "./store";

function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

/**
 * Parses the `scope` authorize parameter (space-delimited, RFC 6749). Missing
 * or empty means the default read+write. `admin` is never grantable through
 * OAuth, so it (like any unknown value) is rejected with `invalid_scope`.
 */
function requestedScopesFromParam(
	raw: string | undefined,
): OauthScope[] | null {
	if (raw === undefined || raw.trim() === "") return [...DEFAULT_OAUTH_SCOPES];
	const seen = new Set<OauthScope>();
	for (const part of raw.split(/\s+/)) {
		if (!part) continue;
		if (!isOauthScope(part)) return null;
		seen.add(part);
	}
	if (seen.size === 0) return null;
	return OAUTH_GRANTABLE_SCOPES.filter((scope) => seen.has(scope));
}

function renderPage(title: string, content: string) {
	return html`<!doctype html>
		<html lang="en">
			<head>
				<meta charset="UTF-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1.0" />
				<title>${raw(title)} - DeviceSDK</title>
				<style>
					* {
						box-sizing: border-box;
						margin: 0;
						padding: 0;
					}
					body {
						font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
							Oxygen, Ubuntu, sans-serif;
						background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
						min-height: 100vh;
						display: flex;
						align-items: center;
						justify-content: center;
						padding: 20px;
					}
					.card {
						background: white;
						border-radius: 16px;
						padding: 40px;
						max-width: 440px;
						width: 100%;
						box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25);
					}
					h1 {
						color: #1a202c;
						font-size: 22px;
						margin-bottom: 8px;
						text-align: center;
						overflow-wrap: anywhere;
					}
					.subtitle {
						color: #4a5568;
						text-align: center;
						margin-bottom: 24px;
						line-height: 1.5;
					}
					.note {
						background: #f7fafc;
						border-left: 4px solid #667eea;
						padding: 12px 16px;
						margin-bottom: 24px;
						border-radius: 0 8px 8px 0;
						font-size: 14px;
						color: #4a5568;
						line-height: 1.5;
						overflow-wrap: anywhere;
					}
					.note.warning {
						background: #fffbeb;
						border-left-color: #d97706;
						color: #92400e;
					}
					.actions {
						display: flex;
						gap: 12px;
					}
					.scope-row {
						display: flex;
						gap: 8px;
						align-items: flex-start;
						font-size: 14px;
						color: #4a5568;
						line-height: 1.4;
						margin-bottom: 6px;
					}
					.scope-row input {
						margin-top: 3px;
					}
					button {
						flex: 1;
						padding: 14px 24px;
						border-radius: 8px;
						font-size: 16px;
						font-weight: 600;
						cursor: pointer;
						transition: all 0.2s;
						border: none;
					}
					.btn-approve {
						background: #667eea;
						color: white;
					}
					.btn-approve:hover {
						background: #5a67d8;
					}
					.btn-deny {
						background: #f7fafc;
						color: #4a5568;
						border: 2px solid #e2e8f0;
					}
					.btn-deny:hover {
						background: #edf2f7;
					}
					.error {
						color: #dc2626;
						text-align: center;
					}
					.error-icon {
						font-size: 48px;
						margin-bottom: 16px;
					}
					.client-host {
						font-size: 18px;
						font-weight: 700;
						color: #1a202c;
						overflow-wrap: anywhere;
					}
					.unverified {
						color: #b45309;
						font-weight: 600;
					}
				</style>
			</head>
			<body>
				<div class="card">${raw(content)}</div>
			</body>
		</html>`;
}

function renderErrorPage(message: string) {
	return renderPage(
		"Error",
		`
    <div class="error">
      <div class="error-icon">✕</div>
      <h1>Error</h1>
      <p class="subtitle">${escapeHtml(message)}</p>
    </div>
  `,
	);
}

function cimdErrorMessage(category: string): string {
	if (category === "rate_limited") {
		return "Too many authorization requests. Please wait and try again.";
	}
	if (category === "concurrency_limited") {
		return "Too many client metadata requests are in progress. Please try again shortly.";
	}
	if (
		category === "disabled" ||
		category === "host_not_allowed" ||
		category.startsWith("invalid_") ||
		category.endsWith("_not_allowed") ||
		category.includes("userinfo") ||
		category.includes("fragment") ||
		category.includes("query") ||
		category.includes("dot_segment") ||
		category.includes("port") ||
		category.includes("ip_literal") ||
		category.includes("root_or_empty") ||
		category.includes("missing_")
	) {
		return "This OAuth client is not allowed on this server, or its client_id is invalid.";
	}
	return "The client metadata document could not be loaded or is invalid. Please contact the application developer.";
}

interface ConsentFields {
	responseType: string;
	clientId: string;
	redirectUri: string;
	codeChallenge: string;
	codeChallengeMethod: string;
	state: string | undefined;
	/** Scopes the client asked for; the user may only grant a subset. */
	scopes: OauthScope[];
}

interface CimdConsentInfo {
	hostname: string;
	metadataHash: string;
}

function hiddenField(name: string, value: string): string {
	return `<input type="hidden" name="${name}" value="${escapeHtml(value)}" />`;
}

function renderConsentPage(
	client: OauthClient,
	userEmail: string,
	csrfToken: string,
	fields: ConsentFields,
	formAction: string,
	options: { cimd: CimdConsentInfo | null; notice?: string },
) {
	const cimd = options.cimd;
	const hidden = [
		hiddenField("response_type", fields.responseType),
		hiddenField("client_id", fields.clientId),
		hiddenField("redirect_uri", fields.redirectUri),
		hiddenField("code_challenge", fields.codeChallenge),
		hiddenField("code_challenge_method", fields.codeChallengeMethod),
		hiddenField("requested_scope", fields.scopes.join(" ")),
		fields.state !== undefined ? hiddenField("state", fields.state) : "",
		hiddenField("csrf_token", csrfToken),
		cimd ? hiddenField("metadata_hash", cimd.metadataHash) : "",
	].join("\n");

	// `read`/`write` start granted; `hardware` is never pre-selected (it can
	// command physical devices), so the user has to opt in deliberately.
	const scopeCheckboxes = fields.scopes
		.map((scope) => {
			const checked = scope === "read" || scope === "write";
			return `<label class="scope-row">
        <input type="checkbox" name="scope" value="${scope}"${checked ? " checked" : ""} />
        <span><strong>${scope}</strong> - ${escapeHtml(SCOPE_DESCRIPTIONS[scope])}</span>
      </label>`;
		})
		.join("\n");

	// Show where the authorization code will actually be delivered. The host
	// is what a user can judge at a glance; the full URI disambiguates hosts
	// that share a name but differ in path.
	let redirectHost = fields.redirectUri;
	try {
		const parsed = new URL(fields.redirectUri);
		redirectHost = parsed.host || parsed.protocol;
	} catch {
		// Validation already rejected unparseable URIs; fall back to the raw
		// value in the (escaped) page.
	}

	const noticeHtml = options.notice
		? `<div class="note warning"><strong>${escapeHtml(options.notice)}</strong></div>`
		: "";
	const loopbackWarning =
		cimd && isLoopbackRedirectUri(fields.redirectUri)
			? `<div class="note warning"><strong>Loopback redirect:</strong> The authorization code will be delivered to the loopback address <code>${escapeHtml(redirectHost)}</code> on this machine.</div>`
			: "";

	const heading = cimd
		? `Authorize ${escapeHtml(cimd.hostname)}`
		: `Authorize ${escapeHtml(client.client_name)}`;
	const subtitle = cimd
		? `<strong>${escapeHtml(cimd.hostname)}</strong> requests access to your DeviceSDK server as <strong>${escapeHtml(userEmail)}</strong>.<br />
      <span class="unverified">Client name "${escapeHtml(client.client_name)}" is not verified.</span>`
		: `<strong>${escapeHtml(client.client_name)}</strong> wants to access your
      DeviceSDK server as <strong>${escapeHtml(userEmail)}</strong>.`;
	const clientDetails = cimd
		? `<p><strong>Client hostname:</strong> <span class="client-host"><code>${escapeHtml(cimd.hostname)}</code></span></p>
      <p><strong>Client name (not verified):</strong> ${escapeHtml(client.client_name)}</p>
      <p><strong>Client ID:</strong> <code>${escapeHtml(client.id)}</code></p>`
		: `<p><strong>Client:</strong> ${escapeHtml(client.client_name)} (${escapeHtml(client.id)})</p>`;

	return renderPage(
		"Authorize",
		`
    <h1>${heading}</h1>
    <p class="subtitle">${subtitle}</p>
    ${noticeHtml}
    <div class="note">
      ${clientDetails}
      <p><strong>Redirect destination:</strong> ${escapeHtml(redirectHost)}</p>
      <p><strong>Redirect URI:</strong> <code>${escapeHtml(fields.redirectUri)}</code></p>
    </div>
    ${loopbackWarning}

    <div class="note">
      <p><strong>Permissions requested by this client</strong></p>
      ${raw(scopeCheckboxes)}
      <p style="margin-top: 8px;">Uncheck anything you do not want to grant. A token cannot
      exceed what the client asked for, and the dashboard's API Tokens page can revoke it at any
      time. It expires automatically after 30 days.</p>
    </div>

    <form method="POST" action="${escapeHtml(formAction)}">
      ${hidden}
      <div class="actions">
        <button type="submit" name="action" value="deny" class="btn-deny">Deny</button>
        <button type="submit" name="action" value="approve" class="btn-approve">Approve</button>
      </div>
    </form>
  `,
	);
}

interface ValidAuthorize extends ConsentFields {
	kind: "valid";
	client: OauthClient;
	cimd: CimdConsentInfo | null;
}
interface ClientError {
	kind: "client_error";
	status?: ContentfulStatusCode;
	message?: string;
	retryAfterSeconds?: number;
}
interface RedirectableError {
	kind: "redirect_error";
	redirectUri: string;
	state: string | undefined;
	error: string;
}
type AuthorizeValidation = ValidAuthorize | ClientError | RedirectableError;

function clientError(
	message?: string,
	status?: ContentfulStatusCode,
	retryAfterSeconds?: number,
): ClientError {
	return {
		kind: "client_error",
		...(message !== undefined ? { message } : {}),
		...(status !== undefined ? { status } : {}),
		...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
	};
}

function renderClientError(c: AppContext, err: ClientError) {
	if (err.retryAfterSeconds !== undefined) {
		c.header("Retry-After", String(err.retryAfterSeconds));
	}
	return c.html(
		renderErrorPage(
			err.message ??
				"This request could not be verified (unknown client_id or an unregistered redirect_uri). Contact the application's developer.",
		),
		err.status ?? 400,
	);
}

/**
 * Validates an /oauth/authorize request (shared by GET and POST - POST
 * re-validates every field rather than trusting the hidden form fields
 * blindly). Client/redirect_uri mismatches are NOT redirectable (per OAuth
 * security BCP - we cannot trust an unregistered redirect target); every
 * other validation failure redirects back to the now-trusted redirect_uri
 * with `?error=`.
 */
async function validateAuthorizeRequest(
	c: AppContext,
	params: Record<string, string | undefined>,
): Promise<AuthorizeValidation> {
	const clientId = params.client_id;
	const redirectUri = params.redirect_uri;
	const state = params.state || undefined;

	if (!clientId || !redirectUri) return clientError();
	let client: OauthClient;
	let cimd: CimdConsentInfo | null = null;
	if (isCimdClientIdCandidate(clientId)) {
		// CIMD path only: never fall back to a DCR row, even if one exists.
		const result = await c.env.cimd.lookup(clientId, clientIp(c));
		if (!result.ok) {
			return clientError(
				cimdErrorMessage(result.category),
				result.status,
				result.retryAfterSeconds,
			);
		}
		if (
			!result.metadata.redirect_uris.some((registered) =>
				matchCimdRedirectUri(registered, redirectUri),
			)
		) {
			return clientError();
		}
		client = {
			id: result.metadata.client_id,
			client_name: result.metadata.client_name,
			redirect_uris: result.metadata.redirect_uris,
			created_at: 0,
			kind: "cimd",
		};
		cimd = {
			hostname: result.hostname,
			metadataHash: result.metadataHash,
		};
	} else {
		const stored = await getClient(c, clientId);
		if (!stored || stored.kind !== "dcr") return clientError();
		// Re-check the policy at authorization time as well as at registration:
		// a client row stored before the allowlist existed must not be able to
		// deliver a code to a now-disallowed target.
		if (
			!stored.redirect_uris.includes(redirectUri) ||
			!isValidRedirectUri(redirectUri)
		) {
			return clientError();
		}
		client = stored;
	}

	if (params.response_type !== "code") {
		return {
			kind: "redirect_error",
			redirectUri,
			state,
			error: "unsupported_response_type",
		};
	}
	if (params.code_challenge_method !== "S256") {
		return {
			kind: "redirect_error",
			redirectUri,
			state,
			error: "invalid_request",
		};
	}
	const codeChallenge = params.code_challenge ?? "";
	if (codeChallenge.length < 43 || codeChallenge.length > 128) {
		return {
			kind: "redirect_error",
			redirectUri,
			state,
			error: "invalid_request",
		};
	}

	// Unknown scopes (including `admin`, which OAuth never grants) are a
	// redirectable `invalid_scope`, not a client error.
	const scopes = requestedScopesFromParam(params.scope);
	if (!scopes) {
		return {
			kind: "redirect_error",
			redirectUri,
			state,
			error: "invalid_scope",
		};
	}

	return {
		kind: "valid",
		client,
		cimd,
		responseType: "code",
		clientId,
		redirectUri,
		codeChallenge,
		codeChallengeMethod: "S256",
		state,
		scopes,
	};
}

function redirectWithError(c: AppContext, err: RedirectableError) {
	const url = new URL(err.redirectUri);
	url.searchParams.set("error", err.error);
	if (err.state !== undefined) url.searchParams.set("state", err.state);
	const issuer = canonicalHttpsIssuer(c);
	if (issuer) url.searchParams.set("iss", issuer);
	return c.redirect(url.toString());
}

const CSRF_COOKIE_NAME = "oauth_csrf";
const CIMD_HASH_COOKIE_NAME = "oauth_cimd_hash";

function issueConsent(
	c: AppContext,
	userEmail: string,
	validation: ValidAuthorize,
	options: { status?: ContentfulStatusCode; notice?: string } = {},
) {
	const csrfToken = crypto.randomUUID();
	const cookieOptions = {
		path: "/oauth/authorize",
		httpOnly: true,
		sameSite: "Strict" as const,
		secure: c.env.ENV !== "local",
		maxAge: 600,
	};
	setCookie(c, CSRF_COOKIE_NAME, csrfToken, cookieOptions);
	if (validation.cimd) {
		setCookie(
			c,
			CIMD_HASH_COOKIE_NAME,
			validation.cimd.metadataHash,
			cookieOptions,
		);
	}
	// Post back to the exact path this page was served from. The query string
	// is rebuilt from the hidden fields, so a reverse-proxy subpath prefix
	// keeps working without trusting the URL.
	const formAction = new URL(c.req.url).pathname;
	return c.html(
		renderConsentPage(
			validation.client,
			userEmail,
			csrfToken,
			validation,
			formAction,
			{ cimd: validation.cimd, notice: options.notice },
		),
		options.status ?? 200,
	);
}

/** GET /oauth/authorize - mounted behind cliAuthUser (redirects to login if unauthenticated). */
export async function getAuthorizePage(c: AppContext) {
	const user = c.get("user");
	const validation = await validateAuthorizeRequest(c, c.req.query());

	if (validation.kind === "client_error") {
		return renderClientError(c, validation);
	}
	if (validation.kind === "redirect_error") {
		return redirectWithError(c, validation);
	}

	return issueConsent(c, user.email, validation);
}

/** POST /oauth/authorize - mounted behind cliAuthUser; approve/deny the consent form. */
export async function postAuthorizeAction(c: AppContext) {
	const user = c.get("user");
	// `all: true` keeps repeated fields as arrays (the consent form submits one
	// `scope` checkbox per granted scope).
	const formData = await c.req.parseBody({ all: true });
	const field = (key: string): string | undefined => {
		const value = formData[key];
		if (typeof value === "string") return value;
		if (Array.isArray(value)) {
			const first = value[0];
			return typeof first === "string" ? first : undefined;
		}
		return undefined;
	};

	const csrfFromForm = field("csrf_token");
	const csrfFromCookie = getCookie(c, CSRF_COOKIE_NAME);
	if (!csrfFromForm || !csrfFromCookie || csrfFromForm !== csrfFromCookie) {
		return c.html(renderErrorPage("Invalid request. Please try again."), 403);
	}

	const validation = await validateAuthorizeRequest(c, {
		response_type: field("response_type"),
		client_id: field("client_id"),
		redirect_uri: field("redirect_uri"),
		code_challenge: field("code_challenge"),
		code_challenge_method: field("code_challenge_method"),
		scope: field("requested_scope"),
		state: field("state"),
	});

	if (validation.kind === "client_error") {
		return renderClientError(c, validation);
	}
	if (validation.kind === "redirect_error") {
		return redirectWithError(c, validation);
	}

	if (validation.cimd) {
		// The metadata hash is bound to the CSRF cookie and the hidden form
		// field. If the document changed since the page was rendered, require a
		// fresh consent instead of minting a code for unseen metadata.
		const formHash = field("metadata_hash");
		const cookieHash = getCookie(c, CIMD_HASH_COOKIE_NAME);
		if (!formHash || !cookieHash || formHash !== cookieHash) {
			return c.html(renderErrorPage("Invalid request. Please try again."), 403);
		}
		if (formHash !== validation.cimd.metadataHash) {
			return issueConsent(c, user.email, validation, {
				status: 409,
				notice:
					"Client metadata changed since you opened this page. Review the updated details and approve again.",
			});
		}
	}

	if (field("action") !== "approve") {
		return redirectWithError(c, {
			kind: "redirect_error",
			redirectUri: validation.redirectUri,
			state: validation.state,
			error: "access_denied",
		});
	}

	// The user can only grant what the client requested (the consent page only
	// renders checkboxes for requested scopes), and at least one scope must be
	// selected - "no access" is expressed by Deny, not by an empty token.
	// Hono's all:true parse keeps repeated `scope` fields as an array.
	const rawScopeFields = formData.scope;
	const grantedRaw = Array.isArray(rawScopeFields)
		? rawScopeFields.filter(
				(value): value is string => typeof value === "string",
			)
		: typeof rawScopeFields === "string"
			? [rawScopeFields]
			: [];
	if (grantedRaw.length === 0) {
		return c.html(
			renderErrorPage(
				"Select at least one permission to approve, or press Deny.",
			),
			400,
		);
	}
	const grantedSet = new Set(grantedRaw);
	const grantedValid = [...grantedSet].every(
		(scope) => isOauthScope(scope) && validation.scopes.includes(scope),
	);
	if (!grantedValid) {
		return redirectWithError(c, {
			kind: "redirect_error",
			redirectUri: validation.redirectUri,
			state: validation.state,
			error: "invalid_scope",
		});
	}
	const granted = OAUTH_GRANTABLE_SCOPES.filter((scope) =>
		grantedSet.has(scope),
	);

	let code: string;
	if (validation.cimd) {
		const issued = await issueCimdAuthCode(c, {
			metadata: {
				client_id: validation.client.id,
				client_name: validation.client.client_name,
				redirect_uris: validation.client.redirect_uris,
				grant_types: ["authorization_code"],
				response_types: ["code"],
				token_endpoint_auth_method: "none",
			},
			userId: user.id,
			redirectUri: validation.redirectUri,
			codeChallenge: validation.codeChallenge,
			scope: serializeScopes(granted),
		});
		if (!issued.ok) {
			return c.html(
				renderErrorPage(
					"This client registration conflicts with an existing client. Contact the application developer.",
				),
				400,
			);
		}
		code = issued.code;
	} else {
		code = await insertAuthCode(c, {
			clientId: validation.clientId,
			userId: user.id,
			redirectUri: validation.redirectUri,
			codeChallenge: validation.codeChallenge,
			scope: serializeScopes(granted),
		});
	}

	const url = new URL(validation.redirectUri);
	url.searchParams.set("code", code);
	if (validation.state !== undefined)
		url.searchParams.set("state", validation.state);
	const issuer = canonicalHttpsIssuer(c);
	if (issuer) url.searchParams.set("iss", issuer);
	return c.redirect(url.toString());
}
