#ifndef _EPD_CACHE_H_
#define _EPD_CACHE_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define EPD_PART_MAGIC         0x5054524FUL // 'ORPT'
#define EPD_REC_MAGIC          0x4345524FUL // 'OREC'
#define EPD_PART_STATE_ACTIVE  0xFFU
#define EPD_PART_STATE_LOCKED  0x00U
#define EPD_REC_VALID_FLAG     0x01U
#define EPD_FLASH_SECTOR_SIZE  4096UL

typedef struct __attribute__((packed)) {
    uint32_t magic;        // 0x00: 'ORPT'
    uint32_t seq;          // 0x04: monotonic partition sequence
    uint32_t boot_guard;   // 0x08: always 0x00000000 (Telink ROM boot guard)
    uint8_t  state;        // 0x0C: 0xFF = active, 0x00 = locked
    uint8_t  reserved[51]; // 0x0D..0x3F (64 bytes total)
} epd_part_hdr_t;

typedef struct __attribute__((packed)) {
    uint32_t magic;        // 0x00: 'OREC'
    uint32_t seq;          // 0x04: monotonic record sequence
    uint64_t data_ver;     // 0x08: OEPL dataVer
    uint32_t data_size;    // 0x10: payload byte length
    uint8_t  data_type;    // 0x14: RAW_1BPP / RAW_2BPP / G5
    uint8_t  lut;          // 0x15: LUT mode
    uint8_t  valid;        // 0x16: 0x01 when committed
    uint8_t  reserved;     // 0x17 (24 bytes total)
} epd_rec_hdr_t;

typedef void (*epd_cache_read_fn)(void *user_ctx, uint32_t addr, uint32_t len, uint8_t *buf);
typedef void (*epd_cache_write_fn)(void *user_ctx, uint32_t addr, uint32_t len, const uint8_t *buf);
typedef void (*epd_cache_erase_fn)(void *user_ctx, uint32_t sector_addr);

typedef struct {
    epd_cache_read_fn  read_fn;
    epd_cache_write_fn write_fn;
    epd_cache_erase_fn erase_fn;
    void              *user_ctx;

    uint32_t base_addr;
    uint32_t part_size;
    uint8_t  num_parts;

    bool     scanned;
    bool     has_active;
    bool     tail_dirty;
    uint8_t  active_part;
    uint32_t active_write_off;
    uint32_t next_part_seq;
    uint32_t next_rec_seq;

    bool          pending_active;
    uint32_t      pending_rec_off;
    uint32_t      pending_data_addr;
    epd_rec_hdr_t pending_hdr;
} epd_cache_ctx_t;

void epd_cache_init(epd_cache_ctx_t *ctx, uint32_t base_addr, uint32_t part_size, uint8_t num_parts,
                    epd_cache_read_fn read_fn, epd_cache_write_fn write_fn,
                    epd_cache_erase_fn erase_fn, void *user_ctx);

bool epd_cache_find(epd_cache_ctx_t *ctx, uint64_t data_ver, uint32_t data_size, uint8_t data_type,
                    uint32_t *out_data_addr);

bool epd_cache_stage_begin(epd_cache_ctx_t *ctx, uint64_t data_ver, uint32_t data_size,
                           uint8_t data_type, uint8_t lut, uint32_t *out_data_addr);

bool epd_cache_stage_write_block(epd_cache_ctx_t *ctx, uint8_t block_id,
                                 const uint8_t *data, uint16_t len);

bool epd_cache_stage_commit(epd_cache_ctx_t *ctx);

#ifdef __cplusplus
}
#endif

#endif // _EPD_CACHE_H_
