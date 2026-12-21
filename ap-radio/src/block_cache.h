#pragma once

/**
 * @file block_cache.h
 * @brief Static zero-malloc LRU 4 KB block cache for OEPL Radio Protocol v2.
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define CACHE_FULL      (-1)
#define CACHE_BAD_CHUNK (-2)

void cache_init(void);
uint16_t cache_kb(void);
uint16_t cache_used_kb(void);

int cache_find(uint64_t ver, uint8_t block_id);
bool cache_complete(int slot);
const uint8_t *cache_buffer(int slot);
void cache_touch(int slot);

int cache_chunk(uint64_t ver, uint32_t offset, uint32_t total_size, const uint8_t *bytes, size_t n);
void cache_pin(int slot);
void cache_drop(int slot);
void cache_drop_ver(uint64_t ver);

#ifdef __cplusplus
}
#endif
