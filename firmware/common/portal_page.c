#include "portal_page.h"

#include "portal_form.h"

static const char HEAD[] =
    "<!doctype html><html lang=en><meta charset=utf-8>"
    "<meta name=viewport content='width=device-width,initial-scale=1'>"
    "<title>DeviceSDK Wi-Fi setup</title><style>"
    "body{font:16px system-ui,sans-serif;max-width:26rem;margin:0 auto;padding:1.5rem;color:#1c1c1e}"
    "label{display:block;margin:1rem 0 .25rem}"
    "input,button{font:inherit;box-sizing:border-box;width:100%;padding:.75rem;border:1px solid #bbb;border-radius:8px}"
    "button{margin-top:.5rem;background:#fff;text-align:left}"
    "button[type=submit]{margin-top:1.5rem;background:#1976d2;border:0;color:#fff;text-align:center}"
    ".error{background:#fdecea;color:#a11;padding:.75rem;border-radius:8px}"
    "</style><h1>Wi-Fi setup</h1>";

/** Sends `before`, the escaped `text` and `after`. */
static void escaped(portal_write_t write, void *ctx, const char *before, const char *text,
                    const char *after) {
    // Names and hosts of 32 bytes, up to 6 bytes for each escaped character.
    char out[33 * 6 + 1];
    portal_html_escape(text, out, sizeof(out));
    write(ctx, before);
    if (out[0]) write(ctx, out);
    write(ctx, after);
}

static void write_failure(const portal_page_t *page, portal_write_t write, void *ctx) {
    if (page->failure == PORTAL_NO_FAILURE || page->known_ssid[0] == '\0') return;
    const char *why = ".</p>";
    if (page->failure == PORTAL_NOT_FOUND) {
        why = ": network not found. Only 2.4 GHz networks work.</p>";
    } else if (page->failure == PORTAL_BAD_PASSWORD) {
        why = ": the password was not accepted.</p>";
    }
    escaped(write, ctx, "<p class=error>Could not connect to ", page->known_ssid, why);
}

void portal_page_form(const portal_page_t *page, portal_write_t write, void *ctx) {
    write(ctx, HEAD);
    if (page->error) {
        escaped(write, ctx, "<p class=error>", page->error, "</p>");
    } else {
        write_failure(page, write, ctx);
    }
    escaped(write, ctx, "<p>Device: <b>", page->device_id, "</b></p><form method=post action=/save>");
    for (size_t i = 0; i < page->network_count; i++) {
        // The name reaches the script as text, never as code.
        escaped(write, ctx,
                "<button type=button onclick=\"var f=this.form;"
                "f.ssid.value=this.textContent;f.pass.focus()\">",
                page->networks[i], "</button>");
    }
    escaped(write, ctx,
            "<label for=ssid>Wi-Fi name</label>"
            "<input id=ssid name=ssid maxlength=32 required value=\"",
            page->ssid, "\">");
    write(ctx,
          "<label for=pass>Wi-Fi password</label>"
          "<input id=pass name=pass type=password maxlength=63 autocomplete=off>");
    escaped(write, ctx,
            "<label for=host>Server address</label>"
            "<input id=host name=host maxlength=32 required value=\"",
            page->host, "\">");
    write(ctx, "<button type=submit>Save and connect</button></form></html>");
}

void portal_page_saved(const char *ssid, portal_write_t write, void *ctx) {
    write(ctx, HEAD);
    escaped(write, ctx, "<p>Saved. The device now restarts and connects to <b>", ssid,
            "</b>.</p><p>If it can't, this network appears again in about a minute.</p></html>");
}

const char *portal_page_read(const char *body, char ssid[33], char password[64], char host[33]) {
    ssid[0] = password[0] = host[0] = '\0';
    if (!portal_form_get(body, "ssid", ssid, 33) || !portal_form_get(body, "pass", password, 64) ||
        !portal_form_get(body, "host", host, 33)) {
        return "One of the values is too long.";
    }
    return portal_validate(ssid, password, host);
}
