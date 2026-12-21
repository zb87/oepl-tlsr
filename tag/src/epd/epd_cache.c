#include "epd_cache.h"

#include <stddef.h>
#include <string.h>

static uint32_t align4(uint32_t v) {
    return (v + 3UL) & ~3UL;
}

static uint32_t part_base_addr(const epd_cache_ctx_t *ctx, uint8_t part) {
    return ctx->base_addr + (uint32_t)part * ctx->part_size;
}

static bool valid_part_hdr(const epd_part_hdr_t *ph) {
    return ph->magic == EPD_PART_MAGIC && ph->seq != 0UL && ph->seq != 0xFFFFFFFFUL;
}

static bool valid_rec_hdr(const epd_rec_hdr_t *rh, uint32_t off, uint32_t part_size) {
    if (rh->magic != EPD_REC_MAGIC || rh->valid != EPD_REC_VALID_FLAG || rh->data_size == 0UL) {
        return false;
    }
    uint32_t rec_total = align4((uint32_t)sizeof(epd_rec_hdr_t) + rh->data_size);
    if (rec_total < rh->data_size) return false;
    if (off + rec_total > part_size) return false;
    return true;
}

static bool is_region_blank(const epd_cache_ctx_t *ctx, uint32_t addr, uint32_t len) {
    uint8_t buf[128];
    while (len > 0UL) {
        uint32_t chunk = (len > (uint32_t)sizeof(buf)) ? (uint32_t)sizeof(buf) : len;
        ctx->read_fn(ctx->user_ctx, addr, chunk, buf);
        for (uint32_t i = 0; i < chunk; i++) {
            if (buf[i] != 0xFFU) return false;
        }
        addr += chunk;
        len -= chunk;
    }
    return true;
}

static void ensure_scanned(epd_cache_ctx_t *ctx) {
    if (ctx->scanned) return;

    ctx->has_active = false;
    ctx->tail_dirty = false;
    ctx->active_part = 0U;
    ctx->active_write_off = sizeof(epd_part_hdr_t);
    ctx->next_part_seq = 0UL;
    ctx->next_rec_seq = 0UL;

    uint32_t best_seq = 0UL;
    uint8_t best_part = 0U;
    bool found_part = false;

    for (uint8_t p = 0; p < ctx->num_parts; p++) {
        epd_part_hdr_t ph;
        uint32_t base = part_base_addr(ctx, p);
        ctx->read_fn(ctx->user_ctx, base, sizeof(ph), (uint8_t *)&ph);
        if (!valid_part_hdr(&ph)) continue;

        if (!found_part || (int32_t)(ph.seq - best_seq) > 0) {
            found_part = true;
            best_seq = ph.seq;
            best_part = p;
        }

        uint32_t off = (uint32_t)sizeof(epd_part_hdr_t);
        while (off + (uint32_t)sizeof(epd_rec_hdr_t) <= ctx->part_size) {
            epd_rec_hdr_t rh;
            ctx->read_fn(ctx->user_ctx, base + off, sizeof(rh), (uint8_t *)&rh);
            if (!valid_rec_hdr(&rh, off, ctx->part_size)) break;
            if ((int32_t)(rh.seq - ctx->next_rec_seq) > 0) {
                ctx->next_rec_seq = rh.seq;
            }
            off += align4((uint32_t)sizeof(epd_rec_hdr_t) + rh.data_size);
        }
    }

    if (found_part) {
        ctx->next_part_seq = best_seq;
        epd_part_hdr_t best_ph;
        uint32_t best_base = part_base_addr(ctx, best_part);
        ctx->read_fn(ctx->user_ctx, best_base, sizeof(best_ph), (uint8_t *)&best_ph);

        if (best_ph.state == EPD_PART_STATE_ACTIVE) {
            uint32_t off = (uint32_t)sizeof(epd_part_hdr_t);
            while (off + (uint32_t)sizeof(epd_rec_hdr_t) <= ctx->part_size) {
                epd_rec_hdr_t rh;
                ctx->read_fn(ctx->user_ctx, best_base + off, sizeof(rh), (uint8_t *)&rh);
                if (!valid_rec_hdr(&rh, off, ctx->part_size)) break;
                off += align4((uint32_t)sizeof(epd_rec_hdr_t) + rh.data_size);
            }
            ctx->has_active = true;
            ctx->active_part = best_part;
            ctx->active_write_off = off;
        }
    }

    ctx->scanned = true;
}

static void lock_partition(epd_cache_ctx_t *ctx, uint8_t part) {
    uint32_t state_addr = part_base_addr(ctx, part) + (uint32_t)offsetof(epd_part_hdr_t, state);
    uint8_t cur_state = EPD_PART_STATE_ACTIVE;
    ctx->read_fn(ctx->user_ctx, state_addr, 1UL, &cur_state);
    if (cur_state != EPD_PART_STATE_LOCKED) {
        uint8_t locked = EPD_PART_STATE_LOCKED;
        ctx->write_fn(ctx->user_ctx, state_addr, 1UL, &locked);
    }
}

static uint8_t pick_victim_partition(const epd_cache_ctx_t *ctx) {
    if (ctx->num_parts <= 1U) return 0U;

    uint8_t oldest_part = 0U;
    uint32_t oldest_seq = 0UL;
    bool found_locked = false;

    for (uint8_t p = 0; p < ctx->num_parts; p++) {
        if (ctx->has_active && p == ctx->active_part) continue;

        epd_part_hdr_t ph;
        ctx->read_fn(ctx->user_ctx, part_base_addr(ctx, p), sizeof(ph), (uint8_t *)&ph);
        if (!valid_part_hdr(&ph)) {
            return p; // Prefer empty / uninitialized partition first
        }
        if (!found_locked || (int32_t)(ph.seq - oldest_seq) < 0) {
            found_locked = true;
            oldest_seq = ph.seq;
            oldest_part = p;
        }
    }
    return oldest_part;
}

static void activate_partition(epd_cache_ctx_t *ctx, uint8_t victim) {
    uint32_t base = part_base_addr(ctx, victim);
    for (uint32_t off = 0UL; off < ctx->part_size; off += EPD_FLASH_SECTOR_SIZE) {
        ctx->erase_fn(ctx->user_ctx, base + off);
    }

    ctx->next_part_seq++;
    if (ctx->next_part_seq == 0UL || ctx->next_part_seq == 0xFFFFFFFFUL) {
        ctx->next_part_seq = 1UL;
    }

    epd_part_hdr_t ph;
    memset(&ph, 0, sizeof(ph));
    ph.magic = EPD_PART_MAGIC;
    ph.seq = ctx->next_part_seq;
    ph.boot_guard = 0UL; // Offset +0x08 strictly 0x00000000
    ph.state = EPD_PART_STATE_ACTIVE;
    ctx->write_fn(ctx->user_ctx, base, sizeof(ph), (const uint8_t *)&ph);

    ctx->has_active = true;
    ctx->tail_dirty = false;
    ctx->active_part = victim;
    ctx->active_write_off = (uint32_t)sizeof(epd_part_hdr_t);
}

void epd_cache_init(epd_cache_ctx_t *ctx, uint32_t base_addr, uint32_t part_size, uint8_t num_parts,
                    epd_cache_read_fn read_fn, epd_cache_write_fn write_fn,
                    epd_cache_erase_fn erase_fn, void *user_ctx) {
    memset(ctx, 0, sizeof(*ctx));
    ctx->base_addr = base_addr;
    ctx->part_size = part_size;
    ctx->num_parts = num_parts;
    ctx->read_fn = read_fn;
    ctx->write_fn = write_fn;
    ctx->erase_fn = erase_fn;
    ctx->user_ctx = user_ctx;
}

bool epd_cache_find(epd_cache_ctx_t *ctx, uint64_t data_ver, uint32_t data_size, uint8_t data_type,
                    uint32_t *out_data_addr) {
    if (!ctx || !ctx->read_fn || data_ver == 0ULL || data_size == 0UL) return false;
    if ((uint32_t)sizeof(epd_part_hdr_t) + (uint32_t)sizeof(epd_rec_hdr_t) + data_size > ctx->part_size) {
        return false;
    }

    ensure_scanned(ctx);

    uint32_t best_addr = 0UL;
    uint32_t best_seq = 0UL;
    bool found = false;

    for (uint8_t p = 0; p < ctx->num_parts; p++) {
        uint32_t base = part_base_addr(ctx, p);
        epd_part_hdr_t ph;
        ctx->read_fn(ctx->user_ctx, base, sizeof(ph), (uint8_t *)&ph);
        if (!valid_part_hdr(&ph)) continue;

        uint32_t off = (uint32_t)sizeof(epd_part_hdr_t);
        while (off + (uint32_t)sizeof(epd_rec_hdr_t) <= ctx->part_size) {
            epd_rec_hdr_t rh;
            ctx->read_fn(ctx->user_ctx, base + off, sizeof(rh), (uint8_t *)&rh);
            if (!valid_rec_hdr(&rh, off, ctx->part_size)) break;

            if (rh.data_ver == data_ver && rh.data_size == data_size && rh.data_type == data_type) {
                if (!found || (int32_t)(rh.seq - best_seq) > 0) {
                    found = true;
                    best_seq = rh.seq;
                    best_addr = base + off + (uint32_t)sizeof(epd_rec_hdr_t);
                }
            }
            off += align4((uint32_t)sizeof(epd_rec_hdr_t) + rh.data_size);
        }
    }

    if (found && out_data_addr) {
        *out_data_addr = best_addr;
    }
    return found;
}

bool epd_cache_stage_begin(epd_cache_ctx_t *ctx, uint64_t data_ver, uint32_t data_size,
                           uint8_t data_type, uint8_t lut, uint32_t *out_data_addr) {
    if (!ctx || !ctx->read_fn || !ctx->write_fn || !ctx->erase_fn || data_size == 0UL) {
        return false;
    }
    uint32_t rec_total = align4((uint32_t)sizeof(epd_rec_hdr_t) + data_size);
    if (rec_total < data_size || (uint32_t)sizeof(epd_part_hdr_t) + rec_total > ctx->part_size) {
        return false;
    }

    ensure_scanned(ctx);

    bool fits_active = false;
    if (ctx->has_active && !ctx->tail_dirty &&
        ctx->active_write_off + rec_total <= ctx->part_size) {
        uint32_t write_addr = part_base_addr(ctx, ctx->active_part) + ctx->active_write_off;
        if (is_region_blank(ctx, write_addr, rec_total)) {
            fits_active = true;
        }
    }

    if (!fits_active) {
        if (ctx->has_active && ctx->num_parts > 1U) {
            lock_partition(ctx, ctx->active_part);
        }
        uint8_t victim = pick_victim_partition(ctx);
        activate_partition(ctx, victim);
    }

    ctx->pending_active = true;
    ctx->tail_dirty = true;
    ctx->pending_rec_off = ctx->active_write_off;
    ctx->pending_data_addr = part_base_addr(ctx, ctx->active_part) +
                             ctx->pending_rec_off + (uint32_t)sizeof(epd_rec_hdr_t);

    memset(&ctx->pending_hdr, 0, sizeof(ctx->pending_hdr));
    ctx->pending_hdr.magic = EPD_REC_MAGIC;
    ctx->pending_hdr.data_ver = data_ver;
    ctx->pending_hdr.data_size = data_size;
    ctx->pending_hdr.data_type = data_type;
    ctx->pending_hdr.lut = lut;
    ctx->pending_hdr.valid = EPD_REC_VALID_FLAG;

    if (out_data_addr) {
        *out_data_addr = ctx->pending_data_addr;
    }
    return true;
}

bool epd_cache_stage_write_block(epd_cache_ctx_t *ctx, uint8_t block_id,
                                 const uint8_t *data, uint16_t len) {
    if (!ctx || !ctx->pending_active || !data || len == 0U) return false;
    uint32_t offset = (uint32_t)block_id * 4096UL;
    if (offset + len > ctx->pending_hdr.data_size) return false;

    ctx->write_fn(ctx->user_ctx, ctx->pending_data_addr + offset, len, data);
    return true;
}

bool epd_cache_stage_commit(epd_cache_ctx_t *ctx) {
    if (!ctx || !ctx->pending_active) return false;

    ctx->next_rec_seq++;
    if (ctx->next_rec_seq == 0UL || ctx->next_rec_seq == 0xFFFFFFFFUL) {
        ctx->next_rec_seq = 1UL;
    }
    ctx->pending_hdr.seq = ctx->next_rec_seq;

    uint32_t rec_addr = part_base_addr(ctx, ctx->active_part) + ctx->pending_rec_off;
    ctx->write_fn(ctx->user_ctx, rec_addr, sizeof(ctx->pending_hdr),
                  (const uint8_t *)&ctx->pending_hdr);

    ctx->active_write_off = ctx->pending_rec_off +
                            align4((uint32_t)sizeof(epd_rec_hdr_t) + ctx->pending_hdr.data_size);
    ctx->pending_active = false;
    ctx->tail_dirty = false;
    return true;
}
