#ifndef _DEBUG_PROTO_H_
#define _DEBUG_PROTO_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "oepl_proto.h"
#include "oepl_tag.h"

#ifdef __cplusplus
extern "C" {
#endif

#ifndef DEBUG_PROTO
#define DEBUG_PROTO 0
#endif

#define DEBUG_PROTO_QUEUE_SIZE 1024U

// Lifecycle & radio integration
void debug_proto_init(void);
void debug_proto_handle_cmd(uint8_t opcode, uint64_t ver, const uint8_t *data, uint16_t len);
bool debug_proto_handle_stream_begin(uint8_t opcode, uint64_t ver, uint32_t total_size);
bool debug_proto_handle_stream_block(uint8_t opcode, uint64_t ver, uint8_t block_id,
                                     const uint8_t *data, uint16_t len);
void debug_proto_handle_stream_commit(uint8_t opcode, uint64_t ver, uint32_t total_size);
void debug_proto_flush(void *tag_ctx, const void *tag_hal);

// Fast-poll session helper (overrides sleep interval for rapid debug/agent loops)
void debug_proto_set_fast_poll(uint16_t interval_sec, uint16_t duration_sec);
uint32_t debug_proto_apply_sleep_override(uint32_t planned_sec, uint32_t elapsed_sec);

// Uplink queue helpers (retained across DEEPSLEEP_MODE_RET_SRAM_LOW16K when DEBUG_PROTO=1)
bool debug_proto_queue_bin(uint8_t data_type, uint64_t ver, const uint8_t *data, size_t len);
bool debug_proto_queue_log(const char *fmt, ...);
bool debug_proto_send_resp(uint64_t ver, const uint8_t *data, size_t len);
bool debug_proto_send_resp_fmt(uint64_t ver, const char *fmt, ...);

// Optional telemetry providers for built-in DEBUG_OP_PING (implemented/wired by main.c or host test)
void debug_proto_set_context(const oepl_tag_ctx_t *ctx, const oepl_tag_hal_t *hal);

// User/agent-customizable handler hooks (defined in tag/src/debug_handler.c)
void debug_handler_on_cmd(uint8_t opcode, uint64_t ver, const uint8_t *data, uint16_t len);
bool debug_handler_on_stream_begin(uint8_t opcode, uint64_t ver, uint32_t total_size);
bool debug_handler_on_stream_block(uint8_t opcode, uint64_t ver, uint8_t block_id,
                                   const uint8_t *data, uint16_t len);
void debug_handler_on_stream_commit(uint8_t opcode, uint64_t ver, uint32_t total_size);

#ifdef __cplusplus
}
#endif

#endif // _DEBUG_PROTO_H_
