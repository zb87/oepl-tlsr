#pragma once

/**
 * @file tag_types_table.h
 * @brief Built-in OpenEPaperLink tag hardware type lookup table (from upstream resources/tagtypes).
 */

#include <stddef.h>
#include <stdint.h>

namespace oepl_ap {

enum class TagColorMode : uint8_t {
    BW   = 1,
    BWR  = 2,
    BWY  = 3,
    BWRY = 4,
};

struct TagTypeInfo {
    uint8_t hw_type;
    const char *name;
    uint16_t width;
    uint16_t height;
    uint8_t rotate_buffer;  // 0=0, 1=90, 2=180, 3=270
    uint8_t bpp;            // 1 or 2
    TagColorMode color_mode;
};

static const TagTypeInfo kTagTypes[] = {
    {0x00, "M2 1.54\"",            152,  152, 0, 2, TagColorMode::BWR},
    {0x01, "M2 2.9\"",             296,  128, 1, 2, TagColorMode::BWR},
    {0x02, "M2 4.2\"",             400,  300, 0, 2, TagColorMode::BWR},
    {0x03, "M2 2.2\"",             212,  104, 1, 2, TagColorMode::BWR},
    {0x04, "M2 2.6\"",             296,  152, 1, 2, TagColorMode::BWR},
    {0x05, "M2 7.4\"",             640,  384, 0, 2, TagColorMode::BWR},
    {0x06, "Opticon 2.2\"",        250,  128, 3, 2, TagColorMode::BWRY},
    {0x07, "Opticon 2.9\"",        296,  128, 3, 2, TagColorMode::BWRY},
    {0x08, "Opticon 4.2\"",        400,  300, 2, 2, TagColorMode::BWR},
    {0x09, "Opticon 7.5\"",        640,  384, 2, 2, TagColorMode::BWR},
    {0x11, "M2 2.9\" (UC8151)",    296,  128, 1, 2, TagColorMode::BWR},
    {0x12, "M2 4.2\" UC",          400,  300, 0, 2, TagColorMode::BWR},
    {0x20, "M2 1.54\" BWR",        152,  152, 0, 2, TagColorMode::BWR},
    {0x21, "ST-GM29XXF 2.9\"",     296,  128, 1, 1, TagColorMode::BW},
    {0x22, "M2 2.7\"",             264,  176, 1, 2, TagColorMode::BWR},
    {0x23, "M2 2.9\" BWR",         296,  128, 1, 2, TagColorMode::BWR},
    {0x24, "M2 4.2\" BWR",         400,  300, 0, 2, TagColorMode::BWR},
    {0x25, "M2 1.54\" BW",         152,  152, 0, 1, TagColorMode::BW},
    {0x26, "M2 7.5\" BW",          640,  384, 0, 1, TagColorMode::BW},
    {0x27, "ST-GM29MT1 2.9\"",     296,  128, 1, 1, TagColorMode::BW},
    {0x28, "M3 1.6\" BWRY",        168,  168, 0, 2, TagColorMode::BWRY},
    {0x29, "M3 2.4\" BWRY",        296,  168, 3, 2, TagColorMode::BWRY},
    {0x2A, "M3 3.0\" BWRY",        400,  168, 3, 2, TagColorMode::BWRY},
    {0x2B, "M3 2.9\" BWRY",        384,  168, 3, 2, TagColorMode::BWRY},
    {0x2C, "M3 4.3\" BWRY",        522,  152, 3, 2, TagColorMode::BWRY},
    {0x2D, "M3 12.2\"",            960,  768, 2, 2, TagColorMode::BWR},
    {0x2E, "M3 9.7\"",             960,  672, 2, 2, TagColorMode::BWR},
    {0x2F, "M3 4.3\"",             522,  152, 3, 2, TagColorMode::BWR},
    {0x30, "M3 1.6\"",             200,  200, 0, 2, TagColorMode::BWR},
    {0x31, "M3 2.2\"",             296,  160, 3, 2, TagColorMode::BWR},
    {0x32, "M3 2.6\"",             360,  184, 3, 2, TagColorMode::BWR},
    {0x33, "M3 2.9\"",             384,  168, 3, 2, TagColorMode::BWR},
    {0x34, "M3 4.2\"",             400,  300, 0, 2, TagColorMode::BWR},
    {0x35, "M3 6.0\"",             600,  448, 0, 2, TagColorMode::BWR},
    {0x36, "M3 7.5\"",             800,  480, 0, 2, TagColorMode::BWR},
    {0x37, "M3 11.6\"",            960,  640, 2, 2, TagColorMode::BWR},
    {0x38, "M3 8.2\" BWRY",       1024,  576, 2, 2, TagColorMode::BWRY},
    {0x39, "M3 2.2\" BWY",         296,  160, 3, 2, TagColorMode::BWY},
    {0x3A, "M3 2.6\" BWY",         360,  184, 3, 2, TagColorMode::BWY},
    {0x3B, "M3 2.9\" BWY",         384,  168, 3, 2, TagColorMode::BWY},
    {0x3C, "M3 4.2\" BWY",         400,  300, 0, 2, TagColorMode::BWY},
    {0x3D, "M3 6.0\" BWY",         600,  448, 0, 2, TagColorMode::BWY},
    {0x3E, "M3 7.5\" BWY",         800,  480, 0, 2, TagColorMode::BWY},
    {0x3F, "M3 11.6\" BWY",        960,  640, 2, 2, TagColorMode::BWY},
    {0x40, "M3 2.9\" BW",          384,  168, 3, 1, TagColorMode::BW},
    {0x41, "M3 5.85\"",            792,  272, 0, 2, TagColorMode::BWR},
    {0x42, "M3 5.85\" BW",         792,  272, 0, 1, TagColorMode::BW},
    {0x43, "M3 1.3\" Peghook",     144,  200, 0, 2, TagColorMode::BWR},
    {0x44, "M3 5.81\" BW",         720,  256, 1, 1, TagColorMode::BW},
    {0x45, "M3 2.2 Lite\"",        250,  128, 3, 2, TagColorMode::BWR},
    {0x46, "M3 2.2\" BW",          296,  160, 3, 1, TagColorMode::BW},
    {0x47, "M3 2.7\"",             300,  200, 3, 2, TagColorMode::BWR},
    {0x48, "M3 5.81\" BWR",        720,  256, 1, 2, TagColorMode::BWR},
    {0x49, "M3 5.81\" V2 BWR",     720,  256, 0, 2, TagColorMode::BWR},
    {0x4A, "M3 1.6\" 200px BWRY",  200,  200, 0, 2, TagColorMode::BWRY},
    {0x4B, "M3 2.2\" BWRY",        296,  160, 3, 2, TagColorMode::BWRY},
    {0x4C, "M3 7.5\" BWRY",        800,  480, 0, 2, TagColorMode::BWRY},
    {0x4D, "M3 11.6\" BWRY",       960,  640, 0, 2, TagColorMode::BWRY},
    {0x4E, "M3 2.6\" BW",          360,  184, 3, 1, TagColorMode::BW},
    {0x4F, "M3 2.6\" BWRY",        360,  184, 3, 2, TagColorMode::BWRY},
    {0x50, "HD150 5.83\" BWR",     648,  480, 0, 2, TagColorMode::BWR},
    {0x53, "M3 3.5\" BWRY RTL",    480,  224, 3, 2, TagColorMode::BWRY},
    {0x54, "HS BW 2.13\"",         256,  128, 1, 1, TagColorMode::BW},
    {0x55, "HS BWR 2.13\"",        256,  128, 1, 2, TagColorMode::BWR},
    {0x56, "HS BWR 2.66\"",        296,  152, 1, 2, TagColorMode::BWR},
    {0x57, "TLSR BWR 1.54\"",      200,  200, 1, 2, TagColorMode::BWR},
    {0x58, "TLSR BW 2.13\"",       256,  128, 1, 1, TagColorMode::BW},
    {0x59, "TLSR BWR 2.13\"",      264,  136, 1, 2, TagColorMode::BWR},
    {0x5A, "HS BW 2.13\" LowRes",  212,  104, 1, 1, TagColorMode::BW},
    {0x60, "HS BWY 3.5\"",         384,  184, 1, 2, TagColorMode::BWY},
    {0x61, "HS BWR 3.5\"",         384,  184, 1, 2, TagColorMode::BWR},
    {0x62, "HS BW 3.5\"",          384,  184, 1, 1, TagColorMode::BW},
    {0x63, "TLSR BWR 4.2\"",       400,  300, 0, 2, TagColorMode::BWR},
    {0x66, "HS BWY 7.5\"",         800,  480, 2, 2, TagColorMode::BWY},
    {0x67, "HS 2.00\" BWY",        152,  200, 1, 2, TagColorMode::BWY},
    {0x68, "HS BWY 3.46\"",        480,  176, 1, 2, TagColorMode::BWY},
    {0x69, "TLSR BW 2.13\" M3",    250,  136, 1, 1, TagColorMode::BW},
    {0x6A, "HS BWR 5.83\"",        648,  480, 0, 2, TagColorMode::BWR},
    {0x6B, "HS BWRY 7.5\"",        800,  480, 2, 2, TagColorMode::BWRY},
    {0x70, "HS 2.9\" HighRes",     384,  168, 1, 2, TagColorMode::BWR},
    {0x71, "HS 2.13\" BWR HR",     296,  144, 1, 2, TagColorMode::BWR},
    {0x72, "11.6\" BWR",           960,  640, 0, 2, TagColorMode::BWR},
    {0x73, "7.5\" BWR",            880,  528, 0, 2, TagColorMode::BWR},
    {0x74, "13.3\" BWR",           960,  680, 0, 2, TagColorMode::BWR},
    {0x80, "Chroma 7.4\"",         640,  384, 0, 2, TagColorMode::BWR},
    {0x81, "Chroma Aeon 7.4\"",    800,  480, 0, 2, TagColorMode::BWR},
    {0x82, "Chroma29 2.9\"",       296,  128, 1, 2, TagColorMode::BWR},
    {0x83, "Chroma42 4.2\"",       400,  300, 0, 2, TagColorMode::BWR},
    {0x84, "Chroma60 5.8\"",       600,  448, 0, 2, TagColorMode::BWR},
    {0x85, "Chroma21 2.1\"",       212,  104, 1, 2, TagColorMode::BWY},
    {0x90, "M3 4.2\" BWRY",        400,  300, 0, 2, TagColorMode::BWRY},
    {0x91, "M3 1.6\" 200px BWRY",  200,  200, 3, 2, TagColorMode::BWRY},
    {0x92, "M3 3.5\" BWRY",        384,  184, 3, 2, TagColorMode::BWRY},
    {0x93, "M3 6.0\" BWRY",        600,  448, 0, 2, TagColorMode::BWRY},
};

inline const TagTypeInfo &lookup_tag_type(uint8_t hw_type) {
    for (size_t i = 0; i < sizeof(kTagTypes) / sizeof(kTagTypes[0]); i++) {
        if (kTagTypes[i].hw_type == hw_type) {
            return kTagTypes[i];
        }
    }
    static const TagTypeInfo kFallback = {0xFF, "Unknown EPD", 296, 128, 1, 2, TagColorMode::BWR};
    return kFallback;
}

}  // namespace oepl_ap
