idf_component_register(SRCS "backoff.c" "devicesdk_main.c" "hal.c" "websocket_handler.c" "worker_task.c" "input_watch.c" "rule_engine.c" "uart_listen.c" "offline_store.c"
                            "base64.c" "shared_buffers.c" "display.c" "font5x7.c"
                            "onewire_dht.c" "deep_sleep.c" "pulse_hal.c" "sensor_utils.c" "device_capabilities.c"
                            "ws_rx_state.c" "ws_reconnect.c" "boot_reason.c"
                            "build_seq.c" "trust_store.c" "ota_canonical.c" "config_store.c" "heap_guard_policy.c" "heap_guard_state.c"
                            "wifi_portal.c"
                            "../../common/portal_form.c" "../../common/portal_page.c" "../../common/sha256.c" "../../common/config_seed.c" "../../common/ota_manifest.c" "../../common/ota_policy.c"
                            "device_config.c" "device_replies.c" "heap_guard.c" "ota_client.c" "wifi_link.c" "ws_link.c" "link_client_ws.c" "link_client_mqtt.c"
                       PRIV_REQUIRES esp_websocket_client mqtt json esp_driver_gpio esp_wifi nvs_flash esp_netif
                                     app_update spi_flash
                                     esp_driver_ledc esp_adc esp_driver_i2c esp_timer
                                     driver esp_driver_spi esp_driver_uart espressif__onewire_bus mbedtls esp_http_client esp_http_server lwip tcp_transport
                       INCLUDE_DIRS "" PRIV_INCLUDE_DIRS "../../common")

# Bake the release version (set as PROJECT_VER in the top-level CMakeLists,
# from package.json plus firmware/BUILD_SEQ) into the binary so the device can
# report it in the device_connected handshake. The same string is what
# esp_app_get_description() returns, which is what build_seq reads.
if(NOT PROJECT_VER)
    message(FATAL_ERROR "PROJECT_VER is empty; the top-level CMakeLists must set it")
endif()
target_compile_definitions(${COMPONENT_LIB} PRIVATE DEVICESDK_FIRMWARE_VERSION="${PROJECT_VER}")
