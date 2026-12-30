#pragma once

/**
 * @file firmware_updater.h
 * @brief Online GitHub Releases firmware checker, verifier, and OTA scheduler for TLSR8258 AP & Tags.
 */

#include <array>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <mutex>
#include <string>
#include <vector>

#include "tag_db.h"
#include "tlsr_ota.h"
#include "v2_transport.h"

namespace oepl_ap {

static constexpr const char *kDefaultManifestUrl =
    "https://github.com/zb87/oepl-tlsr/releases/latest/download/manifest.json";

static constexpr size_t kMaxManifestBytes = 16u * 1024u;
static constexpr size_t kMaxRedirectLocationLen = 2048u;
static constexpr int kMaxHttpRedirects = 6;

// Self-contained streaming SHA-256 (compatible with ESP-IDF 5.x, 6.x / mbedTLS 4.0, and host tests)
struct Sha256Ctx {
    uint32_t state[8]{};
    uint64_t bitlen{0};
    uint8_t buf[64]{};
    size_t buf_len{0};

    void init();
    void update(const uint8_t *data, size_t len);
    void final_bytes(uint8_t out[32]);
    std::string final_hex();
};

// Streaming Telink header + CRC-32 + SHA-256 verifier (zero internal-DRAM buffering)
class TelinkStreamValidator {
  public:
    void reset(uint32_t expected_size, uint16_t expected_image_type,
               uint32_t expected_file_version, uint32_t expected_crc32,
               const std::string &expected_sha256);
    bool feed(const uint8_t *data, size_t len);
    bool finalize(struct tlsr_ota_image_meta *meta_out, std::string *err_out);
    size_t total_bytes() const { return total_bytes_; }

  private:
    Sha256Ctx sha_{};
    uint8_t hdr_[32]{};
    size_t hdr_len_{0};
    uint8_t tail_[4]{};
    size_t tail_len_{0};
    uint32_t crc_acc_{0xFFFFFFFFUL};
    size_t total_bytes_{0};
    bool overflow_{false};

    uint32_t expected_size_{0};
    uint16_t expected_image_type_{0};
    uint32_t expected_file_version_{0};
    uint32_t expected_crc32_{0};
    std::string expected_sha256_;
};

struct FirmwareReleaseEntry {
    std::string target;
    std::string hardware;
    std::string version;
    uint16_t fw_version{0};     // AP radio short version
    uint16_t sw_version{0};     // Tag short version (OEPL_TAG_SW_VERSION)
    uint32_t file_version{0};   // Telink header FILE_VERSION
    uint8_t hw_type{0};
    uint16_t image_type{0};
    std::string filename;
    std::string url;
    uint32_t size{0};
    uint32_t crc32{0};
    std::string sha256;         // 64 lowercase hex chars
};

struct FirmwareManifest {
    uint32_t schema_version{0};
    std::string repo;
    std::string channel;
    std::string release_tag;
    std::string commit;
    std::string built_at;
    FirmwareReleaseEntry ap_radio;
    std::vector<FirmwareReleaseEntry> tags;
};

enum class UpdaterState {
    IDLE = 0,
    CHECKING,
    DOWNLOADING_AP,
    DOWNLOADING_TAG,
    DONE,
    ERROR,
};

enum class UpdaterOperation {
    NONE = 0,
    CHECK,
    APPLY_AP,
    APPLY_TAG,
    APPLY_ALL,
};

struct UpdaterStatusSnapshot {
    UpdaterState state{UpdaterState::IDLE};
    UpdaterOperation operation{UpdaterOperation::NONE};
    bool busy{false};
    bool ap_ota_started{false};
    bool manifest_loaded{false};
    uint32_t checked_at_epoch{0};
    std::string error_msg;
    std::string active_target;
    std::string active_mac;
    size_t download_bytes{0};
    size_t download_total{0};
    uint16_t batch_done{0};
    uint16_t batch_total{0};
    uint16_t batch_queued{0};
    uint16_t batch_failed{0};
    uint16_t batch_skipped{0};
};

struct StartResult {
    bool ok{false};
    int http_status{202};
    std::string error;
    uint16_t batch_total{0};
    uint16_t batch_skipped{0};
};

using HttpChunkFn = std::function<bool(const uint8_t *data, size_t len)>;
using HttpProgressFn = std::function<void(size_t received, size_t total)>;
using HttpFetchFn = std::function<bool(const std::string &url,
                                       size_t max_bytes,
                                       const HttpChunkFn &on_chunk,
                                       const HttpProgressFn &on_progress,
                                       std::string *err_out)>;

// URL parsing, allowlist, and redirect helpers (exposed for unit tests)
bool is_firmware_url_allowed(const std::string &url, const std::string &manifest_url,
                             bool is_redirect = false, const std::string &prev_scheme = "");
bool resolve_redirect_url(const std::string &base_url, const std::string &location,
                          std::string *out_url, std::string *err_out = nullptr);
bool parse_manifest_json(const std::string &json_text, const std::string &manifest_url,
                         FirmwareManifest *out, std::string *err_out);
std::string format_ap_file_version(uint32_t file_version, uint16_t fw_version = 0);

class FirmwareUpdater {
  public:
    FirmwareUpdater(TagDB &db, V2Transport &transport,
                    std::string manifest_url = kDefaultManifestUrl);
    ~FirmwareUpdater();

    void set_manifest_url(const std::string &url);
    std::string manifest_url() const;
    void set_http_fetch_fn(HttpFetchFn fn);
    void set_epoch_fn(std::function<uint32_t()> fn);
    void set_on_tag_queued(std::function<void(const uint8_t mac[8])> cb);
    void set_is_ap_ota_active_fn(std::function<bool()> fn);

    bool is_busy() const;
    UpdaterStatusSnapshot status() const;
    bool get_manifest(FirmwareManifest *out) const;

    StartResult start_check();
    StartResult start_apply_ap(bool allow_same_or_downgrade);
    StartResult start_apply_tag(const uint8_t mac[8], const std::string &target, uint16_t ttl_min);
    StartResult start_apply_all_outdated(uint16_t ttl_min);

    std::string build_status_json() const;

  private:
    struct PendingTagTarget {
        std::vector<std::array<uint8_t, 8>> macs;
        FirmwareReleaseEntry entry;
    };

    enum class WorkerKind {
        CHECK,
        APPLY_AP,
        APPLY_TAGS,
    };

    struct WorkerArgs {
        FirmwareUpdater *self{nullptr};
        WorkerKind kind{WorkerKind::CHECK};
        bool allow_same_or_downgrade{false};
        uint16_t ttl_min{15};
        FirmwareReleaseEntry ap_entry;
        std::vector<PendingTagTarget> tag_targets;
    };

    static void worker_entry(void *arg);
    void run_worker(std::unique_ptr<WorkerArgs> args);
    void run_check();
    void run_apply_ap(const FirmwareReleaseEntry &entry);
    void run_apply_tags(const std::vector<PendingTagTarget> &targets, uint16_t ttl_min);
    bool launch_worker(std::unique_ptr<WorkerArgs> args, std::string *err_out);

    bool is_tlsr_ota_busy() const;
    uint32_t now_epoch() const;
    bool fetch_url(const std::string &url, size_t max_bytes,
                   const HttpChunkFn &on_chunk,
                   const HttpProgressFn &on_progress,
                   std::string *err_out);
    bool download_and_verify_to_target(const FirmwareReleaseEntry &entry,
                                       bool allow_psram,
                                       const std::string &tmp_path,
                                       std::shared_ptr<PsramBuffer> *ram_out,
                                       struct tlsr_ota_image_meta *meta_out,
                                       std::string *err_out);

    TagDB &db_;
    V2Transport &transport_;

    mutable std::mutex mu_;
    std::string manifest_url_;
    HttpFetchFn http_fetch_fn_;
    std::function<uint32_t()> epoch_fn_;
    std::function<void(const uint8_t mac[8])> on_tag_queued_;
    std::function<bool()> is_ap_ota_active_fn_;

    UpdaterStatusSnapshot status_;
    FirmwareManifest manifest_;
    bool has_manifest_{false};
    std::atomic<bool> stop_requested_{false};
};

}  // namespace oepl_ap
