#include "tag_db.h"

#include <cJSON.h>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <dirent.h>

namespace oepl_ap {

void mac_to_hex(const uint8_t mac[8], char out[17]) {
    std::snprintf(out, 17, "%02X%02X%02X%02X%02X%02X%02X%02X",
                  mac[7], mac[6], mac[5], mac[4], mac[3], mac[2], mac[1], mac[0]);
}

std::string mac_to_str(const uint8_t mac[8]) {
    char buf[17];
    mac_to_hex(mac, buf);
    return std::string(buf);
}

bool hex_to_mac(const std::string &hex, uint8_t mac[8]) {
    if (hex.size() != 12 && hex.size() != 16) {
        return false;
    }
    std::memset(mac, 0, 8);
    if (hex.size() == 12) {
        unsigned int b[6]{};
        if (std::sscanf(hex.c_str(), "%02X%02X%02X%02X%02X%02X",
                        &b[5], &b[4], &b[3], &b[2], &b[1], &b[0]) != 6 &&
            std::sscanf(hex.c_str(), "%02x%02x%02x%02x%02x%02x",
                        &b[5], &b[4], &b[3], &b[2], &b[1], &b[0]) != 6) {
            return false;
        }
        for (int i = 0; i < 6; i++) mac[i] = static_cast<uint8_t>(b[i]);
        return true;
    }
    unsigned int b[8]{};
    if (std::sscanf(hex.c_str(), "%02X%02X%02X%02X%02X%02X%02X%02X",
                    &b[7], &b[6], &b[5], &b[4], &b[3], &b[2], &b[1], &b[0]) != 8 &&
        std::sscanf(hex.c_str(), "%02x%02x%02x%02x%02x%02x%02x%02x",
                    &b[7], &b[6], &b[5], &b[4], &b[3], &b[2], &b[1], &b[0]) != 8) {
        return false;
    }
    for (int i = 0; i < 8; i++) mac[i] = static_cast<uint8_t>(b[i]);
    return true;
}

TagDB::TagDB(const std::string &storage_dir) : storage_dir_(storage_dir) {}

std::string TagDB::pending_filepath_for(const uint8_t mac[8]) const {
    return storage_dir_ + "/p_" + mac_to_str(mac) + ".raw";
}

std::string TagDB::allocate_pending_filepath(const uint8_t mac[8]) {
    (void)mac;
    const uint32_t seq = ++file_seq_;
    char buf[32];
    std::snprintf(buf, sizeof(buf), "/f_%08lX.raw", static_cast<unsigned long>(seq));
    return storage_dir_ + buf;
}

void TagDB::remove_file_quiet(const std::string &path) {
    if (!path.empty()) {
        std::remove(path.c_str());
    }
}

void TagDB::schedule_delete_locked(std::string &path) {
    if (path.empty()) return;
    std::string candidate = std::move(path);
    path.clear();
    // Keep shared SPIFFS payloads alive while any other tag still references the file
    for (const auto &t : tags_) {
        if (t.pending_file == candidate) {
            return;
        }
    }
    pending_deletes_.push_back(std::move(candidate));
}

TagRecord *TagDB::find_mut(const uint8_t mac[8]) {
    for (auto &t : tags_) {
        if (std::memcmp(t.mac, mac, 8) == 0) {
            return &t;
        }
    }
    return nullptr;
}

const TagRecord *TagDB::find_const(const uint8_t mac[8]) const {
    for (const auto &t : tags_) {
        if (std::memcmp(t.mac, mac, 8) == 0) {
            return &t;
        }
    }
    return nullptr;
}

static std::string read_whole_file(const std::string &path) {
    FILE *f = std::fopen(path.c_str(), "rb");
    if (!f) return "";
    std::fseek(f, 0, SEEK_END);
    long sz = std::ftell(f);
    if (sz <= 0 || sz > 256 * 1024) {
        std::fclose(f);
        return "";
    }
    std::fseek(f, 0, SEEK_SET);
    std::string out(static_cast<size_t>(sz), '\0');
    size_t rd = std::fread(&out[0], 1, static_cast<size_t>(sz), f);
    std::fclose(f);
    out.resize(rd);
    return out;
}

static bool write_whole_file(const std::string &path, const char *data, size_t len) {
    FILE *f = std::fopen(path.c_str(), "wb");
    if (!f) return false;
    size_t wr = std::fwrite(data, 1, len, f);
    std::fclose(f);
    return wr == len;
}

bool TagDB::load() {
    std::lock_guard<std::mutex> lock(mu_);
    // Load AP config
    {
        std::string raw = read_whole_file(storage_dir_ + "/apcfg.json");
        if (!raw.empty()) {
            cJSON *root = cJSON_Parse(raw.c_str());
            if (root) {
                const cJSON *alias = cJSON_GetObjectItemCaseSensitive(root, "alias");
                if (cJSON_IsString(alias) && alias->valuestring) {
                    std::snprintf(config_.alias, sizeof(config_.alias), "%s", alias->valuestring);
                }
                const cJSON *ch = cJSON_GetObjectItemCaseSensitive(root, "channel");
                if (cJSON_IsNumber(ch)) config_.channel = static_cast<uint8_t>(ch->valueint);
                const cJSON *lach = cJSON_GetObjectItemCaseSensitive(root, "last_auto_channel");
                if (cJSON_IsNumber(lach)) {
                    const uint8_t v = static_cast<uint8_t>(lach->valueint);
                    config_.last_auto_channel = is_valid_oepl_channel(v) ? v : 0;
                }
                const cJSON *pwr = cJSON_GetObjectItemCaseSensitive(root, "txpower");
                if (cJSON_IsNumber(pwr)) config_.tx_power_dbm = static_cast<int8_t>(pwr->valueint);
                const cJSON *tpwr = cJSON_GetObjectItemCaseSensitive(root, "tagtxpower");
                if (cJSON_IsNumber(tpwr)) config_.default_tag_tx_power_dbm = static_cast<int8_t>(tpwr->valueint);
                config_.lock = 1;  // Always boot locked regardless of legacy persisted lock value
                const cJSON *ms = cJSON_GetObjectItemCaseSensitive(root, "maxsleep");
                if (cJSON_IsNumber(ms)) config_.max_sleep = static_cast<uint16_t>(ms->valueint);
                const cJSON *ss = cJSON_GetObjectItemCaseSensitive(root, "stopsleep");
                if (cJSON_IsNumber(ss)) config_.stop_sleep = static_cast<uint8_t>(ss->valueint);
                const cJSON *pv = cJSON_GetObjectItemCaseSensitive(root, "preview");
                if (cJSON_IsNumber(pv)) config_.preview = static_cast<uint8_t>(pv->valueint);
                const cJSON *nr = cJSON_GetObjectItemCaseSensitive(root, "nightlyreboot");
                if (cJSON_IsNumber(nr)) config_.nightly_reboot = static_cast<uint8_t>(nr->valueint);
                const cJSON *ld = cJSON_GetObjectItemCaseSensitive(root, "led");
                if (cJSON_IsNumber(ld)) config_.led = static_cast<uint8_t>(ld->valueint);
                const cJSON *lg = cJSON_GetObjectItemCaseSensitive(root, "language");
                if (cJSON_IsNumber(lg)) config_.language = static_cast<uint8_t>(lg->valueint);
                cJSON_Delete(root);
            }
        }
    }

    // Load Tag DB
    {
        std::string raw = read_whole_file(storage_dir_ + "/tagDB.json");
        if (!raw.empty()) {
            cJSON *arr = cJSON_Parse(raw.c_str());
            if (cJSON_IsArray(arr)) {
                tags_.clear();
                cJSON *item = nullptr;
                cJSON_ArrayForEach(item, arr) {
                    const cJSON *mac_j = cJSON_GetObjectItemCaseSensitive(item, "mac");
                    if (!cJSON_IsString(mac_j) || !mac_j->valuestring) continue;
                    TagRecord tr;
                    if (!hex_to_mac(mac_j->valuestring, tr.mac)) continue;
                    const cJSON *hash_j = cJSON_GetObjectItemCaseSensitive(item, "hash");
                    if (cJSON_IsString(hash_j) && hash_j->valuestring && std::strlen(hash_j->valuestring) == 32) {
                        for (int i = 0; i < 16; i++) {
                            unsigned int v = 0;
                            std::sscanf(hash_j->valuestring + (i * 2), "%02x", &v);
                            tr.md5[i] = static_cast<uint8_t>(v);
                        }
                    }
                    auto get_num = [&](const char *k, double def) -> double {
                        const cJSON *o = cJSON_GetObjectItemCaseSensitive(item, k);
                        return cJSON_IsNumber(o) ? o->valuedouble : def;
                    };
                    tr.last_seen = static_cast<uint32_t>(get_num("lastseen", 0));
                    tr.next_update = static_cast<uint32_t>(get_num("nextupdate", 0));
                    tr.next_checkin = static_cast<uint32_t>(get_num("nextcheckin", 0));
                    tr.content_mode = static_cast<uint8_t>(get_num("contentMode", 0));
                    tr.lqi = static_cast<uint8_t>(get_num("LQI", 0));
                    tr.rssi = static_cast<int8_t>(get_num("RSSI", 0));
                    tr.tag_lqi = static_cast<uint8_t>(get_num("tagLQI", 0));
                    tr.tag_rssi = static_cast<int8_t>(get_num("tagRSSI", 0));
                    tr.temperature = static_cast<int8_t>(get_num("temperature", 0));
                    tr.battery_mv = static_cast<uint16_t>(get_num("batteryMv", 0));
                    tr.hw_type = static_cast<uint8_t>(get_num("hwType", 0));
                    tr.wakeup_reason = static_cast<uint8_t>(get_num("wakeupReason", 0));
                    tr.capabilities = static_cast<uint8_t>(get_num("capabilities", 0));
                    tr.rotate = static_cast<uint8_t>(get_num("rotate", 0));
                    tr.lut = static_cast<uint8_t>(get_num("lut", 1));
                    tr.invert = static_cast<uint8_t>(get_num("invert", 0));
                    tr.pull_interval_sec = static_cast<uint32_t>(get_num("pullIntervalSec", 0));
                    tr.tx_power_dbm = static_cast<int8_t>(get_num("tagTxPower", TAG_TX_POWER_AP_DEFAULT));
                    tr.reported_tx_power_dbm = static_cast<int8_t>(get_num("reportedTagTxPower", TAG_TX_POWER_UNKNOWN));
                    const cJSON *ptps = cJSON_GetObjectItemCaseSensitive(item, "pendingTxPowerSync");
                    tr.pending_tx_power_sync = cJSON_IsBool(ptps) && cJSON_IsTrue(ptps);
                    tr.update_count = static_cast<uint32_t>(get_num("updatecount", 0));
                    tr.update_last = static_cast<uint32_t>(get_num("updatelast", 0));
                    tr.current_channel = static_cast<uint8_t>(get_num("ch", 0));
                    tr.tag_sw_version = static_cast<uint16_t>(get_num("ver", 0));
                    tr.image_type = static_cast<uint16_t>(get_num("imageType", 0));
                    tr.image_datatype = static_cast<uint8_t>(get_num("imgtype", 0));
                    const cJSON *al = cJSON_GetObjectItemCaseSensitive(item, "alias");
                    if (cJSON_IsString(al) && al->valuestring) tr.alias = al->valuestring;
                    const cJSON *mc = cJSON_GetObjectItemCaseSensitive(item, "modecfgjson");
                    if (cJSON_IsString(mc) && mc->valuestring) tr.mode_config_json = mc->valuestring;
                    tags_.push_back(tr);
                }
            }
            if (arr) cJSON_Delete(arr);
        }
    }

    // Load Event History
    {
        std::string raw = read_whole_file(storage_dir_ + "/events.json");
        if (!raw.empty()) {
            cJSON *arr = cJSON_Parse(raw.c_str());
            if (cJSON_IsArray(arr)) {
                events_.clear();
                cJSON *item = nullptr;
                cJSON_ArrayForEach(item, arr) {
                    TagEvent ev;
                    const cJSON *id_j = cJSON_GetObjectItemCaseSensitive(item, "id");
                    const cJSON *ts_j = cJSON_GetObjectItemCaseSensitive(item, "ts");
                    const cJSON *sz_j = cJSON_GetObjectItemCaseSensitive(item, "bytes");
                    const cJSON *dt_j = cJSON_GetObjectItemCaseSensitive(item, "datatype");
                    const cJSON *mac_j = cJSON_GetObjectItemCaseSensitive(item, "mac");
                    const cJSON *al_j = cJSON_GetObjectItemCaseSensitive(item, "alias");
                    const cJSON *kd_j = cJSON_GetObjectItemCaseSensitive(item, "kind");
                    const cJSON *iv_j = cJSON_GetObjectItemCaseSensitive(item, "identifier");
                    const cJSON *dl_j = cJSON_GetObjectItemCaseSensitive(item, "detail");
                    ev.id = cJSON_IsNumber(id_j) ? static_cast<uint32_t>(id_j->valuedouble) : 0;
                    ev.timestamp = cJSON_IsNumber(ts_j) ? static_cast<uint32_t>(ts_j->valuedouble) : 0;
                    ev.size_bytes = cJSON_IsNumber(sz_j) ? static_cast<uint32_t>(sz_j->valuedouble) : 0;
                    ev.datatype = cJSON_IsNumber(dt_j) ? static_cast<uint8_t>(dt_j->valueint) : 0;
                    if (cJSON_IsString(mac_j) && mac_j->valuestring) ev.mac = mac_j->valuestring;
                    if (cJSON_IsString(al_j) && al_j->valuestring) ev.alias = al_j->valuestring;
                    if (cJSON_IsString(kd_j) && kd_j->valuestring) ev.kind = kd_j->valuestring;
                    if (cJSON_IsString(iv_j) && iv_j->valuestring) ev.identifier = iv_j->valuestring;
                    if (cJSON_IsString(dl_j) && dl_j->valuestring) ev.detail = dl_j->valuestring;
                    if (ev.id > next_event_id_) next_event_id_ = ev.id;
                    events_.push_back(std::move(ev));
                }
            }
            if (arr) cJSON_Delete(arr);
        }
    }
    db_dirty_ = false;
    config_dirty_ = false;
    pending_deletes_.clear();
    return true;
}

static const char *datatype_label(uint8_t dt) {
    switch (dt) {
        case DATATYPE_IMG_G5: return "G5";
        case DATATYPE_IMG_SELECTIVE_G5: return "Selective G5";
        case DATATYPE_IMG_ZLIB: return "ZLIB";
        case DATATYPE_IMG_RAW_2BPP: return "RAW 2bpp";
        case DATATYPE_IMG_RAW_1BPP: return "RAW 1bpp";
        case DATATYPE_IMG_BMP: return "BMP";
        case DATATYPE_FW_UPDATE: return "FW Update";
        case DATATYPE_COMMAND_DATA: return "Command";
        case DATATYPE_DEBUG_DATA: return "Debug";
        default: return "Data";
    }
}

static std::string event_kind_for(uint8_t dt, const char *phase) {
    const char *prefix = (dt == DATATYPE_COMMAND_DATA) ? "command_"
                         : ((dt == DATATYPE_DEBUG_DATA) ? "debug_"
                         : ((dt == DATATYPE_FW_UPDATE) ? "fw_" : "image_"));
    return std::string(prefix) + phase;
}

static const char *cmd_label(uint8_t cmd) {
    switch (cmd) {
        case CMD_DO_REBOOT: return "reboot";
        case CMD_DO_SCAN: return "scan";
        case CMD_DO_RESET_SETTINGS: return "reset_settings";
        case CMD_DO_DEEPSLEEP: return "deepsleep";
        case CMD_DO_LEDFLASH: return "led_flash";
        case CMD_ERASE_EEPROM_IMAGES: return "erase_images";
        case CMD_DO_SET_TX_POWER: return "set_tx_power";
        default: return "cmd";
    }
}

static cJSON *event_to_cjson(const TagEvent &ev) {
    cJSON *obj = cJSON_CreateObject();
    cJSON_AddNumberToObject(obj, "id", ev.id);
    cJSON_AddNumberToObject(obj, "ts", ev.timestamp);
    cJSON_AddStringToObject(obj, "mac", ev.mac.c_str());
    cJSON_AddStringToObject(obj, "alias", ev.alias.c_str());
    cJSON_AddStringToObject(obj, "kind", ev.kind.c_str());
    cJSON_AddStringToObject(obj, "identifier", ev.identifier.c_str());
    cJSON_AddNumberToObject(obj, "bytes", ev.size_bytes);
    cJSON_AddNumberToObject(obj, "datatype", ev.datatype);
    cJSON_AddStringToObject(obj, "detail", ev.detail.c_str());
    return obj;
}

static int8_t clamp_tag_tx_dbm(int8_t dbm) {
    if (dbm < OEPL_TX_POWER_MIN_DBM) return OEPL_TX_POWER_MIN_DBM;
    if (dbm > OEPL_TX_POWER_MAX_DBM) return OEPL_TX_POWER_MAX_DBM;
    return dbm;
}

static int8_t compute_effective_tag_tx_power(const TagRecord &t, const ApConfig &cfg) {
    const int8_t raw = (t.tx_power_dbm == TAG_TX_POWER_AP_DEFAULT) ? cfg.default_tag_tx_power_dbm : t.tx_power_dbm;
    return clamp_tag_tx_dbm(raw);
}

static cJSON *tag_to_cjson(const TagRecord &t, uint32_t eff_pull_sec, int8_t eff_tx_power_dbm) {
    cJSON *obj = cJSON_CreateObject();
    cJSON_AddStringToObject(obj, "mac", mac_to_str(t.mac).c_str());
    char hex[33];
    for (int i = 0; i < 16; i++) std::snprintf(hex + (i * 2), 3, "%02x", t.md5[i]);
    cJSON_AddStringToObject(obj, "hash", hex);
    cJSON_AddNumberToObject(obj, "lastseen", t.last_seen);
    cJSON_AddNumberToObject(obj, "nextupdate", t.next_update);
    cJSON_AddNumberToObject(obj, "nextcheckin", t.next_checkin);
    cJSON_AddNumberToObject(obj, "pending", t.pending_count);
    cJSON_AddNumberToObject(obj, "pendingBytes", t.has_pending ? static_cast<double>(t.pending_size) : 0.0);
    if (t.has_pending) {
        char ver_hex[17];
        std::snprintf(ver_hex, sizeof(ver_hex), "%016llx", static_cast<unsigned long long>(t.pending_ver));
        cJSON_AddStringToObject(obj, "pendingVer", ver_hex);
        cJSON_AddNumberToObject(obj, "pendingType", t.pending_datatype);
    } else {
        cJSON_AddStringToObject(obj, "pendingVer", "");
        cJSON_AddNumberToObject(obj, "pendingType", 0);
    }
    cJSON_AddStringToObject(obj, "alias", t.alias.c_str());
    cJSON_AddNumberToObject(obj, "contentMode", t.content_mode);
    cJSON_AddNumberToObject(obj, "LQI", t.lqi);
    cJSON_AddNumberToObject(obj, "RSSI", t.rssi);
    cJSON_AddNumberToObject(obj, "tagLQI", t.tag_lqi);
    cJSON_AddNumberToObject(obj, "tagRSSI", t.tag_rssi);
    cJSON_AddNumberToObject(obj, "tagTxSuccessPct", t.tag_tx_success_pct);
    int dl_pct = -1;
    if (t.dl_parts_requested > 0) {
        uint64_t pct = (static_cast<uint64_t>(t.dl_parts_delivered) * 100ULL + (t.dl_parts_requested / 2u)) /
                       t.dl_parts_requested;
        if (pct > 100ULL) pct = 100ULL;
        dl_pct = static_cast<int>(pct);
    }
    cJSON_AddNumberToObject(obj, "dlSuccessPct", dl_pct);
    cJSON_AddNumberToObject(obj, "dlPartsDelivered", static_cast<double>(t.dl_parts_delivered));
    cJSON_AddNumberToObject(obj, "dlPartsRequested", static_cast<double>(t.dl_parts_requested));
    cJSON_AddNumberToObject(obj, "dlXferOk", static_cast<double>(t.dl_xfer_ok));
    cJSON_AddNumberToObject(obj, "dlXferFail", static_cast<double>(t.dl_xfer_fail));
    cJSON_AddNumberToObject(obj, "temperature", t.temperature);
    cJSON_AddNumberToObject(obj, "batteryMv", t.battery_mv);
    cJSON_AddNumberToObject(obj, "hwType", t.hw_type);
    cJSON_AddNumberToObject(obj, "wakeupReason", t.wakeup_reason);
    cJSON_AddNumberToObject(obj, "capabilities", t.capabilities);
    cJSON_AddStringToObject(obj, "modecfgjson", t.mode_config_json.c_str());
    cJSON_AddBoolToObject(obj, "isexternal", false);
    cJSON_AddStringToObject(obj, "apip", "");
    cJSON_AddNumberToObject(obj, "rotate", t.rotate);
    cJSON_AddNumberToObject(obj, "lut", t.lut);
    cJSON_AddNumberToObject(obj, "invert", t.invert);
    cJSON_AddNumberToObject(obj, "pullIntervalSec", t.pull_interval_sec);
    cJSON_AddNumberToObject(obj, "effectivePullSec", eff_pull_sec);
    cJSON_AddNumberToObject(obj, "tagTxPower", t.tx_power_dbm);
    cJSON_AddNumberToObject(obj, "effectiveTagTxPower", eff_tx_power_dbm);
    cJSON_AddNumberToObject(obj, "reportedTagTxPower", t.reported_tx_power_dbm);
    cJSON_AddBoolToObject(obj, "pendingTxPowerSync", t.pending_tx_power_sync);
    cJSON_AddNumberToObject(obj, "updatecount", t.update_count);
    cJSON_AddNumberToObject(obj, "updatelast", t.update_last);
    cJSON_AddNumberToObject(obj, "ch", t.current_channel);
    cJSON_AddNumberToObject(obj, "ver", t.tag_sw_version);
    cJSON_AddNumberToObject(obj, "imageType", t.image_type);
    cJSON_AddNumberToObject(obj, "imgtype", t.image_datatype);
    return obj;
}

static uint32_t compute_effective_pull_sec(const TagRecord &t, const ApConfig &cfg) {
    if (t.pull_interval_sec > 0) return t.pull_interval_sec;
    return (cfg.max_sleep > 0) ? static_cast<uint32_t>(1u + cfg.max_sleep) * 60u : 40u;
}

std::string TagDB::serialize_db_locked() const {
    cJSON *arr = cJSON_CreateArray();
    for (const auto &t : tags_) {
        cJSON_AddItemToArray(arr, tag_to_cjson(t, compute_effective_pull_sec(t, config_),
                                               compute_effective_tag_tx_power(t, config_)));
    }
    char *printed = cJSON_PrintUnformatted(arr);
    cJSON_Delete(arr);
    if (!printed) return "";
    std::string out(printed);
    cJSON_free(printed);
    return out;
}

std::string TagDB::serialize_config_locked() const {
    cJSON *obj = cJSON_CreateObject();
    cJSON_AddStringToObject(obj, "alias", config_.alias);
    cJSON_AddNumberToObject(obj, "channel", config_.channel);
    cJSON_AddNumberToObject(obj, "last_auto_channel", config_.last_auto_channel);
    cJSON_AddNumberToObject(obj, "txpower", config_.tx_power_dbm);
    cJSON_AddNumberToObject(obj, "tagtxpower", config_.default_tag_tx_power_dbm);
    cJSON_AddNumberToObject(obj, "lock", 1);
    cJSON_AddNumberToObject(obj, "maxsleep", config_.max_sleep);
    cJSON_AddNumberToObject(obj, "stopsleep", config_.stop_sleep);
    cJSON_AddNumberToObject(obj, "preview", config_.preview);
    cJSON_AddNumberToObject(obj, "nightlyreboot", config_.nightly_reboot);
    cJSON_AddNumberToObject(obj, "led", config_.led);
    cJSON_AddNumberToObject(obj, "language", config_.language);
    char *printed = cJSON_PrintUnformatted(obj);
    cJSON_Delete(obj);
    if (!printed) return "";
    std::string out(printed);
    cJSON_free(printed);
    return out;
}

std::string TagDB::serialize_events_locked() const {
    cJSON *arr = cJSON_CreateArray();
    for (const auto &ev : events_) {
        cJSON_AddItemToArray(arr, event_to_cjson(ev));
    }
    char *printed = cJSON_PrintUnformatted(arr);
    cJSON_Delete(arr);
    if (!printed) return "";
    std::string out(printed);
    cJSON_free(printed);
    return out;
}

bool TagDB::save_db() {
    std::string json;
    {
        std::lock_guard<std::mutex> lock(mu_);
        json = serialize_db_locked();
        if (json.empty()) return false;
        db_dirty_ = false;
    }
    bool ok = false;
    {
        std::lock_guard<std::mutex> io_lock(io_mu_);
        ok = write_whole_file(storage_dir_ + "/tagDB.json", json.data(), json.size());
    }
    if (!ok) {
        std::lock_guard<std::mutex> lock(mu_);
        db_dirty_ = true;
    }
    return ok;
}

bool TagDB::save_config() {
    std::string json;
    {
        std::lock_guard<std::mutex> lock(mu_);
        json = serialize_config_locked();
        if (json.empty()) return false;
        config_dirty_ = false;
    }
    bool ok = false;
    {
        std::lock_guard<std::mutex> io_lock(io_mu_);
        ok = write_whole_file(storage_dir_ + "/apcfg.json", json.data(), json.size());
    }
    if (!ok) {
        std::lock_guard<std::mutex> lock(mu_);
        config_dirty_ = true;
    }
    return ok;
}

bool TagDB::save_events() {
    std::string json;
    {
        std::lock_guard<std::mutex> lock(mu_);
        json = serialize_events_locked();
    }
    if (json.empty()) return false;
    std::lock_guard<std::mutex> io_lock(io_mu_);
    return write_whole_file(storage_dir_ + "/events.json", json.data(), json.size());
}

bool TagDB::has_urgent_persistence() const {
    std::lock_guard<std::mutex> lock(mu_);
    return config_dirty_ || !pending_deletes_.empty();
}

bool TagDB::has_pending_persistence() const {
    std::lock_guard<std::mutex> lock(mu_);
    return db_dirty_ || config_dirty_ || !pending_deletes_.empty();
}

bool TagDB::flush_deferred_persistence(bool include_db) {
    std::vector<std::string> dels;
    std::string cfg_json;
    std::string db_json;
    {
        std::lock_guard<std::mutex> lock(mu_);
        dels.swap(pending_deletes_);
        if (config_dirty_) {
            cfg_json = serialize_config_locked();
            if (!cfg_json.empty()) config_dirty_ = false;
        }
        if (include_db && db_dirty_) {
            db_json = serialize_db_locked();
            if (!db_json.empty()) db_dirty_ = false;
        }
    }

    if (dels.empty() && cfg_json.empty() && db_json.empty()) {
        return true;
    }

    bool cfg_ok = true;
    bool db_ok = true;
    {
        std::lock_guard<std::mutex> io_lock(io_mu_);
        for (const auto &p : dels) {
            remove_file_quiet(p);
        }
        if (!cfg_json.empty()) {
            cfg_ok = write_whole_file(storage_dir_ + "/apcfg.json", cfg_json.data(), cfg_json.size());
        }
        if (!db_json.empty()) {
            db_ok = write_whole_file(storage_dir_ + "/tagDB.json", db_json.data(), db_json.size());
        }
    }

    if (!cfg_ok || !db_ok) {
        std::lock_guard<std::mutex> lock(mu_);
        if (!cfg_ok) config_dirty_ = true;
        if (!db_ok) db_dirty_ = true;
        return false;
    }
    return true;
}

static bool is_transient_storage_name(const char *name) {
    if (!name || name[0] == '\0') return false;
    if (std::strcmp(name, "tlsr_ota.bin") == 0) return true;
    if (std::strncmp(name, "tmp", 3) == 0) return true;
    const size_t len = std::strlen(name);
    if (len > 4 && std::strcmp(name + len - 4, ".raw") == 0 &&
        (name[0] == 'p' || name[0] == 'f') && name[1] == '_') {
        return true;
    }
    return false;
}

void TagDB::cleanup_orphan_files() {
    std::lock_guard<std::mutex> io_lock(io_mu_);
    DIR *dir = opendir(storage_dir_.c_str());
    if (!dir) return;
    std::vector<std::string> victims;
    while (struct dirent *ent = readdir(dir)) {
        const char *slash = std::strrchr(ent->d_name, '/');
        const char *base = slash ? (slash + 1) : ent->d_name;
        if (is_transient_storage_name(base)) {
            victims.push_back(storage_dir_ + "/" + base);
        }
    }
    closedir(dir);
    for (const auto &v : victims) {
        remove_file_quiet(v);
    }
}

ApConfig TagDB::get_config() const {
    std::lock_guard<std::mutex> lock(mu_);
    return config_;
}

void TagDB::set_config(const ApConfig &cfg) {
    std::lock_guard<std::mutex> lock(mu_);
    config_ = cfg;
    config_.lock = 1;
    config_.default_tag_tx_power_dbm = clamp_tag_tx_dbm(config_.default_tag_tx_power_dbm);
    config_dirty_ = true;
}

bool TagDB::upsert_from_checkin(const uint8_t mac[8], const struct oepl_avail_data_req &adr,
                                 int8_t rssi, uint8_t lqi, uint32_t now_epoch, bool is_short,
                                 TagRecord *out_copy) {
    std::lock_guard<std::mutex> lock(mu_);
    bool is_new = false;
    TagRecord *t = find_mut(mac);
    if (!t) {
        tags_.emplace_back();
        t = &tags_.back();
        std::memcpy(t->mac, mac, 8);
        is_new = true;
    }
    bool persistent_changed = is_new;
    t->last_seen = now_epoch;
    t->rssi = rssi;
    t->lqi = lqi;
    // A fresh check-in ends any abandoned in-flight block burst accounting
    t->dl_active_ver = 0;
    t->dl_active_block = -1;
    t->dl_active_last_parts = 0;
    if (!is_short) {
        t->tag_rssi = adr.lastPacketRSSI;
        t->tag_lqi = adr.lastPacketLQI;
        t->temperature = adr.temperature;
        t->battery_mv = adr.batteryMv;
        if (t->hw_type != adr.hwType) {
            t->hw_type = adr.hwType;
            persistent_changed = true;
        }
        t->wakeup_reason = adr.wakeupReason;
        if (t->capabilities != adr.capabilities) {
            t->capabilities = adr.capabilities;
            persistent_changed = true;
        }
        if (adr.tagSoftwareVersion != 0 && t->tag_sw_version != adr.tagSoftwareVersion) {
            t->tag_sw_version = adr.tagSoftwareVersion;
            persistent_changed = true;
        }
        if (adr.currentChannel != 0 && t->current_channel != adr.currentChannel) {
            t->current_channel = adr.currentChannel;
            persistent_changed = true;
        }
        if (adr.reserved[0] >= (OEPL_ADR_TX_POWER_OFFSET + OEPL_TX_POWER_MIN_DBM) &&
            adr.reserved[0] <= (OEPL_ADR_TX_POWER_OFFSET + OEPL_TX_POWER_MAX_DBM)) {
            const int8_t rep = static_cast<int8_t>(static_cast<int>(adr.reserved[0]) - OEPL_ADR_TX_POWER_OFFSET);
            if (t->reported_tx_power_dbm != rep) {
                t->reported_tx_power_dbm = rep;
                persistent_changed = true;
            }
        }
        if (adr.reserved[1] >= OEPL_ADR_TX_SUCCESS_OFFSET &&
            adr.reserved[1] <= (OEPL_ADR_TX_SUCCESS_OFFSET + 100u)) {
            t->tag_tx_success_pct = static_cast<int8_t>(adr.reserved[1] - OEPL_ADR_TX_SUCCESS_OFFSET);
        } else {
            t->tag_tx_success_pct = -1;
        }
        const uint16_t rep_img =
            static_cast<uint16_t>(adr.reserved[OEPL_ADR_IMAGE_TYPE_LO_IDX]) |
            (static_cast<uint16_t>(adr.reserved[OEPL_ADR_IMAGE_TYPE_HI_IDX]) << 8);
        if ((rep_img >> 8) == 0x02U && (rep_img & 0xFFU) != 0x00U && rep_img != 0x02F8U) {
            if (t->image_type != rep_img) {
                t->image_type = rep_img;
                persistent_changed = true;
            }
        }
    }
    t->next_checkin = now_epoch + compute_effective_pull_sec(*t, config_);
    if (persistent_changed) {
        db_dirty_ = true;
    }
    if (out_copy) *out_copy = *t;
    return is_new;
}

uint32_t TagDB::effective_pull_interval_sec(const TagRecord &t) const {
    std::lock_guard<std::mutex> lock(mu_);
    return compute_effective_pull_sec(t, config_);
}

int8_t TagDB::effective_tag_tx_power_dbm(const TagRecord &t) const {
    std::lock_guard<std::mutex> lock(mu_);
    return compute_effective_tag_tx_power(t, config_);
}

bool TagDB::get_tag(const uint8_t mac[8], TagRecord *out_copy) const {
    std::lock_guard<std::mutex> lock(mu_);
    const TagRecord *t = find_const(mac);
    if (!t) return false;
    if (out_copy) *out_copy = *t;
    return true;
}

bool TagDB::update_tag_settings(const uint8_t mac[8], const std::string *alias,
                                 const uint8_t *rotate, const uint8_t *lut,
                                 const uint8_t *invert, const uint8_t *content_mode,
                                 const uint32_t *pull_interval_sec,
                                 const int8_t *tx_power_dbm) {
    std::lock_guard<std::mutex> lock(mu_);
    TagRecord *t = find_mut(mac);
    if (!t) return false;
    if (alias) t->alias = *alias;
    if (rotate) t->rotate = *rotate;
    if (lut) t->lut = *lut;
    if (invert) t->invert = *invert;
    if (content_mode) t->content_mode = *content_mode;
    if (pull_interval_sec) t->pull_interval_sec = *pull_interval_sec;
    if (tx_power_dbm) {
        t->tx_power_dbm = (*tx_power_dbm == TAG_TX_POWER_AP_DEFAULT)
                              ? TAG_TX_POWER_AP_DEFAULT
                              : clamp_tag_tx_dbm(*tx_power_dbm);
    }
    db_dirty_ = true;
    return true;
}

uint32_t TagDB::current_epoch_unlocked() const {
    if (epoch_fn_) return epoch_fn_();
    time_t now = std::time(nullptr);
    return (now > 0) ? static_cast<uint32_t>(now) : 0u;
}

std::string TagDB::record_event_locked(const TagRecord &t, const std::string &kind,
                                       uint64_t ver, uint32_t size_bytes,
                                       uint8_t datatype, const std::string &detail) {
    TagEvent ev;
    ev.id = ++next_event_id_;
    ev.timestamp = current_epoch_unlocked();
    ev.mac = mac_to_str(t.mac);
    ev.alias = t.alias;
    ev.kind = kind;
    char ver_hex[17];
    std::snprintf(ver_hex, sizeof(ver_hex), "%016llx", static_cast<unsigned long long>(ver));
    ev.identifier = ver_hex;
    ev.size_bytes = size_bytes;
    ev.datatype = datatype;
    ev.detail = detail;
    if (events_.size() >= 40) {
        events_.erase(events_.begin());
    }
    events_.push_back(ev);

    cJSON *wrap = cJSON_CreateObject();
    cJSON_AddItemToObject(wrap, "event", event_to_cjson(ev));
    char *printed = cJSON_PrintUnformatted(wrap);
    cJSON_Delete(wrap);
    std::string res = printed ? std::string(printed) : "";
    if (printed) cJSON_free(printed);
    return res;
}

void TagDB::emit_event_ws(const std::string &ws_json) const {
    if (!ws_json.empty() && on_event_json_) {
        on_event_json_(ws_json);
    }
}

bool TagDB::queue_pending_common(const uint8_t mac[8], uint64_t ver, const uint8_t md5[16],
                                   uint32_t size, uint8_t datatype, uint8_t lut, uint16_t ttl_min,
                                   const std::string &filepath,
                                   std::shared_ptr<const PsramBuffer> ram_data,
                                   const std::string &mode_cfg_json) {
    std::string ev_json;
    {
        std::lock_guard<std::mutex> lock(mu_);
        TagRecord *t = find_mut(mac);
        if (!t) {
            tags_.emplace_back();
            t = &tags_.back();
            std::memcpy(t->mac, mac, 8);
        }
        if (!t->pending_file.empty() && t->pending_file != filepath) {
            schedule_delete_locked(t->pending_file);
        }
        t->pending_ram_data = std::move(ram_data);
        t->pending_inline_data.clear();
        t->has_pending = true;
        t->pending_ver = ver;
        std::memcpy(t->md5, md5, 16);
        t->pending_size = size;
        t->pending_datatype = datatype;
        t->image_datatype = datatype;
        t->pending_lut = lut;
        t->pending_ttl_min = ttl_min > 0 ? ttl_min : 10;
        t->pending_next_checkin_override = 0;
        t->pending_file = filepath;
        t->pending_count = 1;
        t->next_update = 0;
        t->dl_active_ver = 0;
        t->dl_active_block = -1;
        t->dl_active_last_parts = 0;
        if (!mode_cfg_json.empty()) t->mode_config_json = mode_cfg_json;
        t->needs_radio_sync = true;
        db_dirty_ = true;
        char det[64];
        if (datatype == DATATYPE_FW_UPDATE) {
            std::snprintf(det, sizeof(det), "Firmware · TTL %um", t->pending_ttl_min);
        } else {
            std::snprintf(det, sizeof(det), "%s · LUT %u · TTL %um", datatype_label(datatype), lut, t->pending_ttl_min);
        }
        ev_json = record_event_locked(*t, event_kind_for(datatype, "queued"), ver, size, datatype, det);
    }
    emit_event_ws(ev_json);
    return true;
}

bool TagDB::queue_pending_file(const uint8_t mac[8], uint64_t ver, const uint8_t md5[16],
                                 uint32_t size, uint8_t datatype, uint8_t lut, uint16_t ttl_min,
                                 const std::string &filepath, const std::string &mode_cfg_json) {
    return queue_pending_common(mac, ver, md5, size, datatype, lut, ttl_min, filepath, nullptr, mode_cfg_json);
}

bool TagDB::queue_pending_buffer(const uint8_t mac[8], uint64_t ver, const uint8_t md5[16],
                                   uint8_t datatype, uint8_t lut, uint16_t ttl_min,
                                   std::shared_ptr<const PsramBuffer> ram_data,
                                   const std::string &mode_cfg_json) {
    if (!ram_data) return false;
    const uint32_t size = static_cast<uint32_t>(ram_data->size());
    return queue_pending_common(mac, ver, md5, size, datatype, lut, ttl_min, "", std::move(ram_data), mode_cfg_json);
}

static std::string queue_command_locked(TagRecord *t, uint8_t cmd_arg,
                                        const uint8_t *extra, size_t extra_len,
                                        std::function<void(std::string &)> delete_fn,
                                        std::function<std::string(const std::string &)> record_fn) {
    delete_fn(t->pending_file);
    t->pending_ram_data.reset();
    t->pending_inline_data.clear();
    if (extra && extra_len > 0) {
        t->pending_inline_data.assign(extra, extra + extra_len);
    }
    static uint32_t s_cmd_seq = 1;
    t->has_pending = true;
    t->pending_ver = (static_cast<uint64_t>(0xC0DE0000ULL | cmd_arg) << 32) | (s_cmd_seq++);
    t->pending_size = static_cast<uint32_t>(extra_len);
    t->pending_datatype = DATATYPE_COMMAND_DATA;
    t->pending_lut = cmd_arg;
    t->pending_ttl_min = 10;
    t->pending_next_checkin_override = 0;
    t->pending_count = 1;
    t->needs_radio_sync = true;
    std::string detail = std::string("CMD ") + cmd_label(cmd_arg);
    if (cmd_arg == CMD_DO_SET_TX_POWER && extra && extra_len >= 1) {
        char buf[32];
        std::snprintf(buf, sizeof(buf), " (%+d dBm)", static_cast<int8_t>(extra[0]));
        detail += buf;
    }
    return record_fn(detail);
}

bool TagDB::queue_pending_command(const uint8_t mac[8], uint8_t cmd_arg,
                                    const uint8_t *extra, size_t extra_len) {
    std::string ev_json;
    {
        std::lock_guard<std::mutex> lock(mu_);
        TagRecord *t = find_mut(mac);
        if (!t) return false;
        ev_json = queue_command_locked(
            t, cmd_arg, extra, extra_len,
            [&](std::string &path) { schedule_delete_locked(path); },
            [&](const std::string &det) {
                return record_event_locked(*t, "command_queued", t->pending_ver, t->pending_size,
                                           DATATYPE_COMMAND_DATA, det);
            });
    }
    emit_event_ws(ev_json);
    return true;
}

bool TagDB::sync_tag_tx_power(const uint8_t mac[8], bool force) {
    std::string ev_json;
    bool queued = false;
    {
        std::lock_guard<std::mutex> lock(mu_);
        TagRecord *t = find_mut(mac);
        if (!t) return false;
        const int8_t desired = compute_effective_tag_tx_power(*t, config_);
        const bool mismatch = (t->reported_tx_power_dbm != TAG_TX_POWER_UNKNOWN &&
                               t->reported_tx_power_dbm != desired);
        if (!force && !t->pending_tx_power_sync && !mismatch) {
            return false;
        }
        if (t->has_pending) {
            if (force || mismatch) {
                t->pending_tx_power_sync = true;
                db_dirty_ = true;
            }
            return false;
        }
        const uint8_t dbm_byte = static_cast<uint8_t>(desired);
        t->pending_tx_power_sync = false;
        db_dirty_ = true;
        ev_json = queue_command_locked(
            t, CMD_DO_SET_TX_POWER, &dbm_byte, 1,
            [&](std::string &path) { schedule_delete_locked(path); },
            [&](const std::string &det) {
                return record_event_locked(*t, "command_queued", t->pending_ver, t->pending_size,
                                           DATATYPE_COMMAND_DATA, det);
            });
        queued = true;
    }
    if (queued) emit_event_ws(ev_json);
    return queued;
}

void TagDB::sync_default_tag_tx_power() {
    std::vector<std::string> events_to_emit;
    {
        std::lock_guard<std::mutex> lock(mu_);
        for (auto &t : tags_) {
            if (t.tx_power_dbm != TAG_TX_POWER_AP_DEFAULT) continue;
            const int8_t desired = compute_effective_tag_tx_power(t, config_);
            if (t.reported_tx_power_dbm == desired) {
                t.pending_tx_power_sync = false;
                continue;
            }
            if (t.has_pending) {
                t.pending_tx_power_sync = true;
                db_dirty_ = true;
                continue;
            }
            const uint8_t dbm_byte = static_cast<uint8_t>(desired);
            t.pending_tx_power_sync = false;
            db_dirty_ = true;
            events_to_emit.push_back(
                queue_command_locked(
                    &t, CMD_DO_SET_TX_POWER, &dbm_byte, 1,
                    [&](std::string &path) { schedule_delete_locked(path); },
                    [&](const std::string &det) {
                        return record_event_locked(t, "command_queued", t.pending_ver, t.pending_size,
                                                   DATATYPE_COMMAND_DATA, det);
                    }));
        }
    }
    for (const auto &ev : events_to_emit) {
        emit_event_ws(ev);
    }
}

static bool is_printable_text_byte(uint8_t b) {
    return (b >= 0x20 && b <= 0x7E) || b == '\n' || b == '\r' || b == '\t' || b >= 0x80;
}

static cJSON *tag_return_to_cjson(const TagReturnMsg &m) {
    cJSON *obj = cJSON_CreateObject();
    cJSON_AddNumberToObject(obj, "id", m.id);
    cJSON_AddNumberToObject(obj, "ts", m.timestamp);
    cJSON_AddNumberToObject(obj, "ts_ms", m.timestamp_ms);
    cJSON_AddStringToObject(obj, "mac", m.mac.c_str());
    cJSON_AddStringToObject(obj, "alias", m.alias.c_str());
    cJSON_AddNumberToObject(obj, "rssi", m.rssi);
    cJSON_AddNumberToObject(obj, "lqi", m.lqi);
    char ver_hex[17];
    std::snprintf(ver_hex, sizeof(ver_hex), "%016llx", static_cast<unsigned long long>(m.data_ver));
    cJSON_AddStringToObject(obj, "ver", ver_hex);
    cJSON_AddNumberToObject(obj, "datatype", m.data_type);
    cJSON_AddNumberToObject(obj, "part", m.part_id & TAG_RET_PART_MASK);
    cJSON_AddBoolToObject(obj, "final", m.is_final);
    cJSON_AddNumberToObject(obj, "len", static_cast<double>(m.payload.size()));

    std::string hex;
    hex.reserve(m.payload.size() * 2);
    static const char kHex[] = "0123456789ABCDEF";
    bool all_printable = true;
    for (uint8_t b : m.payload) {
        hex.push_back(kHex[(b >> 4) & 0x0F]);
        hex.push_back(kHex[b & 0x0F]);
        if (!is_printable_text_byte(b)) all_printable = false;
    }
    cJSON_AddStringToObject(obj, "hex", hex.c_str());

    std::string text;
    if ((m.data_type == TAG_RET_DEBUG_LOG || m.data_type == TAG_RET_DEBUG_RESP || all_printable) &&
        !m.payload.empty()) {
        text.reserve(m.payload.size());
        for (uint8_t b : m.payload) {
            text.push_back((b == 0) ? ' ' : static_cast<char>(b));
        }
    }
    cJSON_AddStringToObject(obj, "text", text.c_str());
    return obj;
}

bool TagDB::queue_pending_debug(const uint8_t mac[8], uint8_t opcode, uint64_t ver,
                                uint16_t ttl_min, uint16_t next_checkin_override,
                                const uint8_t *payload, size_t payload_len,
                                std::shared_ptr<const PsramBuffer> ram_data,
                                const std::string &filepath,
                                uint64_t *assigned_ver_out) {
    if (payload_len > OEPL_DEBUG_MAX_PAYLOAD_SIZE) {
        return false;
    }
    std::string ev_json;
    uint64_t eff_ver = ver;
    {
        std::lock_guard<std::mutex> lock(mu_);
        TagRecord *t = find_mut(mac);
        if (!t) return false;
        static uint32_t s_dbg_seq = 1;
        if (eff_ver == 0) {
            eff_ver = (static_cast<uint64_t>(0xDB600000ULL | opcode) << 32) | (s_dbg_seq++);
        }
        if (!t->pending_file.empty() && t->pending_file != filepath) {
            schedule_delete_locked(t->pending_file);
        }
        t->pending_ram_data.reset();
        t->pending_inline_data.clear();
        t->pending_file.clear();

        if (ram_data) {
            t->pending_ram_data = std::move(ram_data);
        } else if (!filepath.empty()) {
            t->pending_file = filepath;
        } else if (payload && payload_len > 0) {
            t->pending_inline_data.assign(payload, payload + payload_len);
        }

        t->has_pending = true;
        t->pending_ver = eff_ver;
        t->pending_size = static_cast<uint32_t>(payload_len);
        t->pending_datatype = DATATYPE_DEBUG_DATA;
        t->pending_lut = opcode;
        t->pending_ttl_min = ttl_min > 0 ? ttl_min : 10;
        t->pending_next_checkin_override = next_checkin_override;
        t->pending_count = 1;
        t->dl_active_ver = 0;
        t->dl_active_block = -1;
        t->dl_active_last_parts = 0;
        t->needs_radio_sync = true;

        char det[64];
        std::snprintf(det, sizeof(det), "Debug op 0x%02X (%lu B)", opcode,
                      static_cast<unsigned long>(payload_len));
        ev_json = record_event_locked(*t, "debug_queued", eff_ver, static_cast<uint32_t>(payload_len),
                                      DATATYPE_DEBUG_DATA, det);
    }
    if (assigned_ver_out) *assigned_ver_out = eff_ver;
    emit_event_ws(ev_json);
    return true;
}

uint32_t TagDB::record_tag_return(const uint8_t mac[8], int8_t rssi, uint8_t lqi,
                                  uint64_t data_ver, uint8_t data_type, uint8_t part_id,
                                  const uint8_t *data, size_t len,
                                  uint32_t now_epoch, uint32_t now_ms,
                                  std::string *ws_json_out) {
    static constexpr size_t kMaxDebugLogs = 128;
    if (len > OEPL_TAG_RETURN_DATA_SIZE) len = OEPL_TAG_RETURN_DATA_SIZE;

    uint32_t id = 0;
    std::string ws_json;
    {
        std::lock_guard<std::mutex> lock(mu_);
        TagReturnMsg msg;
        msg.id = ++next_debug_log_id_;
        id = msg.id;
        msg.timestamp = now_epoch;
        msg.timestamp_ms = now_ms;
        msg.mac = mac_to_str(mac);
        const TagRecord *t = find_const(mac);
        if (t) msg.alias = t->alias;
        msg.rssi = rssi;
        msg.lqi = lqi;
        msg.data_ver = data_ver;
        msg.data_type = data_type;
        msg.part_id = part_id;
        msg.is_final = (part_id & TAG_RET_PART_FINAL) != 0;
        if (data && len > 0) {
            msg.payload.assign(data, data + len);
        }
        while (debug_logs_.size() >= kMaxDebugLogs) {
            debug_logs_.pop_front();
        }
        debug_logs_.push_back(msg);

        if (ws_json_out) {
            cJSON *wrap = cJSON_CreateObject();
            cJSON_AddItemToObject(wrap, "tagReturn", tag_return_to_cjson(msg));
            char *printed = cJSON_PrintUnformatted(wrap);
            cJSON_Delete(wrap);
            if (printed) {
                ws_json.assign(printed);
                cJSON_free(printed);
            }
        }
    }
    if (ws_json_out) *ws_json_out = std::move(ws_json);
    return id;
}

std::string TagDB::build_debug_logs_json(const uint8_t *filter_mac, uint32_t since_id, size_t limit) const {
    if (limit == 0) limit = 64;
    if (limit > 128) limit = 128;
    const std::string filter_str = filter_mac ? mac_to_str(filter_mac) : "";
    std::lock_guard<std::mutex> lock(mu_);
    std::vector<const TagReturnMsg *> matched;
    for (const auto &m : debug_logs_) {
        if (m.id <= since_id) continue;
        if (!filter_str.empty() && m.mac != filter_str) continue;
        matched.push_back(&m);
    }
    const size_t start = (matched.size() > limit) ? (matched.size() - limit) : 0;
    cJSON *doc = cJSON_CreateObject();
    cJSON_AddBoolToObject(doc, "ok", true);
    cJSON_AddNumberToObject(doc, "latest_id", next_debug_log_id_);
    cJSON *arr = cJSON_AddArrayToObject(doc, "logs");
    for (size_t i = start; i < matched.size(); i++) {
        cJSON_AddItemToArray(arr, tag_return_to_cjson(*matched[i]));
    }
    char *printed = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    std::string res = printed ? std::string(printed) : "{\"ok\":true,\"latest_id\":0,\"logs\":[]}";
    if (printed) cJSON_free(printed);
    return res;
}

void TagDB::clear_debug_logs(const uint8_t *filter_mac) {
    const std::string filter_str = filter_mac ? mac_to_str(filter_mac) : "";
    std::lock_guard<std::mutex> lock(mu_);
    if (filter_str.empty()) {
        debug_logs_.clear();
        return;
    }
    for (auto it = debug_logs_.begin(); it != debug_logs_.end(); ) {
        if (it->mac == filter_str) {
            it = debug_logs_.erase(it);
        } else {
            ++it;
        }
    }
}

bool TagDB::clear_pending(const uint8_t mac[8]) {
    std::string ev_json;
    {
        std::lock_guard<std::mutex> lock(mu_);
        TagRecord *t = find_mut(mac);
        if (!t) return false;
        if (t->has_pending) {
            const char *det = (t->pending_datatype == DATATYPE_COMMAND_DATA) ? cmd_label(t->pending_lut) : datatype_label(t->pending_datatype);
            ev_json = record_event_locked(*t, "xfer_cancelled", t->pending_ver, t->pending_size,
                                          t->pending_datatype, std::string("Cleared (") + det + ")");
        }
        schedule_delete_locked(t->pending_file);
        t->pending_ram_data.reset();
        t->pending_inline_data.clear();
        t->has_pending = false;
        t->pending_count = 0;
        t->pending_next_checkin_override = 0;
        t->needs_radio_sync = false;
        t->pending_tx_power_sync = false;
        t->dl_active_ver = 0;
        t->dl_active_block = -1;
        t->dl_active_last_parts = 0;
    }
    emit_event_ws(ev_json);
    return true;
}

void TagDB::record_block_served(const uint8_t mac[8], uint64_t ver, uint8_t block_id,
                                uint8_t parts_requested, uint8_t frames_sent) {
    (void)frames_sent;
    if (parts_requested == 0) return;
    std::lock_guard<std::mutex> lock(mu_);
    TagRecord *t = find_mut(mac);
    if (!t) return;
    if (ver != 0 && t->dl_active_ver == ver && t->dl_active_block >= 0) {
        if (t->dl_active_block == static_cast<int16_t>(block_id)) {
            if (t->dl_active_last_parts > parts_requested) {
                t->dl_parts_delivered += static_cast<uint32_t>(t->dl_active_last_parts - parts_requested);
            }
            t->dl_active_last_parts = parts_requested;
            t->dl_parts_requested += parts_requested;
            return;
        }
        t->dl_parts_delivered += t->dl_active_last_parts;
    }
    t->dl_active_ver = ver;
    t->dl_active_block = static_cast<int16_t>(block_id);
    t->dl_active_last_parts = parts_requested;
    t->dl_parts_requested += parts_requested;
}

bool TagDB::mark_xfer_complete(const uint8_t mac[8], uint64_t ver, uint32_t now_epoch) {
    std::string ev_json;
    {
        std::lock_guard<std::mutex> lock(mu_);
        TagRecord *t = find_mut(mac);
        if (!t) return false;
        if (t->has_pending && (ver == 0 || ver == t->pending_ver)) {
            if (t->dl_active_block >= 0 && (ver == 0 || t->dl_active_ver == ver)) {
                t->dl_parts_delivered += t->dl_active_last_parts;
            }
            t->dl_active_ver = 0;
            t->dl_active_block = -1;
            t->dl_active_last_parts = 0;
            t->dl_xfer_ok++;
            const bool is_cmd = (t->pending_datatype == DATATYPE_COMMAND_DATA);
            const bool is_dbg = (t->pending_datatype == DATATYPE_DEBUG_DATA);
            char dbg_det[48];
            const char *det = is_cmd ? cmd_label(t->pending_lut) : datatype_label(t->pending_datatype);
            if (is_dbg) {
                std::snprintf(dbg_det, sizeof(dbg_det), "Debug op 0x%02X", t->pending_lut);
                det = dbg_det;
            }
            ev_json = record_event_locked(*t, event_kind_for(t->pending_datatype, "success"),
                                          t->pending_ver, t->pending_size, t->pending_datatype, det);
            if (is_cmd && t->pending_lut == CMD_DO_SET_TX_POWER && !t->pending_inline_data.empty()) {
                t->reported_tx_power_dbm = clamp_tag_tx_dbm(static_cast<int8_t>(t->pending_inline_data[0]));
            }
            schedule_delete_locked(t->pending_file);
            t->pending_ram_data.reset();
            t->pending_inline_data.clear();
            t->has_pending = false;
            t->pending_count = 0;
            t->pending_next_checkin_override = 0;
            t->needs_radio_sync = false;
            if (!is_cmd && !is_dbg && t->pending_datatype != DATATYPE_FW_UPDATE) {
                t->update_count++;
                t->update_last = now_epoch;
            }
            if (!is_dbg) {
                db_dirty_ = true;
            }
        }
    }
    emit_event_ws(ev_json);
    return true;
}

bool TagDB::mark_xfer_timeout(const uint8_t mac[8], uint64_t ver) {
    std::string ev_json;
    {
        std::lock_guard<std::mutex> lock(mu_);
        TagRecord *t = find_mut(mac);
        if (!t) return false;
        if (t->has_pending && (ver == 0 || ver == t->pending_ver)) {
            t->dl_active_ver = 0;
            t->dl_active_block = -1;
            t->dl_active_last_parts = 0;
            t->dl_xfer_fail++;
            const bool is_cmd = (t->pending_datatype == DATATYPE_COMMAND_DATA);
            const std::string det = std::string(is_cmd ? cmd_label(t->pending_lut) : datatype_label(t->pending_datatype)) + " (timeout)";
            ev_json = record_event_locked(*t, event_kind_for(t->pending_datatype, "failed"),
                                          t->pending_ver, t->pending_size, t->pending_datatype, det);
            schedule_delete_locked(t->pending_file);
            t->pending_ram_data.reset();
            t->pending_inline_data.clear();
            t->has_pending = false;
            t->pending_count = 0;
            t->pending_next_checkin_override = 0;
            t->needs_radio_sync = false;
        }
    }
    emit_event_ws(ev_json);
    return true;
}

bool TagDB::delete_tag(const uint8_t mac[8]) {
    std::lock_guard<std::mutex> lock(mu_);
    for (size_t i = 0; i < tags_.size(); i++) {
        if (std::memcmp(tags_[i].mac, mac, 8) == 0) {
            schedule_delete_locked(tags_[i].pending_file);
            tags_[i].pending_ram_data.reset();
            tags_.erase(tags_.begin() + static_cast<long>(i));
            db_dirty_ = true;
            return true;
        }
    }
    return false;
}

bool TagDB::read_pending_block(const uint8_t mac[8], uint64_t ver, uint8_t block_id,
                                std::vector<uint8_t> *out_block) const {
    const size_t offset = static_cast<size_t>(block_id) * OEPL_BLOCK_DATA_SIZE;
    std::string file_path;
    std::shared_ptr<const PsramBuffer> ram_buf;
    size_t n = 0;
    {
        std::lock_guard<std::mutex> lock(mu_);
        const TagRecord *t = find_const(mac);
        if (!t || !t->has_pending || t->pending_ver != ver) {
            return false;
        }
        if (!t->pending_inline_data.empty()) {
            if (offset >= t->pending_inline_data.size()) return false;
            n = t->pending_inline_data.size() - offset;
            if (n > OEPL_BLOCK_DATA_SIZE) n = OEPL_BLOCK_DATA_SIZE;
            out_block->assign(t->pending_inline_data.begin() + static_cast<long>(offset),
                              t->pending_inline_data.begin() + static_cast<long>(offset + n));
            return true;
        }
        if (t->pending_ram_data) {
            if (offset >= t->pending_ram_data->size()) return false;
            n = t->pending_ram_data->size() - offset;
            if (n > OEPL_BLOCK_DATA_SIZE) n = OEPL_BLOCK_DATA_SIZE;
            ram_buf = t->pending_ram_data;
        } else {
            if (t->pending_file.empty() || offset >= t->pending_size) {
                return false;
            }
            n = t->pending_size - offset;
            if (n > OEPL_BLOCK_DATA_SIZE) n = OEPL_BLOCK_DATA_SIZE;
            file_path = t->pending_file;
        }
    }

    if (ram_buf) {
        out_block->assign(ram_buf->data() + offset, ram_buf->data() + offset + n);
        return true;
    }

    FILE *f = std::fopen(file_path.c_str(), "rb");
    if (!f) return false;
    std::fseek(f, static_cast<long>(offset), SEEK_SET);
    out_block->resize(n);
    size_t rd = std::fread(out_block->data(), 1, n, f);
    std::fclose(f);
    out_block->resize(rd);
    return rd == n;
}

std::vector<TagRecord> TagDB::snapshot_tags() const {
    std::lock_guard<std::mutex> lock(mu_);
    return tags_;
}

std::vector<TagRecord> TagDB::snapshot_pending_to_sync() {
    std::lock_guard<std::mutex> lock(mu_);
    std::vector<TagRecord> out;
    for (auto &t : tags_) {
        if (t.has_pending && t.needs_radio_sync) {
            out.push_back(t);
        }
    }
    return out;
}

void TagDB::clear_radio_sync_flag(const uint8_t mac[8]) {
    std::lock_guard<std::mutex> lock(mu_);
    TagRecord *t = find_mut(mac);
    if (t) t->needs_radio_sync = false;
}

size_t TagDB::tag_count() const {
    std::lock_guard<std::mutex> lock(mu_);
    return tags_.size();
}

size_t TagDB::pending_count() const {
    std::lock_guard<std::mutex> lock(mu_);
    size_t c = 0;
    for (const auto &t : tags_) {
        if (t.has_pending) c++;
    }
    return c;
}

size_t TagDB::psram_pending_bytes() const {
    std::lock_guard<std::mutex> lock(mu_);
    size_t total = 0;
    for (const auto &t : tags_) {
        if (t.has_pending && t.pending_ram_data) {
            total += t.pending_ram_data->size();
        }
    }
    return total;
}

std::string TagDB::build_get_db_json(const uint8_t *filter_mac, size_t start_pos, size_t max_bytes) const {
    std::lock_guard<std::mutex> lock(mu_);
    cJSON *doc = cJSON_CreateObject();
    cJSON *arr = cJSON_AddArrayToObject(doc, "tags");

    for (size_t i = start_pos; i < tags_.size(); i++) {
        const TagRecord &t = tags_[i];
        if (filter_mac && std::memcmp(t.mac, filter_mac, 8) != 0) {
            continue;
        }
        cJSON_AddItemToArray(arr, tag_to_cjson(t, compute_effective_pull_sec(t, config_),
                                               compute_effective_tag_tx_power(t, config_)));
        if (filter_mac) break;
        if ((i + 1) < tags_.size()) {
            char *probe = cJSON_PrintUnformatted(doc);
            size_t len = probe ? std::strlen(probe) : 0;
            if (probe) cJSON_free(probe);
            if (len > max_bytes) {
                cJSON_AddNumberToObject(doc, "continu", static_cast<double>(i + 1));
                break;
            }
        }
    }
    char *printed = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    std::string res = printed ? printed : "{\"tags\":[]}";
    if (printed) cJSON_free(printed);
    return res;
}

std::string TagDB::build_ws_tag_json(const uint8_t mac[8]) const {
    return build_get_db_json(mac, 0, 8192);
}

std::string TagDB::build_events_json(size_t max_items) const {
    std::lock_guard<std::mutex> lock(mu_);
    cJSON *doc = cJSON_CreateObject();
    cJSON *arr = cJSON_AddArrayToObject(doc, "events");
    size_t count = 0;
    for (auto it = events_.rbegin(); it != events_.rend() && count < max_items; ++it, ++count) {
        cJSON_AddItemToArray(arr, event_to_cjson(*it));
    }
    char *printed = cJSON_PrintUnformatted(doc);
    cJSON_Delete(doc);
    std::string res = printed ? printed : "{\"events\":[]}";
    if (printed) cJSON_free(printed);
    return res;
}

std::string TagDB::build_ap_config_json(int ap_state, bool permit_join, uint32_t permit_join_remaining_s) const {
    std::lock_guard<std::mutex> lock(mu_);
    cJSON *obj = cJSON_CreateObject();
    cJSON_AddStringToObject(obj, "C6", "0");
    cJSON_AddStringToObject(obj, "H2", "0");
    cJSON_AddStringToObject(obj, "TLSR", "1");
    cJSON_AddStringToObject(obj, "savespace", "1");
    cJSON_AddStringToObject(obj, "hasFlasher", "0");
    cJSON_AddStringToObject(obj, "hasBLE", "0");
    cJSON_AddStringToObject(obj, "hasSubGhz", "0");
    cJSON_AddStringToObject(obj, "apstate", std::to_string(ap_state).c_str());
    cJSON_AddStringToObject(obj, "alias", config_.alias);
    cJSON_AddNumberToObject(obj, "channel", config_.channel);
    cJSON_AddNumberToObject(obj, "last_auto_channel", config_.last_auto_channel);
    cJSON_AddNumberToObject(obj, "txpower", config_.tx_power_dbm);
    cJSON_AddNumberToObject(obj, "tagtxpower", config_.default_tag_tx_power_dbm);
    cJSON_AddNumberToObject(obj, "lock", permit_join ? 0 : 1);
    cJSON_AddBoolToObject(obj, "permit_join", permit_join);
    cJSON_AddNumberToObject(obj, "permit_join_remaining_s", static_cast<double>(permit_join_remaining_s));
    cJSON_AddNumberToObject(obj, "maxsleep", config_.max_sleep);
    cJSON_AddNumberToObject(obj, "stopsleep", config_.stop_sleep);
    cJSON_AddNumberToObject(obj, "preview", config_.preview);
    cJSON_AddNumberToObject(obj, "nightlyreboot", config_.nightly_reboot);
    cJSON_AddNumberToObject(obj, "led", config_.led);
    cJSON_AddNumberToObject(obj, "language", config_.language);
    char *printed = cJSON_PrintUnformatted(obj);
    cJSON_Delete(obj);
    std::string res = printed ? printed : "{}";
    if (printed) cJSON_free(printed);
    return res;
}

std::string TagDB::build_sysinfo_json(const char *env_name, const char *version, const char *mac_str, uint8_t hw_type) const {
    std::lock_guard<std::mutex> lock(mu_);
    cJSON *obj = cJSON_CreateObject();
    cJSON_AddStringToObject(obj, "alias", config_.alias);
    cJSON_AddStringToObject(obj, "env", env_name);
    cJSON_AddStringToObject(obj, "version", version);
    cJSON_AddStringToObject(obj, "mac", mac_str);
    cJSON_AddNumberToObject(obj, "channel", config_.channel);
    cJSON_AddNumberToObject(obj, "hwtype", hw_type);
    char *printed = cJSON_PrintUnformatted(obj);
    cJSON_Delete(obj);
    std::string res = printed ? printed : "{}";
    if (printed) cJSON_free(printed);
    return res;
}

}  // namespace oepl_ap
