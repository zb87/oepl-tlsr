#include "firmware_updater.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <memory>

#include <cJSON.h>

#include "image_pipeline.h"
#include "psram_buf.h"

#ifdef ESP_PLATFORM
#include <strings.h>
#include <esp_crt_bundle.h>
#include <esp_err.h>
#include <esp_http_client.h>
#include <esp_log.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#endif

namespace oepl_ap {

namespace {

#ifdef ESP_PLATFORM
const char *const TAG = "oepl_fwupd";
#endif

constexpr size_t kMaxPsramPendingBytes = 2u * 1024u * 1024u;  // Mirrors web_server.cpp
constexpr size_t kMinFwSizeBytes = 64u;
constexpr uint32_t kHttpTimeoutMs = 20000u;

// SHA-256 round constants (FIPS 180-4)
constexpr uint32_t kSha256K[64] = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
    0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
    0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
    0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
    0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
    0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
    0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u,
};

inline uint32_t rotr32(uint32_t x, uint32_t n) {
    return (x >> n) | (x << (32u - n));
}

void sha256_compress(Sha256Ctx &ctx, const uint8_t block[64]) {
    uint32_t w[64];
    for (int i = 0; i < 16; i++) {
        w[i] = (static_cast<uint32_t>(block[i * 4]) << 24) |
               (static_cast<uint32_t>(block[i * 4 + 1]) << 16) |
               (static_cast<uint32_t>(block[i * 4 + 2]) << 8) |
               static_cast<uint32_t>(block[i * 4 + 3]);
    }
    for (int i = 16; i < 64; i++) {
        const uint32_t s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
        const uint32_t s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }

    uint32_t a = ctx.state[0], b = ctx.state[1], c = ctx.state[2], d = ctx.state[3];
    uint32_t e = ctx.state[4], f = ctx.state[5], g = ctx.state[6], h = ctx.state[7];

    for (int i = 0; i < 64; i++) {
        const uint32_t S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
        const uint32_t ch = (e & f) ^ ((~e) & g);
        const uint32_t temp1 = h + S1 + ch + kSha256K[i] + w[i];
        const uint32_t S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
        const uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        const uint32_t temp2 = S0 + maj;

        h = g; g = f; f = e; e = d + temp1;
        d = c; c = b; b = a; a = temp1 + temp2;
    }

    ctx.state[0] += a; ctx.state[1] += b; ctx.state[2] += c; ctx.state[3] += d;
    ctx.state[4] += e; ctx.state[5] += f; ctx.state[6] += g; ctx.state[7] += h;
}

std::string to_lower_ascii(std::string s) {
    for (char &ch : s) {
        ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    }
    return s;
}

bool is_hex64(const std::string &s) {
    if (s.size() != 64) return false;
    for (char ch : s) {
        const bool ok = (ch >= '0' && ch <= '9') ||
                        (ch >= 'a' && ch <= 'f') ||
                        (ch >= 'A' && ch <= 'F');
        if (!ok) return false;
    }
    return true;
}

struct ParsedOrigin {
    std::string scheme;
    std::string host;
    uint16_t port{0};
};

bool has_bad_url_chars(const std::string &url) {
    if (url.empty() || url.size() > kMaxRedirectLocationLen) return true;
    for (unsigned char c : url) {
        if (c <= 0x20u || c == 0x7Fu) return true;
    }
    return false;
}

bool parse_url_origin(const std::string &url, ParsedOrigin *out) {
    if (has_bad_url_chars(url)) return false;
    const size_t sep = url.find("://");
    if (sep == std::string::npos || sep == 0) return false;

    const std::string scheme = to_lower_ascii(url.substr(0, sep));
    if (scheme != "https" && scheme != "http") return false;

    const size_t auth_start = sep + 3;
    const size_t path_pos = url.find_first_of("/?#", auth_start);
    const std::string authority = (path_pos == std::string::npos)
                                      ? url.substr(auth_start)
                                      : url.substr(auth_start, path_pos - auth_start);
    if (authority.empty()) return false;
    // Reject embedded userinfo (e.g. https://github.com@evil.example/)
    if (authority.find('@') != std::string::npos) return false;

    std::string host;
    uint16_t port = (scheme == "https") ? 443 : 80;
    if (authority.front() == '[') {
        const size_t rb = authority.find(']');
        if (rb == std::string::npos) return false;
        host = to_lower_ascii(authority.substr(0, rb + 1));
        if (rb + 1 < authority.size()) {
            if (authority[rb + 1] != ':') return false;
            const std::string pstr = authority.substr(rb + 2);
            if (pstr.empty()) return false;
            unsigned long pval = 0;
            for (char ch : pstr) {
                if (ch < '0' || ch > '9') return false;
                pval = pval * 10ul + static_cast<unsigned long>(ch - '0');
                if (pval > 65535ul) return false;
            }
            if (pval == 0) return false;
            port = static_cast<uint16_t>(pval);
        }
    } else {
        const size_t colon = authority.rfind(':');
        if (colon != std::string::npos) {
            // Multiple colons outside brackets are invalid
            if (authority.find(':') != colon) return false;
            host = to_lower_ascii(authority.substr(0, colon));
            const std::string pstr = authority.substr(colon + 1);
            if (pstr.empty()) return false;
            unsigned long pval = 0;
            for (char ch : pstr) {
                if (ch < '0' || ch > '9') return false;
                pval = pval * 10ul + static_cast<unsigned long>(ch - '0');
                if (pval > 65535ul) return false;
            }
            if (pval == 0) return false;
            port = static_cast<uint16_t>(pval);
        } else {
            host = to_lower_ascii(authority);
        }
    }
    if (host.empty()) return false;
    if (out) {
        out->scheme = scheme;
        out->host = host;
        out->port = port;
    }
    return true;
}

bool get_json_u32(const cJSON *obj, const char *key, uint32_t *out, bool required = true) {
    const cJSON *item = cJSON_GetObjectItemCaseSensitive(obj, key);
    if (!item) return !required;
    if (!cJSON_IsNumber(item)) return false;
    const double d = item->valuedouble;
    if (!std::isfinite(d) || d < 0.0 || d > 4294967295.0 || std::floor(d) != d) {
        return false;
    }
    if (out) *out = static_cast<uint32_t>(d);
    return true;
}

bool get_json_u16(const cJSON *obj, const char *key, uint16_t *out, bool required = true) {
    uint32_t v = 0;
    if (!get_json_u32(obj, key, &v, required)) return false;
    if (v > 65535u) return false;
    if (out && cJSON_GetObjectItemCaseSensitive(obj, key)) *out = static_cast<uint16_t>(v);
    return true;
}

bool get_json_u8(const cJSON *obj, const char *key, uint8_t *out, bool required = true) {
    uint32_t v = 0;
    if (!get_json_u32(obj, key, &v, required)) return false;
    if (v > 255u) return false;
    if (out && cJSON_GetObjectItemCaseSensitive(obj, key)) *out = static_cast<uint8_t>(v);
    return true;
}

bool get_json_str(const cJSON *obj, const char *key, std::string *out, bool required = true) {
    const cJSON *item = cJSON_GetObjectItemCaseSensitive(obj, key);
    if (!item) return !required;
    if (!cJSON_IsString(item) || !item->valuestring) return false;
    if (required && item->valuestring[0] == '\0') return false;
    if (out) *out = item->valuestring;
    return true;
}

bool parse_manifest_entry(const cJSON *obj, bool is_ap, const std::string &manifest_url,
                          FirmwareReleaseEntry *out, std::string *err_out) {
    if (!cJSON_IsObject(obj)) {
        *err_out = is_ap ? "manifest ap_radio must be an object" : "manifest tag entry must be an object";
        return false;
    }
    FirmwareReleaseEntry e;
    if (!get_json_str(obj, "target", &e.target) ||
        !get_json_str(obj, "version", &e.version) ||
        !get_json_str(obj, "filename", &e.filename) ||
        !get_json_str(obj, "url", &e.url) ||
        !get_json_str(obj, "sha256", &e.sha256) ||
        !get_json_u32(obj, "file_version", &e.file_version) ||
        !get_json_u8(obj, "hw_type", &e.hw_type) ||
        !get_json_u16(obj, "image_type", &e.image_type) ||
        !get_json_u32(obj, "size", &e.size) ||
        !get_json_u32(obj, "crc32", &e.crc32)) {
        *err_out = "manifest entry missing or invalid field";
        return false;
    }
    if (is_ap) {
        if (!get_json_u16(obj, "fw_version", &e.fw_version)) {
            *err_out = "manifest ap_radio missing fw_version";
            return false;
        }
        get_json_str(obj, "hardware", &e.hardware, false);
        if (e.image_type != 0x02F8U) {
            *err_out = "manifest ap_radio image_type must be 0x02F8";
            return false;
        }
    } else {
        if (!get_json_str(obj, "hardware", &e.hardware) ||
            !get_json_u16(obj, "sw_version", &e.sw_version)) {
            *err_out = "manifest tag entry missing hardware or sw_version";
            return false;
        }
        if ((e.image_type >> 8) != 0x02U || (e.image_type & 0xFFU) == 0x00U || e.image_type == 0x02F8U) {
            *err_out = "manifest tag entry has invalid image_type";
            return false;
        }
    }
    if (e.size < kMinFwSizeBytes || e.size > TLSR_OTA_MAX_IMAGE_SIZE || (e.size % 16u) != 4u) {
        *err_out = "manifest entry has invalid firmware size";
        return false;
    }
    if (!is_hex64(e.sha256)) {
        *err_out = "manifest entry has invalid sha256";
        return false;
    }
    e.sha256 = to_lower_ascii(e.sha256);
    if (!is_firmware_url_allowed(e.url, manifest_url, false)) {
        *err_out = "manifest entry URL is not allowlisted";
        return false;
    }
    *out = std::move(e);
    return true;
}

const char *updater_state_name(UpdaterState st) {
    switch (st) {
        case UpdaterState::IDLE: return "idle";
        case UpdaterState::CHECKING: return "checking";
        case UpdaterState::DOWNLOADING_AP: return "downloading_ap";
        case UpdaterState::DOWNLOADING_TAG: return "downloading_tag";
        case UpdaterState::DONE: return "done";
        case UpdaterState::ERROR: return "error";
    }
    return "unknown";
}

const char *updater_op_name(UpdaterOperation op) {
    switch (op) {
        case UpdaterOperation::NONE: return "none";
        case UpdaterOperation::CHECK: return "check";
        case UpdaterOperation::APPLY_AP: return "apply_ap";
        case UpdaterOperation::APPLY_TAG: return "apply_tag";
        case UpdaterOperation::APPLY_ALL: return "apply_all";
    }
    return "none";
}

bool is_ota_state_busy(TlsrOtaState st) {
    return st == TlsrOtaState::STAGED ||
           st == TlsrOtaState::BEGIN_SENT ||
           st == TlsrOtaState::STREAMING ||
           st == TlsrOtaState::COMMIT_SENT ||
           st == TlsrOtaState::WAIT_REBOOT;
}

std::string format_mode_cfg_json(uint16_t ttl_min, uint16_t image_type, uint32_t file_version) {
    char buf[128];
    std::snprintf(buf, sizeof(buf),
                  "{\"timetolive\":\"%u\",\"image_type\":\"0x%04X\",\"file_version\":\"0x%08lX\"}",
                  static_cast<unsigned>(ttl_min),
                  static_cast<unsigned>(image_type),
                  static_cast<unsigned long>(file_version));
    return std::string(buf);
}

#ifdef ESP_PLATFORM
struct HttpHeaderCapture {
    std::string location;
    bool location_overflow{false};
};

esp_err_t fwupd_http_event_handler(esp_http_client_event_t *evt) {
    if (!evt || !evt->user_data) return ESP_OK;
    if (evt->event_id == HTTP_EVENT_ON_HEADER && evt->header_key && evt->header_value) {
        if (strcasecmp(evt->header_key, "Location") == 0) {
            auto *cap = static_cast<HttpHeaderCapture *>(evt->user_data);
            const size_t len = std::strlen(evt->header_value);
            if (len > kMaxRedirectLocationLen) {
                cap->location_overflow = true;
            } else {
                cap->location.assign(evt->header_value, len);
            }
        }
    }
    return ESP_OK;
}

bool esp_https_fetch_stream(const std::string &initial_url,
                            const std::string &manifest_url,
                            size_t max_bytes,
                            const HttpChunkFn &on_chunk,
                            const HttpProgressFn &on_progress,
                            std::string *err_out) {
    std::string cur_url = initial_url;
    std::string prev_scheme;

    for (int hop = 0; hop <= kMaxHttpRedirects; hop++) {
        if (!is_firmware_url_allowed(cur_url, manifest_url, hop > 0, prev_scheme)) {
            if (err_out) *err_out = "Blocked URL or redirect target";
            return false;
        }
        ParsedOrigin cur_origin;
        if (!parse_url_origin(cur_url, &cur_origin)) {
            if (err_out) *err_out = "Malformed URL";
            return false;
        }
        prev_scheme = cur_origin.scheme;

        HttpHeaderCapture hdr_cap;
        esp_http_client_config_t cfg{};
        cfg.url = cur_url.c_str();
        cfg.method = HTTP_METHOD_GET;
        cfg.timeout_ms = kHttpTimeoutMs;
        cfg.disable_auto_redirect = true;
        cfg.buffer_size = 2048;
        cfg.buffer_size_tx = 3072;
        cfg.user_agent = "oepl-tlsr-ap/1.0";
        cfg.crt_bundle_attach = esp_crt_bundle_attach;
        cfg.event_handler = fwupd_http_event_handler;
        cfg.user_data = &hdr_cap;

        esp_http_client_handle_t client = esp_http_client_init(&cfg);
        if (!client) {
            if (err_out) *err_out = "Failed to initialize HTTP client";
            return false;
        }

        auto close_client = [&]() {
            esp_http_client_close(client);
            esp_http_client_cleanup(client);
        };

        esp_err_t err = esp_http_client_open(client, 0);
        if (err != ESP_OK) {
            if (err_out) *err_out = std::string("HTTP connect failed: ") + esp_err_to_name(err);
            close_client();
            return false;
        }

        const int64_t content_len = esp_http_client_fetch_headers(client);
        if (content_len < 0) {
            if (err_out) *err_out = "HTTP header read failed";
            close_client();
            return false;
        }

        const int status = esp_http_client_get_status_code(client);
        if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
            close_client();
            if (hdr_cap.location_overflow || hdr_cap.location.empty()) {
                if (err_out) *err_out = "Invalid or missing redirect Location header";
                return false;
            }
            std::string next_url;
            if (!resolve_redirect_url(cur_url, hdr_cap.location, &next_url, err_out)) {
                return false;
            }
            cur_url = std::move(next_url);
            continue;
        }

        if (status != 200) {
            close_client();
            if (err_out) {
                char msg[48];
                std::snprintf(msg, sizeof(msg), "Unexpected HTTP status %d", status);
                *err_out = msg;
            }
            return false;
        }

        if (content_len > 0 && static_cast<uint64_t>(content_len) > static_cast<uint64_t>(max_bytes)) {
            close_client();
            if (err_out) *err_out = "Response exceeds maximum allowed size";
            return false;
        }

        const size_t total_hint = (content_len > 0) ? static_cast<size_t>(content_len) : 0u;
        size_t received = 0;
        uint8_t buf[1024];
        bool ok = true;

        while (true) {
            const int r = esp_http_client_read(client, reinterpret_cast<char *>(buf), sizeof(buf));
            if (r < 0) {
                if (r == -ESP_ERR_HTTP_EAGAIN) {
                    if (err_out) *err_out = "HTTP read timeout";
                } else if (err_out) {
                    char msg[48];
                    std::snprintf(msg, sizeof(msg), "HTTP read error (%d)", r);
                    *err_out = msg;
                }
                ok = false;
                break;
            }
            if (r == 0) {
                if (!esp_http_client_is_complete_data_received(client)) {
                    if (err_out) *err_out = "HTTP response truncated before EOF";
                    ok = false;
                }
                break;
            }
            const size_t n = static_cast<size_t>(r);
            if (received + n > max_bytes) {
                if (err_out) *err_out = "Response exceeded maximum allowed size";
                ok = false;
                break;
            }
            if (on_chunk && !on_chunk(buf, n)) {
                if (err_out && err_out->empty()) *err_out = "Download sink rejected data";
                ok = false;
                break;
            }
            received += n;
            if (on_progress) on_progress(received, total_hint);
        }

        close_client();
        return ok;
    }

    if (err_out) *err_out = "Too many HTTP redirects";
    return false;
}
#endif

}  // namespace

// --- Sha256Ctx ---

void Sha256Ctx::init() {
    state[0] = 0x6a09e667u;
    state[1] = 0xbb67ae85u;
    state[2] = 0x3c6ef372u;
    state[3] = 0xa54ff53au;
    state[4] = 0x510e527fu;
    state[5] = 0x9b05688cu;
    state[6] = 0x1f83d9abu;
    state[7] = 0x5be0cd19u;
    bitlen = 0;
    buf_len = 0;
}

void Sha256Ctx::update(const uint8_t *data, size_t len) {
    if (!data || len == 0) return;
    size_t offset = 0;
    if (buf_len > 0) {
        const size_t take = std::min(64u - buf_len, len);
        std::memcpy(buf + buf_len, data, take);
        buf_len += take;
        offset += take;
        if (buf_len == 64u) {
            sha256_compress(*this, buf);
            bitlen += 512u;
            buf_len = 0;
        }
    }
    while (offset + 64u <= len) {
        sha256_compress(*this, data + offset);
        bitlen += 512u;
        offset += 64u;
    }
    if (offset < len) {
        buf_len = len - offset;
        std::memcpy(buf, data + offset, buf_len);
    }
}

void Sha256Ctx::final_bytes(uint8_t out[32]) {
    bitlen += static_cast<uint64_t>(buf_len) * 8u;
    buf[buf_len++] = 0x80u;
    if (buf_len > 56u) {
        while (buf_len < 64u) buf[buf_len++] = 0x00u;
        sha256_compress(*this, buf);
        buf_len = 0;
    }
    while (buf_len < 56u) buf[buf_len++] = 0x00u;
    for (int i = 7; i >= 0; i--) {
        buf[56 + (7 - i)] = static_cast<uint8_t>((bitlen >> (i * 8)) & 0xFFu);
    }
    sha256_compress(*this, buf);
    for (int i = 0; i < 8; i++) {
        out[i * 4] = static_cast<uint8_t>((state[i] >> 24) & 0xFFu);
        out[i * 4 + 1] = static_cast<uint8_t>((state[i] >> 16) & 0xFFu);
        out[i * 4 + 2] = static_cast<uint8_t>((state[i] >> 8) & 0xFFu);
        out[i * 4 + 3] = static_cast<uint8_t>(state[i] & 0xFFu);
    }
}

std::string Sha256Ctx::final_hex() {
    uint8_t digest[32];
    final_bytes(digest);
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out(64, '0');
    for (int i = 0; i < 32; i++) {
        out[i * 2] = kHex[(digest[i] >> 4) & 0x0Fu];
        out[i * 2 + 1] = kHex[digest[i] & 0x0Fu];
    }
    return out;
}

// --- TelinkStreamValidator ---

void TelinkStreamValidator::reset(uint32_t expected_size, uint16_t expected_image_type,
                                  uint32_t expected_file_version, uint32_t expected_crc32,
                                  const std::string &expected_sha256) {
    sha_.init();
    std::memset(hdr_, 0, sizeof(hdr_));
    hdr_len_ = 0;
    std::memset(tail_, 0, sizeof(tail_));
    tail_len_ = 0;
    crc_acc_ = 0xFFFFFFFFUL;
    total_bytes_ = 0;
    overflow_ = false;
    expected_size_ = expected_size;
    expected_image_type_ = expected_image_type;
    expected_file_version_ = expected_file_version;
    expected_crc32_ = expected_crc32;
    expected_sha256_ = to_lower_ascii(expected_sha256);
}

bool TelinkStreamValidator::feed(const uint8_t *data, size_t len) {
    if (overflow_) return false;
    if (!data || len == 0) return true;

    if (total_bytes_ + len > TLSR_OTA_MAX_IMAGE_SIZE) {
        overflow_ = true;
        return false;
    }

    sha_.update(data, len);

    if (hdr_len_ < sizeof(hdr_)) {
        const size_t take = std::min(sizeof(hdr_) - hdr_len_, len);
        std::memcpy(hdr_ + hdr_len_, data, take);
        hdr_len_ += take;
    }

    // Feed all bytes except the final 4 bytes (trailing CRC-32) into crc_acc_
    if (tail_len_ + len <= 4u) {
        std::memcpy(tail_ + tail_len_, data, len);
        tail_len_ += len;
    } else if (len >= 4u) {
        if (tail_len_ > 0) {
            crc_acc_ = tlsr_ota_crc32_update(crc_acc_, tail_, tail_len_);
        }
        const size_t body_len = len - 4u;
        if (body_len > 0) {
            crc_acc_ = tlsr_ota_crc32_update(crc_acc_, data, body_len);
        }
        std::memcpy(tail_, data + body_len, 4u);
        tail_len_ = 4u;
    } else {
        // tail_len_ + len > 4 and len < 4: flush oldest (tail_len_ + len - 4) bytes from tail_
        const size_t flush_n = (tail_len_ + len) - 4u;
        crc_acc_ = tlsr_ota_crc32_update(crc_acc_, tail_, flush_n);
        const size_t keep_n = tail_len_ - flush_n;
        std::memmove(tail_, tail_ + flush_n, keep_n);
        std::memcpy(tail_ + keep_n, data, len);
        tail_len_ = 4u;
    }

    total_bytes_ += len;
    return true;
}

bool TelinkStreamValidator::finalize(struct tlsr_ota_image_meta *meta_out, std::string *err_out) {
    if (overflow_ || total_bytes_ < kMinFwSizeBytes || total_bytes_ > TLSR_OTA_MAX_IMAGE_SIZE ||
        (total_bytes_ % 16u) != 4u) {
        if (err_out) *err_out = "Invalid firmware size";
        return false;
    }
    if (expected_size_ != 0 && total_bytes_ != expected_size_) {
        if (err_out) *err_out = "Downloaded firmware size does not match manifest";
        return false;
    }
    if (hdr_len_ < 32u || hdr_[TLSR_OTA_FLAG_OFFSET] != TLSR_OTA_FLAG_VALID) {
        if (err_out) *err_out = "Invalid Telink boot flag";
        return false;
    }
    struct tlsr_ota_image_meta meta{};
    if (tlsr_ota_parse_header(hdr_, &meta) != TLSR_OTA_OK) {
        if (err_out) *err_out = "Invalid Telink firmware header";
        return false;
    }
    if (meta.fw_size != static_cast<uint32_t>(total_bytes_)) {
        if (err_out) *err_out = "Firmware header length mismatch";
        return false;
    }
    if (meta.manufacturer_code != TLSR_OTA_MFR_TELINK) {
        if (err_out) *err_out = "Invalid Telink manufacturer code";
        return false;
    }
    if (expected_image_type_ != 0 && meta.image_type != expected_image_type_) {
        if (err_out) {
            char msg[80];
            std::snprintf(msg, sizeof(msg), "Unexpected IMAGE_TYPE 0x%04X (expected 0x%04X)",
                          meta.image_type, expected_image_type_);
            *err_out = msg;
        }
        return false;
    }
    if (expected_file_version_ != 0 && meta.file_version != expected_file_version_) {
        if (err_out) *err_out = "Firmware FILE_VERSION does not match manifest";
        return false;
    }

    const uint32_t file_crc = static_cast<uint32_t>(tail_[0]) |
                              (static_cast<uint32_t>(tail_[1]) << 8) |
                              (static_cast<uint32_t>(tail_[2]) << 16) |
                              (static_cast<uint32_t>(tail_[3]) << 24);
    if (crc_acc_ != file_crc) {
        if (err_out) *err_out = "Telink CRC-32 mismatch";
        return false;
    }
    if (expected_crc32_ != 0 && file_crc != expected_crc32_) {
        if (err_out) *err_out = "Firmware CRC-32 does not match manifest";
        return false;
    }
    meta.crc32 = file_crc;

    if (!expected_sha256_.empty()) {
        const std::string got_sha = sha_.final_hex();
        if (got_sha != expected_sha256_) {
            if (err_out) *err_out = "Firmware SHA-256 mismatch";
            return false;
        }
    }
    if (meta_out) *meta_out = meta;
    return true;
}

// --- URL & Manifest helpers ---

bool is_firmware_url_allowed(const std::string &url, const std::string &manifest_url,
                             bool is_redirect, const std::string &prev_scheme) {
    ParsedOrigin u;
    if (!parse_url_origin(url, &u)) return false;

    if (is_redirect && prev_scheme == "https" && u.scheme != "https") {
        return false;  // Disallow HTTPS -> HTTP downgrade
    }

    if (u.scheme == "https" && u.port == 443) {
        if (u.host == "github.com" ||
            u.host == "objects.githubusercontent.com" ||
            u.host == "release-assets.githubusercontent.com" ||
            u.host == "github-releases.githubusercontent.com") {
            return true;
        }
    }

    ParsedOrigin m;
    if (parse_url_origin(manifest_url, &m)) {
        if (u.scheme == m.scheme && u.host == m.host && u.port == m.port) {
            return true;
        }
    }
    return false;
}

bool resolve_redirect_url(const std::string &base_url, const std::string &location,
                          std::string *out_url, std::string *err_out) {
    if (has_bad_url_chars(location)) {
        if (err_out) *err_out = "Invalid redirect Location header";
        return false;
    }
    if (location.rfind("//", 0) == 0) {
        if (err_out) *err_out = "Protocol-relative redirect rejected";
        return false;
    }
    if (location.find("://") != std::string::npos) {
        if (location.size() > kMaxRedirectLocationLen) {
            if (err_out) *err_out = "Redirect URL exceeds length limit";
            return false;
        }
        *out_url = location;
        return true;
    }
    if (location.front() == '/') {
        const size_t sep = base_url.find("://");
        if (sep == std::string::npos) {
            if (err_out) *err_out = "Invalid base URL for redirect";
            return false;
        }
        const size_t path_pos = base_url.find_first_of("/?#", sep + 3);
        const std::string origin = (path_pos == std::string::npos)
                                       ? base_url
                                       : base_url.substr(0, path_pos);
        const std::string resolved = origin + location;
        if (resolved.size() > kMaxRedirectLocationLen) {
            if (err_out) *err_out = "Resolved redirect URL exceeds length limit";
            return false;
        }
        *out_url = resolved;
        return true;
    }
    if (err_out) *err_out = "Unsupported relative redirect URL";
    return false;
}

bool parse_manifest_json(const std::string &json_text, const std::string &manifest_url,
                         FirmwareManifest *out, std::string *err_out) {
    if (json_text.empty() || json_text.size() > kMaxManifestBytes) {
        *err_out = "Manifest size out of range";
        return false;
    }
    cJSON *root = cJSON_Parse(json_text.c_str());
    if (!cJSON_IsObject(root)) {
        if (root) cJSON_Delete(root);
        *err_out = "Invalid manifest JSON";
        return false;
    }

    FirmwareManifest m;
    if (!get_json_u32(root, "schema_version", &m.schema_version) || m.schema_version != 1u) {
        cJSON_Delete(root);
        *err_out = "Unsupported manifest schema_version";
        return false;
    }
    get_json_str(root, "repo", &m.repo, false);
    get_json_str(root, "channel", &m.channel, false);
    get_json_str(root, "release_tag", &m.release_tag, false);
    get_json_str(root, "commit", &m.commit, false);
    get_json_str(root, "built_at", &m.built_at, false);

    const cJSON *ap_obj = cJSON_GetObjectItemCaseSensitive(root, "ap_radio");
    if (!parse_manifest_entry(ap_obj, true, manifest_url, &m.ap_radio, err_out)) {
        cJSON_Delete(root);
        return false;
    }

    const cJSON *tags_arr = cJSON_GetObjectItemCaseSensitive(root, "tags");
    if (!cJSON_IsArray(tags_arr) || cJSON_GetArraySize(tags_arr) <= 0) {
        cJSON_Delete(root);
        *err_out = "Manifest tags array missing or empty";
        return false;
    }
    const cJSON *item = nullptr;
    cJSON_ArrayForEach(item, tags_arr) {
        FirmwareReleaseEntry e;
        if (!parse_manifest_entry(item, false, manifest_url, &e, err_out)) {
            cJSON_Delete(root);
            return false;
        }
        m.tags.push_back(std::move(e));
    }

    cJSON_Delete(root);
    *out = std::move(m);
    return true;
}

std::string format_ap_file_version(uint32_t file_version, uint16_t fw_version) {
    char buf[32];
    if (file_version != 0u) {
        const unsigned major = (file_version >> 24) & 0xFFu;
        const unsigned minor = (file_version >> 16) & 0xFFu;
        const unsigned patch = file_version & 0xFFFFu;
        std::snprintf(buf, sizeof(buf), "%u.%u.%u", major, minor, patch);
        return std::string(buf);
    }
    if (fw_version != 0u) {
        const unsigned major = (fw_version >> 8) & 0xFFu;
        const unsigned minor = fw_version & 0xFFu;
        std::snprintf(buf, sizeof(buf), "%u.%u", major, minor);
        return std::string(buf);
    }
    return "";
}

// --- FirmwareUpdater ---

FirmwareUpdater::FirmwareUpdater(TagDB &db, V2Transport &transport, std::string manifest_url)
    : db_(db), transport_(transport), manifest_url_(std::move(manifest_url)) {}

FirmwareUpdater::~FirmwareUpdater() {
    stop_requested_.store(true);
}

void FirmwareUpdater::set_manifest_url(const std::string &url) {
    std::lock_guard<std::mutex> lock(mu_);
    manifest_url_ = url.empty() ? std::string(kDefaultManifestUrl) : url;
}

std::string FirmwareUpdater::manifest_url() const {
    std::lock_guard<std::mutex> lock(mu_);
    return manifest_url_;
}

void FirmwareUpdater::set_http_fetch_fn(HttpFetchFn fn) {
    std::lock_guard<std::mutex> lock(mu_);
    http_fetch_fn_ = std::move(fn);
}

void FirmwareUpdater::set_epoch_fn(std::function<uint32_t()> fn) {
    std::lock_guard<std::mutex> lock(mu_);
    epoch_fn_ = std::move(fn);
}

void FirmwareUpdater::set_on_tag_queued(std::function<void(const uint8_t mac[8])> cb) {
    std::lock_guard<std::mutex> lock(mu_);
    on_tag_queued_ = std::move(cb);
}

void FirmwareUpdater::set_is_ap_ota_active_fn(std::function<bool()> fn) {
    std::lock_guard<std::mutex> lock(mu_);
    is_ap_ota_active_fn_ = std::move(fn);
}

bool FirmwareUpdater::is_busy() const {
    std::lock_guard<std::mutex> lock(mu_);
    return status_.busy;
}

UpdaterStatusSnapshot FirmwareUpdater::status() const {
    std::lock_guard<std::mutex> lock(mu_);
    return status_;
}

bool FirmwareUpdater::get_manifest(FirmwareManifest *out) const {
    std::lock_guard<std::mutex> lock(mu_);
    if (!has_manifest_) return false;
    if (out) *out = manifest_;
    return true;
}

bool FirmwareUpdater::is_tlsr_ota_busy() const {
    return is_ota_state_busy(transport_.ota_status().state);
}

uint32_t FirmwareUpdater::now_epoch() const {
    std::function<uint32_t()> fn;
    {
        std::lock_guard<std::mutex> lock(mu_);
        fn = epoch_fn_;
    }
    if (fn) return fn();
    time_t t = std::time(nullptr);
    return (t > 1600000000) ? static_cast<uint32_t>(t) : 0u;
}

bool FirmwareUpdater::fetch_url(const std::string &url, size_t max_bytes,
                                const HttpChunkFn &on_chunk,
                                const HttpProgressFn &on_progress,
                                std::string *err_out) {
    HttpFetchFn custom;
    std::string murl;
    {
        std::lock_guard<std::mutex> lock(mu_);
        custom = http_fetch_fn_;
        murl = manifest_url_;
    }
    if (!is_firmware_url_allowed(url, murl, false)) {
        if (err_out) *err_out = "URL rejected by allowlist";
        return false;
    }
    if (custom) {
        return custom(url, max_bytes, on_chunk, on_progress, err_out);
    }
#ifdef ESP_PLATFORM
    return esp_https_fetch_stream(url, murl, max_bytes, on_chunk, on_progress, err_out);
#else
    if (err_out) *err_out = "No HTTP client configured on host build";
    return false;
#endif
}

bool FirmwareUpdater::download_and_verify_to_target(const FirmwareReleaseEntry &entry,
                                                    bool allow_psram,
                                                    const std::string &tmp_path,
                                                    std::shared_ptr<PsramBuffer> *ram_out,
                                                    struct tlsr_ota_image_meta *meta_out,
                                                    std::string *err_out) {
    if (ram_out) ram_out->reset();

    std::shared_ptr<PsramBuffer> ram_buf;
    if (allow_psram && psram_has_headroom(entry.size)) {
        auto candidate = std::make_shared<PsramBuffer>();
        if (candidate->reserve(entry.size, /*allow_heap_fallback=*/false)) {
            ram_buf = std::move(candidate);
        }
    }

    FILE *fp = nullptr;
    if (!ram_buf) {
        std::remove(tmp_path.c_str());
        fp = std::fopen(tmp_path.c_str(), "wb");
        if (!fp) {
            if (err_out) *err_out = "Failed opening temporary SPIFFS file";
            return false;
        }
    }

    TelinkStreamValidator validator;
    validator.reset(entry.size, entry.image_type, entry.file_version, entry.crc32, entry.sha256);

    bool sink_ok = true;
    std::string sink_err;
    auto on_chunk = [&](const uint8_t *data, size_t len) -> bool {
        if (stop_requested_.load()) {
            sink_err = "Cancelled";
            sink_ok = false;
            return false;
        }
        if (!validator.feed(data, len)) {
            sink_err = "Firmware exceeded maximum allowed size";
            sink_ok = false;
            return false;
        }
        if (ram_buf) {
            if (!ram_buf->append(data, len, /*allow_heap_fallback=*/false)) {
                sink_err = "PSRAM buffer exhausted";
                sink_ok = false;
                return false;
            }
        } else {
            if (std::fwrite(data, 1, len, fp) != len) {
                sink_err = "SPIFFS write failed (storage full?)";
                sink_ok = false;
                return false;
            }
        }
        return true;
    };

    auto on_progress = [&](size_t received, size_t total) {
        std::lock_guard<std::mutex> lock(mu_);
        status_.download_bytes = received;
        status_.download_total = total > 0 ? total : entry.size;
    };

    std::string fetch_err;
    const bool fetched = fetch_url(entry.url, entry.size, on_chunk, on_progress, &fetch_err);
    if (fp) {
        const int cr = std::fclose(fp);
        fp = nullptr;
        if (cr != 0 && fetched && sink_ok) {
            sink_ok = false;
            sink_err = "SPIFFS close failed";
        }
    }

    if (!fetched || !sink_ok) {
        if (!ram_buf) std::remove(tmp_path.c_str());
        if (err_out) *err_out = !sink_err.empty() ? sink_err : (!fetch_err.empty() ? fetch_err : "Download failed");
        return false;
    }

    if (!validator.finalize(meta_out, err_out)) {
        if (!ram_buf) std::remove(tmp_path.c_str());
        return false;
    }

    if (ram_out) *ram_out = std::move(ram_buf);
    return true;
}

StartResult FirmwareUpdater::start_check() {
    std::function<bool()> ap_ota_fn;
    {
        std::lock_guard<std::mutex> lock(mu_);
        if (status_.busy) {
            return {false, 409, "Firmware updater is busy", 0, 0};
        }
        ap_ota_fn = is_ap_ota_active_fn_;
    }
    if (ap_ota_fn && ap_ota_fn()) {
        return {false, 409, "ESP32 AP OTA update in progress", 0, 0};
    }

    std::unique_ptr<WorkerArgs> args(new WorkerArgs());
    args->self = this;
    args->kind = WorkerKind::CHECK;

    {
        std::lock_guard<std::mutex> lock(mu_);
        if (status_.busy) {
            return {false, 409, "Firmware updater is busy", 0, 0};
        }
        status_.busy = true;
        status_.state = UpdaterState::CHECKING;
        status_.operation = UpdaterOperation::CHECK;
        status_.ap_ota_started = false;
        status_.error_msg.clear();
        status_.active_target.clear();
        status_.active_mac.clear();
        status_.download_bytes = 0;
        status_.download_total = 0;
        status_.batch_done = 0;
        status_.batch_total = 0;
        status_.batch_queued = 0;
        status_.batch_failed = 0;
        status_.batch_skipped = 0;
    }

    std::string err;
    if (!launch_worker(std::move(args), &err)) {
        return {false, 503, err, 0, 0};
    }
    return {true, 202, "", 0, 0};
}

StartResult FirmwareUpdater::start_apply_ap(bool allow_same_or_downgrade) {
    FirmwareReleaseEntry ap_entry;
    std::function<bool()> ap_ota_fn;
    {
        std::lock_guard<std::mutex> lock(mu_);
        if (status_.busy) {
            return {false, 409, "Firmware updater is busy", 0, 0};
        }
        if (!has_manifest_) {
            return {false, 400, "Check for updates before flashing AP radio", 0, 0};
        }
        ap_entry = manifest_.ap_radio;
        ap_ota_fn = is_ap_ota_active_fn_;
    }

    if (ap_ota_fn && ap_ota_fn()) {
        return {false, 409, "ESP32 AP OTA update in progress", 0, 0};
    }
    if (is_tlsr_ota_busy()) {
        return {false, 409, "TLSR8258 OTA transfer already in progress", 0, 0};
    }
    if (!transport_.is_online()) {
        return {false, 503, "TLSR8258 radio is offline", 0, 0};
    }
    const auto rinfo = transport_.info();
    if (!rinfo.ota_supported) {
        return {false, 503, "Connected TLSR8258 radio does not support UART OTA", 0, 0};
    }
    if (!allow_same_or_downgrade &&
        (rinfo.file_version == 0u || ap_entry.file_version <= rinfo.file_version)) {
        return {false, 400, "AP radio firmware is already up to date (use force=1 to reinstall)", 0, 0};
    }

    std::unique_ptr<WorkerArgs> args(new WorkerArgs());
    args->self = this;
    args->kind = WorkerKind::APPLY_AP;
    args->allow_same_or_downgrade = allow_same_or_downgrade;
    args->ap_entry = ap_entry;

    {
        std::lock_guard<std::mutex> lock(mu_);
        if (status_.busy) {
            return {false, 409, "Firmware updater is busy", 0, 0};
        }
        status_.busy = true;
        status_.state = UpdaterState::DOWNLOADING_AP;
        status_.operation = UpdaterOperation::APPLY_AP;
        status_.ap_ota_started = false;
        status_.error_msg.clear();
        status_.active_target = ap_entry.target;
        status_.active_mac.clear();
        status_.download_bytes = 0;
        status_.download_total = ap_entry.size;
        status_.batch_done = 0;
        status_.batch_total = 0;
        status_.batch_queued = 0;
        status_.batch_failed = 0;
        status_.batch_skipped = 0;
    }

    std::string err;
    if (!launch_worker(std::move(args), &err)) {
        return {false, 503, err, 0, 0};
    }
    return {true, 202, "", 0, 0};
}

StartResult FirmwareUpdater::start_apply_tag(const uint8_t mac[8], const std::string &target, uint16_t ttl_min) {
    if (!mac || target.empty()) {
        return {false, 400, "Missing mac or target", 0, 0};
    }
    if (ttl_min == 0) ttl_min = 15;
    if (ttl_min > 1440) ttl_min = 1440;

    TagRecord rec;
    if (!db_.get_tag(mac, &rec)) {
        return {false, 404, "Tag MAC not found", 0, 0};
    }

    FirmwareReleaseEntry entry;
    std::function<bool()> ap_ota_fn;
    bool found = false;
    {
        std::lock_guard<std::mutex> lock(mu_);
        if (status_.busy) {
            return {false, 409, "Firmware updater is busy", 0, 0};
        }
        if (!has_manifest_) {
            return {false, 400, "Check for updates before updating tags", 0, 0};
        }
        ap_ota_fn = is_ap_ota_active_fn_;
        for (const auto &t : manifest_.tags) {
            if (t.target == target) {
                entry = t;
                found = true;
                break;
            }
        }
    }
    if (ap_ota_fn && ap_ota_fn()) {
        return {false, 409, "ESP32 AP OTA update in progress", 0, 0};
    }
    if (!found) {
        return {false, 400, "Target firmware not found in manifest", 0, 0};
    }

    // Strict hardware match check
    if (rec.image_type != 0u) {
        if (entry.image_type != rec.image_type) {
            char msg[96];
            std::snprintf(msg, sizeof(msg), "Target %s (0x%04X) does not match tag IMAGE_TYPE 0x%04X",
                          entry.target.c_str(), entry.image_type, rec.image_type);
            return {false, 400, msg, 0, 0};
        }
    } else if (rec.hw_type == 0u || entry.hw_type != rec.hw_type) {
        char msg[96];
        std::snprintf(msg, sizeof(msg), "Target %s (hwType 0x%02X) does not match tag hwType 0x%02X",
                      entry.target.c_str(), entry.hw_type, rec.hw_type);
        return {false, 400, msg, 0, 0};
    }

    std::array<uint8_t, 8> mac_arr{};
    std::memcpy(mac_arr.data(), mac, 8);

    std::unique_ptr<WorkerArgs> args(new WorkerArgs());
    args->self = this;
    args->kind = WorkerKind::APPLY_TAGS;
    args->ttl_min = ttl_min;
    args->tag_targets.push_back(PendingTagTarget{{mac_arr}, entry});

    {
        std::lock_guard<std::mutex> lock(mu_);
        if (status_.busy) {
            return {false, 409, "Firmware updater is busy", 0, 0};
        }
        status_.busy = true;
        status_.state = UpdaterState::DOWNLOADING_TAG;
        status_.operation = UpdaterOperation::APPLY_TAG;
        status_.ap_ota_started = false;
        status_.error_msg.clear();
        status_.active_target = entry.target;
        status_.active_mac = mac_to_str(mac);
        status_.download_bytes = 0;
        status_.download_total = entry.size;
        status_.batch_done = 0;
        status_.batch_total = 1;
        status_.batch_queued = 0;
        status_.batch_failed = 0;
        status_.batch_skipped = 0;
    }

    std::string err;
    if (!launch_worker(std::move(args), &err)) {
        return {false, 503, err, 0, 0};
    }
    return {true, 202, "", 1, 0};
}

StartResult FirmwareUpdater::start_apply_all_outdated(uint16_t ttl_min) {
    if (ttl_min == 0) ttl_min = 15;
    if (ttl_min > 1440) ttl_min = 1440;

    std::vector<FirmwareReleaseEntry> tag_manifest;
    std::function<bool()> ap_ota_fn;
    {
        std::lock_guard<std::mutex> lock(mu_);
        if (status_.busy) {
            return {false, 409, "Firmware updater is busy", 0, 0};
        }
        if (!has_manifest_) {
            return {false, 400, "Check for updates before updating tags", 0, 0};
        }
        ap_ota_fn = is_ap_ota_active_fn_;
        tag_manifest = manifest_.tags;
    }
    if (ap_ota_fn && ap_ota_fn()) {
        return {false, 409, "ESP32 AP OTA update in progress", 0, 0};
    }

    const auto tags = db_.snapshot_tags();
    std::vector<PendingTagTarget> grouped;
    uint16_t total_eligible = 0;
    uint16_t skipped = 0;

    for (const auto &rec : tags) {
        if (rec.tag_sw_version == 0u) {
            continue;
        }
        if (rec.has_pending && rec.pending_datatype == DATATYPE_FW_UPDATE) {
            skipped++;
            continue;
        }

        const FirmwareReleaseEntry *matched = nullptr;
        if (rec.image_type != 0u) {
            for (const auto &e : tag_manifest) {
                if (e.image_type == rec.image_type) {
                    matched = &e;
                    break;
                }
            }
        } else if (rec.hw_type != 0u) {
            size_t count = 0;
            const FirmwareReleaseEntry *cand = nullptr;
            for (const auto &e : tag_manifest) {
                if (e.hw_type == rec.hw_type) {
                    cand = &e;
                    count++;
                }
            }
            if (count == 1u) {
                matched = cand;
            } else if (count > 1u) {
                // Ambiguous legacy tag (e.g. shared hwType 0x63 / 0x36): never guess
                skipped++;
                continue;
            }
        }

        if (!matched || matched->sw_version <= rec.tag_sw_version) {
            continue;
        }

        std::array<uint8_t, 8> mac_arr{};
        std::memcpy(mac_arr.data(), rec.mac, 8);
        auto it = std::find_if(grouped.begin(), grouped.end(),
                               [&](const PendingTagTarget &g) { return g.entry.target == matched->target; });
        if (it == grouped.end()) {
            grouped.push_back(PendingTagTarget{{mac_arr}, *matched});
        } else {
            it->macs.push_back(mac_arr);
        }
        total_eligible++;
    }

    if (total_eligible == 0u) {
        std::lock_guard<std::mutex> lock(mu_);
        if (status_.busy) {
            return {false, 409, "Firmware updater is busy", 0, 0};
        }
        status_.state = UpdaterState::DONE;
        status_.operation = UpdaterOperation::APPLY_ALL;
        status_.ap_ota_started = false;
        status_.error_msg.clear();
        status_.active_target.clear();
        status_.active_mac.clear();
        status_.download_bytes = 0;
        status_.download_total = 0;
        status_.batch_done = 0;
        status_.batch_total = 0;
        status_.batch_queued = 0;
        status_.batch_failed = 0;
        status_.batch_skipped = skipped;
        return {true, 200, "", 0, skipped};
    }

    std::unique_ptr<WorkerArgs> args(new WorkerArgs());
    args->self = this;
    args->kind = WorkerKind::APPLY_TAGS;
    args->ttl_min = ttl_min;
    args->tag_targets = std::move(grouped);

    {
        std::lock_guard<std::mutex> lock(mu_);
        if (status_.busy) {
            return {false, 409, "Firmware updater is busy", 0, 0};
        }
        status_.busy = true;
        status_.state = UpdaterState::DOWNLOADING_TAG;
        status_.operation = UpdaterOperation::APPLY_ALL;
        status_.ap_ota_started = false;
        status_.error_msg.clear();
        status_.active_target = args->tag_targets.front().entry.target;
        status_.active_mac.clear();
        status_.download_bytes = 0;
        status_.download_total = args->tag_targets.front().entry.size;
        status_.batch_done = 0;
        status_.batch_total = total_eligible;
        status_.batch_queued = 0;
        status_.batch_failed = 0;
        status_.batch_skipped = skipped;
    }

    std::string err;
    if (!launch_worker(std::move(args), &err)) {
        return {false, 503, err, 0, skipped};
    }
    return {true, 202, "", total_eligible, skipped};
}

bool FirmwareUpdater::launch_worker(std::unique_ptr<WorkerArgs> args, std::string *err_out) {
#ifdef ESP_PLATFORM
    WorkerArgs *raw = args.get();
    BaseType_t ok = xTaskCreate(worker_entry, "oepl_fwupd", 10240, raw, 1, nullptr);
    if (ok != pdPASS) {
        {
            std::lock_guard<std::mutex> lock(mu_);
            status_.busy = false;
            status_.state = UpdaterState::ERROR;
            status_.error_msg = "Failed to spawn firmware update worker task";
        }
        if (err_out) *err_out = "Failed to spawn firmware update worker task";
        return false;
    }
    args.release();
    return true;
#else
    (void)err_out;
    run_worker(std::move(args));
    return true;
#endif
}

void FirmwareUpdater::worker_entry(void *arg) {
    std::unique_ptr<WorkerArgs> args(static_cast<WorkerArgs *>(arg));
    FirmwareUpdater *self = args->self;
    self->run_worker(std::move(args));
#ifdef ESP_PLATFORM
    vTaskDelete(nullptr);
#endif
}

void FirmwareUpdater::run_worker(std::unique_ptr<WorkerArgs> args) {
    switch (args->kind) {
        case WorkerKind::CHECK:
            run_check();
            break;
        case WorkerKind::APPLY_AP:
            run_apply_ap(args->ap_entry);
            break;
        case WorkerKind::APPLY_TAGS:
            run_apply_tags(args->tag_targets, args->ttl_min);
            break;
    }
}

void FirmwareUpdater::run_check() {
    std::string murl;
    {
        std::lock_guard<std::mutex> lock(mu_);
        murl = manifest_url_;
    }

    std::string json_buf;
    json_buf.reserve(4096);
    std::string err;

    auto on_chunk = [&](const uint8_t *data, size_t len) -> bool {
        if (stop_requested_.load()) {
            err = "Cancelled";
            return false;
        }
        if (json_buf.size() + len > kMaxManifestBytes) {
            err = "Manifest exceeds 16 KB limit";
            return false;
        }
        json_buf.append(reinterpret_cast<const char *>(data), len);
        return true;
    };

    auto on_progress = [&](size_t received, size_t total) {
        std::lock_guard<std::mutex> lock(mu_);
        status_.download_bytes = received;
        status_.download_total = total;
    };

    // TLS session is completely closed and freed before cJSON_Parse executes
    const bool ok = fetch_url(murl, kMaxManifestBytes, on_chunk, on_progress, &err);
    FirmwareManifest parsed;
    if (ok && !parse_manifest_json(json_buf, murl, &parsed, &err)) {
        std::lock_guard<std::mutex> lock(mu_);
        status_.busy = false;
        status_.state = UpdaterState::ERROR;
        status_.error_msg = err;
        return;
    }

    const uint32_t checked_epoch = ok ? now_epoch() : 0u;
    std::lock_guard<std::mutex> lock(mu_);
    status_.busy = false;
    if (!ok) {
        status_.state = UpdaterState::ERROR;
        status_.error_msg = err.empty() ? "Failed fetching manifest.json" : err;
        return;
    }
    manifest_ = std::move(parsed);
    has_manifest_ = true;
    status_.manifest_loaded = true;
    status_.checked_at_epoch = checked_epoch;
    status_.state = UpdaterState::DONE;
    status_.error_msg.clear();
#ifdef ESP_PLATFORM
    ESP_LOGI(TAG, "Loaded manifest %s (AP v%s, %u tag targets)",
             manifest_.release_tag.c_str(), manifest_.ap_radio.version.c_str(),
             static_cast<unsigned>(manifest_.tags.size()));
#endif
}

void FirmwareUpdater::run_apply_ap(const FirmwareReleaseEntry &entry) {
    const std::string tmp_path = db_.storage_dir() + "/tmp_fwupd_ap.bin";
    std::shared_ptr<PsramBuffer> ram_buf;
    struct tlsr_ota_image_meta meta{};
    std::string err;

    const bool dl_ok = download_and_verify_to_target(entry, /*allow_psram=*/true, tmp_path,
                                                     &ram_buf, &meta, &err);
    if (!dl_ok) {
        std::lock_guard<std::mutex> lock(mu_);
        status_.busy = false;
        status_.ap_ota_started = false;
        status_.state = UpdaterState::ERROR;
        status_.error_msg = err.empty() ? "AP firmware download failed" : err;
        return;
    }

    std::function<bool()> ap_ota_fn;
    {
        std::lock_guard<std::mutex> lock(mu_);
        ap_ota_fn = is_ap_ota_active_fn_;
    }
    if ((ap_ota_fn && ap_ota_fn()) || is_tlsr_ota_busy()) {
        if (!ram_buf) std::remove(tmp_path.c_str());
        std::lock_guard<std::mutex> lock(mu_);
        status_.busy = false;
        status_.ap_ota_started = false;
        status_.state = UpdaterState::ERROR;
        status_.error_msg = "Another OTA update started while downloading";
        return;
    }

    // Hardcode force=false so TLSR_OTA_FLAG_FORCE_TYPE is NEVER bypassed
    std::string start_err;
    const bool started = ram_buf
        ? transport_.start_tlsr_ota_buffer(std::move(ram_buf), meta.crc32,
                                            meta.image_type, meta.file_version,
                                            /*force=*/false, &start_err)
        : transport_.start_tlsr_ota(tmp_path, meta.fw_size, meta.crc32,
                                    meta.image_type, meta.file_version,
                                    /*force=*/false, &start_err);
    if (!started) {
        if (!ram_buf) std::remove(tmp_path.c_str());
        std::lock_guard<std::mutex> lock(mu_);
        status_.busy = false;
        status_.ap_ota_started = false;
        status_.state = UpdaterState::ERROR;
        status_.error_msg = start_err.empty() ? "Failed to start TLSR8258 UART OTA" : start_err;
        return;
    }

    std::lock_guard<std::mutex> lock(mu_);
    status_.busy = false;
    status_.ap_ota_started = true;
    status_.state = UpdaterState::DONE;
    status_.error_msg.clear();
}

void FirmwareUpdater::run_apply_tags(const std::vector<PendingTagTarget> &targets, uint16_t ttl_min) {
    uint16_t done = 0;
    uint16_t queued = 0;
    uint16_t failed = 0;
    std::string last_err;

    std::function<void(const uint8_t mac[8])> on_queued;
    {
        std::lock_guard<std::mutex> lock(mu_);
        on_queued = on_tag_queued_;
    }

    const std::string tmp_path = db_.storage_dir() + "/tmp_fwupd_tag.bin";

    for (const auto &group : targets) {
        const auto &entry = group.entry;
        {
            std::lock_guard<std::mutex> lock(mu_);
            status_.active_target = entry.target;
            status_.active_mac = (group.macs.size() == 1u) ? mac_to_str(group.macs[0].data()) : "";
            status_.download_bytes = 0;
            status_.download_total = entry.size;
        }

        const bool allow_psram = (db_.psram_pending_bytes() + entry.size) <= kMaxPsramPendingBytes;
        std::shared_ptr<PsramBuffer> ram_buf;
        struct tlsr_ota_image_meta meta{};
        std::string err;

        if (!download_and_verify_to_target(entry, allow_psram, tmp_path, &ram_buf, &meta, &err)) {
            failed = static_cast<uint16_t>(failed + group.macs.size());
            done = static_cast<uint16_t>(done + group.macs.size());
            last_err = entry.target + ": " + err;
            std::lock_guard<std::mutex> lock(mu_);
            status_.batch_done = done;
            status_.batch_failed = failed;
            continue;
        }

        uint8_t md5[16]{};
        uint64_t ver = 0;
        uint32_t sz = 0;
        std::string shared_file;
        bool prep_ok = false;

        if (ram_buf) {
            prep_ok = compute_buffer_md5(ram_buf->data(), ram_buf->size(), md5, &ver, &sz);
            if (!prep_ok) err = "MD5 computation failed";
        } else {
            prep_ok = compute_file_md5(tmp_path, md5, &ver, &sz);
            if (!prep_ok) {
                err = "MD5 computation failed";
                std::remove(tmp_path.c_str());
            } else {
                shared_file = db_.allocate_pending_filepath(nullptr);
                std::remove(shared_file.c_str());
                if (std::rename(tmp_path.c_str(), shared_file.c_str()) != 0) {
                    std::remove(tmp_path.c_str());
                    shared_file.clear();
                    prep_ok = false;
                    err = "Failed moving downloaded firmware into SPIFFS slot";
                }
            }
        }

        if (!prep_ok) {
            failed = static_cast<uint16_t>(failed + group.macs.size());
            done = static_cast<uint16_t>(done + group.macs.size());
            last_err = entry.target + ": " + err;
            std::lock_guard<std::mutex> lock(mu_);
            status_.batch_done = done;
            status_.batch_failed = failed;
            continue;
        }

        const std::string mode_cfg = format_mode_cfg_json(ttl_min, meta.image_type, meta.file_version);
        std::shared_ptr<const PsramBuffer> shared_ram = ram_buf;
        size_t queued_for_target = 0;

        for (const auto &mac_arr : group.macs) {
            TagRecord rec;
            if (!db_.get_tag(mac_arr.data(), &rec)) {
                // Tag deleted while downloading: never recreate a phantom TagRecord
                done++;
                continue;
            }
            const bool qok = shared_ram
                ? db_.queue_pending_buffer(mac_arr.data(), ver, md5, DATATYPE_FW_UPDATE,
                                           0, ttl_min, shared_ram, mode_cfg)
                : db_.queue_pending_file(mac_arr.data(), ver, md5, sz, DATATYPE_FW_UPDATE,
                                         0, ttl_min, shared_file, mode_cfg);
            if (qok) {
                queued++;
                queued_for_target++;
                if (on_queued) on_queued(mac_arr.data());
            } else {
                failed++;
                last_err = "Failed to queue OTA for " + mac_to_str(mac_arr.data());
            }
            done++;
            std::lock_guard<std::mutex> lock(mu_);
            status_.batch_done = done;
            status_.batch_queued = queued;
            status_.batch_failed = failed;
        }

        // Remove unreferenced shared SPIFFS file immediately if all tags disappeared mid-download
        if (!shared_file.empty() && queued_for_target == 0u) {
            std::remove(shared_file.c_str());
        }
    }

    std::lock_guard<std::mutex> lock(mu_);
    status_.busy = false;
    status_.batch_done = done;
    status_.batch_queued = queued;
    status_.batch_failed = failed;
    if (queued == 0u && failed > 0u) {
        status_.state = UpdaterState::ERROR;
        status_.error_msg = last_err;
    } else {
        status_.state = UpdaterState::DONE;
        status_.error_msg = (failed > 0u) ? last_err : "";
    }
}

std::string FirmwareUpdater::build_status_json() const {
    UpdaterStatusSnapshot st;
    FirmwareManifest mf;
    bool has_mf = false;
    std::string murl;
    {
        std::lock_guard<std::mutex> lock(mu_);
        st = status_;
        has_mf = has_manifest_;
        if (has_mf) mf = manifest_;
        murl = manifest_url_;
    }

    const bool online = transport_.is_online();
    const auto rinfo = transport_.info();

    cJSON *doc = cJSON_CreateObject();
    cJSON_AddBoolToObject(doc, "ok", st.state != UpdaterState::ERROR);
    cJSON_AddStringToObject(doc, "state", updater_state_name(st.state));
    cJSON_AddStringToObject(doc, "operation", updater_op_name(st.operation));
    cJSON_AddBoolToObject(doc, "busy", st.busy);
    cJSON_AddBoolToObject(doc, "ap_ota_started", st.ap_ota_started);
    cJSON_AddBoolToObject(doc, "manifest_loaded", has_mf);
    cJSON_AddNumberToObject(doc, "checked_at_epoch", static_cast<double>(st.checked_at_epoch));
    cJSON_AddStringToObject(doc, "manifest_url", murl.c_str());
    cJSON_AddStringToObject(doc, "error", st.error_msg.c_str());
    cJSON_AddStringToObject(doc, "active_target", st.active_target.c_str());
    cJSON_AddStringToObject(doc, "active_mac", st.active_mac.c_str());
    cJSON_AddNumberToObject(doc, "download_bytes", static_cast<double>(st.download_bytes));
    cJSON_AddNumberToObject(doc, "download_total", static_cast<double>(st.download_total));
    cJSON_AddNumberToObject(doc, "batch_done", st.batch_done);
    cJSON_AddNumberToObject(doc, "batch_total", st.batch_total);
    cJSON_AddNumberToObject(doc, "batch_queued", st.batch_queued);
    cJSON_AddNumberToObject(doc, "batch_failed", st.batch_failed);
    cJSON_AddNumberToObject(doc, "batch_skipped", st.batch_skipped);

    if (has_mf) {
        cJSON *rel = cJSON_AddObjectToObject(doc, "release");
        cJSON_AddStringToObject(rel, "release_tag", mf.release_tag.c_str());
        cJSON_AddStringToObject(rel, "commit", mf.commit.c_str());
        cJSON_AddStringToObject(rel, "built_at", mf.built_at.c_str());
        cJSON_AddStringToObject(rel, "channel", mf.channel.c_str());
    } else {
        cJSON_AddNullToObject(doc, "release");
    }

    cJSON *ap = cJSON_AddObjectToObject(doc, "ap_radio");
    cJSON_AddBoolToObject(ap, "online", online);
    cJSON_AddBoolToObject(ap, "ota_supported", rinfo.ota_supported);
    cJSON_AddNumberToObject(ap, "active_bank", rinfo.active_bank);
    cJSON_AddNumberToObject(ap, "current_file_version", static_cast<double>(rinfo.file_version));
    char hex_buf[16];
    std::snprintf(hex_buf, sizeof(hex_buf), "0x%08lX", static_cast<unsigned long>(rinfo.file_version));
    cJSON_AddStringToObject(ap, "current_file_version_hex", hex_buf);
    const std::string cur_ver = format_ap_file_version(rinfo.file_version, rinfo.fw_version);
    cJSON_AddStringToObject(ap, "current_version", cur_ver.c_str());

    const char *ap_status = "unchecked";
    bool ap_update_avail = false;
    if (!online) {
        ap_status = "offline";
    } else if (!rinfo.ota_supported) {
        ap_status = "unsupported";
    } else if (rinfo.file_version == 0u) {
        ap_status = "unknown";
    } else if (!has_mf) {
        ap_status = "unchecked";
    } else if (mf.ap_radio.file_version > rinfo.file_version) {
        ap_status = "update_available";
        ap_update_avail = true;
    } else if (mf.ap_radio.file_version == rinfo.file_version) {
        ap_status = "up_to_date";
    } else {
        ap_status = "ahead";
    }
    cJSON_AddStringToObject(ap, "status", ap_status);
    cJSON_AddBoolToObject(ap, "update_available", ap_update_avail);
    if (has_mf) {
        cJSON_AddStringToObject(ap, "latest_version", mf.ap_radio.version.c_str());
        cJSON_AddNumberToObject(ap, "latest_file_version", static_cast<double>(mf.ap_radio.file_version));
        std::snprintf(hex_buf, sizeof(hex_buf), "0x%08lX",
                      static_cast<unsigned long>(mf.ap_radio.file_version));
        cJSON_AddStringToObject(ap, "latest_file_version_hex", hex_buf);
        cJSON_AddStringToObject(ap, "filename", mf.ap_radio.filename.c_str());
        cJSON_AddNumberToObject(ap, "size", static_cast<double>(mf.ap_radio.size));
        cJSON_AddStringToObject(ap, "sha256", mf.ap_radio.sha256.c_str());
    }

    cJSON *tags_arr = cJSON_AddArrayToObject(doc, "manifest_tags");
    if (has_mf) {
        for (const auto &t : mf.tags) {
            cJSON *to = cJSON_CreateObject();
            cJSON_AddStringToObject(to, "target", t.target.c_str());
            cJSON_AddStringToObject(to, "hardware", t.hardware.c_str());
            cJSON_AddStringToObject(to, "version", t.version.c_str());
            cJSON_AddNumberToObject(to, "sw_version", t.sw_version);
            std::snprintf(hex_buf, sizeof(hex_buf), "0x%04X", static_cast<unsigned>(t.sw_version));
            cJSON_AddStringToObject(to, "sw_version_hex", hex_buf);
            cJSON_AddNumberToObject(to, "file_version", static_cast<double>(t.file_version));
            cJSON_AddNumberToObject(to, "hw_type", t.hw_type);
            cJSON_AddNumberToObject(to, "image_type", t.image_type);
            std::snprintf(hex_buf, sizeof(hex_buf), "0x%04X", static_cast<unsigned>(t.image_type));
            cJSON_AddStringToObject(to, "image_type_hex", hex_buf);
            cJSON_AddStringToObject(to, "filename", t.filename.c_str());
            cJSON_AddNumberToObject(to, "size", static_cast<double>(t.size));
            cJSON_AddStringToObject(to, "sha256", t.sha256.c_str());
            cJSON_AddItemToArray(tags_arr, to);
        }
    }

    char *s = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    std::string out = s ? std::string(s) : "{\"ok\":false}";
    if (s) cJSON_free(s);
    return out;
}

}  // namespace oepl_ap
