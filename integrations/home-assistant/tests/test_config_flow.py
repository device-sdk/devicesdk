"""Config flow, against a real HTTPS server where certificates matter."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import ssl
import threading
from typing import Any

import pytest
import pytest_socket
import trustme

from custom_components.devicesdk.api import ca_fingerprint
from custom_components.devicesdk.const import DOMAIN
from homeassistant.config_entries import SOURCE_USER
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType

from .conftest import Setup

TOKEN = "good"
type StartServer = Callable[[ssl.SSLContext | None], tuple[str, list[str | None]]]


class Handler(BaseHTTPRequestHandler):
    """Lists no projects, for the right token only."""

    seen: list[str | None]

    def do_GET(self) -> None:
        """Answer in the envelope of the DeviceSDK server."""
        self.seen.append(self.headers.get("Authorization"))
        accepted = self.seen[-1] == f"Bearer {TOKEN}"
        body: dict[str, Any] = {"success": accepted, "error": "no"}
        if accepted:
            body = {"success": True, "result": {"items": [], "has_more": False}}
        self.send_response(200 if accepted else 401)
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())

    def log_message(self, *args: Any) -> None:
        """Stay quiet."""


class QuietServer(ThreadingHTTPServer):
    """A client that rejects the certificate is expected here."""

    def handle_error(self, *args: Any) -> None:
        """Stay quiet."""


@pytest.fixture
def start(socket_enabled: None) -> Iterator[StartServer]:
    """Start servers in threads, so their errors stay out of the test's loop."""
    pytest_socket.socket_allow_hosts(["127.0.0.1"])
    servers: list[QuietServer] = []

    def start_server(context: ssl.SSLContext | None) -> tuple[str, list[str | None]]:
        handler = type("Handler", (Handler,), {"seen": []})
        server = QuietServer(("127.0.0.1", 0), handler)
        if context:
            server.socket = context.wrap_socket(
                server.socket, server_side=True, do_handshake_on_connect=False
            )
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        scheme = "https" if context else "http"
        return f"{scheme}://127.0.0.1:{server.server_port}", handler.seen

    yield start_server
    for server in servers:
        server.shutdown()
        server.server_close()


def certificate(*names: str) -> tuple[ssl.SSLContext, str]:
    """Issue a certificate from a new private CA, sent along with it."""
    ca = trustme.CA()
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    issued = ca.issue_cert(*names)
    pem = ca.cert_pem.bytes()
    chain = b"".join(blob.bytes() for blob in issued.cert_chain_pems) + pem
    with trustme.Blob(issued.private_key_pem.bytes() + chain).tempfile() as path:
        context.load_cert_chain(path)
    return context, pem.decode()


async def submit(hass: HomeAssistant, url: str, token: str = TOKEN) -> Any:
    """Fill in the first step."""
    flow = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    return await hass.config_entries.flow.async_configure(
        flow["flow_id"], {"url": url, "token": token}
    )


async def test_plain_http(hass: HomeAssistant, start: StartServer) -> None:
    """No CA step without TLS; the same server can't be added twice."""
    url, _ = start(None)
    result = await submit(hass, f"{url}/projects")
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"] == {"url": url, "token": TOKEN}
    result = await submit(hass, url)
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "already_configured"


async def test_private_ca_needs_confirmation(
    hass: HomeAssistant, start: StartServer
) -> None:
    """The token is only sent once the user accepted the fingerprint."""
    context, ca_pem = certificate("127.0.0.1")
    url, seen = start(context)
    result = await submit(hass, url)
    assert result["step_id"] == "confirm_ca"
    fingerprint = result["description_placeholders"]["fingerprint"]
    assert fingerprint == ca_fingerprint(ca_pem)
    assert seen == []
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert ca_fingerprint(result["data"]["ca_pem"]) == fingerprint
    assert seen


async def test_certificate_for_another_name(
    hass: HomeAssistant, start: StartServer
) -> None:
    """Accepting the CA does not turn off the other checks."""
    context, _ = certificate("other.example")
    url, seen = start(context)
    result = await submit(hass, url)
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    assert result["errors"] == {"base": "invalid_certificate"}
    assert seen == []


@pytest.mark.parametrize(
    ("url", "token", "errors"),
    [
        (None, "bad", {"base": "invalid_auth"}),
        ("http://127.0.0.1:1", TOKEN, {"base": "cannot_connect"}),
        ("ftp://server", TOKEN, {"url": "invalid_url"}),
    ],
)
async def test_errors(
    hass: HomeAssistant,
    start: StartServer,
    url: str | None,
    token: str,
    errors: dict[str, str],
) -> None:
    """Each problem has its own message."""
    good, _ = start(None)
    result = await submit(hass, url or good, token)
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == errors


async def test_reauth(hass: HomeAssistant, start: StartServer, setup: Setup) -> None:
    """A new token replaces the old one."""
    setup.entry.add_to_hass(hass)
    result = await setup.entry.start_reauth_flow(hass)
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {"token": "new"}
    )
    assert result["reason"] == "reauth_successful"
    assert setup.entry.data["token"] == "new"


async def test_reconfigure(hass: HomeAssistant, setup: Setup) -> None:
    """The server can move to another address."""
    setup.entry.add_to_hass(hass)
    result = await setup.entry.start_reconfigure_flow(hass)
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {"url": "http://moved:8080", "token": "t"}
    )
    assert result["reason"] == "reconfigure_successful"
    assert setup.entry.data["url"] == "http://moved:8080"
