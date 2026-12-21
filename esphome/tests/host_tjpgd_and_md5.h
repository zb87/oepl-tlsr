#pragma once

/**
 * @file host_tjpgd_and_md5.h
 * @brief Minimal host-test MD5 + TJpgDec stub for compiling image_pipeline.cpp off-target.
 */

#include <cstdint>
#include <cstring>

typedef int INT;
typedef unsigned int UINT;
typedef unsigned char BYTE;
typedef unsigned short WORD;

typedef enum {
    JDR_OK = 0,
    JDR_INTR,
    JDR_INP,
    JDR_MEM1,
    JDR_MEM2,
    JDR_PAR,
    JDR_FMT1,
    JDR_FMT2,
    JDR_FMT3
} JRESULT;

typedef struct {
    WORD left, right, top, bottom;
} JRECT;

typedef struct JDEC {
    BYTE msx, msy;
    UINT width, height;
    UINT (*infunc)(struct JDEC *, BYTE *, UINT);
    void *device;
} JDEC;

inline JRESULT jd_prepare(JDEC *jd, UINT (*infunc)(JDEC *, BYTE *, UINT), void *, UINT, void *dev) {
    jd->infunc = infunc;
    jd->device = dev;
    // Host test uses minimal raw-RGB test header: "RAWJ" + u16 width + u16 height
    uint8_t hdr[8]{};
    if (infunc(jd, hdr, 8) != 8 || std::memcmp(hdr, "RAWJ", 4) != 0) return JDR_FMT1;
    jd->width = static_cast<UINT>(hdr[4] | (hdr[5] << 8));
    jd->height = static_cast<UINT>(hdr[6] | (hdr[7] << 8));
    jd->msx = 2;
    jd->msy = 2;
    return JDR_OK;
}

inline JRESULT jd_decomp(JDEC *jd, UINT (*outfunc)(JDEC *, void *, JRECT *), BYTE) {
    const UINT rw = 16, rh = 16;
    uint8_t block[16 * 16 * 3];
    for (UINT y = 0; y < jd->height; y += rh) {
        const UINT h = (y + rh <= jd->height) ? rh : (jd->height - y);
        for (UINT x = 0; x < jd->width; x += rw) {
            const UINT w = (x + rw <= jd->width) ? rw : (jd->width - x);
            const UINT need = w * h * 3u;
            if (jd->infunc(jd, block, need) != need) return JDR_INP;
            JRECT rect{static_cast<WORD>(x), static_cast<WORD>(x + w - 1),
                       static_cast<WORD>(y), static_cast<WORD>(y + h - 1)};
            if (!outfunc(jd, block, &rect)) return JDR_INTR;
        }
    }
    return JDR_OK;
}

// RFC 1321 MD5 implementation for host unit tests
struct mbedtls_md5_context {
    uint32_t state[4];
    uint64_t count;
    uint8_t buffer[64];
};

inline void mbedtls_md5_init(mbedtls_md5_context *ctx) { std::memset(ctx, 0, sizeof(*ctx)); }
inline void mbedtls_md5_free(mbedtls_md5_context *) {}

inline void mbedtls_md5_starts(mbedtls_md5_context *ctx) {
    ctx->count = 0;
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xEFCDAB89u;
    ctx->state[2] = 0x98BADCFEu;
    ctx->state[3] = 0x10325476u;
}

inline void host_md5_transform(uint32_t state[4], const uint8_t block[64]) {
    static const uint32_t k[64] = {
        0xd76aa478u,0xe8c7b756u,0x242070dbu,0xc1bdceeeu,0xf57c0fafu,0x4787c62au,0xa8304613u,0xfd469501u,
        0x698098d8u,0x8b44f7afu,0xffff5bb1u,0x895cd7beu,0x6b901122u,0xfd987193u,0xa679438eu,0x49b40821u,
        0xf61e2562u,0xc040b340u,0x265e5a51u,0xe9b6c7aau,0xd62f105du,0x02441453u,0xd8a1e681u,0xe7d3fbc8u,
        0x21e1cde6u,0xc33707d6u,0xf4d50d87u,0x455a14edu,0xa9e3e905u,0xfcefa3f8u,0x676f02d9u,0x8d2a4c8au,
        0xfffa3942u,0x8771f681u,0x6d9d6122u,0xfde5380cu,0xa4beea44u,0x4bdecfa9u,0xf6bb4b60u,0xbebfbc70u,
        0x289b7ec6u,0xeaa127fau,0xd4ef3085u,0x04881d05u,0xd9d4d039u,0xe6db99e5u,0x1fa27cf8u,0xc4ac5665u,
        0xf4292244u,0x432aff97u,0xab9423a7u,0xfc93a039u,0x655b59c3u,0x8f0ccc92u,0xffeff47du,0x85845dd1u,
        0x6fa87e4fu,0xfe2ce6e0u,0xa3014314u,0x4e0811a1u,0xf7537e82u,0xbd3af235u,0x2ad7d2bbu,0xeb86d391u
    };
    static const uint8_t r[64] = {
        7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,
        5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
        4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,
        6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21
    };
    uint32_t m[16];
    for (int i = 0; i < 16; i++) {
        m[i] = static_cast<uint32_t>(block[i*4]) |
               (static_cast<uint32_t>(block[i*4+1]) << 8) |
               (static_cast<uint32_t>(block[i*4+2]) << 16) |
               (static_cast<uint32_t>(block[i*4+3]) << 24);
    }
    uint32_t a = state[0], b = state[1], c = state[2], d = state[3];
    for (int i = 0; i < 64; i++) {
        uint32_t f, g;
        if (i < 16) { f = (b & c) | ((~b) & d); g = static_cast<uint32_t>(i); }
        else if (i < 32) { f = (d & b) | ((~d) & c); g = static_cast<uint32_t>((5*i + 1) % 16); }
        else if (i < 48) { f = b ^ c ^ d; g = static_cast<uint32_t>((3*i + 5) % 16); }
        else { f = c ^ (b | (~d)); g = static_cast<uint32_t>((7*i) % 16); }
        uint32_t tmp = d;
        d = c; c = b;
        uint32_t x = a + f + k[i] + m[g];
        b = b + ((x << r[i]) | (x >> (32 - r[i])));
        a = tmp;
    }
    state[0] += a; state[1] += b; state[2] += c; state[3] += d;
}

inline void mbedtls_md5_update(mbedtls_md5_context *ctx, const uint8_t *input, size_t ilen) {
    size_t idx = static_cast<size_t>(ctx->count & 63u);
    ctx->count += ilen;
    size_t i = 0;
    if (idx && idx + ilen >= 64) {
        std::memcpy(ctx->buffer + idx, input, 64 - idx);
        host_md5_transform(ctx->state, ctx->buffer);
        i = 64 - idx;
        idx = 0;
    }
    while (i + 64 <= ilen) {
        host_md5_transform(ctx->state, input + i);
        i += 64;
    }
    if (i < ilen) std::memcpy(ctx->buffer + idx, input + i, ilen - i);
}

inline void mbedtls_md5_finish(mbedtls_md5_context *ctx, uint8_t output[16]) {
    uint64_t bitlen = ctx->count * 8u;
    uint8_t pad = 0x80;
    mbedtls_md5_update(ctx, &pad, 1);
    uint8_t zero = 0x00;
    while ((ctx->count & 63u) != 56u) mbedtls_md5_update(ctx, &zero, 1);
    uint8_t len_bytes[8];
    for (int i = 0; i < 8; i++) len_bytes[i] = static_cast<uint8_t>((bitlen >> (i * 8)) & 0xFF);
    mbedtls_md5_update(ctx, len_bytes, 8);
    for (int i = 0; i < 4; i++) {
        output[i*4+0] = static_cast<uint8_t>(ctx->state[i] & 0xFF);
        output[i*4+1] = static_cast<uint8_t>((ctx->state[i] >> 8) & 0xFF);
        output[i*4+2] = static_cast<uint8_t>((ctx->state[i] >> 16) & 0xFF);
        output[i*4+3] = static_cast<uint8_t>((ctx->state[i] >> 24) & 0xFF);
    }
}
