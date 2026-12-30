#include "web_server.h"

#include <cJSON.h>
#include <esp_log.h>
#ifdef ESP_PLATFORM
#include <esp_app_desc.h>
#include <esp_app_format.h>
#include <esp_heap_caps.h>
#include <esp_ota_ops.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#endif
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <map>
#include <memory>
#include <new>
#include <vector>

#include "image_pipeline.h"
#include "oepl_g5.h"
#include "oepl_proto.h"
#include "psram_buf.h"
#include "tag_types_table.h"
#include "tlsr_ota.h"

extern "C" {
extern const char _binary_web_ui_html_start[];
extern const uint32_t web_ui_html_length;
}

namespace oepl_ap {

static const char *TAG = "oepl_web";

namespace {

std::string url_decode(const std::string &in) {
    std::string out;
    out.reserve(in.size());
    for (size_t i = 0; i < in.size(); i++) {
        if (in[i] == '+' ) {
            out.push_back(' ');
        } else if (in[i] == '%' && i + 2 < in.size()) {
            unsigned int v = 0;
            if (std::sscanf(in.substr(i + 1, 2).c_str(), "%02x", &v) == 1) {
                out.push_back(static_cast<char>(v));
                i += 2;
            }
        } else {
            out.push_back(in[i]);
        }
    }
    return out;
}

std::map<std::string, std::string> parse_kv_pairs(const std::string &s) {
    std::map<std::string, std::string> m;
    size_t pos = 0;
    while (pos < s.size()) {
        size_t amp = s.find('&', pos);
        if (amp == std::string::npos) amp = s.size();
        size_t eq = s.find('=', pos);
        if (eq != std::string::npos && eq < amp) {
            m[url_decode(s.substr(pos, eq - pos))] = url_decode(s.substr(eq + 1, amp - eq - 1));
        }
        pos = amp + 1;
    }
    return m;
}

std::string read_query_string(httpd_req_t *req) {
    size_t qlen = httpd_req_get_url_query_len(req);
    if (qlen == 0) return "";
    std::string q(qlen + 1, '\0');
    if (httpd_req_get_url_query_str(req, &q[0], q.size()) == ESP_OK) {
        q.resize(std::strlen(q.c_str()));
        return q;
    }
    return "";
}

std::string read_body_small(httpd_req_t *req, size_t max_bytes = 4096) {
    if (req->content_len <= 0 || static_cast<size_t>(req->content_len) > max_bytes) return "";
    std::string body(static_cast<size_t>(req->content_len), '\0');
    size_t recvd = 0;
    while (recvd < body.size()) {
        int r = httpd_req_recv(req, &body[recvd], body.size() - recvd);
        if (r <= 0) {
            if (r == HTTPD_SOCK_ERR_TIMEOUT) continue;
            return "";
        }
        recvd += static_cast<size_t>(r);
    }
    return body;
}

constexpr size_t kMaxPsramPendingBytes = 2u * 1024u * 1024u;
constexpr size_t kMaxJpegUploadBytes = 512u * 1024u;

// Streaming multipart/form-data parser writing file parts to PSRAM buffer or SPIFFS
class StreamingMultipartParser {
  public:
    StreamingMultipartParser(const std::string &boundary, const std::string &file_path,
                             PsramBuffer *ram_buf = nullptr, size_t max_ram_bytes = 0)
        : boundary_("--" + boundary), file_path_(file_path), ram_buf_(ram_buf), max_ram_bytes_(max_ram_bytes) {}
    ~StreamingMultipartParser() {
        if (fp_) std::fclose(fp_);
    }

    bool feed(const char *data, size_t len) {
        buf_.append(data, len);
        while (true) {
            if (state_ == State::NEED_BOUNDARY) {
                size_t idx = buf_.find(boundary_);
                if (idx == std::string::npos) {
                    if (buf_.size() > boundary_.size() + 4) {
                        buf_.erase(0, buf_.size() - boundary_.size() - 4);
                    }
                    return true;
                }
                size_t after = idx + boundary_.size();
                if (buf_.size() < after + 2) return true;
                if (buf_[after] == '-' && buf_[after + 1] == '-') {
                    done_ = true;
                    return true;
                }
                if (buf_[after] == '\r' && buf_[after + 1] == '\n') {
                    buf_.erase(0, after + 2);
                    state_ = State::IN_HEADERS;
                    cur_name_.clear();
                    cur_is_file_ = false;
                } else {
                    buf_.erase(0, after);
                }
            } else if (state_ == State::IN_HEADERS) {
                size_t hend = buf_.find("\r\n\r\n");
                if (hend == std::string::npos) return true;
                std::string hdrs = buf_.substr(0, hend);
                buf_.erase(0, hend + 4);

                auto extract_attr = [&](const char *key) -> std::string {
                    std::string k = std::string(key) + "=\"";
                    size_t p = hdrs.find(k);
                    if (p == std::string::npos) return "";
                    p += k.size();
                    size_t q = hdrs.find('"', p);
                    return (q != std::string::npos) ? hdrs.substr(p, q - p) : "";
                };
                cur_name_ = extract_attr("name");
                cur_is_file_ = !extract_attr("filename").empty() || (cur_name_ == "image");
                if (cur_is_file_) {
                    if (ram_buf_) {
                        ram_buf_->reset_size();
                    } else {
                        if (fp_) std::fclose(fp_);
                        fp_ = std::fopen(file_path_.c_str(), "wb");
                        if (!fp_) return false;
                    }
                    file_bytes_ = 0;
                } else {
                    cur_val_.clear();
                }
                state_ = State::IN_BODY;
            } else {
                const std::string needle = "\r\n" + boundary_;
                size_t bpos = buf_.find(needle);
                if (bpos != std::string::npos) {
                    if (!emit_body(buf_.data(), bpos)) return false;
                    if (cur_is_file_ && fp_) {
                        std::fclose(fp_);
                        fp_ = nullptr;
                    } else if (!cur_is_file_ && !cur_name_.empty()) {
                        fields_[cur_name_] = cur_val_;
                    }
                    buf_.erase(0, bpos + 2);
                    state_ = State::NEED_BOUNDARY;
                    continue;
                }
                // Keep needle.size() trailing bytes in case boundary spans chunk edges
                if (buf_.size() > needle.size()) {
                    size_t safe = buf_.size() - needle.size();
                    if (!emit_body(buf_.data(), safe)) return false;
                    buf_.erase(0, safe);
                }
                return true;
            }
        }
    }

    bool done() const { return done_; }
    size_t file_bytes() const { return file_bytes_; }
    const std::map<std::string, std::string> &fields() const { return fields_; }

  private:
    enum class State { NEED_BOUNDARY, IN_HEADERS, IN_BODY };

    bool emit_body(const char *p, size_t n) {
        if (n == 0) return true;
        if (cur_is_file_) {
            if (ram_buf_) {
                if (max_ram_bytes_ > 0 && (ram_buf_->size() + n) > max_ram_bytes_) return false;
                if (!ram_buf_->append(reinterpret_cast<const uint8_t *>(p), n)) return false;
            } else {
                if (!fp_ || std::fwrite(p, 1, n, fp_) != n) return false;
            }
            file_bytes_ += n;
        } else if (cur_val_.size() < 512) {
            cur_val_.append(p, std::min<size_t>(n, 512 - cur_val_.size()));
        }
        return true;
    }

    std::string boundary_;
    std::string file_path_;
    PsramBuffer *ram_buf_{nullptr};
    size_t max_ram_bytes_{0};
    State state_{State::NEED_BOUNDARY};
    std::string buf_;
    std::string cur_name_;
    std::string cur_val_;
    bool cur_is_file_{false};
    FILE *fp_{nullptr};
    size_t file_bytes_{0};
    bool done_{false};
    std::map<std::string, std::string> fields_;
};

bool extract_multipart_boundary(httpd_req_t *req, std::string *boundary_out, std::string *err_out) {
    char ct[160]{};
    if (httpd_req_get_hdr_value_str(req, "Content-Type", ct, sizeof(ct)) != ESP_OK) {
        if (err_out) *err_out = "Missing Content-Type";
        return false;
    }
    std::string ct_str(ct);
    size_t bpos = ct_str.find("boundary=");
    if (bpos == std::string::npos) {
        if (err_out) *err_out = "Missing multipart boundary";
        return false;
    }
    std::string boundary = ct_str.substr(bpos + 9);
    size_t semi = boundary.find(';');
    if (semi != std::string::npos) boundary.resize(semi);
    if (!boundary.empty() && boundary.front() == '"' && boundary.back() == '"') {
        boundary = boundary.substr(1, boundary.size() - 2);
    }
    *boundary_out = boundary;
    return !boundary.empty();
}

bool receive_multipart_to_target(httpd_req_t *req, const std::string &boundary,
                                 const std::string &tmp_path,
                                 PsramBuffer *ram_buf,
                                 size_t max_ram_bytes,
                                 std::map<std::string, std::string> *fields_out,
                                 size_t *file_bytes_out,
                                 const char **http_status_out,
                                 std::string *err_out) {
    if (ram_buf && req->content_len > 0) {
        const size_t pre = std::min<size_t>(static_cast<size_t>(req->content_len),
                                            max_ram_bytes ? max_ram_bytes : static_cast<size_t>(req->content_len));
        if (!ram_buf->reserve(pre)) {
            if (http_status_out) *http_status_out = "500 Internal Server Error";
            if (err_out) *err_out = "PSRAM alloc error";
            return false;
        }
    }
    StreamingMultipartParser parser(boundary, tmp_path, ram_buf, max_ram_bytes);
    char chunk[1024];
    int remaining = req->content_len;
    while (remaining > 0) {
        int r = httpd_req_recv(req, chunk, std::min<int>(remaining, sizeof(chunk)));
        if (r <= 0) {
            if (r == HTTPD_SOCK_ERR_TIMEOUT) continue;
            if (ram_buf) ram_buf->clear();
            else if (!tmp_path.empty()) std::remove(tmp_path.c_str());
            if (http_status_out) *http_status_out = "400 Bad Request";
            if (err_out) *err_out = "Upload receive error";
            return false;
        }
        if (!parser.feed(chunk, static_cast<size_t>(r))) {
            if (ram_buf) ram_buf->clear();
            else if (!tmp_path.empty()) std::remove(tmp_path.c_str());
            if (http_status_out) *http_status_out = "500 Internal Server Error";
            if (err_out) *err_out = ram_buf ? "PSRAM write error" : "SPIFFS write error";
            return false;
        }
        remaining -= r;
    }
    if (fields_out) *fields_out = parser.fields();
    if (file_bytes_out) *file_bytes_out = parser.file_bytes();
    return true;
}

bool receive_body_to_target(httpd_req_t *req, PsramBuffer *ram_buf, const std::string &file_path,
                            const char **http_status_out, std::string *err_out) {
    FILE *fp = nullptr;
    if (ram_buf) {
        if (!ram_buf->reserve(static_cast<size_t>(req->content_len))) {
            if (http_status_out) *http_status_out = "500 Internal Server Error";
            if (err_out) *err_out = "PSRAM alloc failed";
            return false;
        }
    } else {
        fp = std::fopen(file_path.c_str(), "wb");
        if (!fp) {
            if (http_status_out) *http_status_out = "500 Internal Server Error";
            if (err_out) *err_out = "SPIFFS open failed";
            return false;
        }
    }
    char chunk[1024];
    int remaining = req->content_len;
    while (remaining > 0) {
        int r = httpd_req_recv(req, chunk, std::min<int>(remaining, sizeof(chunk)));
        if (r <= 0) {
            if (r == HTTPD_SOCK_ERR_TIMEOUT) continue;
            if (fp) {
                std::fclose(fp);
                std::remove(file_path.c_str());
            } else {
                ram_buf->clear();
            }
            if (http_status_out) *http_status_out = "400 Bad Request";
            if (err_out) *err_out = "Upload receive error";
            return false;
        }
        const bool ok = ram_buf ? ram_buf->append(reinterpret_cast<const uint8_t *>(chunk), static_cast<size_t>(r))
                                : (std::fwrite(chunk, 1, static_cast<size_t>(r), fp) == static_cast<size_t>(r));
        if (!ok) {
            if (fp) {
                std::fclose(fp);
                std::remove(file_path.c_str());
            } else {
                ram_buf->clear();
            }
            if (http_status_out) *http_status_out = "500 Internal Server Error";
            if (err_out) *err_out = ram_buf ? "PSRAM write failed" : "SPIFFS write failed";
            return false;
        }
        remaining -= r;
    }
    if (fp) std::fclose(fp);
    return true;
}

void add_storage_stats_to_json(cJSON *obj, uint32_t spiffs_free_kb, uint32_t spiffs_total_kb,
                               size_t psram_pending_bytes) {
    const bool use_psram = psram_is_available();
    const uint32_t ps_total_kb = static_cast<uint32_t>(psram_total_bytes() / 1024u);
    const uint32_t ps_free_kb = static_cast<uint32_t>(psram_free_bytes() / 1024u);
    cJSON_AddStringToObject(obj, "temp_storage", use_psram ? "psram" : "flash");
    cJSON_AddNumberToObject(obj, "psram_total_kb", ps_total_kb);
    cJSON_AddNumberToObject(obj, "psram_free_kb", ps_free_kb);
    cJSON_AddNumberToObject(obj, "psram_pending_bytes", static_cast<double>(psram_pending_bytes));
    cJSON_AddNumberToObject(obj, "spiffs_free_kb", spiffs_free_kb);
    cJSON_AddNumberToObject(obj, "spiffs_total_kb", spiffs_total_kb);
}

#define REG_URI(srv, path, meth, fn)                                        \
    do {                                                                    \
        httpd_uri_t u{};                                                    \
        u.uri = (path);                                                     \
        u.method = (meth);                                                  \
        u.handler = [](httpd_req_t *r) -> esp_err_t {                       \
            return static_cast<WebServer *>(r->user_ctx)->fn(r);            \
        };                                                                  \
        u.user_ctx = this;                                                  \
        httpd_register_uri_handler((srv), &u);                              \
    } while (0)

}  // namespace

WebServer::WebServer(TagDB &db, V2Transport &transport) : db_(db), transport_(transport) {}

WebServer::~WebServer() {
    stop();
}

bool WebServer::start(uint16_t port, const std::string &ap_mac_str) {
    if (server_) return true;
    ap_mac_str_ = ap_mac_str;

    httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
    cfg.server_port = port;
    cfg.max_uri_handlers = 40;
    cfg.stack_size = 8192;
    cfg.lru_purge_enable = true;
    cfg.recv_wait_timeout = 10;
    cfg.send_wait_timeout = 10;

    if (httpd_start(&server_, &cfg) != ESP_OK) {
        ESP_LOGE(TAG, "Failed to start httpd on port %u", port);
        server_ = nullptr;
        return false;
    }

    REG_URI(server_, "/", HTTP_GET, handle_root);
    REG_URI(server_, "/ap_stats", HTTP_GET, handle_ap_stats);
    REG_URI(server_, "/tag_types", HTTP_GET, handle_tag_types);
    REG_URI(server_, "/events", HTTP_GET, handle_events);
    REG_URI(server_, "/sysinfo", HTTP_GET, handle_sysinfo);
    REG_URI(server_, "/get_db", HTTP_GET, handle_get_db);
    REG_URI(server_, "/get_ap_config", HTTP_GET, handle_get_ap_config);
    REG_URI(server_, "/save_apcfg", HTTP_POST, handle_save_apcfg);
    REG_URI(server_, "/permit_join", HTTP_POST, handle_permit_join);
    REG_URI(server_, "/imgupload", HTTP_POST, handle_imgupload);
    REG_URI(server_, "/rawupload", HTTP_POST, handle_rawupload);
    REG_URI(server_, "/tag_cmd", HTTP_POST, handle_tag_cmd);
    REG_URI(server_, "/led_flash", HTTP_GET, handle_led_flash);
    REG_URI(server_, "/debug_cmd", HTTP_POST, handle_debug_cmd);
    REG_URI(server_, "/debug_logs", HTTP_GET, handle_debug_logs);
    REG_URI(server_, "/debug_logs/clear", HTTP_POST, handle_debug_logs_clear);
    REG_URI(server_, "/save_cfg", HTTP_POST, handle_save_cfg);
    REG_URI(server_, "/reboot", HTTP_POST, handle_reboot);
    REG_URI(server_, "/reboot_radio", HTTP_POST, handle_reboot_radio);
    REG_URI(server_, "/rescan_channel", HTTP_POST, handle_rescan_channel);
    REG_URI(server_, "/ap_ota", HTTP_GET, handle_ap_ota_status);
    REG_URI(server_, "/ap_ota", HTTP_POST, handle_ap_ota_upload);
    REG_URI(server_, "/tlsr_ota", HTTP_GET, handle_tlsr_ota_status);
    REG_URI(server_, "/tlsr_ota", HTTP_POST, handle_tlsr_ota_upload);
    REG_URI(server_, "/tag_ota", HTTP_POST, handle_tag_ota_upload);
    REG_URI(server_, "/fw_updates", HTTP_GET, handle_fw_updates_status);
    REG_URI(server_, "/fw_updates/check", HTTP_POST, handle_fw_updates_check);
    REG_URI(server_, "/fw_updates/apply_ap", HTTP_POST, handle_fw_updates_apply_ap);
    REG_URI(server_, "/fw_updates/apply_tag", HTTP_POST, handle_fw_updates_apply_tag);

    {
        httpd_uri_t ws_uri{};
        ws_uri.uri = "/ws";
        ws_uri.method = HTTP_GET;
        ws_uri.handler = [](httpd_req_t *r) -> esp_err_t {
            return static_cast<WebServer *>(r->user_ctx)->handle_ws(r);
        };
        ws_uri.user_ctx = this;
        ws_uri.is_websocket = true;
        httpd_register_uri_handler(server_, &ws_uri);
    }

    ESP_LOGI(TAG, "OEPL HTTP/WS server started on port %u", port);
    return true;
}

void WebServer::stop() {
    if (server_) {
        httpd_stop(server_);
        server_ = nullptr;
    }
}

namespace {

struct WsBroadcastWork {
    httpd_handle_t server;
    std::string json;
};

void ws_broadcast_work_cb(void *arg) {
    std::unique_ptr<WsBroadcastWork> work(static_cast<WsBroadcastWork *>(arg));
    int client_fds[16]{};
    size_t fds = sizeof(client_fds) / sizeof(client_fds[0]);
    if (httpd_get_client_list(work->server, &fds, client_fds) != ESP_OK || fds == 0) {
        return;
    }

    httpd_ws_frame_t pkt{};
    pkt.final = true;
    pkt.type = HTTPD_WS_TYPE_TEXT;
    pkt.payload = reinterpret_cast<uint8_t *>(const_cast<char *>(work->json.data()));
    pkt.len = work->json.size();

    for (size_t i = 0; i < fds; i++) {
        const int fd = client_fds[i];
        if (httpd_ws_get_fd_info(work->server, fd) == HTTPD_WS_CLIENT_WEBSOCKET) {
            httpd_ws_send_frame_async(work->server, fd, &pkt);
        }
    }
}

}  // namespace

void WebServer::ws_broadcast_text(const std::string &json) {
    if (!server_ || json.empty()) return;
    // Queue onto httpd's task so httpd_get_client_list / httpd_ws_send_frame_async
    // run on the server thread regardless of whether caller is loop() or a URI handler.
    auto *work = new (std::nothrow) WsBroadcastWork{server_, json};
    if (!work) return;
    if (httpd_queue_work(server_, ws_broadcast_work_cb, work) != ESP_OK) {
        delete work;
    }
}

void WebServer::ws_send_tag(const uint8_t mac[8]) {
    ws_broadcast_text(db_.build_ws_tag_json(mac));
}

void WebServer::ws_send_log(const std::string &msg) {
    cJSON *doc = cJSON_CreateObject();
    cJSON_AddStringToObject(doc, "logMsg", msg.c_str());
    char *s = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    if (s) {
        ws_broadcast_text(s);
        cJSON_free(s);
    }
}

void WebServer::ws_send_sysinfo(uint32_t uptime_s, uint32_t free_heap, uint32_t spiffs_free, uint32_t epoch_s) {
    const auto rinfo = transport_.info();
    cJSON *doc = cJSON_CreateObject();
    cJSON *sys = cJSON_AddObjectToObject(doc, "sys");
    cJSON_AddNumberToObject(sys, "currtime", epoch_s);
    cJSON_AddNumberToObject(sys, "heap", free_heap);
    cJSON_AddNumberToObject(sys, "recordcount", static_cast<double>(db_.tag_count()));
    cJSON_AddNumberToObject(sys, "dbsize", static_cast<double>(db_.tag_count()));
    cJSON_AddNumberToObject(sys, "littlefsfree", spiffs_free);
    uint32_t ps_free = 0;
#ifdef ESP_PLATFORM
    ps_free = static_cast<uint32_t>(heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
#endif
#if defined(CONFIG_IDF_TARGET_ESP32S3)
    const char *net_label = "WiFi";
#else
    const char *net_label = "Ethernet";
#endif
    cJSON_AddNumberToObject(sys, "psfree", ps_free);
    cJSON_AddNumberToObject(sys, "rssi", 0);
    cJSON_AddNumberToObject(sys, "apstate", transport_.is_online() ? 1 : 0);
    cJSON_AddNumberToObject(sys, "runstate", 1);
    cJSON_AddNumberToObject(sys, "temp", 0);
    cJSON_AddNumberToObject(sys, "wifistatus", 3);
    cJSON_AddStringToObject(sys, "wifissid", net_label);
    cJSON_AddNumberToObject(sys, "uptime", uptime_s);
    cJSON_AddNumberToObject(sys, "channel", rinfo.active_channel);
    cJSON_AddNumberToObject(sys, "txpower", rinfo.active_power_dbm);
    cJSON_AddNumberToObject(sys, "pending", static_cast<double>(db_.pending_count()));
    cJSON_AddNumberToObject(sys, "rxframes", static_cast<double>(rinfo.rx_frames));
    cJSON_AddNumberToObject(sys, "txframes", static_cast<double>(rinfo.tx_frames));
    const bool pj_active = transport_.is_permit_join_active();
    const uint32_t pj_rem = transport_.permit_join_remaining_sec();
    cJSON_AddBoolToObject(sys, "permit_join", pj_active);
    cJSON_AddNumberToObject(sys, "permit_join_remaining_s", static_cast<double>(pj_rem));
    cJSON_AddNumberToObject(sys, "lock", pj_active ? 0 : 1);
    uint32_t sp_free_kb = spiffs_free / 1024u;
    uint32_t sp_total_kb = 0;
    if (spiffs_stats_fn_) {
        spiffs_stats_fn_(&sp_free_kb, &sp_total_kb);
    }
    add_storage_stats_to_json(sys, sp_free_kb, sp_total_kb, db_.psram_pending_bytes());
    char *s = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    if (s) {
        ws_broadcast_text(s);
        cJSON_free(s);
    }
}

void WebServer::ws_send_ap_change() {
    const ApConfig cfg = db_.get_config();
    const bool pj_active = transport_.is_permit_join_active();
    const uint32_t pj_rem = transport_.permit_join_remaining_sec();
    cJSON *doc = cJSON_CreateObject();
    cJSON *ap = cJSON_AddObjectToObject(doc, "apitem");
    cJSON_AddStringToObject(ap, "type", "change");
    cJSON_AddStringToObject(ap, "alias", cfg.alias);
    cJSON_AddNumberToObject(ap, "channel", cfg.channel);
    cJSON_AddNumberToObject(ap, "txpower", cfg.tx_power_dbm);
    cJSON_AddBoolToObject(ap, "permit_join", pj_active);
    cJSON_AddNumberToObject(ap, "permit_join_remaining_s", static_cast<double>(pj_rem));
    cJSON_AddNumberToObject(ap, "lock", pj_active ? 0 : 1);
    char *s = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    if (s) {
        ws_broadcast_text(s);
        cJSON_free(s);
    }
}

esp_err_t WebServer::handle_root(httpd_req_t *req) {
    httpd_resp_set_type(req, "text/html; charset=utf-8");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    const size_t total = static_cast<size_t>(web_ui_html_length);
    for (size_t off = 0; off < total; off += 4096) {
        const size_t chunk = std::min<size_t>(4096, total - off);
        esp_err_t err = httpd_resp_send_chunk(
            req, _binary_web_ui_html_start + off, static_cast<ssize_t>(chunk));
        if (err != ESP_OK) return err;
    }
    return httpd_resp_send_chunk(req, nullptr, 0);
}

esp_err_t WebServer::handle_ap_stats(httpd_req_t *req) {
    const auto cfg = db_.get_config();
    const auto rinfo = transport_.info();
#if defined(CONFIG_IDF_TARGET_ESP32S3)
    const char *hw_label = "01_Core_S3 (ESP32-S3) + EWN-8258FAT1BA (TLSR8258)";
#else
    const char *hw_label = "WT32-ETH01 + EWN-8258FAT1BA (TLSR8258)";
#endif
    cJSON *doc = cJSON_CreateObject();
    cJSON_AddStringToObject(doc, "alias", cfg.alias);
    cJSON_AddStringToObject(doc, "hw", hw_label);
    cJSON_AddBoolToObject(doc, "online", transport_.is_online());
    cJSON_AddBoolToObject(doc, "ota_supported", rinfo.ota_supported);
    cJSON_AddNumberToObject(doc, "active_bank", rinfo.active_bank);
    char hex_buf[16];
    std::snprintf(hex_buf, sizeof(hex_buf), "0x%04X", rinfo.fw_version);
    cJSON_AddStringToObject(doc, "fw_version", hex_buf);
    std::snprintf(hex_buf, sizeof(hex_buf), "0x%08lX", (unsigned long)rinfo.file_version);
    cJSON_AddStringToObject(doc, "file_version", hex_buf);
#ifdef ESP_PLATFORM
    if (const esp_app_desc_t *adesc = esp_app_get_description()) {
        cJSON_AddStringToObject(doc, "ap_fw_version", adesc->version);
        std::string bdate = std::string(adesc->date) + " " + adesc->time;
        cJSON_AddStringToObject(doc, "ap_build_date", bdate.c_str());
    }
#endif
    cJSON_AddNumberToObject(doc, "channel", rinfo.active_channel);
    cJSON_AddNumberToObject(doc, "configured_channel", cfg.channel);
    cJSON_AddBoolToObject(doc, "channel_scanning", rinfo.channel_scanning);
    cJSON_AddNumberToObject(doc, "tx_power_dbm", rinfo.active_power_dbm);
    cJSON_AddNumberToObject(doc, "cache_kb", rinfo.cache_kb);
    cJSON_AddNumberToObject(doc, "tags", static_cast<double>(db_.tag_count()));
    cJSON_AddNumberToObject(doc, "pending", static_cast<double>(db_.pending_count()));
    cJSON_AddNumberToObject(doc, "rx_frames", static_cast<double>(rinfo.rx_frames));
    cJSON_AddNumberToObject(doc, "tx_frames", static_cast<double>(rinfo.tx_frames));
    cJSON_AddNumberToObject(doc, "max_sleep", cfg.max_sleep);
    const bool pj_active = transport_.is_permit_join_active();
    const uint32_t pj_rem = transport_.permit_join_remaining_sec();
    cJSON_AddBoolToObject(doc, "permit_join", pj_active);
    cJSON_AddNumberToObject(doc, "permit_join_remaining_s", static_cast<double>(pj_rem));
    cJSON_AddNumberToObject(doc, "lock", pj_active ? 0 : 1);
    const time_t now_epoch = std::time(nullptr);
    uint32_t ap_epoch = 0;
    if (now_epoch > 1600000000) {
        ap_epoch = static_cast<uint32_t>(now_epoch);
    } else {
#ifdef ESP_PLATFORM
        ap_epoch = static_cast<uint32_t>(esp_timer_get_time() / 1000000ULL);
#endif
    }
    cJSON_AddNumberToObject(doc, "epoch", static_cast<double>(ap_epoch));
    uint32_t sp_free_kb = 0;
    uint32_t sp_total_kb = 0;
    if (spiffs_stats_fn_) {
        spiffs_stats_fn_(&sp_free_kb, &sp_total_kb);
    }
    add_storage_stats_to_json(doc, sp_free_kb, sp_total_kb, db_.psram_pending_bytes());
    char *s = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    std::string out = s ? std::string(s) : "{}";
    if (s) cJSON_free(s);
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_send(req, out.c_str(), out.size());
}

esp_err_t WebServer::handle_tag_types(httpd_req_t *req) {
    cJSON *doc = cJSON_CreateObject();
    const size_t n = sizeof(kTagTypes) / sizeof(kTagTypes[0]);
    for (size_t i = 0; i < n; i++) {
        const auto &t = kTagTypes[i];
        char key[8];
        std::snprintf(key, sizeof(key), "%u", t.hw_type);
        cJSON *entry = cJSON_AddObjectToObject(doc, key);
        cJSON_AddStringToObject(entry, "name", t.name);
        cJSON_AddNumberToObject(entry, "w", t.width);
        cJSON_AddNumberToObject(entry, "h", t.height);
        cJSON_AddNumberToObject(entry, "rot", t.rotate_buffer);
        cJSON_AddNumberToObject(entry, "bpp", t.bpp);
        const char *cm = "BWR";
        if (t.color_mode == TagColorMode::BW) cm = "BW";
        else if (t.color_mode == TagColorMode::BWY) cm = "BWY";
        else if (t.color_mode == TagColorMode::BWRY) cm = "BWRY";
        cJSON_AddStringToObject(entry, "color", cm);
    }
    char *s = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    std::string out = s ? std::string(s) : "{}";
    if (s) cJSON_free(s);
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_send(req, out.c_str(), out.size());
}

esp_err_t WebServer::handle_events(httpd_req_t *req) {
    std::string json = db_.build_events_json(50);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_send(req, json.c_str(), json.size());
}

esp_err_t WebServer::handle_sysinfo(httpd_req_t *req) {
    std::string json = db_.build_sysinfo_json("OpenEPaperLink_Nano_TLSR", "1.0.0", ap_mac_str_.c_str(), OEPL_HW_TLSR_ZIGBEE_AP);
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_send(req, json.c_str(), json.size());
}

esp_err_t WebServer::handle_get_db(httpd_req_t *req) {
    auto qs = parse_kv_pairs(read_query_string(req));
    uint8_t mac[8];
    const uint8_t *filter = nullptr;
    if (qs.count("mac")) {
        if (!hex_to_mac(qs["mac"], mac)) {
            httpd_resp_set_type(req, "application/json");
            return httpd_resp_send(req, "{\"error\":\"malformatted parameter\"}", HTTPD_RESP_USE_STRLEN);
        }
        filter = mac;
    }
    size_t pos = qs.count("pos") ? static_cast<size_t>(std::atoi(qs["pos"].c_str())) : 0;
    std::string json = db_.build_get_db_json(filter, pos);
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_send(req, json.c_str(), json.size());
}

esp_err_t WebServer::handle_get_ap_config(httpd_req_t *req) {
    std::string json = db_.build_ap_config_json(
        transport_.is_online() ? 1 : 0,
        transport_.is_permit_join_active(),
        transport_.permit_join_remaining_sec());
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_send(req, json.c_str(), json.size());
}

esp_err_t WebServer::handle_permit_join(httpd_req_t *req) {
    auto params = parse_kv_pairs(read_body_small(req));
    bool enable = false;
    if (params.count("enable")) {
        enable = (std::atoi(params["enable"].c_str()) != 0);
    } else if (params.count("seconds")) {
        enable = (std::atoi(params["seconds"].c_str()) > 0);
    } else {
        enable = !transport_.is_permit_join_active();
    }
    uint32_t duration_sec = V2Transport::kDefaultPermitJoinSec;
    if (enable && params.count("seconds")) {
        int secs = std::atoi(params["seconds"].c_str());
        if (secs < 1) secs = 1;
        if (secs > static_cast<int>(V2Transport::kMaxPermitJoinSec)) {
            secs = static_cast<int>(V2Transport::kMaxPermitJoinSec);
        }
        duration_sec = static_cast<uint32_t>(secs);
    }
    transport_.set_permit_join(enable, duration_sec);
    const bool pj_active = transport_.is_permit_join_active();
    const uint32_t pj_rem = transport_.permit_join_remaining_sec();

    cJSON *doc = cJSON_CreateObject();
    cJSON_AddBoolToObject(doc, "ok", true);
    cJSON_AddBoolToObject(doc, "permit_join", pj_active);
    cJSON_AddNumberToObject(doc, "permit_join_remaining_s", static_cast<double>(pj_rem));
    cJSON_AddNumberToObject(doc, "lock", pj_active ? 0 : 1);
    char *s = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    std::string out = s ? std::string(s) : "{\"ok\":true}";
    if (s) cJSON_free(s);
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_send(req, out.c_str(), out.size());
}

esp_err_t WebServer::handle_save_apcfg(httpd_req_t *req) {
    auto params = parse_kv_pairs(read_body_small(req));
    ApConfig cfg = db_.get_config();
    if (params.count("alias")) {
        std::snprintf(cfg.alias, sizeof(cfg.alias), "%s", params["alias"].c_str());
    }
    if (params.count("channel")) {
        const uint8_t ch = static_cast<uint8_t>(std::atoi(params["channel"].c_str()));
        if (ch == 0 || is_valid_oepl_channel(ch)) {
            cfg.channel = ch;
        }
    }
    if (params.count("txpower")) cfg.tx_power_dbm = static_cast<int8_t>(std::atoi(params["txpower"].c_str()));
    bool has_tag_tx_pwr = params.count("tagtxpower") > 0;
    if (has_tag_tx_pwr) {
        int val = std::atoi(params["tagtxpower"].c_str());
        if (val < OEPL_TX_POWER_MIN_DBM) val = OEPL_TX_POWER_MIN_DBM;
        if (val > OEPL_TX_POWER_MAX_DBM) val = OEPL_TX_POWER_MAX_DBM;
        cfg.default_tag_tx_power_dbm = static_cast<int8_t>(val);
    }
    cfg.lock = 1;  // Always locked at rest; Permit Join controls runtime pairing
    if (params.count("maxsleep")) cfg.max_sleep = static_cast<uint16_t>(std::atoi(params["maxsleep"].c_str()));
    if (params.count("stopsleep")) cfg.stop_sleep = static_cast<uint8_t>(std::atoi(params["stopsleep"].c_str()));
    if (params.count("preview")) cfg.preview = static_cast<uint8_t>(std::atoi(params["preview"].c_str()));
    if (params.count("nightlyreboot")) cfg.nightly_reboot = static_cast<uint8_t>(std::atoi(params["nightlyreboot"].c_str()));
    if (params.count("led")) cfg.led = static_cast<uint8_t>(std::atoi(params["led"].c_str()));
    if (params.count("language")) cfg.language = static_cast<uint8_t>(std::atoi(params["language"].c_str()));

    db_.set_config(cfg);
    if (has_tag_tx_pwr) {
        db_.sync_default_tag_tx_power();
    }
    db_.save_config();
    db_.save_db();
    transport_.apply_config_to_radio();
    transport_.sync_all_sleep_policies();
    ws_send_ap_change();
    if (on_config_changed_) on_config_changed_(cfg);
    return httpd_resp_send(req, "Ok, saved", HTTPD_RESP_USE_STRLEN);
}

esp_err_t WebServer::handle_imgupload(httpd_req_t *req) {
    if (req->content_len <= 0 || static_cast<size_t>(req->content_len) > (kMaxJpegUploadBytes + 8192u)) {
        httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Invalid upload size");
        return ESP_OK;
    }
    std::string boundary;
    std::string berr;
    if (!extract_multipart_boundary(req, &boundary, &berr)) {
        httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, berr.c_str());
        return ESP_OK;
    }

    const bool use_psram =
        psram_has_headroom(static_cast<size_t>(req->content_len) + 256u * 1024u) &&
        (db_.psram_pending_bytes() + 128u * 1024u) <= kMaxPsramPendingBytes;

    const std::string tmp_jpg = use_psram ? "" : (db_.storage_dir() + "/tmp.jpg");
    PsramBuffer jpg_buf;
    std::map<std::string, std::string> fields;
    size_t file_bytes = 0;
    const char *http_st = nullptr;
    std::string rerr;
    if (!receive_multipart_to_target(req, boundary, tmp_jpg,
                                     use_psram ? &jpg_buf : nullptr,
                                     kMaxJpegUploadBytes,
                                     &fields, &file_bytes, &http_st, &rerr)) {
        const httpd_err_code_t err_code =
            (http_st && http_st[0] == '5') ? HTTPD_500_INTERNAL_SERVER_ERROR : HTTPD_400_BAD_REQUEST;
        httpd_resp_send_err(req, err_code, rerr.c_str());
        return ESP_OK;
    }

    auto cleanup_upload = [&]() {
        jpg_buf.clear();
        if (!tmp_jpg.empty()) std::remove(tmp_jpg.c_str());
    };

    if (!fields.count("mac") || file_bytes == 0) {
        cleanup_upload();
        httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Missing mac or image");
        return ESP_OK;
    }

    uint8_t mac[8];
    if (!hex_to_mac(fields.at("mac"), mac)) {
        cleanup_upload();
        httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Invalid MAC");
        return ESP_OK;
    }

    TagRecord rec;
    if (!db_.get_tag(mac, &rec)) {
        cleanup_upload();
        httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "MAC not found");
        return ESP_OK;
    }

    const uint8_t dither = fields.count("dither") ? static_cast<uint8_t>(std::atoi(fields.at("dither").c_str())) : 2;
    const uint16_t ttl = fields.count("ttl") ? static_cast<uint16_t>(std::atoi(fields.at("ttl").c_str())) : 10;
    const uint8_t lut = fields.count("lut") ? static_cast<uint8_t>(std::atoi(fields.at("lut").c_str())) : EPD_LUT_NO_REPEATS;
    const uint8_t rot = fields.count("rotate") ? static_cast<uint8_t>(std::atoi(fields.at("rotate").c_str())) : rec.rotate;
    const uint8_t inv = fields.count("invert") ? static_cast<uint8_t>(std::atoi(fields.at("invert").c_str())) : rec.invert;
    const uint8_t cm = fields.count("contentmode") ? static_cast<uint8_t>(std::atoi(fields.at("contentmode").c_str())) : 25;
    const std::string *alias_ptr = fields.count("alias") ? &fields.at("alias") : nullptr;
    db_.update_tag_settings(mac, alias_ptr, &rot, nullptr, &inv, &cm);

    bool allow_g5 = (rec.capabilities & CAP_SUPPORTS_COMPRESSION) != 0;
    if (fields.count("compress")) {
        allow_g5 = (std::atoi(fields.at("compress").c_str()) != 0);
    }

    const TagTypeInfo &tinfo = lookup_tag_type(rec.hw_type);
    const bool force_bw = (lut == EPD_LUT_FAST_NO_REDS || lut == EPD_LUT_FAST);
    const std::string out_raw = use_psram ? "" : db_.allocate_pending_filepath(mac);
    ImageConvertResult conv = use_psram
        ? convert_jpeg_buffer_to_raw(jpg_buf.data(), jpg_buf.size(), "", "",
                                     tinfo, rot, dither, inv != 0, allow_g5, force_bw)
        : convert_jpeg_file_to_raw(tmp_jpg, out_raw, db_.storage_dir(),
                                   tinfo, rot, dither, inv != 0, allow_g5, force_bw);
    cleanup_upload();
    if (!conv.ok) {
        ESP_LOGE(TAG, "JPEG convert failed for %s: %s", mac_to_str(mac).c_str(), conv.error.c_str());
        httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, conv.error.c_str());
        return ESP_OK;
    }

    char mode_cfg[128];
    std::snprintf(mode_cfg, sizeof(mode_cfg), "{\"timetolive\":\"%u\",\"dither\":\"%u\"}", ttl, dither);
    if (conv.ram_output) {
        db_.queue_pending_buffer(mac, conv.data_ver, conv.md5,
                                 conv.datatype, lut, ttl, std::move(conv.ram_output), mode_cfg);
    } else {
        db_.queue_pending_file(mac, conv.data_ver, conv.md5, conv.output_size,
                               conv.datatype, lut, ttl, out_raw, mode_cfg);
    }
    ws_send_tag(mac);
    return httpd_resp_send(req, "Ok, saved", HTTPD_RESP_USE_STRLEN);
}

esp_err_t WebServer::handle_rawupload(httpd_req_t *req) {
    auto qs = parse_kv_pairs(read_query_string(req));
    uint8_t mac[8];
    if (!qs.count("mac") || !hex_to_mac(qs["mac"], mac) || req->content_len <= 0 || req->content_len > 262144) {
        httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Missing mac or invalid body size");
        return ESP_OK;
    }
    TagRecord rec;
    if (!db_.get_tag(mac, &rec)) {
        httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "MAC not found");
        return ESP_OK;
    }

    const uint8_t datatype = qs.count("datatype") ? static_cast<uint8_t>(std::atoi(qs["datatype"].c_str())) : DATATYPE_IMG_RAW_2BPP;
    if (datatype != DATATYPE_IMG_RAW_1BPP &&
        datatype != DATATYPE_IMG_RAW_2BPP &&
        datatype != DATATYPE_IMG_G5 &&
        datatype != DATATYPE_IMG_SELECTIVE_G5) {
        httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Unsupported image datatype");
        return ESP_OK;
    }
    if (datatype == DATATYPE_IMG_G5 && (rec.capabilities & CAP_SUPPORTS_COMPRESSION) == 0) {
        httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Tag does not support G5 compression");
        return ESP_OK;
    }
    if (datatype == DATATYPE_IMG_SELECTIVE_G5 && (rec.capabilities & CAP_SUPPORTS_SELECTIVE) == 0) {
        httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Tag does not support selective G5 refresh");
        return ESP_OK;
    }

    const uint8_t lut = qs.count("lut") ? static_cast<uint8_t>(std::atoi(qs["lut"].c_str())) : EPD_LUT_NO_REPEATS;
    const uint16_t ttl = qs.count("ttl") ? static_cast<uint16_t>(std::atoi(qs["ttl"].c_str())) : 10;
    const uint8_t rot = qs.count("rotate") ? static_cast<uint8_t>(std::atoi(qs["rotate"].c_str())) : rec.rotate;
    const uint8_t inv = qs.count("invert") ? static_cast<uint8_t>(std::atoi(qs["invert"].c_str())) : rec.invert;
    const uint8_t cm = qs.count("contentmode") ? static_cast<uint8_t>(std::atoi(qs["contentmode"].c_str())) : 25;
    const bool persist = !(qs.count("persist") && std::atoi(qs["persist"].c_str()) == 0);
    if (persist && (qs.count("rotate") || qs.count("invert") || qs.count("contentmode"))) {
        db_.update_tag_settings(mac, nullptr, &rot, nullptr, &inv, &cm);
    }

    const size_t body_len = static_cast<size_t>(req->content_len);
    const bool use_psram = psram_has_headroom(body_len) &&
                           (db_.psram_pending_bytes() + body_len) <= kMaxPsramPendingBytes;

    std::shared_ptr<PsramBuffer> ram_buf = use_psram ? std::make_shared<PsramBuffer>() : nullptr;
    const std::string out_raw = use_psram ? "" : db_.allocate_pending_filepath(mac);
    const char *http_st = nullptr;
    std::string rerr;
    if (!receive_body_to_target(req, ram_buf.get(), out_raw, &http_st, &rerr)) {
        const httpd_err_code_t err_code =
            (http_st && http_st[0] == '5') ? HTTPD_500_INTERNAL_SERVER_ERROR : HTTPD_400_BAD_REQUEST;
        httpd_resp_send_err(req, err_code, rerr.c_str());
        return ESP_OK;
    }

    auto cleanup_raw = [&]() {
        if (ram_buf) ram_buf->clear();
        if (!out_raw.empty()) std::remove(out_raw.c_str());
    };

    uint8_t md5[16]{};
    uint64_t ver = 0;
    uint32_t sz = 0;
    const bool md5_ok = ram_buf
        ? compute_buffer_md5(ram_buf->data(), ram_buf->size(), md5, &ver, &sz)
        : compute_file_md5(out_raw, md5, &ver, &sz);
    if (!md5_ok) {
        cleanup_raw();
        httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "MD5 failed");
        return ESP_OK;
    }
    if (datatype == DATATYPE_IMG_G5 || datatype == DATATYPE_IMG_SELECTIVE_G5) {
        oepl_g5_header_t hdr{};
        bool hdr_ok = false;
        if (ram_buf) {
            if (ram_buf->size() >= sizeof(hdr)) {
                std::memcpy(&hdr, ram_buf->data(), sizeof(hdr));
                hdr_ok = true;
            }
        } else {
            FILE *fchk = std::fopen(out_raw.c_str(), "rb");
            const size_t rd = fchk ? std::fread(&hdr, 1, sizeof(hdr), fchk) : 0;
            if (fchk) std::fclose(fchk);
            hdr_ok = (rd == sizeof(hdr));
        }
        const bool flags_ok = (datatype != DATATYPE_IMG_SELECTIVE_G5) ||
                              ((hdr.flags & OEPL_G5_FLAG_2BPP) != 0);
        if (!hdr_ok || !oepl_g5_header_valid(&hdr, sz, 0, 0) || !flags_ok) {
            cleanup_raw();
            httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Invalid G5 bitmap header");
            return ESP_OK;
        }
    }

    char mode_cfg[128];
    if (qs.count("dither")) {
        const uint8_t dither = static_cast<uint8_t>(std::atoi(qs["dither"].c_str()));
        std::snprintf(mode_cfg, sizeof(mode_cfg), "{\"timetolive\":\"%u\",\"dither\":\"%u\",\"direct\":1}", ttl, dither);
    } else {
        std::snprintf(mode_cfg, sizeof(mode_cfg), "{\"raw\":1}");
    }
    if (ram_buf) {
        db_.queue_pending_buffer(mac, ver, md5, datatype, lut, ttl, std::move(ram_buf), mode_cfg);
    } else {
        db_.queue_pending_file(mac, ver, md5, sz, datatype, lut, ttl, out_raw, mode_cfg);
    }
    ws_send_tag(mac);
    return httpd_resp_send(req, "Ok, saved", HTTPD_RESP_USE_STRLEN);
}

esp_err_t WebServer::handle_tag_cmd(httpd_req_t *req) {
    auto params = parse_kv_pairs(read_body_small(req));
    uint8_t mac[8];
    if (!params.count("mac") || !params.count("cmd") || !hex_to_mac(params["mac"], mac)) {
        httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Missing mac/cmd");
        return ESP_OK;
    }
    const std::string &cmd = params["cmd"];
    if (cmd == "del" || cmd == "purge") {
        transport_.send_cancel_pending(mac);
        transport_.allow_remove(mac);
        db_.delete_tag(mac);
        db_.save_db();
    } else if (cmd == "clear") {
        transport_.send_cancel_pending(mac);
        db_.clear_pending(mac);
        ws_send_tag(mac);
    } else if (cmd == "refresh") {
        TagRecord rec;
        if (db_.get_tag(mac, &rec) && rec.has_pending) {
            transport_.send_pending(rec);
        }
    } else if (cmd == "reboot") {
        db_.queue_pending_command(mac, CMD_DO_REBOOT, nullptr, 0);
        ws_send_tag(mac);
    } else if (cmd == "deepsleep") {
        db_.queue_pending_command(mac, CMD_DO_DEEPSLEEP, nullptr, 0);
        ws_send_tag(mac);
    } else if (cmd == "scan") {
        db_.queue_pending_command(mac, CMD_DO_SCAN, nullptr, 0);
        ws_send_tag(mac);
    }
    return httpd_resp_send(req, "OK", HTTPD_RESP_USE_STRLEN);
}

esp_err_t WebServer::handle_led_flash(httpd_req_t *req) {
    auto qs = parse_kv_pairs(read_query_string(req));
    uint8_t mac[8];
    if (!qs.count("mac") || !hex_to_mac(qs["mac"], mac)) {
        httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Invalid MAC");
        return ESP_OK;
    }
    const std::string pat = qs.count("pattern") ? qs["pattern"] : "";
    std::vector<uint8_t> bytes;
    for (size_t i = 0; i + 1 < pat.size() && bytes.size() < 32; i += 2) {
        unsigned int v = 0;
        std::sscanf(pat.substr(i, 2).c_str(), "%02x", &v);
        bytes.push_back(static_cast<uint8_t>(v));
    }
    db_.queue_pending_command(mac, CMD_DO_LEDFLASH, bytes.data(), bytes.size());
    ws_send_tag(mac);
    return httpd_resp_send(req, "OK", HTTPD_RESP_USE_STRLEN);
}

namespace {

esp_err_t send_json_status(httpd_req_t *req, const char *status, const std::string &json) {
    httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_send(req, json.c_str(), json.size());
}

esp_err_t send_json_err(httpd_req_t *req, const char *status, const std::string &err) {
    cJSON *doc = cJSON_CreateObject();
    cJSON_AddBoolToObject(doc, "ok", false);
    cJSON_AddStringToObject(doc, "error", err.c_str());
    char *s = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    std::string out = s ? std::string(s) : "{\"ok\":false}";
    if (s) cJSON_free(s);
    return send_json_status(req, status, out);
}

bool parse_u8_num(const std::string &s, uint8_t *out) {
    if (s.empty() || !out) return false;
    char *end = nullptr;
    unsigned long v = std::strtoul(s.c_str(), &end, 0);
    if (end == s.c_str() || *end != '\0' || v > 255UL) return false;
    *out = static_cast<uint8_t>(v);
    return true;
}

bool parse_u64_hex(const std::string &s, uint64_t *out) {
    if (s.empty() || !out) return false;
    const char *p = s.c_str();
    if (p[0] == '0' && (p[1] == 'x' || p[1] == 'X')) p += 2;
    if (*p == '\0') return false;
    char *end = nullptr;
    unsigned long long v = std::strtoull(p, &end, 16);
    if (end == p || *end != '\0') return false;
    *out = static_cast<uint64_t>(v);
    return true;
}

bool decode_hex_bytes(const std::string &hex, std::vector<uint8_t> *out) {
    if (!out) return false;
    std::string clean;
    clean.reserve(hex.size());
    for (char c : hex) {
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == ':' || c == '-') continue;
        clean.push_back(c);
    }
    if ((clean.size() % 2) != 0) return false;
    out->clear();
    out->reserve(clean.size() / 2);
    for (size_t i = 0; i < clean.size(); i += 2) {
        unsigned int v = 0;
        if (std::sscanf(clean.c_str() + i, "%02x", &v) != 1) return false;
        out->push_back(static_cast<uint8_t>(v));
    }
    return true;
}

uint16_t parse_next_checkin_override(int sec) {
    if (sec <= 0) return 0;
    if (sec > 3600) sec = 3600;
    return static_cast<uint16_t>(0x8000u | static_cast<uint16_t>(sec));
}

}  // namespace

esp_err_t WebServer::handle_debug_cmd(httpd_req_t *req) {
    auto qs = parse_kv_pairs(read_query_string(req));
    char ct_buf[96]{};
    httpd_req_get_hdr_value_str(req, "Content-Type", ct_buf, sizeof(ct_buf));
    std::string ct(ct_buf);
    const bool is_json = (ct.find("application/json") != std::string::npos);
    const bool is_form = (ct.find("application/x-www-form-urlencoded") != std::string::npos);

    if (static_cast<size_t>(req->content_len) > OEPL_DEBUG_MAX_PAYLOAD_SIZE) {
        return send_json_err(req, "400 Bad Request", "Payload size exceeds 64 KB limit");
    }

    std::string mac_str = qs.count("mac") ? qs["mac"] : "";
    std::string op_str = qs.count("op") ? qs["op"] : "";
    std::string ver_str = qs.count("ver") ? qs["ver"] : "";
    uint16_t ttl = qs.count("ttl") ? static_cast<uint16_t>(std::atoi(qs["ttl"].c_str())) : 10;
    uint16_t next_ci = qs.count("next_checkin")
                           ? parse_next_checkin_override(std::atoi(qs["next_checkin"].c_str()))
                           : 0;

    std::vector<uint8_t> inline_payload;
    std::shared_ptr<PsramBuffer> ram_buf;
    std::string tmp_file;
    size_t payload_len = 0;

    if (is_json || is_form) {
        if (req->content_len > 16384) {
            return send_json_err(req, "400 Bad Request", "JSON/form body exceeds 16 KB limit (use octet-stream for larger payloads)");
        }
        std::string body = (req->content_len > 0) ? read_body_small(req, 16384) : "";
        if (is_json) {
            cJSON *root = cJSON_Parse(body.c_str());
            if (!root) {
                return send_json_err(req, "400 Bad Request", "Invalid JSON body");
            }
            const cJSON *j_mac = cJSON_GetObjectItemCaseSensitive(root, "mac");
            if (cJSON_IsString(j_mac) && j_mac->valuestring) mac_str = j_mac->valuestring;
            const cJSON *j_op = cJSON_GetObjectItemCaseSensitive(root, "op");
            if (cJSON_IsNumber(j_op) && j_op->valueint >= 0 && j_op->valueint <= 255) {
                op_str = std::to_string(j_op->valueint);
            } else if (cJSON_IsString(j_op) && j_op->valuestring) {
                op_str = j_op->valuestring;
            }
            const cJSON *j_ver = cJSON_GetObjectItemCaseSensitive(root, "ver");
            if (cJSON_IsString(j_ver) && j_ver->valuestring) ver_str = j_ver->valuestring;
            const cJSON *j_ttl = cJSON_GetObjectItemCaseSensitive(root, "ttl");
            if (cJSON_IsNumber(j_ttl) && j_ttl->valueint > 0) {
                ttl = static_cast<uint16_t>(j_ttl->valueint);
            }
            const cJSON *j_nci = cJSON_GetObjectItemCaseSensitive(root, "next_checkin");
            if (cJSON_IsNumber(j_nci)) {
                next_ci = parse_next_checkin_override(j_nci->valueint);
            }
            const cJSON *j_hex = cJSON_GetObjectItemCaseSensitive(root, "hex");
            const cJSON *j_txt = cJSON_GetObjectItemCaseSensitive(root, "text");
            if (cJSON_IsString(j_hex) && j_hex->valuestring && j_hex->valuestring[0] != '\0') {
                if (!decode_hex_bytes(j_hex->valuestring, &inline_payload)) {
                    cJSON_Delete(root);
                    return send_json_err(req, "400 Bad Request", "Invalid hex payload");
                }
            } else if (cJSON_IsString(j_txt) && j_txt->valuestring) {
                const char *s = j_txt->valuestring;
                const size_t n = std::strlen(s);
                inline_payload.assign(reinterpret_cast<const uint8_t *>(s),
                                      reinterpret_cast<const uint8_t *>(s) + n);
            }
            cJSON_Delete(root);
        } else {
            auto params = parse_kv_pairs(body);
            if (params.count("mac")) mac_str = params["mac"];
            if (params.count("op")) op_str = params["op"];
            if (params.count("ver")) ver_str = params["ver"];
            if (params.count("ttl")) ttl = static_cast<uint16_t>(std::atoi(params["ttl"].c_str()));
            if (params.count("next_checkin")) {
                next_ci = parse_next_checkin_override(std::atoi(params["next_checkin"].c_str()));
            }
            if (params.count("hex") && !params["hex"].empty()) {
                if (!decode_hex_bytes(params["hex"], &inline_payload)) {
                    return send_json_err(req, "400 Bad Request", "Invalid hex payload");
                }
            } else if (params.count("text")) {
                const std::string &s = params["text"];
                inline_payload.assign(s.begin(), s.end());
            }
        }
        payload_len = inline_payload.size();
    } else if (req->content_len > 0) {
        payload_len = static_cast<size_t>(req->content_len);
    }

    uint8_t mac[8]{};
    if (!hex_to_mac(mac_str, mac)) {
        return send_json_err(req, "400 Bad Request", "Invalid or missing mac");
    }
    uint8_t opcode = 0;
    if (!parse_u8_num(op_str, &opcode)) {
        return send_json_err(req, "400 Bad Request", "Invalid or missing op (0..255 or 0x00..0xFF)");
    }
    uint64_t req_ver = 0;
    if (!ver_str.empty() && !parse_u64_hex(ver_str, &req_ver)) {
        return send_json_err(req, "400 Bad Request", "Invalid ver (expected hex uint64)");
    }
    TagRecord rec;
    if (!db_.get_tag(mac, &rec)) {
        return send_json_err(req, "404 Not Found", "Tag MAC not found");
    }

    if (!is_json && !is_form && payload_len > 0) {
        if (payload_len <= OEPL_BLOCK_DATA_SIZE) {
            inline_payload.resize(payload_len);
            size_t recvd = 0;
            while (recvd < payload_len) {
                int r = httpd_req_recv(req, reinterpret_cast<char *>(inline_payload.data() + recvd),
                                       payload_len - recvd);
                if (r <= 0) {
                    if (r == HTTPD_SOCK_ERR_TIMEOUT) continue;
                    return send_json_err(req, "400 Bad Request", "Upload receive error");
                }
                recvd += static_cast<size_t>(r);
            }
        } else {
            const bool use_psram = psram_has_headroom(payload_len) &&
                                   (db_.psram_pending_bytes() + payload_len) <= kMaxPsramPendingBytes;
            if (use_psram) {
                ram_buf = std::make_shared<PsramBuffer>();
            } else {
                tmp_file = db_.allocate_pending_filepath(mac);
            }
            const char *http_st = "400 Bad Request";
            std::string rerr;
            if (!receive_body_to_target(req, ram_buf.get(), tmp_file, &http_st, &rerr)) {
                return send_json_err(req, http_st, rerr);
            }
        }
    } else if (payload_len > OEPL_BLOCK_DATA_SIZE) {
        // Large JSON/form payload: promote to PSRAM/file buffer
        const bool use_psram = psram_has_headroom(payload_len) &&
                               (db_.psram_pending_bytes() + payload_len) <= kMaxPsramPendingBytes;
        if (use_psram) {
            ram_buf = std::make_shared<PsramBuffer>();
            if (!ram_buf->assign(inline_payload.data(), inline_payload.size(), true)) {
                return send_json_err(req, "500 Internal Server Error", "PSRAM alloc failed");
            }
            inline_payload.clear();
        } else {
            tmp_file = db_.allocate_pending_filepath(mac);
            FILE *fp = std::fopen(tmp_file.c_str(), "wb");
            if (!fp || std::fwrite(inline_payload.data(), 1, inline_payload.size(), fp) != inline_payload.size()) {
                if (fp) std::fclose(fp);
                std::remove(tmp_file.c_str());
                return send_json_err(req, "500 Internal Server Error", "SPIFFS write failed");
            }
            std::fclose(fp);
            inline_payload.clear();
        }
    }

    uint64_t assigned_ver = 0;
    if (!db_.queue_pending_debug(mac, opcode, req_ver, ttl > 0 ? ttl : 10, next_ci,
                                 inline_payload.empty() ? nullptr : inline_payload.data(),
                                 payload_len, std::move(ram_buf), tmp_file, &assigned_ver)) {
        if (!tmp_file.empty()) std::remove(tmp_file.c_str());
        return send_json_err(req, "500 Internal Server Error", "Failed to queue debug command");
    }
    ws_send_tag(mac);

    cJSON *doc = cJSON_CreateObject();
    cJSON_AddBoolToObject(doc, "ok", true);
    cJSON_AddStringToObject(doc, "mac", mac_to_str(mac).c_str());
    cJSON_AddNumberToObject(doc, "op", opcode);
    char ver_hex[17];
    std::snprintf(ver_hex, sizeof(ver_hex), "%016llx", static_cast<unsigned long long>(assigned_ver));
    cJSON_AddStringToObject(doc, "ver", ver_hex);
    cJSON_AddNumberToObject(doc, "bytes", static_cast<double>(payload_len));
    cJSON_AddNumberToObject(doc, "ttl", ttl > 0 ? ttl : 10);
    char *s = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    std::string out = s ? std::string(s) : "{\"ok\":true}";
    if (s) cJSON_free(s);
    return send_json_status(req, "200 OK", out);
}

esp_err_t WebServer::handle_debug_logs(httpd_req_t *req) {
    auto qs = parse_kv_pairs(read_query_string(req));
    uint8_t mac[8]{};
    const uint8_t *filter = nullptr;
    if (qs.count("mac") && !qs["mac"].empty()) {
        if (!hex_to_mac(qs["mac"], mac)) {
            return send_json_err(req, "400 Bad Request", "Invalid mac");
        }
        filter = mac;
    }
    const uint32_t since_id = qs.count("since") ? static_cast<uint32_t>(std::strtoul(qs["since"].c_str(), nullptr, 10)) : 0u;
    size_t limit = qs.count("limit") ? static_cast<size_t>(std::atoi(qs["limit"].c_str())) : 64u;
    if (limit == 0) limit = 64u;
    if (limit > 128u) limit = 128u;
    std::string json = db_.build_debug_logs_json(filter, since_id, limit);
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return send_json_status(req, "200 OK", json);
}

esp_err_t WebServer::handle_debug_logs_clear(httpd_req_t *req) {
    auto qs = parse_kv_pairs(read_query_string(req));
    std::string mac_str = qs.count("mac") ? qs["mac"] : "";
    if (mac_str.empty() && req->content_len > 0 && req->content_len <= 512) {
        std::string body = read_body_small(req, 512);
        auto params = parse_kv_pairs(body);
        if (params.count("mac")) mac_str = params["mac"];
        else if (body.find('{') != std::string::npos) {
            cJSON *root = cJSON_Parse(body.c_str());
            if (root) {
                const cJSON *j_mac = cJSON_GetObjectItemCaseSensitive(root, "mac");
                if (cJSON_IsString(j_mac) && j_mac->valuestring) mac_str = j_mac->valuestring;
                cJSON_Delete(root);
            }
        }
    }
    uint8_t mac[8]{};
    const uint8_t *filter = nullptr;
    if (!mac_str.empty()) {
        if (!hex_to_mac(mac_str, mac)) {
            return send_json_err(req, "400 Bad Request", "Invalid mac");
        }
        filter = mac;
    }
    db_.clear_debug_logs(filter);
    return send_json_status(req, "200 OK", "{\"ok\":true}");
}

esp_err_t WebServer::handle_save_cfg(httpd_req_t *req) {
    auto params = parse_kv_pairs(read_body_small(req));
    uint8_t mac[8];
    if (params.count("mac") && hex_to_mac(params["mac"], mac)) {
        uint8_t rot = 0, inv = 0, cm = 0;
        uint32_t pull_sec = 0;
        int8_t tag_tx_pwr = TAG_TX_POWER_AP_DEFAULT;
        bool has_r = params.count("rotate"),
             has_i = params.count("invert"), has_c = params.count("contentmode"),
             has_p = params.count("pullinterval"), has_tp = params.count("tagtxpower");
        if (has_r) rot = static_cast<uint8_t>(std::atoi(params["rotate"].c_str()));
        if (has_i) inv = static_cast<uint8_t>(std::atoi(params["invert"].c_str()));
        if (has_c) cm = static_cast<uint8_t>(std::atoi(params["contentmode"].c_str()));
        if (has_p) {
            long val = std::atol(params["pullinterval"].c_str());
            if (val <= 0) pull_sec = 0;
            else if (val < 5) pull_sec = 5;
            else if (val > 86400) pull_sec = 86400;
            else pull_sec = static_cast<uint32_t>(val);
        }
        if (has_tp) {
            int val = std::atoi(params["tagtxpower"].c_str());
            if (val == TAG_TX_POWER_AP_DEFAULT) {
                tag_tx_pwr = TAG_TX_POWER_AP_DEFAULT;
            } else {
                if (val < OEPL_TX_POWER_MIN_DBM) val = OEPL_TX_POWER_MIN_DBM;
                if (val > OEPL_TX_POWER_MAX_DBM) val = OEPL_TX_POWER_MAX_DBM;
                tag_tx_pwr = static_cast<int8_t>(val);
            }
        }
        TagRecord before_rec;
        const bool had_before = db_.get_tag(mac, &before_rec);
        const int8_t before_eff_tx = had_before ? db_.effective_tag_tx_power_dbm(before_rec) : TAG_TX_POWER_UNKNOWN;
        db_.update_tag_settings(mac,
                                params.count("alias") ? &params["alias"] : nullptr,
                                has_r ? &rot : nullptr,
                                nullptr,
                                has_i ? &inv : nullptr,
                                has_c ? &cm : nullptr,
                                has_p ? &pull_sec : nullptr,
                                has_tp ? &tag_tx_pwr : nullptr);
        if (has_tp) {
            TagRecord after_rec;
            const bool force_sync =
                db_.get_tag(mac, &after_rec) && (db_.effective_tag_tx_power_dbm(after_rec) != before_eff_tx);
            db_.sync_tag_tx_power(mac, force_sync);
        }
        db_.save_db();
        if (has_p) {
            TagRecord rec;
            if (db_.get_tag(mac, &rec)) {
                transport_.sync_tag_sleep_policy(rec);
            }
        }
        ws_send_tag(mac);
    }
    return httpd_resp_send(req, "Ok, saved", HTTPD_RESP_USE_STRLEN);
}

esp_err_t WebServer::handle_reboot(httpd_req_t *req) {
    ws_broadcast_text("{\"errMsg\":\"REBOOTING\"}");
    db_.flush_deferred_persistence(true);
    db_.save_db();
    db_.save_events();
    httpd_resp_send(req, "OK Reboot", HTTPD_RESP_USE_STRLEN);
    if (on_reboot_) on_reboot_();
    return ESP_OK;
}

esp_err_t WebServer::handle_reboot_radio(httpd_req_t *req) {
    if (fw_updater_ && fw_updater_->is_busy()) {
        return send_json_err(req, "409 Conflict", "Online firmware update in progress");
    }
    if (transport_.is_ota_transfer_active() || ap_ota_active_.load()) {
        return send_json_err(req, "409 Conflict", "OTA transfer in progress");
    }
    transport_.trigger_power_cycle();
    ws_send_log("TLSR8258 coprocessor power-cycle requested");
    return send_json_status(req, "200 OK", "{\"ok\":true,\"message\":\"TLSR8258 power-cycle triggered\"}");
}

esp_err_t WebServer::handle_rescan_channel(httpd_req_t *req) {
    if (db_.get_config().channel != V2_CHANNEL_AUTO) {
        return send_json_err(req, "400 Bad Request", "Rescan is only available when channel is set to Auto");
    }
    if (fw_updater_ && fw_updater_->is_busy()) {
        return send_json_err(req, "409 Conflict", "Online firmware update in progress");
    }
    if (transport_.is_ota_transfer_active() || ap_ota_active_.load()) {
        return send_json_err(req, "409 Conflict", "OTA transfer in progress");
    }
    transport_.trigger_channel_rescan();
    db_.save_config();
    ws_send_ap_change();
    ws_send_log("Auto channel rescan started");
    return send_json_status(req, "200 OK", "{\"ok\":true,\"scanning\":true}");
}

esp_err_t WebServer::handle_ap_ota_status(httpd_req_t *req) {
    cJSON *doc = cJSON_CreateObject();
    cJSON_AddBoolToObject(doc, "ok", true);
    cJSON_AddBoolToObject(doc, "active", ap_ota_active_.load());
#ifdef ESP_PLATFORM
    const esp_partition_t *running = esp_ota_get_running_partition();
    const esp_partition_t *next = esp_ota_get_next_update_partition(nullptr);
    const esp_app_desc_t *desc = esp_app_get_description();
    if (running) {
        cJSON_AddStringToObject(doc, "running_partition", running->label);
    }
    if (next) {
        cJSON_AddStringToObject(doc, "next_partition", next->label);
        cJSON_AddNumberToObject(doc, "max_size", static_cast<double>(next->size));
    }
    if (desc) {
        cJSON_AddStringToObject(doc, "project_name", desc->project_name);
        cJSON_AddStringToObject(doc, "version", desc->version);
        cJSON_AddStringToObject(doc, "build_date", desc->date);
        cJSON_AddStringToObject(doc, "build_time", desc->time);
        cJSON_AddStringToObject(doc, "idf_ver", desc->idf_ver);
    }
#endif
    char *s = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    std::string out = s ? std::string(s) : "{}";
    if (s) cJSON_free(s);
    return send_json_status(req, "200 OK", out);
}

esp_err_t WebServer::handle_ap_ota_upload(httpd_req_t *req) {
#ifndef ESP_PLATFORM
    return send_json_err(req, "501 Not Implemented", "AP OTA only supported on ESP32");
#else
    if (fw_updater_ && fw_updater_->is_busy()) {
        return send_json_err(req, "409 Conflict", "Online firmware update in progress");
    }
    if (transport_.is_ota_transfer_active()) {
        return send_json_err(req, "409 Conflict", "TLSR8258 OTA transfer in progress");
    }
    bool expected = false;
    if (!ap_ota_active_.compare_exchange_strong(expected, true)) {
        return send_json_err(req, "409 Conflict", "AP OTA update already in progress");
    }
    struct ActiveGuard {
        std::atomic<bool> &flag;
        ~ActiveGuard() { flag.store(false); }
    } guard{ap_ota_active_};

    const esp_partition_t *update_part = esp_ota_get_next_update_partition(nullptr);
    if (!update_part) {
        return send_json_err(req, "500 Internal Server Error", "No OTA update partition available");
    }
    if (req->content_len < 65536 ||
        static_cast<size_t>(req->content_len) > static_cast<size_t>(update_part->size)) {
        char msg[128];
        std::snprintf(msg, sizeof(msg), "Invalid firmware size %d (expected 64 KB..%lu B)",
                      req->content_len, static_cast<unsigned long>(update_part->size));
        return send_json_err(req, "400 Bad Request", msg);
    }

    constexpr size_t kMinHeaderBytes =
        sizeof(esp_image_header_t) + sizeof(esp_image_segment_header_t) + sizeof(esp_app_desc_t);
    std::vector<uint8_t> buf(4096);
    std::vector<uint8_t> header_buf;
    header_buf.reserve(kMinHeaderBytes);

    esp_ota_handle_t ota_handle = 0;
    bool ota_started = false;
    std::string new_version;
    size_t remaining = static_cast<size_t>(req->content_len);
    size_t total_written = 0;
    int timeout_retries = 0;

    auto abort_ota = [&]() {
        if (ota_started) {
            esp_ota_abort(ota_handle);
            ota_started = false;
        }
    };

    while (remaining > 0) {
        const size_t want = std::min(remaining, buf.size());
        const int r = httpd_req_recv(req, reinterpret_cast<char *>(buf.data()), want);
        if (r == HTTPD_SOCK_ERR_TIMEOUT) {
            if (++timeout_retries <= 5) continue;
            abort_ota();
            return send_json_err(req, "408 Request Timeout", "Timed out receiving firmware upload");
        }
        if (r <= 0) {
            abort_ota();
            return send_json_err(req, "400 Bad Request", "Connection closed during firmware upload");
        }
        timeout_retries = 0;
        const size_t got = static_cast<size_t>(r);
        remaining -= got;

        if (!ota_started) {
            const size_t take = std::min(got, kMinHeaderBytes - header_buf.size());
            header_buf.insert(header_buf.end(), buf.data(), buf.data() + take);
            const size_t leftover = got - take;
            if (header_buf.size() < kMinHeaderBytes) {
                continue;
            }

            const auto *img_hdr = reinterpret_cast<const esp_image_header_t *>(header_buf.data());
            if (img_hdr->magic != ESP_IMAGE_HEADER_MAGIC) {
                return send_json_err(req, "400 Bad Request", "Invalid ESP32 image magic (expected 0xE9)");
            }
            if (img_hdr->chip_id != CONFIG_IDF_FIRMWARE_CHIP_ID) {
                char msg[96];
                std::snprintf(msg, sizeof(msg), "Chip ID mismatch (image=%u, device=%u)",
                              static_cast<unsigned>(img_hdr->chip_id),
                              static_cast<unsigned>(CONFIG_IDF_FIRMWARE_CHIP_ID));
                return send_json_err(req, "400 Bad Request", msg);
            }
            const auto *app_desc = reinterpret_cast<const esp_app_desc_t *>(
                header_buf.data() + sizeof(esp_image_header_t) + sizeof(esp_image_segment_header_t));
            if (app_desc->magic_word != ESP_APP_DESC_MAGIC_WORD) {
                return send_json_err(req, "400 Bad Request",
                                     "Invalid app descriptor (upload firmware.ota.bin, not firmware.factory.bin)");
            }
            char ver_buf[sizeof(app_desc->version) + 1]{};
            std::memcpy(ver_buf, app_desc->version, sizeof(app_desc->version));
            new_version = ver_buf;

            esp_ota_mark_app_valid_cancel_rollback();
            // Sequential writes avoid erasing the entire OTA slot upfront (prevents WDT timeouts on large partitions).
            esp_err_t err = esp_ota_begin(update_part, OTA_WITH_SEQUENTIAL_WRITES, &ota_handle);
            if (err != ESP_OK) {
                char msg[96];
                std::snprintf(msg, sizeof(msg), "esp_ota_begin failed: %s", esp_err_to_name(err));
                return send_json_err(req, "500 Internal Server Error", msg);
            }
            ota_started = true;

            err = esp_ota_write(ota_handle, header_buf.data(), header_buf.size());
            if (err != ESP_OK) {
                abort_ota();
                char msg[96];
                std::snprintf(msg, sizeof(msg), "esp_ota_write header failed: %s", esp_err_to_name(err));
                return send_json_err(req, "500 Internal Server Error", msg);
            }
            total_written += header_buf.size();

            if (leftover > 0) {
                err = esp_ota_write(ota_handle, buf.data() + take, leftover);
                if (err != ESP_OK) {
                    abort_ota();
                    char msg[96];
                    std::snprintf(msg, sizeof(msg), "esp_ota_write failed: %s", esp_err_to_name(err));
                    return send_json_err(req, "500 Internal Server Error", msg);
                }
                total_written += leftover;
            }
        } else {
            esp_err_t err = esp_ota_write(ota_handle, buf.data(), got);
            if (err != ESP_OK) {
                abort_ota();
                char msg[96];
                std::snprintf(msg, sizeof(msg), "esp_ota_write failed: %s", esp_err_to_name(err));
                return send_json_err(req, "500 Internal Server Error", msg);
            }
            total_written += got;
        }
    }

    if (!ota_started) {
        return send_json_err(req, "400 Bad Request", "Firmware upload too short");
    }

    esp_err_t err = esp_ota_end(ota_handle);
    ota_started = false;
    if (err != ESP_OK) {
        char msg[96];
        std::snprintf(msg, sizeof(msg), "esp_ota_end failed: %s", esp_err_to_name(err));
        return send_json_err(req, "400 Bad Request", msg);
    }

    err = esp_ota_set_boot_partition(update_part);
    if (err != ESP_OK) {
        char msg[96];
        std::snprintf(msg, sizeof(msg), "esp_ota_set_boot_partition failed: %s", esp_err_to_name(err));
        return send_json_err(req, "500 Internal Server Error", msg);
    }

    db_.flush_deferred_persistence(true);
    db_.save_db();
    db_.save_events();
    ws_broadcast_text("{\"errMsg\":\"REBOOTING\"}");

    cJSON *doc = cJSON_CreateObject();
    cJSON_AddBoolToObject(doc, "ok", true);
    cJSON_AddStringToObject(doc, "version", new_version.c_str());
    cJSON_AddStringToObject(doc, "partition", update_part->label);
    cJSON_AddNumberToObject(doc, "size", static_cast<double>(total_written));
    char *s = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    std::string out = s ? std::string(s) : "{\"ok\":true}";
    if (s) cJSON_free(s);

    ESP_LOGI(TAG, "ESP32 AP OTA complete: v%s -> %s (%lu B); rebooting",
             new_version.c_str(), update_part->label, static_cast<unsigned long>(total_written));
    send_json_status(req, "200 OK", out);
    if (on_reboot_) on_reboot_();
    return ESP_OK;
#endif
}

namespace {

const char *ota_state_name(TlsrOtaState st) {
    switch (st) {
        case TlsrOtaState::IDLE: return "idle";
        case TlsrOtaState::STAGED: return "staged";
        case TlsrOtaState::BEGIN_SENT: return "begin";
        case TlsrOtaState::STREAMING: return "streaming";
        case TlsrOtaState::COMMIT_SENT: return "commit";
        case TlsrOtaState::WAIT_REBOOT: return "wait_reboot";
        case TlsrOtaState::DONE: return "done";
        case TlsrOtaState::ERROR: return "error";
    }
    return "unknown";
}

std::string build_ota_status_json(const TlsrOtaStatus &st, const RadioInfoSnapshot &rinfo, bool online) {
    cJSON *doc = cJSON_CreateObject();
    cJSON_AddBoolToObject(doc, "ok", st.state != TlsrOtaState::ERROR);
    cJSON_AddStringToObject(doc, "state", ota_state_name(st.state));
    cJSON_AddBoolToObject(doc, "ota_supported", rinfo.ota_supported);
    cJSON_AddBoolToObject(doc, "online", online);
    cJSON_AddNumberToObject(doc, "active_bank", rinfo.active_bank);
    cJSON_AddNumberToObject(doc, "target_bank", st.target_bank);
    char hex_buf[12];
    std::snprintf(hex_buf, sizeof(hex_buf), "0x%04X", rinfo.fw_version);
    cJSON_AddStringToObject(doc, "fw_version", hex_buf);
    std::snprintf(hex_buf, sizeof(hex_buf), "0x%08lX", (unsigned long)rinfo.file_version);
    cJSON_AddStringToObject(doc, "file_version", hex_buf);
#ifdef ESP_PLATFORM
    if (const esp_app_desc_t *adesc = esp_app_get_description()) {
        cJSON_AddStringToObject(doc, "ap_fw_version", adesc->version);
        std::string bdate = std::string(adesc->date) + " " + adesc->time;
        cJSON_AddStringToObject(doc, "ap_build_date", bdate.c_str());
    }
#endif
    std::snprintf(hex_buf, sizeof(hex_buf), "0x%08lX", (unsigned long)st.new_file_version);
    cJSON_AddStringToObject(doc, "new_file_version", hex_buf);
    cJSON_AddNumberToObject(doc, "bytes_sent", st.bytes_sent);
    cJSON_AddNumberToObject(doc, "total_bytes", st.total_bytes);
    uint32_t pct = (st.total_bytes > 0) ? ((st.bytes_sent * 100u) / st.total_bytes) : 0;
    if (st.state == TlsrOtaState::DONE) pct = 100;
    cJSON_AddNumberToObject(doc, "progress_pct", pct);
    if (!st.error_msg.empty()) {
        cJSON_AddStringToObject(doc, "error", st.error_msg.c_str());
    }
    char *s = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    std::string out = s ? std::string(s) : "{}";
    if (s) cJSON_free(s);
    return out;
}

bool validate_tlsr_fw_header(const uint8_t hdr[32], size_t fsz, uint16_t expected_image_type,
                              bool reject_ap_type, bool force_type,
                              struct tlsr_ota_image_meta *meta_out, std::string *err_out) {
    if (fsz < 64 || fsz > TLSR_OTA_MAX_IMAGE_SIZE || (fsz % 16) != 4) {
        *err_out = "Invalid firmware size (must be 64..131072 bytes, size % 16 == 4)";
        return false;
    }
    if (hdr[TLSR_OTA_FLAG_OFFSET] != TLSR_OTA_FLAG_VALID ||
        tlsr_ota_parse_header(hdr, meta_out) != TLSR_OTA_OK) {
        *err_out = "Invalid Telink firmware header (missing 0x5d02/TLNK)";
        return false;
    }
    if (meta_out->fw_size != static_cast<uint32_t>(fsz)) {
        *err_out = "Firmware header size mismatch";
        return false;
    }
    if (meta_out->manufacturer_code != TLSR_OTA_MFR_TELINK) {
        *err_out = "Invalid Telink manufacturer code";
        return false;
    }
    if (!force_type) {
        if (expected_image_type != 0 && meta_out->image_type != expected_image_type) {
            char buf[80];
            std::snprintf(buf, sizeof(buf), "Unexpected IMAGE_TYPE 0x%04X (expected 0x%04X)",
                          meta_out->image_type, expected_image_type);
            *err_out = buf;
            return false;
        }
        if (reject_ap_type && ((meta_out->image_type >> 8) != 0x02U || meta_out->image_type == 0x02F8U)) {
            char buf[88];
            std::snprintf(buf, sizeof(buf), "Unexpected tag IMAGE_TYPE 0x%04X (check board target)",
                          meta_out->image_type);
            *err_out = buf;
            return false;
        }
    }
    return true;
}

bool validate_tlsr_fw_buffer(const uint8_t *data, size_t fsz, uint16_t expected_image_type,
                             bool reject_ap_type, bool force_type,
                             struct tlsr_ota_image_meta *meta_out, std::string *err_out) {
    if (!data || fsz < 32) {
        *err_out = "Invalid firmware size (must be 64..131072 bytes, size % 16 == 4)";
        return false;
    }
    if (!validate_tlsr_fw_header(data, fsz, expected_image_type, reject_ap_type, force_type, meta_out, err_out)) {
        return false;
    }
    const uint32_t crc = tlsr_ota_crc32_update(0xFFFFFFFFUL, data, fsz - 4u);
    const uint8_t *tail = data + fsz - 4u;
    const uint32_t file_crc = static_cast<uint32_t>(tail[0]) |
                              (static_cast<uint32_t>(tail[1]) << 8) |
                              (static_cast<uint32_t>(tail[2]) << 16) |
                              (static_cast<uint32_t>(tail[3]) << 24);
    if (crc != file_crc) {
        *err_out = "Firmware CRC-32 mismatch";
        return false;
    }
    meta_out->crc32 = file_crc;
    return true;
}

bool validate_tlsr_fw_file(const std::string &path, uint16_t expected_image_type,
                           bool reject_ap_type, bool force_type,
                           struct tlsr_ota_image_meta *meta_out, std::string *err_out) {
    FILE *fp = std::fopen(path.c_str(), "rb");
    if (!fp) {
        *err_out = "Failed to open uploaded firmware";
        return false;
    }
    if (std::fseek(fp, 0, SEEK_END) != 0) {
        std::fclose(fp);
        *err_out = "Seek failed";
        return false;
    }
    long fsz = std::ftell(fp);
    if (fsz < 32) {
        std::fclose(fp);
        *err_out = "Invalid firmware size (must be 64..131072 bytes, size % 16 == 4)";
        return false;
    }
    std::fseek(fp, 0, SEEK_SET);
    uint8_t hdr[32];
    if (std::fread(hdr, 1, sizeof(hdr), fp) != sizeof(hdr)) {
        std::fclose(fp);
        *err_out = "Failed to read firmware header";
        return false;
    }
    if (!validate_tlsr_fw_header(hdr, static_cast<size_t>(fsz), expected_image_type,
                                 reject_ap_type, force_type, meta_out, err_out)) {
        std::fclose(fp);
        return false;
    }

    std::fseek(fp, 0, SEEK_SET);
    uint8_t buf[512];
    uint32_t crc = 0xFFFFFFFFUL;
    size_t rem = static_cast<size_t>(fsz) - 4u;
    while (rem > 0) {
        size_t n = std::min(rem, sizeof(buf));
        if (std::fread(buf, 1, n, fp) != n) {
            std::fclose(fp);
            *err_out = "Read error during CRC verification";
            return false;
        }
        crc = tlsr_ota_crc32_update(crc, buf, n);
        rem -= n;
    }
    uint8_t tail[4]{};
    if (std::fread(tail, 1, 4, fp) != 4) {
        std::fclose(fp);
        *err_out = "Failed to read trailing CRC-32";
        return false;
    }
    std::fclose(fp);
    const uint32_t file_crc = static_cast<uint32_t>(tail[0]) |
                              (static_cast<uint32_t>(tail[1]) << 8) |
                              (static_cast<uint32_t>(tail[2]) << 16) |
                              (static_cast<uint32_t>(tail[3]) << 24);
    if (crc != file_crc) {
        *err_out = "Firmware CRC-32 mismatch";
        return false;
    }
    meta_out->crc32 = file_crc;
    return true;
}

}  // namespace

esp_err_t WebServer::handle_tlsr_ota_status(httpd_req_t *req) {
    const std::string json = build_ota_status_json(transport_.ota_status(),
                                                   transport_.info(),
                                                   transport_.is_online());
    return send_json_status(req, "200 OK", json);
}

esp_err_t WebServer::handle_tlsr_ota_upload(httpd_req_t *req) {
    if (fw_updater_ && fw_updater_->is_busy()) {
        return send_json_err(req, "409 Conflict", "Online firmware update in progress");
    }
    auto qs = parse_kv_pairs(read_query_string(req));
    bool force = qs.count("force") && (std::atoi(qs["force"].c_str()) != 0);
    const bool wait = qs.count("wait") && (std::atoi(qs["wait"].c_str()) != 0);

    if (req->content_len <= 0 ||
        static_cast<size_t>(req->content_len) > (TLSR_OTA_MAX_IMAGE_SIZE + 4096u)) {
        return send_json_err(req, "400 Bad Request", "Invalid upload size");
    }

    char ct[160]{};
    httpd_req_get_hdr_value_str(req, "Content-Type", ct, sizeof(ct));
    std::string ct_str(ct);
    size_t bpos = ct_str.find("boundary=");

    const bool use_psram = psram_has_headroom(static_cast<size_t>(req->content_len));
    std::shared_ptr<PsramBuffer> ram_buf = use_psram ? std::make_shared<PsramBuffer>() : nullptr;
    const std::string tmp_bin = use_psram ? "" : (db_.storage_dir() + "/tlsr_ota.bin");
    size_t written = 0;

    if (bpos != std::string::npos) {
        std::string boundary;
        std::string berr;
        if (!extract_multipart_boundary(req, &boundary, &berr)) {
            return send_json_err(req, "400 Bad Request", berr);
        }
        std::map<std::string, std::string> fields;
        const char *st = "400 Bad Request";
        std::string rerr;
        if (!receive_multipart_to_target(req, boundary, tmp_bin, ram_buf.get(),
                                         TLSR_OTA_MAX_IMAGE_SIZE, &fields, &written, &st, &rerr)) {
            return send_json_err(req, st, rerr);
        }
        if (fields.count("force") && std::atoi(fields["force"].c_str()) != 0) {
            force = true;
        }
    } else {
        if (static_cast<size_t>(req->content_len) > TLSR_OTA_MAX_IMAGE_SIZE) {
            return send_json_err(req, "400 Bad Request", "Firmware exceeds 128 KB max bank size");
        }
        const char *st = "400 Bad Request";
        std::string rerr;
        if (!receive_body_to_target(req, ram_buf.get(), tmp_bin, &st, &rerr)) {
            return send_json_err(req, st, rerr);
        }
        written = static_cast<size_t>(req->content_len);
    }

    auto cleanup_ota = [&]() {
        if (ram_buf) ram_buf->clear();
        if (!tmp_bin.empty()) std::remove(tmp_bin.c_str());
    };

    if (written == 0) {
        cleanup_ota();
        return send_json_err(req, "400 Bad Request", "Empty firmware upload");
    }

    struct tlsr_ota_image_meta meta{};
    std::string verr;
    const bool valid = ram_buf
        ? validate_tlsr_fw_buffer(ram_buf->data(), ram_buf->size(), 0x02F8U, false, force, &meta, &verr)
        : validate_tlsr_fw_file(tmp_bin, 0x02F8U, false, force, &meta, &verr);
    if (!valid) {
        cleanup_ota();
        return send_json_err(req, "400 Bad Request", verr);
    }

    std::string serr;
    const bool started = ram_buf
        ? transport_.start_tlsr_ota_buffer(std::move(ram_buf), meta.crc32,
                                            meta.image_type, meta.file_version, force, &serr)
        : transport_.start_tlsr_ota(tmp_bin, meta.fw_size, meta.crc32,
                                    meta.image_type, meta.file_version, force, &serr);
    if (!started) {
        cleanup_ota();
        const char *code = (serr.find("progress") != std::string::npos)
                               ? "409 Conflict"
                               : "503 Service Unavailable";
        return send_json_err(req, code, serr);
    }

    if (wait) {
        for (int i = 0; i < 500; i++) {
            const auto st = transport_.ota_status();
            if (st.state == TlsrOtaState::DONE || st.state == TlsrOtaState::ERROR) {
                const std::string json = build_ota_status_json(st, transport_.info(), transport_.is_online());
                return send_json_status(req,
                                        (st.state == TlsrOtaState::DONE) ? "200 OK" : "500 Internal Server Error",
                                        json);
            }
#ifdef ESP_PLATFORM
            vTaskDelay(pdMS_TO_TICKS(50));
#endif
        }
        return send_json_status(req, "504 Gateway Timeout",
                                build_ota_status_json(transport_.ota_status(),
                                                      transport_.info(),
                                                      transport_.is_online()));
    }

    return send_json_status(req, "202 Accepted",
                            build_ota_status_json(transport_.ota_status(),
                                                  transport_.info(),
                                                  transport_.is_online()));
}

esp_err_t WebServer::handle_tag_ota_upload(httpd_req_t *req) {
    if (req->content_len <= 0 ||
        static_cast<size_t>(req->content_len) > (TLSR_OTA_MAX_IMAGE_SIZE + 4096u)) {
        return send_json_err(req, "400 Bad Request", "Invalid firmware upload size");
    }

    std::string boundary;
    std::string berr;
    if (!extract_multipart_boundary(req, &boundary, &berr)) {
        return send_json_err(req, "400 Bad Request", berr);
    }

    const size_t len = static_cast<size_t>(req->content_len);
    const bool use_psram = psram_has_headroom(len) &&
                           (db_.psram_pending_bytes() + len) <= kMaxPsramPendingBytes;
    std::shared_ptr<PsramBuffer> ram_buf = use_psram ? std::make_shared<PsramBuffer>() : nullptr;
    const std::string tmp_fw = use_psram ? "" : (db_.storage_dir() + "/tmp_tag_ota.bin");
    std::map<std::string, std::string> fields;
    size_t written = 0;
    const char *st = "400 Bad Request";
    std::string rerr;
    if (!receive_multipart_to_target(req, boundary, tmp_fw, ram_buf.get(),
                                     TLSR_OTA_MAX_IMAGE_SIZE, &fields, &written, &st, &rerr)) {
        return send_json_err(req, st, rerr);
    }

    auto cleanup_fw = [&]() {
        if (ram_buf) ram_buf->clear();
        if (!tmp_fw.empty()) std::remove(tmp_fw.c_str());
    };

    if (!fields.count("mac") || written == 0) {
        cleanup_fw();
        return send_json_err(req, "400 Bad Request", "Missing mac or firmware file");
    }

    uint8_t mac[8];
    if (!hex_to_mac(fields.at("mac"), mac)) {
        cleanup_fw();
        return send_json_err(req, "400 Bad Request", "Invalid MAC");
    }

    TagRecord rec;
    if (!db_.get_tag(mac, &rec)) {
        cleanup_fw();
        return send_json_err(req, "404 Not Found", "Tag MAC not found");
    }

    const bool force = fields.count("force") && (std::atoi(fields.at("force").c_str()) != 0);
    const uint16_t ttl = fields.count("ttl") ? static_cast<uint16_t>(std::atoi(fields.at("ttl").c_str())) : 10;

    struct tlsr_ota_image_meta meta{};
    std::string verr;
    const bool valid = ram_buf
        ? validate_tlsr_fw_buffer(ram_buf->data(), ram_buf->size(), 0U, true, force, &meta, &verr)
        : validate_tlsr_fw_file(tmp_fw, 0U, true, force, &meta, &verr);
    if (!valid) {
        cleanup_fw();
        return send_json_err(req, "400 Bad Request", verr);
    }

    uint8_t md5[16]{};
    uint64_t ver = 0;
    uint32_t sz = 0;
    const bool md5_ok = ram_buf
        ? compute_buffer_md5(ram_buf->data(), ram_buf->size(), md5, &ver, &sz)
        : compute_file_md5(tmp_fw, md5, &ver, &sz);
    if (!md5_ok) {
        cleanup_fw();
        return send_json_err(req, "500 Internal Server Error", "MD5 failed");
    }

    char mode_cfg[128];
    std::snprintf(mode_cfg, sizeof(mode_cfg),
                  "{\"timetolive\":\"%u\",\"image_type\":\"0x%04X\",\"file_version\":\"0x%08lX\"}",
                  ttl > 0 ? ttl : 10, meta.image_type, (unsigned long)meta.file_version);

    if (ram_buf) {
        db_.queue_pending_buffer(mac, ver, md5, DATATYPE_FW_UPDATE, 0, ttl, std::move(ram_buf), mode_cfg);
    } else {
        const std::string out_raw = db_.allocate_pending_filepath(mac);
        std::remove(out_raw.c_str());
        if (std::rename(tmp_fw.c_str(), out_raw.c_str()) != 0) {
            FILE *src = std::fopen(tmp_fw.c_str(), "rb");
            FILE *dst = src ? std::fopen(out_raw.c_str(), "wb") : nullptr;
            bool copy_ok = (src != nullptr && dst != nullptr);
            if (copy_ok) {
                char buf[1024];
                while (true) {
                    size_t n = std::fread(buf, 1, sizeof(buf), src);
                    if (n == 0) break;
                    if (std::fwrite(buf, 1, n, dst) != n) {
                        copy_ok = false;
                        break;
                    }
                }
            }
            if (src) std::fclose(src);
            if (dst) std::fclose(dst);
            std::remove(tmp_fw.c_str());
            if (!copy_ok) {
                std::remove(out_raw.c_str());
                return send_json_err(req, "500 Internal Server Error", "Failed writing pending firmware");
            }
        }
        db_.queue_pending_file(mac, ver, md5, sz, DATATYPE_FW_UPDATE, 0, ttl, out_raw, mode_cfg);
    }
    ws_send_tag(mac);

    cJSON *doc = cJSON_CreateObject();
    cJSON_AddBoolToObject(doc, "ok", true);
    cJSON_AddStringToObject(doc, "mac", mac_to_str(mac).c_str());
    cJSON_AddNumberToObject(doc, "bytes", sz);
    char hex_buf[24];
    std::snprintf(hex_buf, sizeof(hex_buf), "0x%04X", meta.image_type);
    cJSON_AddStringToObject(doc, "image_type", hex_buf);
    std::snprintf(hex_buf, sizeof(hex_buf), "0x%08lX", (unsigned long)meta.file_version);
    cJSON_AddStringToObject(doc, "file_version", hex_buf);
    std::snprintf(hex_buf, sizeof(hex_buf), "%016llx", static_cast<unsigned long long>(ver));
    cJSON_AddStringToObject(doc, "ver", hex_buf);
    char *s = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    std::string out = s ? std::string(s) : "{\"ok\":true}";
    if (s) cJSON_free(s);
    return send_json_status(req, "200 OK", out);
}

esp_err_t WebServer::handle_fw_updates_status(httpd_req_t *req) {
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    if (!fw_updater_) {
        return send_json_err(req, "503 Service Unavailable", "Firmware updater unavailable");
    }
    return send_json_status(req, "200 OK", fw_updater_->build_status_json());
}

esp_err_t WebServer::handle_fw_updates_check(httpd_req_t *req) {
    if (!fw_updater_) {
        return send_json_err(req, "503 Service Unavailable", "Firmware updater unavailable");
    }
    const StartResult res = fw_updater_->start_check();
    if (!res.ok) {
        const char *code = (res.http_status == 409) ? "409 Conflict" : "503 Service Unavailable";
        return send_json_err(req, code, res.error);
    }
    return send_json_status(req, "202 Accepted", fw_updater_->build_status_json());
}

esp_err_t WebServer::handle_fw_updates_apply_ap(httpd_req_t *req) {
    if (!fw_updater_) {
        return send_json_err(req, "503 Service Unavailable", "Firmware updater unavailable");
    }
    auto params = parse_kv_pairs(read_query_string(req));
    if (req->content_len > 0 && req->content_len <= 1024) {
        auto body_kv = parse_kv_pairs(read_body_small(req, 1024));
        for (const auto &kv : body_kv) params[kv.first] = kv.second;
    }
    const bool allow_reinstall = params.count("force") && (std::atoi(params["force"].c_str()) != 0);
    const StartResult res = fw_updater_->start_apply_ap(allow_reinstall);
    if (!res.ok) {
        const char *code = "400 Bad Request";
        if (res.http_status == 409) code = "409 Conflict";
        else if (res.http_status == 503) code = "503 Service Unavailable";
        return send_json_err(req, code, res.error);
    }
    return send_json_status(req, "202 Accepted", fw_updater_->build_status_json());
}

esp_err_t WebServer::handle_fw_updates_apply_tag(httpd_req_t *req) {
    if (!fw_updater_) {
        return send_json_err(req, "503 Service Unavailable", "Firmware updater unavailable");
    }
    auto params = parse_kv_pairs(read_query_string(req));
    if (req->content_len > 0 && req->content_len <= 2048) {
        auto body_kv = parse_kv_pairs(read_body_small(req, 2048));
        for (const auto &kv : body_kv) params[kv.first] = kv.second;
    }
    int ttl_raw = params.count("ttl") ? std::atoi(params["ttl"].c_str()) : 15;
    if (ttl_raw < 1) ttl_raw = 15;
    if (ttl_raw > 1440) ttl_raw = 1440;
    const uint16_t ttl = static_cast<uint16_t>(ttl_raw);
    const bool all_outdated = params.count("all_outdated") && (std::atoi(params["all_outdated"].c_str()) != 0);

    StartResult res;
    if (all_outdated) {
        res = fw_updater_->start_apply_all_outdated(ttl);
    } else {
        if (!params.count("mac") || !params.count("target")) {
            return send_json_err(req, "400 Bad Request", "Missing mac or target parameter");
        }
        uint8_t mac[8];
        if (!hex_to_mac(params["mac"], mac)) {
            return send_json_err(req, "400 Bad Request", "Invalid MAC");
        }
        res = fw_updater_->start_apply_tag(mac, params["target"], ttl);
    }

    if (!res.ok) {
        const char *code = "400 Bad Request";
        if (res.http_status == 404) code = "404 Not Found";
        else if (res.http_status == 409) code = "409 Conflict";
        else if (res.http_status == 503) code = "503 Service Unavailable";
        return send_json_err(req, code, res.error);
    }
    const char *ok_code = (res.http_status == 200) ? "200 OK" : "202 Accepted";
    return send_json_status(req, ok_code, fw_updater_->build_status_json());
}

esp_err_t WebServer::handle_ws(httpd_req_t *req) {
    const int fd = httpd_req_to_sockfd(req);
    if (httpd_ws_get_fd_info(req->handle, fd) != HTTPD_WS_CLIENT_WEBSOCKET) {
        return ESP_OK;
    }

    httpd_ws_frame_t pkt{};
    pkt.type = HTTPD_WS_TYPE_TEXT;
    esp_err_t ret = httpd_ws_recv_frame(req, &pkt, 0);
    if (ret != ESP_OK) return ret;

    std::vector<uint8_t> buf;
    if (pkt.len > 0 && pkt.len < 1024) {
        buf.assign(pkt.len + 1, 0);
        pkt.payload = buf.data();
        ret = httpd_ws_recv_frame(req, &pkt, pkt.len);
        if (ret != ESP_OK) return ret;
    }
    if (pkt.type == HTTPD_WS_TYPE_PING) {
        pkt.type = HTTPD_WS_TYPE_PONG;
        httpd_ws_send_frame(req, &pkt);
    }
    return ESP_OK;
}

}  // namespace oepl_ap
