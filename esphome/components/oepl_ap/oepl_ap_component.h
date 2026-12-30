#pragma once

/**
 * @file oepl_ap_component.h
 * @brief ESPHome Component wrapper for the OpenEPaperLink Access Point.
 */

#include <atomic>
#include <cstdint>
#include <memory>
#include <string>

#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

#include "esphome/components/uart/uart.h"
#include "esphome/components/uart/uart_component_esp_idf.h"
#include "esphome/core/component.h"
#include "esphome/core/gpio.h"

#include "firmware_updater.h"
#include "tag_db.h"
#include "v2_transport.h"
#include "web_server.h"

namespace oepl_ap {

class OEPLAccessPointComponent : public esphome::Component {
  public:
    void set_uart(esphome::uart::IDFUARTComponent *uart) { uart_ = uart; }
    void set_reset_pin(esphome::GPIOPin *pin) { reset_pin_ = pin; }
    void set_port(uint16_t port) { port_ = port; }
    void set_default_channel(uint8_t ch) { default_channel_ = ch; }
    void set_default_tx_power(int8_t dbm) { default_tx_power_ = dbm; }
    void set_alias(const std::string &alias) { default_alias_ = alias; }
    void set_manifest_url(const std::string &url) { manifest_url_ = url; }

    void setup() override;
    void loop() override;
    void dump_config() override;
    float get_setup_priority() const override { return esphome::setup_priority::AFTER_WIFI; }

    // Runtime controls exposed to ESPHome entities / lambdas
    bool is_radio_online() const { return transport_ && transport_->is_online(); }
    uint16_t get_tag_count() const { return db_ ? static_cast<uint16_t>(db_->tag_count()) : 0; }
    uint16_t get_pending_count() const { return db_ ? static_cast<uint16_t>(db_->pending_count()) : 0; }
    uint32_t get_rx_frames() const { return transport_ ? transport_->info().rx_frames : 0; }
    uint32_t get_tx_frames() const { return transport_ ? transport_->info().tx_frames : 0; }
    uint32_t get_spiffs_free_kb() const;
    uint8_t get_active_channel() const;
    int8_t get_active_tx_power() const;
    std::string get_radio_info_str() const;
    bool is_permit_join_active() const { return transport_ && transport_->is_permit_join_active(); }
    uint32_t get_permit_join_remaining_sec() const {
        return transport_ ? transport_->permit_join_remaining_sec() : 0;
    }

    void set_channel(uint8_t ch);
    void set_tx_power(int8_t dbm);
    void set_permit_join(bool enable, uint32_t duration_sec = V2Transport::kDefaultPermitJoinSec);
    void power_cycle_radio();

  private:
    esphome::uart::IDFUARTComponent *uart_{nullptr};
    esphome::GPIOPin *reset_pin_{nullptr};
    uint16_t port_{80};
    uint8_t default_channel_{27};
    int8_t default_tx_power_{10};
    std::string default_alias_{"OEPL-AP"};
    std::string manifest_url_{kDefaultManifestUrl};

    std::unique_ptr<TagDB> db_;
    std::unique_ptr<V2Transport> transport_;
    std::unique_ptr<FirmwareUpdater> fw_updater_;
    std::unique_ptr<WebServer> web_;

    std::string ap_mac_str_;
    std::atomic<uint32_t> cached_spiffs_free_kb_{0};
    std::atomic<uint32_t> cached_spiffs_total_kb_{0};
    TaskHandle_t persist_task_{nullptr};
    uint32_t last_sys_ws_ms_{0};
    bool reboot_pending_{false};
    uint32_t reboot_at_ms_{0};

    void refresh_spiffs_free_kb();
    void nudge_persistence_task();
    void persistence_task_loop();
    static void persistence_task_entry(void *arg);
};

}  // namespace oepl_ap
