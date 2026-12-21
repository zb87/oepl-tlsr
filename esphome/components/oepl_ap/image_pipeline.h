#pragma once

/**
 * @file image_pipeline.h
 * @brief Low-RAM streaming JPEG-to-EPD (1bpp/2bpp planar) converter for OEPL.
 */

#include <cstdint>
#include <memory>
#include <string>

#include "psram_buf.h"
#include "tag_types_table.h"

namespace oepl_ap {

struct ImageConvertResult {
    bool ok{false};
    uint8_t datatype{0};      // DATATYPE_IMG_RAW_1BPP, DATATYPE_IMG_RAW_2BPP, or DATATYPE_IMG_G5
    uint32_t output_size{0};
    uint8_t md5[16]{};
    uint64_t data_ver{0};
    bool has_color{false};
    bool used_psram{false};
    std::shared_ptr<PsramBuffer> ram_output;
    std::string error;
};

// Convert a baseline JPEG file at `jpg_path` into an OEPL planar bitmap (raw or G5-compressed).
// If `out_path` is empty, stores the encoded output in `ImageConvertResult::ram_output` (PSRAM).
// Quantization planes use internal SRAM (<=36 KB), PSRAM when available, or `scratch_dir` files as fallback.
ImageConvertResult convert_jpeg_file_to_raw(const std::string &jpg_path,
                                            const std::string &out_path,
                                            const std::string &scratch_dir,
                                            const TagTypeInfo &tag_type,
                                            uint8_t tag_rotate,
                                            uint8_t dither,
                                            bool invert,
                                            bool allow_g5 = false,
                                            bool force_bw = false);

// Convert an in-memory baseline JPEG buffer (e.g., uploaded into PSRAM) into an OEPL planar bitmap.
ImageConvertResult convert_jpeg_buffer_to_raw(const uint8_t *jpg_data,
                                              size_t jpg_len,
                                              const std::string &out_path,
                                              const std::string &scratch_dir,
                                              const TagTypeInfo &tag_type,
                                              uint8_t tag_rotate,
                                              uint8_t dither,
                                              bool invert,
                                              bool allow_g5 = false,
                                              bool force_bw = false);

// Core pixel-strip quantizer (shared with host unit tests; accepts RGB888 rows).
class StreamingQuantizer {
  public:
    StreamingQuantizer(uint16_t img_w, uint16_t img_h, const TagTypeInfo &type,
                       uint8_t tag_rotate, uint8_t dither, bool invert, bool force_bw = false);
    ~StreamingQuantizer();

    bool begin(const std::string &out_path, const std::string &scratch_dir);
    // Feed `rows` full horizontal RGB888 scanlines starting at `y0` (rows <= 16).
    bool push_rgb888_strip(uint16_t y0, uint16_t rows, const uint8_t *rgb888);
    ImageConvertResult finish(bool allow_g5 = false);

    uint16_t buf_width() const { return bufw_; }
    uint16_t buf_height() const { return bufh_; }
    bool in_ram_mode() const { return ram_mode_; }
    bool planes_in_psram() const { return planes_in_psram_; }

  private:
    struct RGB {
        uint8_t r, g, b;
    };
    struct Err {
        int32_t r, g, b;
    };

    uint8_t quantize_pixel(int dx, int dy, uint8_t r, uint8_t g, uint8_t b, Err *cur_err, Err *next_err, int dir);
    void set_ram_pixel(int dx, int dy, uint8_t idx);

    uint16_t img_w_;
    uint16_t img_h_;
    TagTypeInfo type_;
    uint8_t tag_rotate_;
    uint8_t eff_rot_{0};
    uint16_t bufw_{0};
    uint16_t bufh_{0};
    uint8_t dither_;
    bool invert_;
    bool force_bw_{false};

    RGB palette_[4]{};
    bool pal_colored_[4]{};
    uint8_t pal_size_{2};

    size_t plane_bytes_{0};
    bool ram_mode_{false};
    bool planes_in_psram_{false};
    bool has_color_{false};

    std::string out_path_;
    std::string p0_tmp_path_;
    std::string p1_tmp_path_;
    FILE *f_p0_{nullptr};
    FILE *f_p1_{nullptr};

    uint8_t *ram_p0_{nullptr};
    uint8_t *ram_p1_{nullptr};
    Err *err_cur_{nullptr};
    Err *err_next_{nullptr};

    // Strip output buffers for streaming rot=0 / rot=2
    uint8_t *strip_p0_{nullptr};
    uint8_t *strip_p1_{nullptr};
};

// Compute MD5 of a file or memory buffer (first 8 bytes LE -> data_ver)
bool compute_file_md5(const std::string &path, uint8_t md5_out[16], uint64_t *ver_out, uint32_t *size_out);
bool compute_buffer_md5(const uint8_t *data, size_t len, uint8_t md5_out[16], uint64_t *ver_out, uint32_t *size_out);

}  // namespace oepl_ap
