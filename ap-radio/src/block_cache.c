#include "block_cache.h"

#include <string.h>

#include "board_ewn8258.h"
#include "oepl_proto.h"
#include "oepl_radio_v2.h"

// A burst sends whole 99-byte parts (up to 42 * 99 = 4158 bytes), which is >= 4 + 4096.
#define CACHE_BUF_SIZE (OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE)

V2_STATIC_ASSERT(CACHE_BUF_SIZE >= OEPL_BLOCK_XFER_BUF_SIZE, "blockData header + 4KB fit in cache slot");
V2_STATIC_ASSERT((OEPL_BLOCK_DATA_SIZE + V2_CHUNK_MAX - 1) / V2_CHUNK_MAX <= 32, "chunk bitmap fits in uint32_t");

struct cache_slot {
    uint8_t buf[CACHE_BUF_SIZE];
    uint64_t ver;
    uint32_t chunks;
    uint32_t last_use;
    uint16_t len;
    uint8_t block_id;
    bool used;
    bool complete;
};

static struct cache_slot s_slots[OEPL_CACHE_NUM_BLOCKS];
static uint32_t s_use_clock = 0;
static int s_pinned = -1;

void cache_init(void) {
    memset(s_slots, 0, sizeof(s_slots));
    s_use_clock = 0;
    s_pinned = -1;
}

uint16_t cache_kb(void) {
    return (uint16_t)(OEPL_CACHE_NUM_BLOCKS * (OEPL_BLOCK_DATA_SIZE / 1024UL));
}

uint16_t cache_used_kb(void) {
    uint16_t used = 0;
    for (uint8_t c = 0; c < OEPL_CACHE_NUM_BLOCKS; c++) {
        if (s_slots[c].used) {
            used++;
        }
    }
    return (uint16_t)(used * (OEPL_BLOCK_DATA_SIZE / 1024UL));
}

int cache_find(uint64_t ver, uint8_t block_id) {
    for (uint8_t c = 0; c < OEPL_CACHE_NUM_BLOCKS; c++) {
        if (s_slots[c].used && s_slots[c].ver == ver && s_slots[c].block_id == block_id) {
            return (int)c;
        }
    }
    return -1;
}

bool cache_complete(int slot) {
    return slot >= 0 && slot < OEPL_CACHE_NUM_BLOCKS && s_slots[slot].used && s_slots[slot].complete;
}

const uint8_t *cache_buffer(int slot) {
    return s_slots[slot].buf;
}

void cache_touch(int slot) {
    if (slot >= 0 && slot < OEPL_CACHE_NUM_BLOCKS) {
        s_slots[slot].last_use = ++s_use_clock;
    }
}

static int cache_claim(void) {
    int lru = -1;
    for (uint8_t c = 0; c < OEPL_CACHE_NUM_BLOCKS; c++) {
        if (!s_slots[c].used) {
            return (int)c;
        }
        if ((int)c != s_pinned &&
            (lru == -1 || (int32_t)(s_slots[c].last_use - s_slots[lru].last_use) < 0)) {
            lru = (int)c;
        }
    }
    return lru;
}

int cache_chunk(uint64_t ver, uint32_t offset, uint32_t total_size, const uint8_t *bytes, size_t n) {
    const uint32_t block_start = offset - (offset % OEPL_BLOCK_DATA_SIZE);
    const uint32_t pos = offset - block_start;
    if ((block_start / OEPL_BLOCK_DATA_SIZE) > 0xFF || (pos % V2_CHUNK_MAX) != 0 ||
        n == 0 || total_size <= offset || n > (total_size - offset) ||
        (pos + n) > OEPL_BLOCK_DATA_SIZE) {
        return CACHE_BAD_CHUNK;
    }

    uint32_t len = total_size - block_start;
    if (len > OEPL_BLOCK_DATA_SIZE) {
        len = OEPL_BLOCK_DATA_SIZE;
    }

    const uint8_t block_id = (uint8_t)(block_start / OEPL_BLOCK_DATA_SIZE);
    int slot = cache_find(ver, block_id);
    if (slot >= 0 && s_slots[slot].len != (uint16_t)len) {
        if (slot == s_pinned) {
            return CACHE_BAD_CHUNK;
        }
        s_slots[slot].used = false;
        slot = -1;
    }

    if (slot < 0) {
        slot = cache_claim();
        if (slot < 0) {
            return CACHE_FULL;
        }
        struct cache_slot *s = &s_slots[slot];
        s->ver = ver;
        s->block_id = block_id;
        s->len = (uint16_t)len;
        s->chunks = 0;
        s->complete = false;
        s->used = true;
    }

    struct cache_slot *s = &s_slots[slot];
    s->last_use = ++s_use_clock;
    if (s->complete) {
        return slot;
    }

    struct oepl_block_data *bd = (struct oepl_block_data *)s->buf;
    memcpy(bd->data + pos, bytes, n);
    s->chunks |= (1UL << (pos / V2_CHUNK_MAX));

    const uint32_t num_chunks = (len + V2_CHUNK_MAX - 1) / V2_CHUNK_MAX;
    const uint32_t needed = (num_chunks == 32) ? 0xFFFFFFFFUL : ((1UL << num_chunks) - 1UL);
    if ((s->chunks & needed) != needed) {
        return slot;
    }

    uint16_t sum = 0;
    for (uint16_t c = 0; c < (uint16_t)len; c++) {
        sum = (uint16_t)(sum + bd->data[c]);
    }
    bd->size = (uint16_t)len;
    bd->checksum = sum;
    const size_t tail = CACHE_BUF_SIZE - sizeof(struct oepl_block_data) - len;
    if (tail > 0) {
        memset(bd->data + len, 0xFF, tail);
    }
    s->complete = true;
    return slot;
}

void cache_pin(int slot) {
    s_pinned = slot;
}

void cache_drop(int slot) {
    if (slot >= 0 && slot < OEPL_CACHE_NUM_BLOCKS && slot != s_pinned) {
        s_slots[slot].used = false;
    }
}

void cache_drop_ver(uint64_t ver) {
    for (uint8_t c = 0; c < OEPL_CACHE_NUM_BLOCKS; c++) {
        if (s_slots[c].used && s_slots[c].ver == ver) {
            cache_drop((int)c);
        }
    }
}
