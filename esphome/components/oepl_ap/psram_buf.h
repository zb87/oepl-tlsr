#pragma once

/**
 * @file psram_buf.h
 * @brief PSRAM-backed byte buffer and runtime PSRAM availability helpers with host test support.
 */

#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstring>

#ifdef ESP_PLATFORM
#include <esp_heap_caps.h>
#endif

namespace oepl_ap {

// Leave at least 256 KB of PSRAM headroom for Wi-Fi / HTTP / ESPHome allocations.
static constexpr size_t kPsramMinHeadroomBytes = 256u * 1024u;

#ifndef ESP_PLATFORM
namespace detail {
inline bool &host_psram_sim_enabled() {
    static bool enabled = false;
    return enabled;
}
inline size_t &host_psram_sim_total() {
    static size_t total = 8u * 1024u * 1024u;
    return total;
}
inline size_t &host_psram_sim_used() {
    static size_t used = 0;
    return used;
}
}  // namespace detail

inline void set_host_psram_sim_for_test(bool enabled, size_t total_bytes = 8u * 1024u * 1024u) {
    detail::host_psram_sim_enabled() = enabled;
    detail::host_psram_sim_total() = total_bytes;
}
#endif

inline size_t psram_total_bytes() {
#ifdef ESP_PLATFORM
    return heap_caps_get_total_size(MALLOC_CAP_SPIRAM);
#else
    return detail::host_psram_sim_enabled() ? detail::host_psram_sim_total() : 0u;
#endif
}

inline size_t psram_free_bytes() {
#ifdef ESP_PLATFORM
    return heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
#else
    if (!detail::host_psram_sim_enabled()) return 0u;
    const size_t tot = detail::host_psram_sim_total();
    const size_t used = detail::host_psram_sim_used();
    return (tot > used) ? (tot - used) : 0u;
#endif
}

inline bool psram_is_available() {
    return psram_total_bytes() > 0u;
}

inline bool psram_has_headroom(size_t needed_bytes) {
    if (!psram_is_available()) return false;
    const size_t free_bytes = psram_free_bytes();
    return free_bytes > needed_bytes && (free_bytes - needed_bytes) >= kPsramMinHeadroomBytes;
}

inline uint8_t *psram_alloc(size_t bytes) {
    if (bytes == 0 || !psram_has_headroom(bytes)) return nullptr;
#ifdef ESP_PLATFORM
    return static_cast<uint8_t *>(heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
#else
    auto *p = static_cast<uint8_t *>(std::malloc(bytes));
    if (p) detail::host_psram_sim_used() += bytes;
    return p;
#endif
}

inline uint8_t *psram_calloc(size_t count, size_t elem_size) {
    const size_t bytes = count * elem_size;
    if (bytes == 0 || !psram_has_headroom(bytes)) return nullptr;
#ifdef ESP_PLATFORM
    return static_cast<uint8_t *>(heap_caps_calloc(count, elem_size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
#else
    auto *p = static_cast<uint8_t *>(std::calloc(count, elem_size));
    if (p) detail::host_psram_sim_used() += bytes;
    return p;
#endif
}

inline void psram_free(void *ptr, size_t tracked_bytes = 0) {
    if (!ptr) return;
#ifdef ESP_PLATFORM
    (void)tracked_bytes;
    heap_caps_free(ptr);
#else
    std::free(ptr);
    if (detail::host_psram_sim_used() >= tracked_bytes) {
        detail::host_psram_sim_used() -= tracked_bytes;
    } else {
        detail::host_psram_sim_used() = 0;
    }
#endif
}

class PsramBuffer {
  public:
    PsramBuffer() = default;
    ~PsramBuffer() { clear(); }

    PsramBuffer(const PsramBuffer &) = delete;
    PsramBuffer &operator=(const PsramBuffer &) = delete;

    PsramBuffer(PsramBuffer &&other) noexcept
        : data_(other.data_), size_(other.size_), cap_(other.cap_), in_psram_(other.in_psram_) {
        other.data_ = nullptr;
        other.size_ = 0;
        other.cap_ = 0;
        other.in_psram_ = false;
    }

    PsramBuffer &operator=(PsramBuffer &&other) noexcept {
        if (this != &other) {
            clear();
            data_ = other.data_;
            size_ = other.size_;
            cap_ = other.cap_;
            in_psram_ = other.in_psram_;
            other.data_ = nullptr;
            other.size_ = 0;
            other.cap_ = 0;
            other.in_psram_ = false;
        }
        return *this;
    }

    void clear() {
        if (data_) {
            if (in_psram_) {
                psram_free(data_, cap_);
            } else {
                std::free(data_);
            }
            data_ = nullptr;
        }
        size_ = 0;
        cap_ = 0;
        in_psram_ = false;
    }

    bool reserve(size_t new_cap, bool allow_heap_fallback = false) {
        if (new_cap <= cap_) return true;
        uint8_t *next = nullptr;
        bool next_psram = false;
        if (psram_has_headroom(new_cap)) {
#ifdef ESP_PLATFORM
            if (data_ && in_psram_) {
                next = static_cast<uint8_t *>(
                    heap_caps_realloc(data_, new_cap, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
                if (next) {
                    data_ = next;
                    cap_ = new_cap;
                    return true;
                }
            }
#endif
            next = psram_alloc(new_cap);
            next_psram = (next != nullptr);
        }
        if (!next && allow_heap_fallback) {
            next = static_cast<uint8_t *>(std::malloc(new_cap));
            next_psram = false;
        }
        if (!next) return false;
        if (data_ && size_ > 0) {
            std::memcpy(next, data_, size_);
        }
        if (data_) {
            if (in_psram_) psram_free(data_, cap_);
            else std::free(data_);
        }
        data_ = next;
        cap_ = new_cap;
        in_psram_ = next_psram;
        return true;
    }

    bool resize(size_t new_size, bool allow_heap_fallback = false) {
        if (!reserve(new_size, allow_heap_fallback)) return false;
        size_ = new_size;
        return true;
    }

    bool assign(const uint8_t *src, size_t len, bool allow_heap_fallback = false) {
        if (!resize(len, allow_heap_fallback)) return false;
        if (len > 0 && src) {
            std::memcpy(data_, src, len);
        }
        return true;
    }

    bool append(const uint8_t *src, size_t len, bool allow_heap_fallback = false) {
        if (len == 0) return true;
        const size_t need = size_ + len;
        if (need > cap_) {
            const size_t grown = std::max(need, cap_ ? (cap_ + cap_ / 2u) : need);
            if (!reserve(grown, allow_heap_fallback)) {
                if (grown == need || !reserve(need, allow_heap_fallback)) {
                    return false;
                }
            }
        }
        std::memcpy(data_ + size_, src, len);
        size_ = need;
        return true;
    }

    void reset_size() { size_ = 0; }

    uint8_t *data() { return data_; }
    const uint8_t *data() const { return data_; }
    size_t size() const { return size_; }
    size_t capacity() const { return cap_; }
    bool empty() const { return size_ == 0; }
    bool in_psram() const { return in_psram_; }

  private:
    uint8_t *data_{nullptr};
    size_t size_{0};
    size_t cap_{0};
    bool in_psram_{false};
};

}  // namespace oepl_ap
