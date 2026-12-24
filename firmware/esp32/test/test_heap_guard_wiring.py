"""Host check for the heap_guard retry wiring in ws_link.c.

The pure policy/state tests cover the counter sequence, but the U2 bug was in
the glue: automatic reconnects emitted BEFORE_CONNECT without re-entering
heap_guard. Keep that wiring explicit so a refactor cannot silently bypass it.
"""
from pathlib import Path

SOURCES = Path(__file__).resolve().parents[1] / "main"
WS_LINK = SOURCES / "ws_link.c"


def _block(source: str, start: str, end: str) -> str:
    begin = source.index(start)
    stop = source.index(end, begin)
    return source[begin:stop]


def test_before_connect_reevaluates_heap_guard_for_automatic_retries():
    source = WS_LINK.read_text()
    block = _block(
        source,
        "case WEBSOCKET_EVENT_BEFORE_CONNECT:",
        "case WEBSOCKET_EVENT_CONNECTED:",
    )
    assert "devicesdk_ws_retry_guard_should_guard(&s_ws_guard_done_on_start)" in block
    assert "heap_guard(DEVICESDK_HEAP_STAGE_TLS_CONNECT)" in block
    assert "ws_reconnect_attempt_started(&s_reconnect)" in block


def test_ws_client_start_hands_off_first_attempt_and_cancels_on_failure():
    source = WS_LINK.read_text()
    block = _block(source, "static bool ws_client_start(void) {", "\n}\n")
    assert block.index("heap_guard(DEVICESDK_HEAP_STAGE_TLS_CONNECT)") < block.index(
        "devicesdk_ws_retry_guard_mark_start(&s_ws_guard_done_on_start)"
    )
    assert block.index("devicesdk_ws_retry_guard_mark_start") < block.index(
        "esp_websocket_client_start(ws_client)"
    )
    assert "devicesdk_ws_retry_guard_cancel_start(&s_ws_guard_done_on_start)" in block


def test_heap_frag_fault_injection_is_c61_only_and_guarded():
    kconfig = (SOURCES / "Kconfig.projbuild").read_text()
    block = _block(
        kconfig,
        "config DEVICESDK_FAULT_INJECT_HEAP_FRAG",
        "endmenu",
    )
    assert "depends on IDF_TARGET_ESP32C61" in block
    assert "default n" in block
    guard = (SOURCES / "heap_guard.c").read_text()
    assert "CONFIG_DEVICESDK_FAULT_INJECT_HEAP_FRAG" in guard
    main = (SOURCES / "devicesdk_main.c").read_text()
    assert '#error "DEVICESDK_FAULT_INJECT_* is only supported on ESP32-C61 test builds"' in main
