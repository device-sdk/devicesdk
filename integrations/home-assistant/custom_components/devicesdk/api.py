"""Async client for the DeviceSDK server: REST and the watch WebSocket."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import hashlib
import json
import ssl
from typing import Any
from urllib.parse import quote

import aiohttp
from yarl import URL

REQUEST_TIMEOUT = aiohttp.ClientTimeout(total=20)
HEARTBEAT_SECONDS = 30


class DeviceSDKError(Exception):
    """The server is unreachable or refused the request."""


class DeviceSDKAuthError(DeviceSDKError):
    """The API token is invalid or expired."""


class DeviceSDKCertificateError(DeviceSDKError):
    """The server's certificate is not signed by a CA we trust."""


def normalize_url(value: str) -> str:
    """Return `scheme://host[:port]`. Raises ValueError when it is not a URL."""
    value = value.strip()
    if "://" not in value:
        value = f"https://{value}"
    url = URL(value)
    if url.scheme not in ("http", "https") or not url.host:
        raise ValueError(f"Not a server URL: {value}")
    return str(url.origin())


def create_ssl_context(ca_pem: str) -> ssl.SSLContext:
    """Trust only the server's own CA. Blocking: run it in the executor."""
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_verify_locations(cadata=ca_pem)
    return context


def ca_fingerprint(ca_pem: str) -> str:
    """SHA-256 of a CA, as `devicesdk tls fingerprint` prints it."""
    return hashlib.sha256(ssl.PEM_cert_to_DER_cert(ca_pem)).hexdigest()


async def fetch_ca(url: str) -> str | None:
    """Read the CA a server presents, without trusting it.

    Nothing is sent on this connection. The caller must have the user confirm
    the fingerprint before using the result.
    """
    parsed = URL(url)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    try:
        async with asyncio.timeout(10):
            _, writer = await asyncio.open_connection(
                parsed.host, parsed.port, ssl=context
            )
    except (OSError, TimeoutError) as err:
        raise DeviceSDKError(f"Cannot connect to {url}: {err}") from err
    try:
        chain = writer.get_extra_info("ssl_object").get_unverified_chain()
    finally:
        writer.close()
    # The server sends its own certificate followed by the CA that signed it.
    return ssl.DER_cert_to_PEM_cert(chain[-1]) if len(chain) > 1 else None


class DeviceSDKClient:
    """Talks to one server. Projects and devices are addressed by their slug."""

    def __init__(
        self,
        session: aiohttp.ClientSession,
        url: str,
        token: str,
        ssl_context: ssl.SSLContext | None = None,
    ) -> None:
        """Store the connection settings."""
        self.url = url
        self._session = session
        self._headers = {"Authorization": f"Bearer {token}"}
        self._ssl: ssl.SSLContext | bool = ssl_context or True

    async def _request(self, method: str, path: str, body: Any = None) -> Any:
        try:
            async with self._session.request(
                method,
                f"{self.url}{path}",
                headers=self._headers,
                json=body,
                ssl=self._ssl,
                timeout=REQUEST_TIMEOUT,
            ) as response:
                if response.status == 401:
                    raise DeviceSDKAuthError("The API token is not valid")
                data = await response.json(content_type=None)
        except aiohttp.ClientConnectorCertificateError as err:
            raise DeviceSDKCertificateError(str(err)) from err
        except (aiohttp.ClientError, TimeoutError, ValueError) as err:
            raise DeviceSDKError(
                f"Cannot reach {self.url}: {err or type(err).__name__}"
            ) from err
        if not isinstance(data, dict) or data.get("success") is not True:
            error = data.get("error") if isinstance(data, dict) else None
            raise DeviceSDKError(str(error or f"HTTP {response.status}"))
        return data.get("result")

    async def _list(self, path: str) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        page = 1
        while True:
            result = await self._request("GET", f"{path}?page={page}&per_page=100")
            items += result["items"]
            if not result["has_more"]:
                return items
            page += 1

    async def list_projects(self) -> list[dict[str, Any]]:
        """Return every project."""
        return await self._list("/v1/projects")

    async def list_devices(self, project: str) -> list[dict[str, Any]]:
        """Return every device of a project."""
        return await self._list(f"/v1/projects/{quote(project, safe='')}/devices")

    async def get_entities(self, project: str, device: str) -> list[dict[str, Any]]:
        """Return the entities declared in devicesdk.ts."""
        result = await self._request("GET", f"{_path(project, device)}/entities")
        return result["entities"]

    async def send_command(
        self, project: str, device: str, command: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        """Send a hardware command and return the answer of the device."""
        result = await self._request(
            "POST",
            f"{_path(project, device)}/command",
            {"type": command, "payload": payload},
        )
        return result.get("payload") or {}

    async def call_method(
        self, project: str, device: str, method: str, args: list[Any]
    ) -> Any:
        """Run a public method of the device script and return its value."""
        result = await self._request(
            "POST",
            f"{_path(project, device)}/call/{quote(method, safe='')}",
            {"args": args},
        )
        return result.get("value")

    async def watch(self, project: str, device: str) -> AsyncIterator[dict[str, Any]]:
        """Yield the frames of the watch WebSocket until it closes."""
        url = f"{self.url}{_path(project, device)}/watch".replace("http", "ws", 1)
        try:
            async with self._session.ws_connect(
                url, headers=self._headers, heartbeat=HEARTBEAT_SECONDS, ssl=self._ssl
            ) as socket:
                async for message in socket:
                    if message.type is not aiohttp.WSMsgType.TEXT:
                        return
                    frame = json.loads(message.data)
                    if isinstance(frame, dict):
                        yield frame
        except aiohttp.WSServerHandshakeError as err:
            if err.status == 401:
                raise DeviceSDKAuthError("The API token is not valid") from err
            raise DeviceSDKError(f"HTTP {err.status}") from err
        except (aiohttp.ClientError, TimeoutError, ValueError) as err:
            raise DeviceSDKError(str(err) or type(err).__name__) from err


def _path(project: str, device: str) -> str:
    return f"/v1/projects/{quote(project, safe='')}/devices/{quote(device, safe='')}"
