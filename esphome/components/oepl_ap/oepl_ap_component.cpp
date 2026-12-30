#include "oepl_ap_component.h"
#include "psram_buf.h"

#include <cstdio>
#include <ctime>

#include <driver/uart.h>
#include <esp_heap_caps.h>
#include <esp_mac.h>
#include <esp_spiffs.h>
#include <esp_system.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

#include "esphome/components/network/util.h"
#include "esphome/core/application.h"
#include "esphome/core/hal.h"
#include "esphome/core/log.h"

namespace oepl_ap {

static const char *const TAG = "oepl_ap";

void OEPLAccessPointComponent::setup() {
    ESP_LOGI(TAG, "Initializing OpenEPaperLink Access Point...");

    if (reset_pin_) {
        reset_pin_->setup();
        reset_pin_->digital_write(false);  // Q1 AO3401A gate LOW = ON
    }

    esp_vfs_spiffs_conf_t spiffs_conf = {
        .base_path = "/spiffs",
        .partition_label = "oepl_fs",
        .max_files = 8,
        .format_if_mount_failed = true,
    };
    esp_err_t err = esp_vfs_spiffs_register(&spiffs_conf);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "SPIFFS mount failed (%s)", esp_err_to_name(err));
    } else {
        size_t total = 0, used = 0;
        esp_spiffs_info("oepl_fs", &total, &used);
        cached_spiffs_total_kb_.store(static_cast<uint32_t>(total / 1024u));
        ESP_LOGI(TAG, "SPIFFS mounted: %u KB total, %u KB used",
                 (unsigned)(total / 1024), (unsigned)(used / 1024));
    }
    ESP_LOGI(TAG, "Temp storage mode: %s (PSRAM %u KB total, %u KB free)",
             psram_is_available() ? "PSRAM" : "Flash fallback",
             (unsigned)(psram_total_bytes() / 1024u),
             (unsigned)(psram_free_bytes() / 1024u));

    uint8_t dev_mac[6]{};
    if (esp_read_mac(dev_mac, ESP_MAC_ETH) != ESP_OK) {
        if (esp_read_mac(dev_mac, ESP_MAC_WIFI_STA) != ESP_OK) {
            esp_read_mac(dev_mac, ESP_MAC_BASE);
        }
    }
    char mac_buf[18];
    std::snprintf(mac_buf, sizeof(mac_buf), "%02X:%02X:%02X:%02X:%02X:%02X",
                  dev_mac[0], dev_mac[1], dev_mac[2], dev_mac[3], dev_mac[4], dev_mac[5]);
    ap_mac_str_ = mac_buf;

    db_.reset(new TagDB("/spiffs"));
    ApConfig cfg = db_->get_config();
    std::snprintf(cfg.alias, sizeof(cfg.alias), "%s", default_alias_.c_str());
    cfg.channel = default_channel_;
    cfg.tx_power_dbm = default_tx_power_;
    db_->set_config(cfg);
    db_->load();
    db_->cleanup_orphan_files();
    refresh_spiffs_free_kb();

    auto epoch_fn = []() -> uint32_t {
        time_t now = std::time(nullptr);
        return (now > 1600000000) ? static_cast<uint32_t>(now) : (esphome::millis() / 1000u);
    };
    db_->set_epoch_fn(epoch_fn);
    db_->set_event_callback([this](const std::string &ws_json) {
        if (web_ && web_->is_running()) {
            web_->ws_broadcast_text(ws_json);
        }
    });

    V2HostHal hal;
    hal.uart_write = [this](const uint8_t *data, size_t len) {
        if (uart_) uart_->write_array(data, len);
    };
    hal.uart_read = [this](uint8_t *out, size_t max_len) -> size_t {
        if (!uart_) return 0;
        size_t avail = uart_->available();
        if (avail == 0) return 0;
        size_t want = avail > max_len ? max_len : avail;
        return uart_->read_array(out, want) ? want : 0;
    };
    hal.uart_set_baud = [this](uint32_t baud) {
        if (!uart_) return;
        const auto port = static_cast<uart_port_t>(uart_->get_hw_serial_number());
        uart_wait_tx_done(port, pdMS_TO_TICKS(20));
        uart_set_baudrate(port, baud);
    };
    hal.uart_flush_rx = [this]() {
        if (!uart_) return;
        uint8_t tmp[64];
        while (uart_->available() > 0) {
            size_t n = uart_->available();
            if (n > sizeof(tmp)) n = sizeof(tmp);
            if (!uart_->read_array(tmp, n)) break;
        }
    };
    hal.set_radio_power = [this](bool on) {
        if (reset_pin_) {
            reset_pin_->digital_write(!on);  // HIGH = cut Q1 power, LOW = power ON
        }
    };
    hal.millis = []() -> uint32_t { return esphome::millis(); };
    hal.epoch_sec = epoch_fn;
    hal.yield_ms = []() { vTaskDelay(pdMS_TO_TICKS(1)); };
    hal.on_tag_updated = [this](const uint8_t mac[8]) {
        if (web_ && web_->is_running()) {
            web_->ws_send_tag(mac);
        }
    };
    hal.on_tag_return_json = [this](const std::string &ws_json) {
        ESP_LOGI(TAG, "tag_return: %.180s", ws_json.c_str());
        if (web_ && web_->is_running()) {
            web_->ws_broadcast_text(ws_json);
        }
    };
    hal.on_log_msg = [this](const std::string &msg) {
        ESP_LOGI(TAG, "%s", msg.c_str());
        if (web_ && web_->is_running()) {
            web_->ws_send_log(msg);
        }
    };
    hal.on_permit_join_changed = [this](bool active, uint32_t remaining_s) {
        ESP_LOGI(TAG, "Permit Join %s (%us remaining)", active ? "ENABLED" : "LOCKED", (unsigned)remaining_s);
        if (web_ && web_->is_running()) {
            web_->ws_send_ap_change();
        }
    };
    hal.on_channel_changed = [this](uint8_t active_channel, bool scanning) {
        if (scanning || active_channel == 0) {
            ESP_LOGI(TAG, "Auto channel scanning...");
        } else {
            ESP_LOGI(TAG, "Channel locked: Ch %u", (unsigned)active_channel);
            nudge_persistence_task();
        }
        if (web_ && web_->is_running()) {
            web_->ws_send_ap_change();
        }
    };

    transport_.reset(new V2Transport(*db_, std::move(hal)));
    fw_updater_.reset(new FirmwareUpdater(*db_, *transport_, manifest_url_));
    fw_updater_->set_epoch_fn(epoch_fn);
    fw_updater_->set_on_tag_queued([this](const uint8_t mac[8]) {
        if (web_ && web_->is_running()) {
            web_->ws_send_tag(mac);
        }
    });
    web_.reset(new WebServer(*db_, *transport_));
    web_->set_firmware_updater(fw_updater_.get());
    fw_updater_->set_is_ap_ota_active_fn([this]() {
        return web_ && web_->is_ap_ota_active();
    });
    web_->set_spiffs_stats_fn([this](uint32_t *free_kb, uint32_t *total_kb) {
        if (free_kb) *free_kb = cached_spiffs_free_kb_.load();
        if (total_kb) *total_kb = cached_spiffs_total_kb_.load();
    });
    web_->set_on_reboot_requested([this]() {
        reboot_pending_ = true;
        reboot_at_ms_ = esphome::millis() + 300;
    });

    transport_->start();
    xTaskCreate(persistence_task_entry, "oepl_persist", 6144, this, 1, &persist_task_);
}

void OEPLAccessPointComponent::loop() {
    if (reboot_pending_ && (esphome::millis() >= reboot_at_ms_)) {
        esp_restart();
    }

    if (transport_) {
        transport_->poll();
    }

    if (web_ && !web_->is_running() && esphome::network::is_connected()) {
        web_->start(port_, ap_mac_str_);
    }

    const uint32_t now = esphome::millis();
    if (web_ && web_->is_running() && (now - last_sys_ws_ms_) >= 10000) {
        last_sys_ws_ms_ = now;
        time_t epoch = std::time(nullptr);
        uint32_t ep = (epoch > 1600000000) ? static_cast<uint32_t>(epoch) : (now / 1000u);
        web_->ws_send_sysinfo(now / 1000u, esp_get_free_heap_size(), cached_spiffs_free_kb_.load() * 1024u, ep);
    }
}

void OEPLAccessPointComponent::refresh_spiffs_free_kb() {
    size_t total = 0, used = 0;
    if (esp_spiffs_info("oepl_fs", &total, &used) == ESP_OK && total >= used) {
        cached_spiffs_total_kb_.store(static_cast<uint32_t>(total / 1024u));
        cached_spiffs_free_kb_.store(static_cast<uint32_t>((total - used) / 1024u));
    }
}

void OEPLAccessPointComponent::nudge_persistence_task() {
    if (persist_task_) {
        xTaskNotifyGive(persist_task_);
    }
}

void OEPLAccessPointComponent::persistence_task_entry(void *arg) {
    static_cast<OEPLAccessPointComponent *>(arg)->persistence_task_loop();
}

void OEPLAccessPointComponent::persistence_task_loop() {
    uint32_t urgent_since_ms = 0;
    uint32_t last_db_flush_ms = esphome::millis();
    uint32_t last_spiffs_stat_ms = last_db_flush_ms;

    while (true) {
        ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(250));
        if (!db_ || !transport_) continue;

        const uint32_t now = esphome::millis();
        const bool urgent = db_->has_urgent_persistence();
        if (urgent) {
            if (urgent_since_ms == 0) urgent_since_ms = now;
        } else {
            urgent_since_ms = 0;
        }

        const bool radio_quiet = !transport_->is_ota_transfer_active() &&
                                 (now - transport_->last_transfer_activity_ms()) >= 500u;
        const bool urgent_due = urgent &&
                                (((now - urgent_since_ms) >= 1500u && radio_quiet) ||
                                 (now - urgent_since_ms) >= 8000u);
        const bool db_due = db_->has_pending_persistence() &&
                            (now - last_db_flush_ms) >= 300000u &&
                            (radio_quiet || (now - last_db_flush_ms) >= 330000u);

        if (urgent_due || db_due) {
            if (db_->flush_deferred_persistence(db_due)) {
                urgent_since_ms = 0;
                if (db_due) last_db_flush_ms = esphome::millis();
            }
            refresh_spiffs_free_kb();
            last_spiffs_stat_ms = esphome::millis();
        } else if ((now - last_spiffs_stat_ms) >= 30000u) {
            refresh_spiffs_free_kb();
            last_spiffs_stat_ms = now;
        }
    }
}

void OEPLAccessPointComponent::dump_config() {
    ESP_LOGCONFIG(TAG, "OpenEPaperLink Access Point:");
    ESP_LOGCONFIG(TAG, "  HTTP/WS Port: %u", port_);
    ESP_LOGCONFIG(TAG, "  Default Channel: %u", default_channel_);
    ESP_LOGCONFIG(TAG, "  Default TX Power: %d dBm", default_tx_power_);
    ESP_LOGCONFIG(TAG, "  Manifest URL: %s", manifest_url_.c_str());
    ESP_LOGCONFIG(TAG, "  AP MAC: %s", ap_mac_str_.c_str());
    ESP_LOGCONFIG(TAG, "  Temp Storage: %s (PSRAM %u KB)",
                  psram_is_available() ? "PSRAM" : "Flash fallback",
                  (unsigned)(psram_total_bytes() / 1024u));
    LOG_PIN("  Radio Power/Reset Pin: ", reset_pin_);
}

uint32_t OEPLAccessPointComponent::get_spiffs_free_kb() const {
    return cached_spiffs_free_kb_.load();
}

uint8_t OEPLAccessPointComponent::get_active_channel() const {
    if (transport_ && transport_->is_online()) {
        return transport_->info().active_channel;
    }
    return db_ ? db_->get_config().channel : default_channel_;
}

int8_t OEPLAccessPointComponent::get_active_tx_power() const {
    if (transport_ && transport_->is_online()) {
        return transport_->info().active_power_dbm;
    }
    return db_ ? db_->get_config().tx_power_dbm : default_tx_power_;
}

std::string OEPLAccessPointComponent::get_radio_info_str() const {
    if (!transport_ || !transport_->is_online()) {
        return "Offline / Handshaking";
    }
    const auto r = transport_->info();
    char bank_str[12] = "";
    if (r.ota_supported) {
        std::snprintf(bank_str, sizeof(bank_str), " (B%u)", r.active_bank);
    }
    char ch_buf[16];
    if (r.channel_scanning || r.active_channel == 0) {
        std::snprintf(ch_buf, sizeof(ch_buf), "Scanning...");
    } else {
        std::snprintf(ch_buf, sizeof(ch_buf), "Ch %u", r.active_channel);
    }
    char buf[120];
    std::snprintf(buf, sizeof(buf), "FW 0x%04X%s | %s | %d dBm | Cache %u/%u KB | MAC %s",
                  r.fw_version, bank_str, ch_buf, r.active_power_dbm,
                  r.cache_used_kb, r.cache_kb, mac_to_str(r.mac).c_str());
    return std::string(buf);
}

void OEPLAccessPointComponent::set_channel(uint8_t ch) {
    if (!db_) return;
    ApConfig cfg = db_->get_config();
    if (cfg.channel == ch) return;
    cfg.channel = ch;
    db_->set_config(cfg);
    nudge_persistence_task();
    if (transport_) transport_->apply_config_to_radio();
    if (web_ && web_->is_running()) web_->ws_send_ap_change();
}

void OEPLAccessPointComponent::set_tx_power(int8_t dbm) {
    if (!db_) return;
    ApConfig cfg = db_->get_config();
    if (cfg.tx_power_dbm == dbm) return;
    cfg.tx_power_dbm = dbm;
    db_->set_config(cfg);
    nudge_persistence_task();
    if (transport_) transport_->apply_config_to_radio();
    if (web_ && web_->is_running()) web_->ws_send_ap_change();
}

void OEPLAccessPointComponent::set_permit_join(bool enable, uint32_t duration_sec) {
    if (transport_) {
        transport_->set_permit_join(enable, duration_sec);
    }
}

void OEPLAccessPointComponent::power_cycle_radio() {
    if (transport_) {
        transport_->trigger_power_cycle();
    }
}

}  // namespace oepl_ap
