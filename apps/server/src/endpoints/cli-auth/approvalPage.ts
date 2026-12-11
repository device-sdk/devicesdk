import { getCookie, setCookie } from "hono/cookie";
import { html, raw } from "hono/html";
import type { AppContext } from "../../types";

/** CSRF cookie for the CLI entry form (set by GET, echoed by POST). */
const CSRF_COOKIE_NAME = "cli_csrf";

function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

type CliAuthCode = {
	id: string;
	device_code: string;
	user_code: string;
	user_id: string | null;
	status: string;
	created_at: number;
	expires_at: number;
};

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
						max-width: 420px;
						width: 100%;
						box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25);
					}
					h1 {
						color: #1a202c;
						font-size: 24px;
						margin-bottom: 8px;
						text-align: center;
					}
					.subtitle {
						color: #718096;
						text-align: center;
						margin-bottom: 32px;
					}
					.code-display {
						background: #f7fafc;
						border: 2px dashed #e2e8f0;
						border-radius: 12px;
						padding: 20px;
						text-align: center;
						margin-bottom: 24px;
					}
					.code-label {
						color: #718096;
						font-size: 14px;
						margin-bottom: 8px;
					}
					.code-value {
						font-family: "SF Mono", Monaco, monospace;
						font-size: 32px;
						font-weight: 700;
						color: #667eea;
						letter-spacing: 4px;
					}
					.warning {
						background: #fffbeb;
						border-left: 4px solid #f59e0b;
						padding: 12px 16px;
						margin-bottom: 24px;
						border-radius: 0 8px 8px 0;
						font-size: 14px;
						color: #92400e;
					}
					.actions {
						display: flex;
						gap: 12px;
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
					.success {
						color: #059669;
						text-align: center;
					}
					.success-icon {
						font-size: 48px;
						margin-bottom: 16px;
					}
					.error {
						color: #dc2626;
						text-align: center;
					}
					.error-icon {
						font-size: 48px;
						margin-bottom: 16px;
					}
					input[type="text"] {
						width: 100%;
						padding: 14px 16px;
						border: 2px solid #e2e8f0;
						border-radius: 8px;
						font-size: 18px;
						font-family: "SF Mono", Monaco, monospace;
						text-align: center;
						letter-spacing: 2px;
						margin-bottom: 16px;
						text-transform: uppercase;
					}
					input[type="text"]:focus {
						outline: none;
						border-color: #667eea;
					}
				</style>
			</head>
			<body>
				<div class="card">${raw(content)}</div>
			</body>
		</html>`;
}

function renderCodeEntryPage(csrfToken: string) {
	const safeCsrf = escapeHtml(csrfToken);
	return renderPage(
		"CLI Login",
		`
    <h1>DeviceSDK CLI Login</h1>
    <p class="subtitle">Enter the code shown in your terminal by the <code>devicesdk login</code> command</p>
    <form method="POST" action="/cli/auth">
      <input type="hidden" name="action" value="lookup" />
      <input type="hidden" name="csrf_token" value="${safeCsrf}" />
      <input type="text" name="code" placeholder="XXXX-0000" maxlength="9" required autocomplete="off" autofocus />
      <div class="actions">
        <button type="submit" class="btn-approve">Continue</button>
      </div>
    </form>
  `,
	);
}

function renderApprovalPage(userCode: string, csrfToken: string) {
	const safe = escapeHtml(userCode);
	const safeCsrf = escapeHtml(csrfToken);
	return renderPage(
		"Approve CLI Login",
		`
    <h1>DeviceSDK CLI Login</h1>
    <p class="subtitle">A CLI tool is requesting access to your account</p>

    <div class="code-display">
      <div class="code-label">Verification Code</div>
      <div class="code-value">${safe}</div>
    </div>

    <div class="warning">
      Make sure this matches the code shown in your terminal before approving.
    </div>

    <form method="POST" action="/cli/auth">
      <input type="hidden" name="code" value="${safe}" />
      <input type="hidden" name="csrf_token" value="${safeCsrf}" />
      <div class="actions">
        <button type="submit" name="action" value="deny" class="btn-deny">Deny</button>
        <button type="submit" name="action" value="approve" class="btn-approve">Approve</button>
      </div>
    </form>
  `,
	);
}

function renderSuccessPage(message: string) {
	return renderPage(
		"Success",
		`
    <div class="success">
      <div class="success-icon">✓</div>
      <h1>Success</h1>
      <p class="subtitle">${message}</p>
    </div>
  `,
	);
}

function renderErrorPage(message: string) {
	return renderPage(
		"Error",
		`
    <div class="error">
      <div class="error-icon">✕</div>
      <h1>Error</h1>
      <p class="subtitle">${message}</p>
    </div>
  `,
	);
}

export async function getApprovalPage(c: AppContext) {
	// Never render the approval page from a bare link. A query string can be
	// crafted by anyone; the user must type the verification code into this
	// form first (POST below), so a logged-in victim following an attacker's
	// link cannot bind the attacker's pending code to their session. The CLI
	// still prints the code and passes it in the URL for convenience, but GET
	// ignores it and shows the entry form.
	const csrfToken = crypto.randomUUID();
	setCookie(c, CSRF_COOKIE_NAME, csrfToken, {
		path: "/cli/auth",
		httpOnly: true,
		sameSite: "Strict",
		secure: c.env.config.secureCookies,
		maxAge: 600,
	});

	return c.html(renderCodeEntryPage(csrfToken));
}

async function findPendingCode(c: AppContext, code: string) {
	const authCode = await c.env.DB.prepare(
		"SELECT * FROM cli_auth_codes WHERE user_code = ? AND status = ?",
	)
		.bind(code.toUpperCase(), "pending")
		.first<CliAuthCode>();
	if (!authCode || authCode.expires_at < Date.now()) return null;
	return authCode;
}

export async function handleApproval(c: AppContext) {
	const formData = await c.req.parseBody();
	const field = (key: string): string | undefined => {
		const value = formData[key];
		return typeof value === "string" ? value : undefined;
	};
	const code = field("code");
	const action = field("action");
	const user = c.get("user");

	const csrfFromForm = field("csrf_token");
	const csrfFromCookie = getCookie(c, CSRF_COOKIE_NAME);
	if (!csrfFromForm || !csrfFromCookie || csrfFromForm !== csrfFromCookie) {
		return c.html(renderErrorPage("Invalid request. Please try again."), 403);
	}

	if (!code) {
		return c.html(renderErrorPage("Code is required"));
	}

	// Step 1: the entry form submits a typed code; show the approval page for
	// it without changing any state.
	if (action === "lookup") {
		const authCode = await findPendingCode(c, code);
		if (!authCode) {
			return c.html(renderErrorPage("Invalid or expired code"));
		}
		return c.html(renderApprovalPage(authCode.user_code, csrfFromCookie));
	}

	if (action !== "approve" && action !== "deny") {
		return c.html(renderErrorPage("Invalid request. Please try again."), 400);
	}

	const authCode = await findPendingCode(c, code);
	if (!authCode) {
		return c.html(renderErrorPage("Invalid or expired code"));
	}

	const newStatus = action === "approve" ? "approved" : "denied";

	// The status predicate makes the transition single-shot: a concurrent
	// approval/denial of the same code changes zero rows here instead of
	// overwriting the winner's decision.
	const updated = await c.env.DB.prepare(
		"UPDATE cli_auth_codes SET status = ?, user_id = ? WHERE id = ? AND status = 'pending'",
	)
		.bind(newStatus, action === "approve" ? user.id : null, authCode.id)
		.run();

	if (updated.meta.changes !== 1) {
		return c.html(renderErrorPage("Invalid or expired code"));
	}

	if (action === "approve") {
		return c.html(
			renderSuccessPage("CLI login approved. You can close this window."),
		);
	}
	return c.html(renderSuccessPage("CLI login denied."));
}
