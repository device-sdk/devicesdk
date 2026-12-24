"""Config flow: server URL, API token and, once, the server's own CA."""

from __future__ import annotations

from collections.abc import Mapping
import logging
from typing import Any

import voluptuous as vol

from homeassistant.config_entries import (
    SOURCE_REAUTH,
    SOURCE_RECONFIGURE,
    ConfigFlow,
    ConfigFlowResult,
)
from homeassistant.const import CONF_TOKEN, CONF_URL
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.selector import (
    TextSelector,
    TextSelectorConfig,
    TextSelectorType,
)

from .api import (
    DeviceSDKAuthError,
    DeviceSDKCertificateError,
    DeviceSDKClient,
    DeviceSDKError,
    ca_fingerprint,
    create_ssl_context,
    fetch_ca,
    normalize_url,
)
from .const import CONF_CA_PEM, DOMAIN

_LOGGER = logging.getLogger(__name__)

TOKEN_SELECTOR = TextSelector(TextSelectorConfig(type=TextSelectorType.PASSWORD))
USER_SCHEMA = vol.Schema(
    {vol.Required(CONF_URL): str, vol.Required(CONF_TOKEN): TOKEN_SELECTOR}
)
TOKEN_SCHEMA = vol.Schema({vol.Required(CONF_TOKEN): TOKEN_SELECTOR})


class DeviceSDKConfigFlow(ConfigFlow, domain=DOMAIN):
    """Add a DeviceSDK server."""

    VERSION = 1

    def __init__(self) -> None:
        """Hold what was entered while the CA is being confirmed."""
        self._data: dict[str, Any] = {}

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Ask for the server and the token."""
        return await self._async_server_step("user", user_input, {})

    async def async_step_reconfigure(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Change the server address or the token."""
        return await self._async_server_step(
            "reconfigure", user_input, self._get_reconfigure_entry().data
        )

    async def _async_server_step(
        self,
        step_id: str,
        user_input: dict[str, Any] | None,
        current: Mapping[str, Any],
    ) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                url = normalize_url(user_input[CONF_URL])
            except ValueError:
                errors[CONF_URL] = "invalid_url"
            else:
                if url != current.get(CONF_URL):
                    self._async_abort_entries_match({CONF_URL: url})
                self._data = {CONF_URL: url, CONF_TOKEN: user_input[CONF_TOKEN]}
                if ca_pem := current.get(CONF_CA_PEM):
                    self._data[CONF_CA_PEM] = ca_pem
                if result := await self._async_try_connect(errors):
                    return result
        suggested = user_input or {
            CONF_URL: current.get(CONF_URL, "https://devicesdk.local:8080")
        }
        return self.async_show_form(
            step_id=step_id,
            data_schema=self.add_suggested_values_to_schema(USER_SCHEMA, suggested),
            errors=errors,
        )

    async def async_step_reauth(
        self, entry_data: Mapping[str, Any]
    ) -> ConfigFlowResult:
        """Start when the server rejects the token."""
        self._data = dict(entry_data)
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Ask for a new token."""
        errors: dict[str, str] = {}
        if user_input is not None:
            self._data[CONF_TOKEN] = user_input[CONF_TOKEN]
            if result := await self._async_try_connect(errors):
                return result
        return self.async_show_form(
            step_id="reauth_confirm", data_schema=TOKEN_SCHEMA, errors=errors
        )

    async def async_step_confirm_ca(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Have the user check the CA; the token is not sent before that."""
        errors: dict[str, str] = {}
        if user_input is not None and (result := await self._async_try_connect(errors)):
            return result
        return self.async_show_form(
            step_id="confirm_ca",
            description_placeholders={
                "url": self._data[CONF_URL],
                "fingerprint": ca_fingerprint(self._data[CONF_CA_PEM]),
            },
            errors=errors,
        )

    async def _async_try_connect(
        self, errors: dict[str, str]
    ) -> ConfigFlowResult | None:
        """Finish the flow, move to the CA step, or fill `errors`."""
        ca_pem = self._data.get(CONF_CA_PEM)
        context = (
            await self.hass.async_add_executor_job(create_ssl_context, ca_pem)
            if ca_pem
            else None
        )
        client = DeviceSDKClient(
            async_get_clientsession(self.hass),
            self._data[CONF_URL],
            self._data[CONF_TOKEN],
            context,
        )
        try:
            await client.list_projects()
        except DeviceSDKAuthError:
            errors["base"] = "invalid_auth"
        except DeviceSDKCertificateError:
            return await self._async_offer_ca(ca_pem, errors)
        except DeviceSDKError as err:
            _LOGGER.debug("Cannot connect: %s", err)
            errors["base"] = "cannot_connect"
        except Exception:
            _LOGGER.exception("Unexpected error")
            errors["base"] = "unknown"
        else:
            return self._async_finish()
        return None

    async def _async_offer_ca(
        self, rejected: str | None, errors: dict[str, str]
    ) -> ConfigFlowResult | None:
        try:
            presented = await fetch_ca(self._data[CONF_URL])
        except DeviceSDKError:
            errors["base"] = "cannot_connect"
            return None
        if presented is None or presented == rejected:
            # Expired, for another name, or signed by a CA it does not show.
            errors["base"] = "invalid_certificate"
            return None
        self._data[CONF_CA_PEM] = presented
        return await self.async_step_confirm_ca()

    def _async_finish(self) -> ConfigFlowResult:
        if self.source == SOURCE_REAUTH:
            entry = self._get_reauth_entry()
        elif self.source == SOURCE_RECONFIGURE:
            entry = self._get_reconfigure_entry()
        else:
            return self.async_create_entry(title=self._data[CONF_URL], data=self._data)
        return self.async_update_reload_and_abort(entry, data=self._data)
