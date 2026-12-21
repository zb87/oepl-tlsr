#include "image_pipeline.h"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "oepl_g5.h"
#include "oepl_proto.h"

#ifdef ESP_PLATFORM
#if defined(CONFIG_IDF_TARGET_ESP32S3)
#include <esp32s3/rom/tjpgd.h>
#elif defined(CONFIG_IDF_TARGET_ESP32C3)
#include <esp32c3/rom/tjpgd.h>
#elif defined(CONFIG_IDF_TARGET_ESP32C6)
#include <esp32c6/rom/tjpgd.h>
#else
#include <esp32/rom/tjpgd.h>
#endif
#include <esp_rom_md5.h>
#else
#include "host_tjpgd_and_md5.h"
#endif

namespace oepl_ap {

namespace {

constexpr size_t kMaxRamPlanesBytes = 36864;  // keeps heap headroom comfortable on WT32-ETH01

inline bool is_grey(int r, int g, int b) {
    return std::abs(r - g) < 20 && std::abs(b - g) < 20;
}

inline bool is_colored(uint8_t r, uint8_t g, uint8_t b) {
    return std::abs((int)r - (int)g) > 20 || std::abs((int)b - (int)g) > 20;
}

inline uint32_t color_dist(int r, int g, int b, bool grey, uint8_t pr, uint8_t pg, uint8_t pb, bool pal_col) {
    if (grey && pal_col) return UINT32_MAX;
    const int dr = r - (int)pr;
    const int dg = g - (int)pg;
    const int db = b - (int)pb;
    return (300u * static_cast<uint32_t>(dr * dr) +
            547u * static_cast<uint32_t>(dg * dg) +
            153u * static_cast<uint32_t>(db * db)) /
           100u;
}

#ifdef ESP_PLATFORM
struct Md5Ctx {
    md5_context_t ctx;
    void init() { esp_rom_md5_init(&ctx); }
    void update(const uint8_t *data, size_t len) {
        if (len > 0) esp_rom_md5_update(&ctx, data, static_cast<uint32_t>(len));
    }
    void finish(uint8_t out[16]) { esp_rom_md5_final(out, &ctx); }
};
#else
struct Md5Ctx {
    mbedtls_md5_context ctx;
    void init() { mbedtls_md5_init(&ctx); mbedtls_md5_starts(&ctx); }
    void update(const uint8_t *data, size_t len) {
        if (len > 0) mbedtls_md5_update(&ctx, data, len);
    }
    void finish(uint8_t out[16]) { mbedtls_md5_finish(&ctx, out); mbedtls_md5_free(&ctx); }
};
#endif

}  // namespace

bool compute_buffer_md5(const uint8_t *data, size_t len, uint8_t md5_out[16], uint64_t *ver_out, uint32_t *size_out) {
    if (!data && len > 0) return false;
    Md5Ctx ctx;
    ctx.init();
    ctx.update(data, len);
    ctx.finish(md5_out);

    if (ver_out) {
        uint64_t v = 0;
        std::memcpy(&v, md5_out, sizeof(v));
        *ver_out = v;
    }
    if (size_out) *size_out = static_cast<uint32_t>(len);
    return true;
}

bool compute_file_md5(const std::string &path, uint8_t md5_out[16], uint64_t *ver_out, uint32_t *size_out) {
    FILE *f = std::fopen(path.c_str(), "rb");
    if (!f) return false;

    Md5Ctx ctx;
    ctx.init();

    uint8_t buf[512];
    uint32_t total = 0;
    while (true) {
        size_t n = std::fread(buf, 1, sizeof(buf), f);
        if (n == 0) break;
        ctx.update(buf, n);
        total += static_cast<uint32_t>(n);
    }
    std::fclose(f);
    ctx.finish(md5_out);

    if (ver_out) {
        uint64_t v = 0;
        std::memcpy(&v, md5_out, sizeof(v));
        *ver_out = v;
    }
    if (size_out) *size_out = total;
    return true;
}

StreamingQuantizer::StreamingQuantizer(uint16_t img_w, uint16_t img_h, const TagTypeInfo &type,
                                       uint8_t tag_rotate, uint8_t dither, bool invert, bool force_bw)
    : img_w_(img_w), img_h_(img_h), type_(type), tag_rotate_(tag_rotate),
      dither_(dither), invert_(invert), force_bw_(force_bw) {
    // Match upstream spr2color() effective rotation
    eff_rot_ = tag_rotate_ % 4;
    if (type_.rotate_buffer % 2) {
        eff_rot_ = static_cast<uint8_t>((eff_rot_ + 3) % 4);
        eff_rot_ = static_cast<uint8_t>((eff_rot_ + (type_.rotate_buffer - 1)) % 4);
    } else {
        eff_rot_ = static_cast<uint8_t>((eff_rot_ + type_.rotate_buffer) % 4);
    }
    if (eff_rot_ % 2) {
        bufw_ = img_h_;
        bufh_ = img_w_;
    } else {
        bufw_ = img_w_;
        bufh_ = img_h_;
    }

    palette_[0] = {255, 255, 255};  // white
    palette_[1] = {0, 0, 0};        // black
    pal_size_ = 2;
    if (type_.bpp > 1 && !force_bw_) {
        if (type_.color_mode == TagColorMode::BWR) {
            palette_[2] = {255, 0, 0};
            pal_size_ = 3;
        } else if (type_.color_mode == TagColorMode::BWY) {
            palette_[2] = {255, 255, 0};
            pal_size_ = 3;
        } else if (type_.color_mode == TagColorMode::BWRY) {
            palette_[2] = {255, 0, 0};
            palette_[3] = {255, 255, 0};
            pal_size_ = 4;
        }
    }
    if (invert_) {
        std::swap(palette_[0], palette_[1]);
    }
    for (uint8_t i = 0; i < pal_size_; i++) {
        pal_colored_[i] = is_colored(palette_[i].r, palette_[i].g, palette_[i].b);
    }
    plane_bytes_ = (static_cast<size_t>(bufw_) * bufh_ + 7u) / 8u;
}

StreamingQuantizer::~StreamingQuantizer() {
    auto free_plane = [&](uint8_t *&p) {
        if (!p) return;
        if (planes_in_psram_) psram_free(p, plane_bytes_);
        else std::free(p);
        p = nullptr;
    };
    if (f_p0_) { std::fclose(f_p0_); f_p0_ = nullptr; }
    if (f_p1_) { std::fclose(f_p1_); f_p1_ = nullptr; }
    free_plane(ram_p0_);
    free_plane(ram_p1_);
    if (err_cur_) { std::free(err_cur_); err_cur_ = nullptr; }
    if (err_next_) { std::free(err_next_); err_next_ = nullptr; }
    if (strip_p0_) { std::free(strip_p0_); strip_p0_ = nullptr; }
    if (strip_p1_) { std::free(strip_p1_); strip_p1_ = nullptr; }
}

bool StreamingQuantizer::begin(const std::string &out_path, const std::string &scratch_dir) {
    out_path_ = out_path;
    p0_tmp_path_ = scratch_dir.empty() ? "" : (scratch_dir + "/p0.bin");
    p1_tmp_path_ = scratch_dir.empty() ? "" : (scratch_dir + "/p1.bin");

    const bool use_two_planes = (type_.bpp > 1) && !force_bw_;
    const size_t planes_needed = use_two_planes ? (plane_bytes_ * 2) : plane_bytes_;
    const bool use_sram_planes = (planes_needed <= kMaxRamPlanesBytes);
    const bool use_psram_planes = !use_sram_planes && psram_has_headroom(planes_needed);
    ram_mode_ = use_sram_planes || use_psram_planes;
    planes_in_psram_ = use_psram_planes;

    if (dither_ == 1) {
        err_cur_ = static_cast<Err *>(std::calloc(img_w_ + 4, sizeof(Err)));
        err_next_ = static_cast<Err *>(std::calloc(img_w_ + 4, sizeof(Err)));
        if (!err_cur_ || !err_next_) return false;
    }

    if (ram_mode_) {
        auto alloc_plane = [&]() -> uint8_t * {
            return planes_in_psram_ ? psram_calloc(1, plane_bytes_)
                                    : static_cast<uint8_t *>(std::calloc(1, plane_bytes_));
        };
        ram_p0_ = alloc_plane();
        if (!ram_p0_) return false;
        if (use_two_planes) {
            ram_p1_ = alloc_plane();
            if (!ram_p1_) return false;
        }
        return true;
    }

    if (p0_tmp_path_.empty()) return false;

    // Streaming file mode fallback for large displays on boards without PSRAM
    f_p0_ = std::fopen(p0_tmp_path_.c_str(), "wb+");
    if (!f_p0_) return false;
    if (use_two_planes) {
        f_p1_ = std::fopen(p1_tmp_path_.c_str(), "wb+");
        if (!f_p1_) return false;
    }
    // Pre-zero files only when random seek is required (rot=1/2/3)
    if (eff_rot_ != 0) {
        uint8_t zeros[256] = {0};
        for (size_t rem = plane_bytes_; rem > 0;) {
            size_t c = rem > sizeof(zeros) ? sizeof(zeros) : rem;
            if (std::fwrite(zeros, 1, c, f_p0_) != c) return false;
            if (f_p1_ && std::fwrite(zeros, 1, c, f_p1_) != c) return false;
            rem -= c;
        }
    } else {
        const size_t row_bytes = (bufw_ + 7u) / 8u;
        strip_p0_ = static_cast<uint8_t *>(std::calloc(16, row_bytes));
        if (!strip_p0_) return false;
        if (use_two_planes) {
            strip_p1_ = static_cast<uint8_t *>(std::calloc(16, row_bytes));
            if (!strip_p1_) return false;
        }
    }
    return true;
}

uint8_t StreamingQuantizer::quantize_pixel(int dx, int dy, uint8_t r, uint8_t g, uint8_t b,
                                           Err *cur_err, Err *next_err, int dir) {
    // Exact color fast path
    for (uint8_t c = 0; c < pal_size_; c++) {
        if (r == palette_[c].r && g == palette_[c].g && b == palette_[c].b) {
            return c;
        }
    }

    if (dither_ == 2) {
        const bool grey = is_grey(r, g, b);
        int c1 = 0, c2 = 1;
        uint32_t d1 = UINT32_MAX, d2 = UINT32_MAX;
        for (uint8_t i = 0; i < pal_size_; i++) {
            uint32_t d = color_dist(r, g, b, grey, palette_[i].r, palette_[i].g, palette_[i].b, pal_colored_[i]);
            if (d < d1) {
                c2 = c1; d2 = d1;
                c1 = i;  d1 = d;
            } else if (d < d2) {
                c2 = i;  d2 = d;
            }
        }
        const uint32_t rgb1 = (palette_[c1].r << 16) | (palette_[c1].g << 8) | palette_[c1].b;
        const uint32_t rgb2 = (palette_[c2].r << 16) | (palette_[c2].g << 8) | palette_[c2].b;
        if (rgb2 > rgb1) {
            std::swap(c1, c2);
            std::swap(d1, d2);
        }
        const float w = (d1 + d2 > 0) ? (static_cast<float>(d1) / static_cast<float>(d1 + d2)) : 0.0f;
        int level = 4;
        if (w <= 0.03f) level = 0;
        else if (w < 0.30f) level = 1;
        else if (w < 0.70f) level = 2;
        else if (w < 0.97f) level = 3;

        const bool checker = ((dx + dy) & 1) != 0;
        const bool sparse = ((dy & 1) != 0) && ((((dy / 2) + dx) & 1) != 0);
        switch (level) {
            case 0: return static_cast<uint8_t>(c1);
            case 1: return static_cast<uint8_t>(sparse ? c2 : c1);
            case 2: return static_cast<uint8_t>(checker ? c2 : c1);
            case 3: return static_cast<uint8_t>(sparse ? c1 : c2);
            default: return static_cast<uint8_t>(c2);
        }
    }

    const int er = cur_err ? (static_cast<int>(r) + ((cur_err->r + 16) >> 5)) : static_cast<int>(r);
    const int eg = cur_err ? (static_cast<int>(g) + ((cur_err->g + 16) >> 5)) : static_cast<int>(g);
    const int eb = cur_err ? (static_cast<int>(b) + ((cur_err->b + 16) >> 5)) : static_cast<int>(b);
    const bool grey = is_grey(r, g, b);

    uint8_t best = 0;
    uint32_t best_d = UINT32_MAX;
    for (uint8_t c = 0; c < pal_size_; c++) {
        uint32_t d = color_dist(er, eg, eb, grey, palette_[c].r, palette_[c].g, palette_[c].b, pal_colored_[c]);
        if (d < best_d) {
            best_d = d;
            best = c;
            if (d == 0) break;
        }
    }

    if (cur_err && next_err) {
        int32_t xr = er - static_cast<int32_t>(palette_[best].r);
        int32_t xg = eg - static_cast<int32_t>(palette_[best].g);
        int32_t xb = eb - static_cast<int32_t>(palette_[best].b);
        int32_t m = std::max(std::abs(xr), std::max(std::abs(xg), std::abs(xb)));
        if (m > 255) {
            xr = (xr * 255) / m;
            xg = (xg * 255) / m;
            xb = (xb * 255) / m;
        }
        auto add_e = [&](Err &t, int w) {
            t.r += xr * w;
            t.g += xg * w;
            t.b += xb * w;
        };
        add_e(cur_err[dir], 8);
        add_e(cur_err[2 * dir], 4);
        add_e(next_err[-2], 2);
        add_e(next_err[-1], 4);
        add_e(next_err[0], 8);
        add_e(next_err[1], 4);
        add_e(next_err[2], 2);
    }
    return best;
}

void StreamingQuantizer::set_ram_pixel(int dx, int dy, uint8_t idx) {
    if (idx >= 2) has_color_ = true;
    const size_t bit_pos = static_cast<size_t>(dy) * bufw_ + static_cast<size_t>(dx);
    const size_t byte_idx = bit_pos / 8u;
    const uint8_t mask = static_cast<uint8_t>(1u << (7u - (bit_pos % 8u)));
    if (ram_p0_ && (idx == 1 || idx == 3)) ram_p0_[byte_idx] |= mask;
    if (ram_p1_ && (idx == 2 || idx == 3)) ram_p1_[byte_idx] |= mask;
}

bool StreamingQuantizer::push_rgb888_strip(uint16_t y0, uint16_t rows, const uint8_t *rgb888) {
    const size_t row_bytes = (bufw_ + 7u) / 8u;
    if (!ram_mode_ && eff_rot_ == 0) {
        std::memset(strip_p0_, 0, static_cast<size_t>(rows) * row_bytes);
        if (strip_p1_) std::memset(strip_p1_, 0, static_cast<size_t>(rows) * row_bytes);
    }

    for (uint16_t ry = 0; ry < rows; ry++) {
        const uint16_t sy = y0 + ry;
        if (sy >= img_h_) break;
        const bool reverse = (err_cur_ != nullptr) && ((sy & 1u) != 0);
        const int dir = reverse ? -1 : 1;
        if (err_next_) std::memset(err_next_, 0, (img_w_ + 4) * sizeof(Err));

        for (uint16_t i = 0; i < img_w_; i++) {
            const uint16_t sx = reverse ? (img_w_ - 1u - i) : i;
            const uint8_t *px = rgb888 + (static_cast<size_t>(ry) * img_w_ + sx) * 3u;
            int dx = sx, dy = sy;
            if (eff_rot_ == 1) {
                dx = static_cast<int>(bufw_) - 1 - sy;
                dy = sx;
            } else if (eff_rot_ == 2) {
                dx = static_cast<int>(bufw_) - 1 - sx;
                dy = static_cast<int>(bufh_) - 1 - sy;
            } else if (eff_rot_ == 3) {
                dx = sy;
                dy = static_cast<int>(bufh_) - 1 - sx;
            }

            Err *ec = err_cur_ ? (err_cur_ + sx + 2) : nullptr;
            Err *en = err_next_ ? (err_next_ + sx + 2) : nullptr;
            const uint8_t idx = quantize_pixel(dx, dy, px[0], px[1], px[2], ec, en, dir);

            if (ram_mode_) {
                set_ram_pixel(dx, dy, idx);
            } else if (eff_rot_ == 0) {
                if (idx >= 2) has_color_ = true;
                const size_t bit_pos = static_cast<size_t>(ry) * bufw_ + static_cast<size_t>(dx);
                const size_t bidx = bit_pos / 8u;
                const uint8_t mask = static_cast<uint8_t>(1u << (7u - (bit_pos % 8u)));
                if (idx == 1 || idx == 3) strip_p0_[bidx] |= mask;
                if (strip_p1_ && (idx == 2 || idx == 3)) strip_p1_[bidx] |= mask;
            } else {
                if (idx >= 2) has_color_ = true;
                if (idx != 0) {
                    const size_t bit_pos = static_cast<size_t>(dy) * bufw_ + static_cast<size_t>(dx);
                    const size_t bidx = bit_pos / 8u;
                    const uint8_t mask = static_cast<uint8_t>(1u << (7u - (bit_pos % 8u)));
                    auto set_bit_file = [&](FILE *f) {
                        uint8_t cur = 0;
                        std::fseek(f, static_cast<long>(bidx), SEEK_SET);
                        if (std::fread(&cur, 1, 1, f) != 1) cur = 0;
                        cur |= mask;
                        std::fseek(f, static_cast<long>(bidx), SEEK_SET);
                        (void)std::fwrite(&cur, 1, 1, f);
                    };
                    if (idx == 1 || idx == 3) set_bit_file(f_p0_);
                    if (f_p1_ && (idx == 2 || idx == 3)) set_bit_file(f_p1_);
                }
            }
        }
        if (err_cur_ && err_next_) {
            std::swap(err_cur_, err_next_);
        }
    }

    if (!ram_mode_ && eff_rot_ == 0) {
        const size_t valid_rows = std::min<size_t>(rows, img_h_ - y0);
        const size_t nbytes = valid_rows * row_bytes;
        if (std::fwrite(strip_p0_, 1, nbytes, f_p0_) != nbytes) return false;
        if (f_p1_ && std::fwrite(strip_p1_, 1, nbytes, f_p1_) != nbytes) return false;
    }
    return true;
}

namespace {

struct OutputSink {
    FILE *file{nullptr};
    PsramBuffer *ram{nullptr};

    bool write(const void *data, size_t len) const {
        if (len == 0) return true;
        if (ram) return ram->append(static_cast<const uint8_t *>(data), len);
        return file && (std::fwrite(data, 1, len, file) == len);
    }
};

bool g5_sink_write_cb(void *ctx, const uint8_t *data, uint16_t len) {
    return static_cast<const OutputSink *>(ctx)->write(data, len);
}

bool encode_plane_to_g5(const OutputSink &sink, const uint8_t *ram_plane, FILE *file_plane,
                        uint16_t width, uint16_t height, uint32_t *out_bytes) {
    auto *enc = static_cast<oepl_g5_enc_t *>(std::calloc(1, sizeof(oepl_g5_enc_t)));
    if (!enc) return false;

    const uint16_t row_bytes = static_cast<uint16_t>(width >> 3);
    bool ok = oepl_g5_enc_init(enc, width, height, g5_sink_write_cb, const_cast<OutputSink *>(&sink));
    if (ok && file_plane) {
        std::fflush(file_plane);
        std::fseek(file_plane, 0, SEEK_SET);
    }

    uint8_t row_buf[OEPL_G5_MAX_ROW_BYTES];
    for (uint16_t y = 0; ok && y < height; y++) {
        const uint8_t *row_ptr = nullptr;
        if (ram_plane) {
            row_ptr = ram_plane + static_cast<size_t>(y) * row_bytes;
        } else {
            if (std::fread(row_buf, 1, row_bytes, file_plane) != row_bytes) {
                ok = false;
                break;
            }
            row_ptr = row_buf;
        }
        ok = oepl_g5_enc_push_row(enc, row_ptr);
    }
    if (ok) {
        ok = oepl_g5_enc_finish(enc, out_bytes);
    }
    std::free(enc);
    return ok;
}

bool write_raw_planes(const OutputSink &sink, bool ram_mode, bool write_two_planes,
                      size_t plane_bytes, const uint8_t *ram_p0, const uint8_t *ram_p1,
                      FILE *f_p0, FILE *f_p1) {
    if (ram_mode) {
        if (!sink.write(ram_p0, plane_bytes)) return false;
        if (write_two_planes && ram_p1 && !sink.write(ram_p1, plane_bytes)) return false;
        return true;
    }
    auto copy_file = [&](FILE *src) -> bool {
        std::fflush(src);
        std::fseek(src, 0, SEEK_SET);
        uint8_t buf[512];
        size_t copied = 0;
        while (copied < plane_bytes) {
            size_t want = std::min(sizeof(buf), plane_bytes - copied);
            size_t rd = std::fread(buf, 1, want, src);
            if (rd == 0) break;
            if (!sink.write(buf, rd)) return false;
            copied += rd;
        }
        return copied == plane_bytes;
    };
    if (!copy_file(f_p0)) return false;
    if (write_two_planes && f_p1 && !copy_file(f_p1)) return false;
    return true;
}

}  // namespace

ImageConvertResult StreamingQuantizer::finish(bool allow_g5) {
    ImageConvertResult res;

    auto cleanup = [&]() {
        auto free_plane = [&](uint8_t *&p) {
            if (!p) return;
            if (planes_in_psram_) psram_free(p, plane_bytes_);
            else std::free(p);
            p = nullptr;
        };
        if (f_p0_) { std::fclose(f_p0_); f_p0_ = nullptr; }
        if (f_p1_) { std::fclose(f_p1_); f_p1_ = nullptr; }
        free_plane(ram_p0_);
        free_plane(ram_p1_);
        if (err_cur_) { std::free(err_cur_); err_cur_ = nullptr; }
        if (err_next_) { std::free(err_next_); err_next_ = nullptr; }
        if (strip_p0_) { std::free(strip_p0_); strip_p0_ = nullptr; }
        if (strip_p1_) { std::free(strip_p1_); strip_p1_ = nullptr; }
        if (!p0_tmp_path_.empty()) std::remove(p0_tmp_path_.c_str());
        if (!p1_tmp_path_.empty()) std::remove(p1_tmp_path_.c_str());
    };

    const bool write_two_planes = (type_.bpp > 1 && has_color_);
    res.has_color = has_color_;
    res.datatype = write_two_planes ? DATATYPE_IMG_RAW_2BPP : DATATYPE_IMG_RAW_1BPP;

    const size_t raw_size = write_two_planes ? (plane_bytes_ * 2u) : plane_bytes_;
    const bool to_ram = out_path_.empty();
    std::shared_ptr<PsramBuffer> out_buf;
    if (to_ram) {
        out_buf = std::make_shared<PsramBuffer>();
        if (!out_buf->reserve(raw_size)) {
            cleanup();
            res.error = "OOM allocating PSRAM image output";
            return res;
        }
        res.used_psram = true;
    } else {
        res.used_psram = planes_in_psram_;
    }

    bool used_g5 = false;
    const bool g5_eligible = allow_g5 && bufw_ > 0 && bufh_ > 0 && bufw_ <= OEPL_G5_MAX_WIDTH &&
                             (bufw_ & 7u) == 0u && (static_cast<size_t>(bufw_ >> 3) * bufh_) == plane_bytes_;

    if (g5_eligible) {
        FILE *fout = to_ram ? nullptr : std::fopen(out_path_.c_str(), "wb");
        if (to_ram || fout) {
            OutputSink sink{fout, out_buf.get()};
            oepl_g5_header_t hdr{};
            hdr.magic[0] = OEPL_G5_MAGIC_0;
            hdr.magic[1] = OEPL_G5_MAGIC_1;
            hdr.flags = write_two_planes ? OEPL_G5_FLAG_2BPP : 0U;
            hdr.width = bufw_;
            hdr.height = bufh_;

            bool ok = sink.write(&hdr, sizeof(hdr));
            uint32_t p0_sz = 0;
            uint32_t p1_sz = 0;
            if (ok) {
                ok = encode_plane_to_g5(sink, ram_mode_ ? ram_p0_ : nullptr,
                                        ram_mode_ ? nullptr : f_p0_, bufw_, bufh_, &p0_sz);
            }
            if (ok && write_two_planes) {
                ok = encode_plane_to_g5(sink, ram_mode_ ? ram_p1_ : nullptr,
                                        ram_mode_ ? nullptr : f_p1_, bufw_, bufh_, &p1_sz);
            }
            hdr.p0_comp_size = p0_sz;
            hdr.p1_comp_size = p1_sz;
            const size_t g5_size = sizeof(hdr) + p0_sz + p1_sz;
            if (ok && g5_size < raw_size) {
                if (to_ram) {
                    std::memcpy(out_buf->data(), &hdr, sizeof(hdr));
                    res.datatype = DATATYPE_IMG_G5;
                    used_g5 = true;
                } else {
                    std::fflush(fout);
                    std::fseek(fout, 0, SEEK_SET);
                    if (std::fwrite(&hdr, 1, sizeof(hdr), fout) == sizeof(hdr)) {
                        res.datatype = DATATYPE_IMG_G5;
                        used_g5 = true;
                    }
                }
            }
            if (fout) std::fclose(fout);
        }
    }

    if (!used_g5) {
        FILE *fout = nullptr;
        if (to_ram) {
            out_buf->reset_size();
        } else {
            fout = std::fopen(out_path_.c_str(), "wb");
            if (!fout) {
                res.error = "failed to open output raw file";
                cleanup();
                return res;
            }
        }

        OutputSink sink{fout, out_buf.get()};
        const bool write_ok = write_raw_planes(sink, ram_mode_, write_two_planes,
                                               plane_bytes_, ram_p0_, ram_p1_, f_p0_, f_p1_);
        if (fout) std::fclose(fout);

        if (!write_ok) {
            cleanup();
            res.error = "failed writing raw output";
            return res;
        }
    }

    cleanup();

    if (to_ram) {
        if (!compute_buffer_md5(out_buf->data(), out_buf->size(), res.md5, &res.data_ver, &res.output_size)) {
            res.error = "failed hashing PSRAM output";
            return res;
        }
        res.ram_output = std::move(out_buf);
    } else {
        if (!compute_file_md5(out_path_, res.md5, &res.data_ver, &res.output_size)) {
            res.error = "failed hashing raw output";
            return res;
        }
    }
    res.ok = true;
    return res;
}

// --- TJpgDec streaming decode glue ---------------------------------------------------------------

namespace {

struct JpegStripCtx {
    FILE *file{nullptr};
    const uint8_t *mem{nullptr};
    size_t mem_len{0};
    size_t mem_pos{0};
    StreamingQuantizer *quant{nullptr};
    uint16_t img_w{0};
    uint16_t img_h{0};
    uint16_t strip_h{16};
    uint16_t strip_y0{0};
    uint8_t *strip_rgb{nullptr};
    bool strip_dirty{false};
    bool failed{false};
};

UINT jpg_in_func(JDEC *jd, BYTE *buff, UINT nbyte) {
    auto *ctx = static_cast<JpegStripCtx *>(jd->device);
    if (!ctx) return 0;
    if (ctx->mem) {
        const size_t avail = (ctx->mem_pos < ctx->mem_len) ? (ctx->mem_len - ctx->mem_pos) : 0u;
        const size_t step = std::min<size_t>(nbyte, avail);
        if (buff && step > 0) {
            std::memcpy(buff, ctx->mem + ctx->mem_pos, step);
        }
        ctx->mem_pos += step;
        return static_cast<UINT>(step);
    }
    if (!ctx->file) return 0;
    if (buff) {
        return static_cast<UINT>(std::fread(buff, 1, nbyte, ctx->file));
    }
    return (std::fseek(ctx->file, static_cast<long>(nbyte), SEEK_CUR) == 0) ? nbyte : 0;
}

UINT jpg_out_func(JDEC *jd, void *bitmap, JRECT *rect) {
    auto *ctx = static_cast<JpegStripCtx *>(jd->device);
    if (!ctx || ctx->failed) return 0;

    if (ctx->strip_dirty && rect->top >= ctx->strip_y0 + ctx->strip_h) {
        const uint16_t rows = std::min<uint16_t>(ctx->strip_h, ctx->img_h - ctx->strip_y0);
        if (!ctx->quant->push_rgb888_strip(ctx->strip_y0, rows, ctx->strip_rgb)) {
            ctx->failed = true;
            return 0;
        }
        ctx->strip_dirty = false;
    }

    if (!ctx->strip_dirty) {
        ctx->strip_y0 = rect->top;
        std::memset(ctx->strip_rgb, 0xFF, static_cast<size_t>(ctx->img_w) * ctx->strip_h * 3u);
        ctx->strip_dirty = true;
    }

    const uint8_t *src = static_cast<const uint8_t *>(bitmap);
    const uint16_t rw = static_cast<uint16_t>(rect->right - rect->left + 1);
    const uint16_t rh = static_cast<uint16_t>(rect->bottom - rect->top + 1);
    for (uint16_t y = 0; y < rh; y++) {
        const uint16_t abs_y = rect->top + y;
        if (abs_y >= ctx->strip_y0 + ctx->strip_h || abs_y >= ctx->img_h) continue;
        const uint16_t dy = abs_y - ctx->strip_y0;
        const uint16_t copy_w = (rect->left + rw <= ctx->img_w) ? rw : (ctx->img_w > rect->left ? ctx->img_w - rect->left : 0);
        if (copy_w > 0) {
            std::memcpy(ctx->strip_rgb + (static_cast<size_t>(dy) * ctx->img_w + rect->left) * 3u,
                        src + static_cast<size_t>(y) * rw * 3u,
                        static_cast<size_t>(copy_w) * 3u);
        }
    }
    return 1;
}

}  // namespace

namespace {

ImageConvertResult convert_jpeg_ctx_to_raw(JpegStripCtx &ctx,
                                           const std::string &out_path,
                                           const std::string &scratch_dir,
                                           const TagTypeInfo &tag_type,
                                           uint8_t tag_rotate,
                                           uint8_t dither,
                                           bool invert,
                                           bool allow_g5,
                                           bool force_bw) {
    ImageConvertResult err_res;
    constexpr size_t kWorkBufSize = 4096;
    void *work = std::malloc(kWorkBufSize);
    if (!work) {
        err_res.error = "OOM allocating JPEG workspace";
        return err_res;
    }

    JDEC jdec{};
    JRESULT rc = jd_prepare(&jdec, jpg_in_func, work, kWorkBufSize, &ctx);
    if (rc != JDR_OK || jdec.width == 0 || jdec.height == 0 || jdec.width > 1280) {
        std::free(work);
        err_res.error = "invalid or unsupported JPEG";
        return err_res;
    }

    ctx.img_w = static_cast<uint16_t>(jdec.width);
    ctx.img_h = static_cast<uint16_t>(jdec.height);
    ctx.strip_h = static_cast<uint16_t>(jdec.msy > 0 ? jdec.msy * 8 : 16);
    if (ctx.strip_h > 16) ctx.strip_h = 16;

    StreamingQuantizer quant(ctx.img_w, ctx.img_h, tag_type, tag_rotate, dither, invert, force_bw);
    if (!quant.begin(out_path, scratch_dir)) {
        std::free(work);
        err_res.error = "failed initializing quantizer buffers";
        return err_res;
    }
    ctx.quant = &quant;
    ctx.strip_rgb = static_cast<uint8_t *>(std::malloc(static_cast<size_t>(ctx.img_w) * ctx.strip_h * 3u));
    if (!ctx.strip_rgb) {
        std::free(work);
        err_res.error = "OOM allocating JPEG strip buffer";
        return err_res;
    }

    rc = jd_decomp(&jdec, jpg_out_func, 0);
    if (rc == JDR_OK && !ctx.failed && ctx.strip_dirty) {
        const uint16_t rows = std::min<uint16_t>(ctx.strip_h, ctx.img_h - ctx.strip_y0);
        if (!quant.push_rgb888_strip(ctx.strip_y0, rows, ctx.strip_rgb)) {
            ctx.failed = true;
        }
    }

    std::free(ctx.strip_rgb);
    ctx.strip_rgb = nullptr;
    std::free(work);

    if (rc != JDR_OK || ctx.failed) {
        err_res.error = "JPEG decompression failed";
        return err_res;
    }
    return quant.finish(allow_g5);
}

}  // namespace

ImageConvertResult convert_jpeg_file_to_raw(const std::string &jpg_path,
                                            const std::string &out_path,
                                            const std::string &scratch_dir,
                                            const TagTypeInfo &tag_type,
                                            uint8_t tag_rotate,
                                            uint8_t dither,
                                            bool invert,
                                            bool allow_g5,
                                            bool force_bw) {
    ImageConvertResult err_res;
    FILE *f = std::fopen(jpg_path.c_str(), "rb");
    if (!f) {
        err_res.error = "cannot open uploaded JPEG";
        return err_res;
    }

    JpegStripCtx ctx;
    ctx.file = f;
    ImageConvertResult res = convert_jpeg_ctx_to_raw(
        ctx, out_path, scratch_dir, tag_type, tag_rotate, dither, invert, allow_g5, force_bw);
    std::fclose(f);
    return res;
}

ImageConvertResult convert_jpeg_buffer_to_raw(const uint8_t *jpg_data,
                                              size_t jpg_len,
                                              const std::string &out_path,
                                              const std::string &scratch_dir,
                                              const TagTypeInfo &tag_type,
                                              uint8_t tag_rotate,
                                              uint8_t dither,
                                              bool invert,
                                              bool allow_g5,
                                              bool force_bw) {
    ImageConvertResult err_res;
    if (!jpg_data || jpg_len == 0) {
        err_res.error = "empty uploaded JPEG";
        return err_res;
    }

    JpegStripCtx ctx;
    ctx.mem = jpg_data;
    ctx.mem_len = jpg_len;
    return convert_jpeg_ctx_to_raw(
        ctx, out_path, scratch_dir, tag_type, tag_rotate, dither, invert, allow_g5, force_bw);
}

}  // namespace oepl_ap
