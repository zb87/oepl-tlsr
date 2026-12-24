#include "v2_transport.h"

#include <algorithm>
#include <cstdio>
#include <cstring>

namespace oepl_ap {

V2Transport::V2Transport(TagDB &db, V2HostHal hal) : db_(db), hal_(std::move(hal)) {}

void V2Transport::start() {
    std::lock_guard<std::recursive_mutex> lock(cmd_mu_);
    handshake_failures_ = 0;
    missed_hb_ = 0;
    enter_state(RadioLinkState::ASCII_RDY);
}

void V2Transport::trigger_power_cycle() {
    std::lock_guard<std::recursive_mutex> lock(cmd_mu_);
    handshake_failures_ = 0;
    missed_hb_ = 0;
    enter_state(RadioLinkState::POWER_CYCLE_HIGH);
}

RadioInfoSnapshot V2Transport::info() const {
    std::lock_guard<std::recursive_mutex> lock(cmd_mu_);
    return info_;
}

void V2Transport::enter_state(RadioLinkState st) {
    state_ = st;
    state_ts_ms_ = hal_.millis();

    switch (st) {
        case RadioLinkState::POWER_CYCLE_HIGH:
            cmd_queue_.clear();
            radio_cache_shadow_.clear();
            if (hal_.set_radio_power) hal_.set_radio_power(false);
            break;
        case RadioLinkState::POWER_CYCLE_SETTLE:
            if (hal_.set_radio_power) hal_.set_radio_power(true);
            break;
        case RadioLinkState::ASCII_RDY:
            cmd_queue_.clear();
            radio_cache_shadow_.clear();
            rx_cobs_len_ = 0;
            rx_discard_ = false;
            last_ev_seq_ = -1;
            ascii_acc_.clear();
            hal_.uart_set_baud(V2_HANDSHAKE_BAUD);
            hal_.uart_flush_rx();
            hal_.uart_write(reinterpret_cast<const uint8_t *>("RDY?"), 4);
            break;
        case RadioLinkState::ASCII_NFO:
            ascii_acc_.clear();
            hal_.uart_write(reinterpret_cast<const uint8_t *>("NFO?"), 4);
            break;
        case RadioLinkState::ASCII_FRM1:
            ascii_acc_.clear();
            hal_.uart_write(reinterpret_cast<const uint8_t *>("FRM1"), 4);
            break;
        case RadioLinkState::V2_HELLO_WAIT: {
            hal_.uart_set_baud(V2_BAUD);
            hal_.uart_flush_rx();
            struct v2Hello h{};
            h.protoMajor = V2_PROTO_MAJOR;
            h.protoMinor = V2_PROTO_MINOR;
            h.wantedCaps = V2_CAP_FRAMING | V2_CAP_BLOCK_CACHE | V2_CAP_TAG_RETURN_DATA | V2_CAP_ALLOW_LIST;
            enqueue_cmd(V2_HELLO, &h, sizeof(h));
            break;
        }
        case RadioLinkState::ONLINE:
            handshake_failures_ = 0;
            missed_hb_ = 0;
            last_hb_ms_ = hal_.millis();
            last_sent_auto_mode_ = false;
            if (info_.ota_supported) {
                enqueue_cmd(V2_OTA_INFO, nullptr, 0);
            }
            apply_config_to_radio();
            sync_allow_list();
            sync_all_pending();
            break;
        default:
            break;
    }
}

void V2Transport::enqueue_cmd(uint8_t type, const void *pld, size_t len,
                              const uint8_t *clear_sync_mac) {
    PendingCmd cmd;
    cmd.type = type;
    if (pld && len > 0) {
        const auto *b = static_cast<const uint8_t *>(pld);
        cmd.payload.assign(b, b + len);
    }
    if (clear_sync_mac) {
        std::memcpy(cmd.mac_for_clear, clear_sync_mac, 8);
        cmd.clear_sync_on_ack = true;
    }
    cmd_queue_.push_back(std::move(cmd));
}

void V2Transport::send_cmd_entry(PendingCmd &c, bool retransmit) {
    if (!retransmit) {
        c.seq = tx_seq_++;
        c.retries = 0;
    }
    uint8_t wire[V2_MAX_FRAME_COBS + 1];
    size_t n = v2BuildFrame(c.type, c.seq, retransmit ? V2_FLAG_RETRANSMIT : 0,
                            c.payload.empty() ? nullptr : c.payload.data(),
                            c.payload.size(), wire);
    if (n > 0) {
        hal_.uart_write(wire, n);
    }
    c.sent = true;
    c.sent_ms = hal_.millis();
}

bool V2Transport::is_ota_transfer_active() const {
    std::lock_guard<std::mutex> lock(ota_mu_);
    return ota_status_.state == TlsrOtaState::STAGED ||
           ota_status_.state == TlsrOtaState::BEGIN_SENT ||
           ota_status_.state == TlsrOtaState::STREAMING ||
           ota_status_.state == TlsrOtaState::COMMIT_SENT;
}

TlsrOtaStatus V2Transport::ota_status() const {
    std::lock_guard<std::mutex> lock(ota_mu_);
    return ota_status_;
}

bool V2Transport::start_tlsr_ota(const std::string &filepath, uint32_t total_size, uint32_t expected_crc32,
                                 uint16_t image_type, uint32_t new_file_version, bool force,
                                 std::string *err_out) {
    return start_tlsr_ota_impl(filepath, nullptr, total_size, expected_crc32, image_type, new_file_version, force, err_out);
}

bool V2Transport::start_tlsr_ota_buffer(std::shared_ptr<const PsramBuffer> ram_buf, uint32_t expected_crc32,
                                        uint16_t image_type, uint32_t new_file_version, bool force,
                                        std::string *err_out) {
    if (!ram_buf || ram_buf->empty()) {
        if (err_out) *err_out = "Empty OTA buffer";
        return false;
    }
    const uint32_t total_size = static_cast<uint32_t>(ram_buf->size());
    return start_tlsr_ota_impl("", std::move(ram_buf), total_size, expected_crc32, image_type, new_file_version, force, err_out);
}

bool V2Transport::start_tlsr_ota_impl(const std::string &filepath, std::shared_ptr<const PsramBuffer> ram_buf,
                                      uint32_t total_size, uint32_t expected_crc32, uint16_t image_type,
                                      uint32_t new_file_version, bool force, std::string *err_out) {
    std::lock_guard<std::recursive_mutex> cmd_lock(cmd_mu_);
    std::lock_guard<std::mutex> lock(ota_mu_);
    if (state_ != RadioLinkState::ONLINE) {
        if (err_out) *err_out = "TLSR radio is offline";
        return false;
    }
    if (!info_.ota_supported) {
        if (err_out) *err_out = "TLSR firmware does not support UART OTA";
        return false;
    }
    if (ota_status_.state == TlsrOtaState::STAGED ||
        ota_status_.state == TlsrOtaState::BEGIN_SENT ||
        ota_status_.state == TlsrOtaState::STREAMING ||
        ota_status_.state == TlsrOtaState::COMMIT_SENT ||
        ota_status_.state == TlsrOtaState::WAIT_REBOOT) {
        if (err_out) *err_out = "TLSR OTA already in progress";
        return false;
    }

    ota_file_path_ = filepath;
    ota_ram_buf_ = std::move(ram_buf);
    ota_expected_crc_ = expected_crc32;
    ota_image_type_ = image_type;
    ota_force_ = force;
    ota_chunk_size_ = std::min<uint16_t>(info_.ota_max_chunk ? info_.ota_max_chunk : 224, 224);
    ota_bytes_sent_ = 0;

    ota_status_.state = TlsrOtaState::STAGED;
    ota_status_.active_bank = info_.active_bank;
    ota_status_.target_bank = static_cast<uint8_t>(info_.active_bank ^ 1u);
    ota_status_.old_file_version = info_.file_version;
    ota_status_.new_file_version = new_file_version;
    ota_status_.bytes_sent = 0;
    ota_status_.total_bytes = total_size;
    ota_status_.error_msg.clear();
    return true;
}

void V2Transport::fail_ota(const std::string &msg, bool send_abort) {
    if (ota_fp_) {
        std::fclose(ota_fp_);
        ota_fp_ = nullptr;
    }
    if (!ota_file_path_.empty()) {
        std::remove(ota_file_path_.c_str());
        ota_file_path_.clear();
    }
    {
        std::lock_guard<std::mutex> lock(ota_mu_);
        ota_ram_buf_.reset();
        ota_status_.state = TlsrOtaState::ERROR;
        ota_status_.error_msg = msg;
    }
    if (send_abort && state_ == RadioLinkState::ONLINE) {
        enqueue_cmd(V2_OTA_ABORT, nullptr, 0);
    }
    if (hal_.on_log_msg) {
        hal_.on_log_msg("TLSR OTA failed: " + msg);
    }
}

void V2Transport::send_next_ota_chunk() {
    if (!ota_fp_ && !ota_ram_buf_) {
        fail_ota("OTA source closed unexpectedly", true);
        return;
    }
    uint32_t total = 0;
    {
        std::lock_guard<std::mutex> lock(ota_mu_);
        total = ota_status_.total_bytes;
    }
    const size_t rem = (ota_bytes_sent_ < total) ? static_cast<size_t>(total - ota_bytes_sent_) : 0;
    const size_t n = std::min<size_t>(ota_chunk_size_, rem);
    if (n == 0) {
        if (ota_fp_) {
            std::fclose(ota_fp_);
            ota_fp_ = nullptr;
        }
        struct tlsr_ota_commit_req creq{};
        creq.expected_crc32 = ota_expected_crc_;
        enqueue_cmd(V2_OTA_COMMIT, &creq, sizeof(creq));
        std::lock_guard<std::mutex> lock(ota_mu_);
        ota_ram_buf_.reset();
        ota_status_.state = TlsrOtaState::COMMIT_SENT;
        return;
    }
    uint8_t pkt[sizeof(struct tlsr_ota_data_req) + 224];
    auto *dr = reinterpret_cast<struct tlsr_ota_data_req *>(pkt);
    dr->offset = ota_bytes_sent_;
    if (ota_ram_buf_) {
        if (ota_bytes_sent_ + n > ota_ram_buf_->size()) {
            fail_ota("PSRAM bounds error during OTA", true);
            return;
        }
        std::memcpy(dr->bytes, ota_ram_buf_->data() + ota_bytes_sent_, n);
    } else if (std::fseek(ota_fp_, static_cast<long>(ota_bytes_sent_), SEEK_SET) != 0 ||
               std::fread(dr->bytes, 1, n, ota_fp_) != n) {
        fail_ota("SPIFFS read error during OTA", true);
        return;
    }
    enqueue_cmd(V2_OTA_DATA, pkt, sizeof(struct tlsr_ota_data_req) + n);
}

void V2Transport::apply_config_to_radio(bool force_rescan) {
    std::lock_guard<std::recursive_mutex> lock(cmd_mu_);
    if (state_ != RadioLinkState::ONLINE) return;
    const ApConfig cfg = db_.get_config();
    const uint32_t now_ms = hal_.millis ? hal_.millis() : 0u;
    const uint8_t eff_lock =
        (permit_join_active_ && permit_join_remaining_ms_locked(now_ms) > 0u) ? V2_LOCK_OFF : V2_LOCK_LOCKED;
    struct v2SetConfig sc{};
    sc.subghzChannel = V2_NO_SUBGHZ_CHANNEL;
    sc.txPowerDbm = cfg.tx_power_dbm;
    sc.flags = static_cast<uint8_t>((eff_lock << V2_CFG_LOCK_SHIFT) & V2_CFG_LOCK_MASK);
    sc.ledBrightness = cfg.led;
    sc.subghzSpeed = V2_SUBGHZ_SPEED_250K;
    if (cfg.channel == V2_CHANNEL_AUTO) {
        sc.flags |= V2_CFG_AUTO_CHANNEL;
        if (force_rescan) {
            sc.flags |= V2_CFG_FORCE_RESCAN;
            sc.channel = V2_CHANNEL_AUTO;
        } else {
            sc.channel = is_valid_oepl_channel(cfg.last_auto_channel) ? cfg.last_auto_channel : V2_CHANNEL_AUTO;
        }
        if (force_rescan || !last_sent_auto_mode_ || info_.active_channel == 0) {
            info_.active_channel = V2_CHANNEL_AUTO;
            info_.channel_scanning = true;
        }
        last_sent_auto_mode_ = true;
    } else {
        sc.channel = cfg.channel;
        info_.active_channel = cfg.channel;
        info_.channel_scanning = false;
        last_sent_auto_mode_ = false;
    }
    enqueue_cmd(V2_SET_CONFIG, &sc, sizeof(sc));
    info_.active_power_dbm = cfg.tx_power_dbm;
}

void V2Transport::trigger_channel_rescan() {
    bool notify = false;
    {
        std::lock_guard<std::recursive_mutex> lock(cmd_mu_);
        ApConfig cfg = db_.get_config();
        if (cfg.channel != V2_CHANNEL_AUTO) {
            return;
        }
        cfg.last_auto_channel = 0;
        db_.set_config(cfg);
        info_.active_channel = V2_CHANNEL_AUTO;
        info_.channel_scanning = true;
        apply_config_to_radio(true);
        notify = true;
    }
    if (notify && hal_.on_channel_changed) {
        hal_.on_channel_changed(V2_CHANNEL_AUTO, true);
    }
}

uint32_t V2Transport::permit_join_remaining_ms_locked(uint32_t now_ms) const {
    if (!permit_join_active_ || permit_join_duration_ms_ == 0u) return 0u;
    const uint32_t elapsed = now_ms - permit_join_start_ms_;
    return (elapsed >= permit_join_duration_ms_) ? 0u : (permit_join_duration_ms_ - elapsed);
}

void V2Transport::set_permit_join(bool enable, uint32_t duration_sec) {
    bool active = false;
    uint32_t rem_s = 0u;
    {
        std::lock_guard<std::recursive_mutex> lock(cmd_mu_);
        const uint32_t now_ms = hal_.millis ? hal_.millis() : 0u;
        if (enable && duration_sec > 0u) {
            if (duration_sec > kMaxPermitJoinSec) duration_sec = kMaxPermitJoinSec;
            permit_join_active_ = true;
            permit_join_start_ms_ = now_ms;
            permit_join_duration_ms_ = duration_sec * 1000u;
            active = true;
            rem_s = duration_sec;
        } else {
            permit_join_active_ = false;
            permit_join_duration_ms_ = 0u;
            active = false;
            rem_s = 0u;
        }
        apply_config_to_radio();
    }
    if (hal_.on_log_msg) {
        if (active) {
            char msg[64];
            std::snprintf(msg, sizeof(msg), "Permit Join enabled for %us", (unsigned)rem_s);
            hal_.on_log_msg(msg);
        } else {
            hal_.on_log_msg("Permit Join disabled — AP locked");
        }
    }
    if (hal_.on_permit_join_changed) {
        hal_.on_permit_join_changed(active, rem_s);
    }
}

bool V2Transport::is_permit_join_active() const {
    std::lock_guard<std::recursive_mutex> lock(cmd_mu_);
    const uint32_t now_ms = hal_.millis ? hal_.millis() : 0u;
    return permit_join_active_ && permit_join_remaining_ms_locked(now_ms) > 0u;
}

uint32_t V2Transport::permit_join_remaining_sec() const {
    std::lock_guard<std::recursive_mutex> lock(cmd_mu_);
    const uint32_t now_ms = hal_.millis ? hal_.millis() : 0u;
    const uint32_t rem_ms = permit_join_remaining_ms_locked(now_ms);
    return (rem_ms == 0u) ? 0u : ((rem_ms + 999u) / 1000u);
}

void V2Transport::allow_add(const uint8_t mac[8]) {
    std::lock_guard<std::recursive_mutex> lock(cmd_mu_);
    if (state_ != RadioLinkState::ONLINE || !mac) return;
    enqueue_cmd(V2_ALLOW_ADD, mac, 8);
}

void V2Transport::allow_remove(const uint8_t mac[8]) {
    std::lock_guard<std::recursive_mutex> lock(cmd_mu_);
    if (state_ != RadioLinkState::ONLINE || !mac) return;
    enqueue_cmd(V2_ALLOW_REMOVE, mac, 8);
}

void V2Transport::sync_allow_list() {
    if (state_ != RadioLinkState::ONLINE) return;
    enqueue_cmd(V2_ALLOW_CLEAR, nullptr, 0);
    const auto tags = db_.snapshot_tags();
    std::vector<uint8_t> batch;
    for (const auto &t : tags) {
        batch.insert(batch.end(), t.mac, t.mac + 8);
        if (batch.size() >= V2_ALLOW_MAX_MACS * 8) {
            enqueue_cmd(V2_ALLOW_ADD, batch.data(), batch.size());
            batch.clear();
        }
    }
    if (!batch.empty()) {
        enqueue_cmd(V2_ALLOW_ADD, batch.data(), batch.size());
    }
}

static uint16_t encode_next_checkin_word(const TagRecord &rec, uint16_t max_sleep) {
    const uint32_t custom_sec = rec.pull_interval_sec;
    if (custom_sec == 0 && max_sleep == 0) {
        return 0;
    }
    if (custom_sec > 0) {
        if (custom_sec <= 32767u) {
            return static_cast<uint16_t>(0x8000u | custom_sec);
        }
        uint32_t mins = (custom_sec + 59u) / 60u;
        if (mins > 1440u) mins = 1440u;
        return static_cast<uint16_t>(mins);
    }
    return static_cast<uint16_t>(1u + max_sleep);
}

void V2Transport::send_pending(const TagRecord &rec) {
    std::lock_guard<std::recursive_mutex> lock(cmd_mu_);
    if (state_ != RadioLinkState::ONLINE || !rec.has_pending) return;
    struct v2SetPending sp{};
    std::memcpy(sp.mac, rec.mac, 8);
    sp.dataVer = rec.pending_ver;
    sp.dataSize = rec.pending_size;
    sp.dataType = rec.pending_datatype;
    sp.dataTypeArg = rec.pending_lut;
    sp.nextCheckin = rec.pending_next_checkin_override
                         ? rec.pending_next_checkin_override
                         : encode_next_checkin_word(rec, db_.get_config().max_sleep);
    sp.ttlMin = rec.pending_ttl_min > 0 ? rec.pending_ttl_min : 10;

    const size_t total_cache_blocks = info_.cache_kb / 4u;
    const size_t free_kb = (info_.cache_kb > info_.cache_used_kb) ? (info_.cache_kb - info_.cache_used_kb) : 0;
    const size_t num_blocks = (rec.pending_size + OEPL_BLOCK_DATA_SIZE - 1u) / OEPL_BLOCK_DATA_SIZE;
    size_t preload_blocks = 0;
    if (rec.pending_size > 0 && total_cache_blocks > 0) {
        if (rec.pending_size <= free_kb * 1024u) {
            preload_blocks = num_blocks;
        } else if (total_cache_blocks >= 2u) {
            preload_blocks = std::min<size_t>(num_blocks, kPreloadLargeBlocks);
        }
    }
    sp.flags = (preload_blocks > 0) ? V2_PENDING_DATA_FOLLOWS : 0;
    enqueue_cmd(V2_SET_PENDING, &sp, sizeof(sp), rec.mac);
    for (size_t b = 0; b < preload_blocks; b++) {
        send_block_chunks(rec.mac, rec.pending_ver, static_cast<uint8_t>(b), false);
    }
}

void V2Transport::send_cancel_pending(const uint8_t mac[8]) {
    std::lock_guard<std::recursive_mutex> lock(cmd_mu_);
    if (state_ != RadioLinkState::ONLINE) return;
    TagRecord rec;
    if (db_.get_tag(mac, &rec) && rec.has_pending) {
        shadow_cache_drop_ver(rec.pending_ver);
    }
    struct v2CancelPending cp{};
    std::memcpy(cp.mac, mac, 8);
    enqueue_cmd(V2_CANCEL_PENDING, &cp, sizeof(cp));
}

bool V2Transport::is_block_likely_cached(uint64_t ver, uint8_t block_id) const {
    for (const auto &entry : radio_cache_shadow_) {
        if (entry.first == ver && entry.second == block_id) {
            return true;
        }
    }
    return false;
}

void V2Transport::shadow_cache_touch(uint64_t ver, uint8_t block_id) {
    const size_t cap = info_.cache_kb / 4u;
    if (cap == 0 || ver == 0) return;
    for (auto it = radio_cache_shadow_.begin(); it != radio_cache_shadow_.end(); ++it) {
        if (it->first == ver && it->second == block_id) {
            radio_cache_shadow_.erase(it);
            break;
        }
    }
    radio_cache_shadow_.emplace_back(ver, block_id);
    while (radio_cache_shadow_.size() > cap) {
        radio_cache_shadow_.pop_front();
    }
}

void V2Transport::shadow_cache_drop_block(uint64_t ver, uint8_t block_id) {
    for (auto it = radio_cache_shadow_.begin(); it != radio_cache_shadow_.end(); ++it) {
        if (it->first == ver && it->second == block_id) {
            radio_cache_shadow_.erase(it);
            return;
        }
    }
}

void V2Transport::shadow_cache_drop_ver(uint64_t ver) {
    if (ver == 0) return;
    for (auto it = radio_cache_shadow_.begin(); it != radio_cache_shadow_.end(); ) {
        if (it->first == ver) {
            it = radio_cache_shadow_.erase(it);
        } else {
            ++it;
        }
    }
}

void V2Transport::sync_tag_sleep_policy(const TagRecord &rec) {
    std::lock_guard<std::recursive_mutex> lock(cmd_mu_);
    if (state_ != RadioLinkState::ONLINE || rec.has_pending) return;
    const uint32_t custom_sec = rec.pull_interval_sec;
    const uint16_t max_sleep = db_.get_config().max_sleep;
    const uint16_t next_checkin = encode_next_checkin_word(rec, max_sleep);
    if (next_checkin == 0) {
        send_cancel_pending(rec.mac);
        return;
    }
    const uint32_t eff_sec = (custom_sec > 0) ? custom_sec : static_cast<uint32_t>(1u + max_sleep) * 60u;
    struct v2SetPending sp{};
    std::memcpy(sp.mac, rec.mac, 8);
    sp.dataType = DATATYPE_NOUPDATE;
    sp.nextCheckin = next_checkin;
    uint32_t ttl_m = ((eff_sec + 59u) / 60u) + 15u;
    if (ttl_m < 10u) ttl_m = 10u;
    if (ttl_m > 1440u) ttl_m = 1440u;
    sp.ttlMin = static_cast<uint16_t>(ttl_m);
    enqueue_cmd(V2_SET_PENDING, &sp, sizeof(sp));
}

void V2Transport::sync_all_sleep_policies() {
    std::lock_guard<std::recursive_mutex> lock(cmd_mu_);
    if (state_ != RadioLinkState::ONLINE) return;
    const auto tags = db_.snapshot_tags();
    for (const auto &t : tags) {
        if (!t.has_pending) {
            sync_tag_sleep_policy(t);
        }
    }
}

void V2Transport::sync_post_xfer(const uint8_t mac[8]) {
    TagRecord updated;
    if (db_.sync_tag_tx_power(mac, false)) {
        if (db_.get_tag(mac, &updated) && updated.has_pending) {
            send_pending(updated);
        }
    } else if (db_.get_tag(mac, &updated) && !updated.has_pending &&
               (updated.pull_interval_sec > 0 || db_.get_config().max_sleep > 0)) {
        sync_tag_sleep_policy(updated);
    }
}

void V2Transport::sync_all_pending() {
    const auto tags = db_.snapshot_tags();
    const uint16_t max_sleep = db_.get_config().max_sleep;
    for (const auto &t : tags) {
        if (t.has_pending) {
            send_pending(t);
        } else if (t.pull_interval_sec > 0 || max_sleep > 0) {
            sync_tag_sleep_policy(t);
        }
    }
}

void V2Transport::send_block_chunks(const uint8_t mac[8], uint64_t ver, uint8_t block_id, bool urgent) {
    std::vector<uint8_t> block;
    if (!db_.read_pending_block(mac, ver, block_id, &block)) {
        if (urgent) {
            send_cancel_pending(mac);
            db_.clear_pending(mac);
        }
        return;
    }
    TagRecord rec;
    uint32_t total_size = static_cast<uint32_t>(block.size());
    if (db_.get_tag(mac, &rec) && rec.has_pending && rec.pending_ver == ver) {
        total_size = rec.pending_size;
    }

    const uint32_t base_off = static_cast<uint32_t>(block_id) * OEPL_BLOCK_DATA_SIZE;
    uint8_t chunk_pkt[sizeof(struct v2DataChunk) + V2_CHUNK_MAX];
    std::vector<PendingCmd> chunks;
    chunks.reserve((block.size() + V2_CHUNK_MAX - 1u) / V2_CHUNK_MAX);
    for (size_t pos = 0; pos < block.size(); pos += V2_CHUNK_MAX) {
        const size_t n = std::min<size_t>(V2_CHUNK_MAX, block.size() - pos);
        auto *dc = reinterpret_cast<struct v2DataChunk *>(chunk_pkt);
        dc->dataVer = ver;
        dc->offset = base_off + static_cast<uint32_t>(pos);
        dc->totalSize = total_size;
        std::memcpy(dc->bytes, block.data() + pos, n);
        PendingCmd cmd;
        cmd.type = V2_DATA_CHUNK;
        cmd.payload.assign(chunk_pkt, chunk_pkt + sizeof(struct v2DataChunk) + n);
        chunks.push_back(std::move(cmd));
    }

    if (urgent) {
        size_t ins = 0;
        while (ins < cmd_queue_.size() && cmd_queue_[ins].sent) {
            ins++;
        }
        cmd_queue_.insert(cmd_queue_.begin() + static_cast<long>(ins),
                          std::make_move_iterator(chunks.begin()),
                          std::make_move_iterator(chunks.end()));
    } else {
        for (auto &c : chunks) {
            cmd_queue_.push_back(std::move(c));
        }
    }
    shadow_cache_touch(ver, block_id);
}

void V2Transport::prefetch_blocks(const uint8_t mac[8], uint64_t ver, uint8_t start_block, uint8_t count) {
    if (ver == 0 || count == 0 || info_.cache_kb < 8u || is_ota_transfer_active()) {
        return;
    }
    TagRecord rec;
    if (!db_.get_tag(mac, &rec) || !rec.has_pending || rec.pending_ver != ver || rec.pending_size == 0) {
        return;
    }
    const size_t num_blocks = (rec.pending_size + OEPL_BLOCK_DATA_SIZE - 1u) / OEPL_BLOCK_DATA_SIZE;
    const size_t end_block = std::min<size_t>(num_blocks, static_cast<size_t>(start_block) + count);
    for (size_t b = start_block; b < end_block; b++) {
        const uint8_t bid = static_cast<uint8_t>(b);
        if (!is_block_likely_cached(ver, bid)) {
            send_block_chunks(mac, ver, bid, false);
        }
    }
}

void V2Transport::handle_ascii_bytes(const uint8_t *buf, size_t n) {
    ascii_acc_.append(reinterpret_cast<const char *>(buf), n);
    if (ascii_acc_.size() > 256) {
        ascii_acc_.erase(0, ascii_acc_.size() - 256);
    }

    if (state_ == RadioLinkState::ASCII_RDY) {
        if (ascii_acc_.find("ACK>") != std::string::npos || ascii_acc_.find("RDY>") != std::string::npos) {
            enter_state(RadioLinkState::ASCII_NFO);
        }
    } else if (state_ == RadioLinkState::ASCII_NFO) {
        if (ascii_acc_.find("CAP>") != std::string::npos && ascii_acc_.size() >= ascii_acc_.find("CAP>") + 8) {
            enter_state(RadioLinkState::ASCII_FRM1);
        }
    } else if (state_ == RadioLinkState::ASCII_FRM1) {
        if (ascii_acc_.find("ACK>") != std::string::npos) {
            enter_state(RadioLinkState::V2_HELLO_WAIT);
        }
    }
}

void V2Transport::handle_radio_event(const struct v2Header *h, const uint8_t *pld, size_t len) {
    // Always ACK immediately unless duplicate
    uint8_t ack_wire[V2_MAX_FRAME_COBS + 1];
    size_t ack_len = v2BuildFrame(V2_ACK, h->seq, V2_FLAG_RESPONSE, nullptr, 0, ack_wire);
    if (ack_len > 0) hal_.uart_write(ack_wire, ack_len);

    if (static_cast<int>(h->seq) == last_ev_seq_) {
        return;  // duplicate retransmission from radio
    }
    last_ev_seq_ = h->seq;

    switch (h->type) {
        case V2_CHECKIN: {
            if (len < sizeof(struct v2Checkin)) break;
            const auto *ci = reinterpret_cast<const struct v2Checkin *>(pld);
            struct oepl_avail_data_req adr{};
            std::memcpy(&adr, ci->adr, sizeof(adr));
            TagRecord rec;
            const uint32_t now_epoch = hal_.epoch_sec ? hal_.epoch_sec() : (hal_.millis() / 1000u);
            const bool is_new = db_.upsert_from_checkin(
                ci->mac, adr, ci->rssi, ci->lqi, now_epoch, ci->kind == V2_CHECKIN_SHORT, &rec);
            if (is_new) {
                enqueue_cmd(V2_ALLOW_ADD, ci->mac, 8);
            }
            if (!rec.has_pending && db_.sync_tag_tx_power(ci->mac, false)) {
                db_.get_tag(ci->mac, &rec);
            }
            if (rec.has_pending && ci->answeredType == DATATYPE_NOUPDATE) {
                // If radio already holds this pending ver and intentionally deferred it
                // (answeredVer == rec.pending_ver while another tag is downloading), do not
                // re-send V2_SET_PENDING or preload blocks into the busy radio cache.
                if (ci->answeredVer != rec.pending_ver) {
                    send_pending(rec);
                }
            } else if (!rec.has_pending && ci->answeredType == DATATYPE_NOUPDATE &&
                       (rec.pull_interval_sec > 0 || db_.get_config().max_sleep > 0)) {
                sync_tag_sleep_policy(rec);
            } else if (ci->answeredVer != 0 && ci->answeredType != DATATYPE_NOUPDATE &&
                       ci->answeredType != DATATYPE_COMMAND_DATA) {
                // Ensure initial blocks are warm in radio cache while tag prepares flash
                prefetch_blocks(ci->mac, ci->answeredVer, 0, kPreloadLargeBlocks);
            }
            if (hal_.on_tag_updated) hal_.on_tag_updated(ci->mac);
            break;
        }
        case V2_DATA_NEEDED: {
            if (len < sizeof(struct v2DataNeeded)) break;
            last_transfer_activity_ms_.store(hal_.millis());
            const auto *dn = reinterpret_cast<const struct v2DataNeeded *>(pld);
            shadow_cache_drop_block(dn->dataVer, dn->blockId);
            send_block_chunks(dn->mac, dn->dataVer, dn->blockId, true);
            prefetch_blocks(dn->mac, dn->dataVer, static_cast<uint8_t>(dn->blockId + 1u), kPrefetchAheadBlocks);
            if (hal_.on_log_msg) {
                char msg[96];
                std::snprintf(msg, sizeof(msg), "%s block request block %u",
                              mac_to_str(dn->mac).c_str(), dn->blockId);
                hal_.on_log_msg(msg);
            }
            break;
        }
        case V2_BLOCK_SERVED: {
            if (len < sizeof(struct v2BlockServed)) break;
            last_transfer_activity_ms_.store(hal_.millis());
            const auto *bs = reinterpret_cast<const struct v2BlockServed *>(pld);
            shadow_cache_touch(bs->dataVer, bs->blockId);
            db_.record_block_served(bs->mac, bs->dataVer, bs->blockId, bs->partsRequested, bs->framesSent);
            prefetch_blocks(bs->mac, bs->dataVer, static_cast<uint8_t>(bs->blockId + 1u), kPrefetchAheadBlocks);
            if (hal_.on_log_msg) {
                char msg[112];
                std::snprintf(msg, sizeof(msg), "%s block served block %u (%u parts, %u frames, late %dms)",
                              mac_to_str(bs->mac).c_str(), bs->blockId, bs->partsRequested,
                              bs->framesSent, bs->lateMs);
                hal_.on_log_msg(msg);
            }
            break;
        }
        case V2_XFER_COMPLETE: {
            if (len < sizeof(struct v2XferEnd)) break;
            const auto *xe = reinterpret_cast<const struct v2XferEnd *>(pld);
            shadow_cache_drop_ver(xe->dataVer);
            const uint32_t now_epoch = hal_.epoch_sec ? hal_.epoch_sec() : (hal_.millis() / 1000u);
            db_.mark_xfer_complete(xe->mac, xe->dataVer, now_epoch);
            sync_post_xfer(xe->mac);
            if (hal_.on_log_msg) {
                hal_.on_log_msg(mac_to_str(xe->mac) + " reports xfer complete");
            }
            if (hal_.on_tag_updated) hal_.on_tag_updated(xe->mac);
            break;
        }
        case V2_XFER_TIMEOUT: {
            if (len < sizeof(struct v2XferEnd)) break;
            const auto *xe = reinterpret_cast<const struct v2XferEnd *>(pld);
            shadow_cache_drop_ver(xe->dataVer);
            db_.mark_xfer_timeout(xe->mac, xe->dataVer);
            sync_post_xfer(xe->mac);
            if (hal_.on_tag_updated) hal_.on_tag_updated(xe->mac);
            break;
        }
        case V2_TAG_RETURN_DATA: {
            if (len < sizeof(struct v2TagReturnData) + OEPL_TAG_RETURN_HDR_SIZE) break;
            const auto *ev = reinterpret_cast<const struct v2TagReturnData *>(pld);
            const auto *trd = reinterpret_cast<const struct oepl_tag_return_data *>(ev->data);
            size_t data_len = len - sizeof(struct v2TagReturnData) - OEPL_TAG_RETURN_HDR_SIZE;
            if (data_len > OEPL_TAG_RETURN_DATA_SIZE) data_len = OEPL_TAG_RETURN_DATA_SIZE;
            const uint32_t now_ms = hal_.millis ? hal_.millis() : 0u;
            const uint32_t now_epoch = hal_.epoch_sec ? hal_.epoch_sec() : (now_ms / 1000u);
            std::string ws_json;
            db_.record_tag_return(ev->mac, ev->rssi, ev->lqi, trd->dataVer, trd->dataType,
                                  trd->partId, trd->data, data_len, now_epoch, now_ms,
                                  hal_.on_tag_return_json ? &ws_json : nullptr);
            if (hal_.on_tag_return_json && !ws_json.empty()) {
                hal_.on_tag_return_json(ws_json);
            }
            break;
        }
        default:
            break;
    }
}

void V2Transport::handle_v2_frame(const uint8_t *raw, size_t raw_len) {
    const auto *h = reinterpret_cast<const struct v2Header *>(raw);
    const uint8_t *pld = raw + sizeof(struct v2Header);
    const size_t len = raw_len - sizeof(struct v2Header) - 2;

    if ((h->flags & V2_FLAG_RESPONSE) == 0) {
        handle_radio_event(h, pld, len);
        return;
    }

    size_t match_idx = cmd_queue_.size();
    for (size_t i = 0; i < cmd_queue_.size() && cmd_queue_[i].sent; i++) {
        if (cmd_queue_[i].seq == h->seq) {
            match_idx = i;
            break;
        }
    }
    if (match_idx == cmd_queue_.size()) {
        return;
    }

    const PendingCmd done = std::move(cmd_queue_[match_idx]);
    cmd_queue_.erase(cmd_queue_.begin() + static_cast<long>(match_idx));

    if (done.clear_sync_on_ack && h->type == V2_ACK) {
        db_.clear_radio_sync_flag(done.mac_for_clear);
    }

    if (h->type == V2_HELLO_REPLY && len >= sizeof(struct v2HelloReply)) {
        const auto *hr = reinterpret_cast<const struct v2HelloReply *>(pld);
        if (hr->protoMajor == V2_PROTO_MAJOR) {
            info_.hw_type = hr->hwType;
            info_.fw_version = hr->fwVersion;
            std::memcpy(info_.mac, hr->mac, 8);
            info_.cache_kb = hr->cacheKb;
            info_.pending_slots = hr->pendingSlots;
            info_.ota_supported = (hr->caps & V2_CAP_OTA) != 0;
            enter_state(RadioLinkState::ONLINE);
        }
    } else if (h->type == V2_STATUS && len >= sizeof(struct v2Status)) {
        const auto *st = reinterpret_cast<const struct v2Status *>(pld);
        missed_hb_ = 0;
        const uint8_t prev_ch = info_.active_channel;
        const bool prev_scan = info_.channel_scanning;
        ApConfig cfg = db_.get_config();
        info_.active_channel = st->channel;
        info_.channel_scanning = (cfg.channel == V2_CHANNEL_AUTO && st->channel == V2_CHANNEL_AUTO);
        if (cfg.channel == V2_CHANNEL_AUTO && is_valid_oepl_channel(st->channel) &&
            cfg.last_auto_channel != st->channel) {
            cfg.last_auto_channel = st->channel;
            db_.set_config(cfg);
        }
        info_.active_power_dbm = st->txPowerDbm;
        info_.cache_used_kb = st->cacheUsedKb;
        info_.rx_frames = st->rxFrames;
        info_.tx_frames = st->txFrames;
        info_.serial_crc_errors = st->serialCrcErrors;
        if ((prev_ch != info_.active_channel || prev_scan != info_.channel_scanning) && hal_.on_channel_changed) {
            hal_.on_channel_changed(info_.active_channel, info_.channel_scanning);
        }
    } else if (h->type == V2_OTA_INFO_REPLY && len >= sizeof(struct tlsr_ota_info_resp)) {
        const auto *ir = reinterpret_cast<const struct tlsr_ota_info_resp *>(pld);
        info_.ota_supported = true;
        info_.active_bank = ir->active_bank;
        info_.file_version = ir->active_file_version;
        info_.ota_max_chunk = ir->max_chunk_size ? ir->max_chunk_size : 224;
        info_.ota_max_size = ir->max_image_size ? ir->max_image_size : TLSR_OTA_MAX_IMAGE_SIZE;
        bool check_wait = false;
        uint8_t expect_bank = 0;
        {
            std::lock_guard<std::mutex> lock(ota_mu_);
            if (ota_status_.state == TlsrOtaState::WAIT_REBOOT) {
                check_wait = true;
                expect_bank = ota_status_.target_bank;
            }
        }
        if (check_wait) {
            if (!ota_file_path_.empty()) {
                std::remove(ota_file_path_.c_str());
            }
            if (ir->active_bank == expect_bank) {
                std::lock_guard<std::mutex> lock(ota_mu_);
                ota_status_.active_bank = ir->active_bank;
                ota_status_.old_file_version = ir->active_file_version;
                ota_status_.state = TlsrOtaState::DONE;
            } else {
                fail_ota("TLSR rebooted on old bank (bank did not switch)", false);
            }
        }
    } else if (h->type == V2_OTA_BEGIN_REPLY && len >= sizeof(struct tlsr_ota_begin_resp)) {
        const auto *br = reinterpret_cast<const struct tlsr_ota_begin_resp *>(pld);
        if (ota_status().state == TlsrOtaState::BEGIN_SENT) {
            if (br->status != TLSR_OTA_OK) {
                char msg[64];
                std::snprintf(msg, sizeof(msg), "TLSR rejected OTA begin (status=%u)", br->status);
                fail_ota(msg, false);
            } else {
                {
                    std::lock_guard<std::mutex> lock(ota_mu_);
                    ota_status_.target_bank = br->target_bank;
                    ota_chunk_size_ = std::min<uint16_t>(br->max_chunk_size ? br->max_chunk_size : 224, 224);
                    ota_bytes_sent_ = 0;
                    ota_status_.bytes_sent = 0;
                    ota_status_.state = TlsrOtaState::STREAMING;
                }
                send_next_ota_chunk();
            }
        }
    } else if (h->type == V2_OTA_DATA_REPLY && len >= sizeof(struct tlsr_ota_data_resp)) {
        const auto *dr = reinterpret_cast<const struct tlsr_ota_data_resp *>(pld);
        if (ota_status().state == TlsrOtaState::STREAMING) {
            if (dr->status != TLSR_OTA_OK) {
                char msg[64];
                std::snprintf(msg, sizeof(msg), "TLSR OTA data error (status=%u)", dr->status);
                fail_ota(msg, true);
            } else {
                ota_bytes_sent_ = dr->next_offset;
                {
                    std::lock_guard<std::mutex> lock(ota_mu_);
                    ota_status_.bytes_sent = dr->next_offset;
                }
                send_next_ota_chunk();
            }
        }
    } else if (h->type == V2_OTA_COMMIT_REPLY && len >= sizeof(struct tlsr_ota_commit_resp)) {
        const auto *cr = reinterpret_cast<const struct tlsr_ota_commit_resp *>(pld);
        if (ota_status().state == TlsrOtaState::COMMIT_SENT) {
            if (cr->status != TLSR_OTA_OK) {
                char msg[64];
                std::snprintf(msg, sizeof(msg), "TLSR commit failed (status=%u)", cr->status);
                fail_ota(msg, false);
            } else {
                {
                    std::lock_guard<std::mutex> lock(ota_mu_);
                    ota_status_.state = TlsrOtaState::WAIT_REBOOT;
                    ota_wait_reboot_ms_ = hal_.millis();
                }
                enter_state(RadioLinkState::ASCII_RDY);
            }
        }
    } else if (h->type == V2_NAK &&
               (done.type == V2_OTA_BEGIN || done.type == V2_OTA_DATA || done.type == V2_OTA_COMMIT)) {
        fail_ota("TLSR NAK during OTA", false);
    }
}

void V2Transport::handle_v2_bytes(const uint8_t *buf, size_t n) {
    for (size_t i = 0; i < n; i++) {
        const uint8_t c = buf[i];
        if (c != 0x00) {
            if (rx_cobs_len_ < sizeof(rx_cobs_)) {
                rx_cobs_[rx_cobs_len_++] = c;
            } else {
                rx_discard_ = true;
            }
            continue;
        }
        if (!rx_discard_ && rx_cobs_len_ > 0) {
            uint8_t raw[V2_MAX_FRAME_RAW];
            const int dec = v2CobsDecode(rx_cobs_, rx_cobs_len_, raw, sizeof(raw));
            if (dec >= 5 && v2CheckFrame(raw, dec)) {
                handle_v2_frame(raw, static_cast<size_t>(dec));
            }
        }
        rx_cobs_len_ = 0;
        rx_discard_ = false;
    }
}

void V2Transport::poll() {
    const uint32_t pump_start = hal_.millis();
    std::unique_lock<std::recursive_mutex> cmd_lock(cmd_mu_);
    const uint32_t now = hal_.millis();

    if (permit_join_active_ && permit_join_remaining_ms_locked(now) == 0u) {
        permit_join_active_ = false;
        permit_join_duration_ms_ = 0u;
        apply_config_to_radio();
        cmd_lock.unlock();
        if (hal_.on_log_msg) hal_.on_log_msg("Permit Join expired — AP locked");
        if (hal_.on_permit_join_changed) hal_.on_permit_join_changed(false, 0u);
        cmd_lock.lock();
    }

    if (state_ == RadioLinkState::POWER_CYCLE_HIGH) {
        if ((now - state_ts_ms_) >= 150) {
            enter_state(RadioLinkState::POWER_CYCLE_SETTLE);
        }
        return;
    }
    if (state_ == RadioLinkState::POWER_CYCLE_SETTLE) {
        if ((now - state_ts_ms_) >= 150) {
            enter_state(RadioLinkState::ASCII_RDY);
        }
        return;
    }

    {
        bool wait_expired = false;
        {
            std::lock_guard<std::mutex> lock(ota_mu_);
            if (ota_status_.state == TlsrOtaState::WAIT_REBOOT &&
                (now - ota_wait_reboot_ms_) >= 12000) {
                wait_expired = true;
            }
        }
        if (wait_expired) {
            fail_ota("Timeout waiting for TLSR reboot after OTA commit", false);
        }
    }

    while (true) {
        if (!cmd_lock.owns_lock()) {
            cmd_lock.lock();
        }
        const uint32_t step_now = hal_.millis();
        uint8_t rx_buf[512];
        for (int iter = 0; iter < 8; iter++) {
            const size_t n = hal_.uart_read(rx_buf, sizeof(rx_buf));
            if (n == 0) break;
            if (state_ == RadioLinkState::ASCII_RDY || state_ == RadioLinkState::ASCII_NFO ||
                state_ == RadioLinkState::ASCII_FRM1) {
                handle_ascii_bytes(rx_buf, n);
            } else {
                handle_v2_bytes(rx_buf, n);
            }
        }

        // Check ASCII handshake timeouts
        if (state_ == RadioLinkState::ASCII_RDY || state_ == RadioLinkState::ASCII_NFO ||
            state_ == RadioLinkState::ASCII_FRM1) {
            if ((step_now - state_ts_ms_) >= 400) {
                handshake_failures_++;
                if (handshake_failures_ >= 3) {
                    handshake_failures_ = 0;
                    enter_state(RadioLinkState::POWER_CYCLE_HIGH);
                } else {
                    enter_state(RadioLinkState::ASCII_RDY);
                }
            }
            return;
        }

        if (state_ == RadioLinkState::ONLINE) {
            if (ota_status().state == TlsrOtaState::STAGED && cmd_queue_.empty()) {
                if (!ota_ram_buf_) {
                    ota_fp_ = std::fopen(ota_file_path_.c_str(), "rb");
                }
                if (!ota_ram_buf_ && !ota_fp_) {
                    fail_ota("Failed to open staged firmware file", false);
                } else {
                    struct tlsr_ota_begin_req breq{};
                    {
                        std::lock_guard<std::mutex> lock(ota_mu_);
                        breq.total_size = ota_status_.total_bytes;
                        breq.expected_crc32 = ota_expected_crc_;
                        breq.image_type = ota_image_type_;
                        breq.flags = ota_force_ ? TLSR_OTA_FLAG_FORCE_TYPE : 0;
                        ota_status_.state = TlsrOtaState::BEGIN_SENT;
                    }
                    enqueue_cmd(V2_OTA_BEGIN, &breq, sizeof(breq));
                }
            }

            if (!is_ota_transfer_active()) {
                // Push any newly queued pending items from HTTP uploads
                const auto to_sync = db_.snapshot_pending_to_sync();
                for (const auto &rec : to_sync) {
                    send_pending(rec);
                    db_.clear_radio_sync_flag(rec.mac);
                }

                // Periodic heartbeat (faster 500 ms while auto-scanning for snappy lock detection)
                const uint32_t hb_period = info_.channel_scanning ? 500u : V2_HEARTBEAT_MS;
                if (cmd_queue_.empty() && (step_now - last_hb_ms_) >= hb_period) {
                    last_hb_ms_ = step_now;
                    enqueue_cmd(V2_HEARTBEAT, nullptr, 0);
                }
            }
        }

        // Drive command queue: sliding window for V2_DATA_CHUNK, strict stop-and-wait for all other commands
        if (!cmd_queue_.empty()) {
            for (size_t i = 0; i < cmd_queue_.size() && cmd_queue_[i].sent; ) {
                PendingCmd &c = cmd_queue_[i];
                const uint32_t ack_timeout =
                    (c.type >= V2_OTA_INFO && c.type <= V2_OTA_ABORT) ? V2_OTA_ACK_TIMEOUT_MS : V2_ACK_TIMEOUT_MS;
                if ((step_now - c.sent_ms) >= ack_timeout) {
                    if (c.retries < V2_RETRIES) {
                        c.retries++;
                        send_cmd_entry(c, true);
                        i++;
                    } else {
                        const uint8_t failed_type = c.type;
                        cmd_queue_.erase(cmd_queue_.begin() + static_cast<long>(i));
                        if (failed_type == V2_OTA_BEGIN || failed_type == V2_OTA_DATA || failed_type == V2_OTA_COMMIT) {
                            fail_ota("UART ACK timeout during TLSR OTA", false);
                        }
                        if (state_ == RadioLinkState::V2_HELLO_WAIT) {
                            handshake_failures_++;
                            enter_state(handshake_failures_ >= 2 ? RadioLinkState::POWER_CYCLE_HIGH : RadioLinkState::ASCII_RDY);
                            break;
                        } else {
                            missed_hb_++;
                            if (missed_hb_ >= 3) {
                                missed_hb_ = 0;
                                enter_state(RadioLinkState::ASCII_RDY);
                                break;
                            }
                        }
                    }
                } else {
                    i++;
                }
            }

            if (!cmd_queue_.empty() &&
                (state_ == RadioLinkState::V2_HELLO_WAIT || state_ == RadioLinkState::ONLINE)) {
                if (cmd_queue_.front().type != V2_DATA_CHUNK) {
                    if (!cmd_queue_.front().sent) {
                        send_cmd_entry(cmd_queue_.front(), false);
                    }
                } else {
                    const size_t limit = std::min<size_t>(cmd_queue_.size(), kChunkWindow);
                    for (size_t i = 0; i < limit; i++) {
                        if (cmd_queue_[i].type != V2_DATA_CHUNK) break;
                        if (!cmd_queue_[i].sent) {
                            send_cmd_entry(cmd_queue_[i], false);
                        }
                    }
                }
            }
        }

        // Keep pumping block chunks within the same loop() turn so 4 KB transfers finish in ~50 ms
        if (!hal_.yield_ms || state_ != RadioLinkState::ONLINE || cmd_queue_.empty() ||
            cmd_queue_.front().type != V2_DATA_CHUNK || (hal_.millis() - pump_start) >= 120) {
            break;
        }
        last_transfer_activity_ms_.store(step_now);
        if (cmd_queue_.front().sent) {
            cmd_lock.unlock();
            hal_.yield_ms();
        }
    }
}

}  // namespace oepl_ap
