#pragma once

/**
 * @file web_server.h
 * @brief ESP-IDF HTTP + WebSocket server exposing the OpenEPaperLink Home Assistant API.
 */

#include <atomic>
#include <cstdint>
#include <functional>
#include <string>

#include <esp_http_server.h>

#include "firmware_updater.h"
#include "tag_db.h"
#include "v2_transport.h"

namespace oepl_ap {

class WebServer {
  public:
    WebServer(TagDB &db, V2Transport &transport);
    ~WebServer();

    bool start(uint16_t port, const std::string &ap_mac_str);
    void stop();
    bool is_running() const { return server_ != nullptr; }

    void ws_broadcast_text(const std::string &json);
    void ws_send_tag(const uint8_t mac[8]);
    void ws_send_log(const std::string &msg);
    void ws_send_sysinfo(uint32_t uptime_s, uint32_t free_heap, uint32_t spiffs_free, uint32_t epoch_s);
    void ws_send_ap_change();

    void set_on_config_changed(std::function<void(const ApConfig &)> cb) { on_config_changed_ = std::move(cb); }
    void set_on_reboot_requested(std::function<void()> cb) { on_reboot_ = std::move(cb); }
    void set_spiffs_stats_fn(std::function<void(uint32_t *free_kb, uint32_t *total_kb)> fn) {
        spiffs_stats_fn_ = std::move(fn);
    }
    void set_firmware_updater(FirmwareUpdater *updater) { fw_updater_ = updater; }
    bool is_ap_ota_active() const { return ap_ota_active_.load(); }

    // Internal request dispatchers (called from static C URI handlers)
    esp_err_t handle_root(httpd_req_t *req);
    esp_err_t handle_ap_stats(httpd_req_t *req);
    esp_err_t handle_tag_types(httpd_req_t *req);
    esp_err_t handle_events(httpd_req_t *req);
    esp_err_t handle_sysinfo(httpd_req_t *req);
    esp_err_t handle_get_db(httpd_req_t *req);
    esp_err_t handle_get_ap_config(httpd_req_t *req);
    esp_err_t handle_save_apcfg(httpd_req_t *req);
    esp_err_t handle_permit_join(httpd_req_t *req);
    esp_err_t handle_imgupload(httpd_req_t *req);
    esp_err_t handle_rawupload(httpd_req_t *req);
    esp_err_t handle_tag_cmd(httpd_req_t *req);
    esp_err_t handle_led_flash(httpd_req_t *req);
    esp_err_t handle_debug_cmd(httpd_req_t *req);
    esp_err_t handle_debug_logs(httpd_req_t *req);
    esp_err_t handle_debug_logs_clear(httpd_req_t *req);
    esp_err_t handle_save_cfg(httpd_req_t *req);
    esp_err_t handle_reboot(httpd_req_t *req);
    esp_err_t handle_reboot_radio(httpd_req_t *req);
    esp_err_t handle_rescan_channel(httpd_req_t *req);
    esp_err_t handle_ap_ota_status(httpd_req_t *req);
    esp_err_t handle_ap_ota_upload(httpd_req_t *req);
    esp_err_t handle_tlsr_ota_status(httpd_req_t *req);
    esp_err_t handle_tlsr_ota_upload(httpd_req_t *req);
    esp_err_t handle_tag_ota_upload(httpd_req_t *req);
    esp_err_t handle_fw_updates_status(httpd_req_t *req);
    esp_err_t handle_fw_updates_check(httpd_req_t *req);
    esp_err_t handle_fw_updates_apply_ap(httpd_req_t *req);
    esp_err_t handle_fw_updates_apply_tag(httpd_req_t *req);
    esp_err_t handle_ws(httpd_req_t *req);

  private:
    TagDB &db_;
    V2Transport &transport_;
    FirmwareUpdater *fw_updater_{nullptr};
    httpd_handle_t server_{nullptr};
    std::string ap_mac_str_;
    std::function<void(const ApConfig &)> on_config_changed_;
    std::function<void()> on_reboot_;
    std::function<void(uint32_t *free_kb, uint32_t *total_kb)> spiffs_stats_fn_;
    std::atomic<bool> ap_ota_active_{false};
};

}  // namespace oepl_ap
