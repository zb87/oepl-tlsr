from pathlib import Path
import esphome.codegen as cg
import esphome.config_validation as cv
from esphome import pins
from esphome.components import esp32, uart
from esphome.const import CONF_ID, CONF_PORT

DEPENDENCIES = ["uart", "network"]

CONF_UART_ID = "uart_id"
CONF_RESET_PIN = "reset_pin"
CONF_CHANNEL = "channel"
CONF_TX_POWER = "tx_power"
CONF_ALIAS = "alias"
CONF_MANIFEST_URL = "manifest_url"

DEFAULT_MANIFEST_URL = (
    "https://github.com/zb87/oepl-tlsr/releases/latest/download/manifest.json"
)

oepl_ap_ns = cg.esphome_ns.namespace("oepl_ap")
OEPLAccessPointComponent = oepl_ap_ns.class_("OEPLAccessPointComponent", cg.Component)

VALID_CHANNELS = [0, 11, 15, 20, 25, 26, 27]


def _validate_channel(value):
    if isinstance(value, str) and value.strip().lower() == "auto":
        return 0
    v = cv.int_(value)
    if v not in VALID_CHANNELS:
        raise cv.Invalid(f"channel must be 'auto' or one of {VALID_CHANNELS}")
    return v


CONFIG_SCHEMA = cv.Schema(
    {
        cv.GenerateID(): cv.declare_id(OEPLAccessPointComponent),
        cv.Required(CONF_UART_ID): cv.use_id(uart.UARTComponent),
        cv.Optional(CONF_RESET_PIN): pins.gpio_output_pin_schema,
        cv.Optional(CONF_PORT, default=80): cv.port,
        cv.Optional(CONF_CHANNEL, default=0): _validate_channel,
        cv.Optional(CONF_TX_POWER, default=10): cv.int_range(min=-8, max=10),
        cv.Optional(CONF_ALIAS, default="OEPL-AP"): cv.string_strict,
        cv.Optional(CONF_MANIFEST_URL, default=DEFAULT_MANIFEST_URL): cv.url,
    }
).extend(cv.COMPONENT_SCHEMA)


async def to_code(config):
    var = cg.new_Pvariable(config[CONF_ID])
    await cg.register_component(var, config)

    uart_var = await cg.get_variable(config[CONF_UART_ID])
    cg.add(var.set_uart(uart_var))

    if CONF_RESET_PIN in config:
        pin = await cg.gpio_pin_expression(config[CONF_RESET_PIN])
        cg.add(var.set_reset_pin(pin))

    cg.add(var.set_port(config[CONF_PORT]))
    cg.add(var.set_default_channel(config[CONF_CHANNEL]))
    cg.add(var.set_default_tx_power(config[CONF_TX_POWER]))
    cg.add(var.set_alias(config[CONF_ALIAS]))
    cg.add(var.set_manifest_url(config[CONF_MANIFEST_URL]))

    # Enable ESP-IDF built-in SPIFFS, cJSON, HTTP server, app_update, WebSocket support, and 832 KB data partition
    esp32.include_builtin_idf_component("spiffs")
    if esp32.idf_version() >= cv.Version(6, 0, 0):
        esp32.add_idf_component(name="espressif/cjson", ref="1.7.19~2")
    else:
        esp32.include_builtin_idf_component("json")
    esp32.include_builtin_idf_component("esp_http_server")
    esp32.include_builtin_idf_component("app_update")
    if hasattr(esp32, "request_http_client"):
        esp32.request_http_client()
    else:
        esp32.include_builtin_idf_component("esp_http_client")
    if hasattr(esp32, "require_certificate_bundle"):
        esp32.require_certificate_bundle()
    else:
        esp32.include_builtin_idf_component("esp-tls")
        esp32.add_idf_sdkconfig_option("CONFIG_MBEDTLS_CERTIFICATE_BUNDLE", True)
        esp32.add_idf_sdkconfig_option("CONFIG_MBEDTLS_CERTIFICATE_BUNDLE_DEFAULT_CMN", True)
    esp32.add_idf_sdkconfig_option("CONFIG_ESP_HTTP_CLIENT_ENABLE_HTTPS", True)
    esp32.add_idf_sdkconfig_option("CONFIG_HTTPD_WS_SUPPORT", True)
    esp32.add_idf_sdkconfig_option("CONFIG_VFS_SUPPORT_DIR", True)
    esp32.add_partition("oepl_fs", "data", "spiffs", 0xD0000)

    # Embed web_ui.html directly into .rodata via ESP-IDF target_add_binary_data
    html_path = Path(__file__).resolve().parent / "web_ui.html"
    esp32.add_extra_build_file("src/esphome/components/oepl_ap/web_ui.html", html_path)
    esp32.add_src_cmake(
        'target_add_binary_data(${COMPONENT_LIB} "esphome/components/oepl_ap/web_ui.html" TEXT)'
    )
