PROJECT_NAME := oepl_tlsr_ap
BAUD ?= 1000000
AP_HOST ?= oepl-ap-wt32.local
FORCE ?= 0

COMPILE_PREFIX ?= /opt/tc32/bin/tc32
CC      := $(COMPILE_PREFIX)-elf-gcc
LD      := $(COMPILE_PREFIX)-elf-ld
OBJCOPY := $(COMPILE_PREFIX)-elf-objcopy
SIZE    := $(COMPILE_PREFIX)-elf-size

SDK_PATH    := ../sdk
SHARED_PATH := ../shared
LINK_SCRIPT := $(SDK_PATH)/platform/boot/8258/boot_8258.link
CHECK_FW    := $(SDK_PATH)/tools/tl_check_fw.py
TLSRPGM     ?= TlsrPgm.py
SERIAL_PORT ?= /dev/ttyUSB0

OUT_DIR := build
BIN_DIR := bin

MCU_FLAGS := -DMCU_CORE_8258=1 -DMCU_STARTUP_8258=1 -DCHIP_TYPE=CHIP_TYPE_8258 -DOEPL_V2_BAUD=$(BAUD)

INCLUDES := \
	-Isrc \
	-I$(SHARED_PATH) \
	-I$(SDK_PATH) \
	-I$(SDK_PATH)/platform \
	-I$(SDK_PATH)/platform/chip_8258 \
	-I$(SDK_PATH)/proj/common

CFLAGS := \
	-MMD -MP \
	-ffunction-sections \
	-fdata-sections \
	-Wall \
	-Wextra \
	-Wno-unused-parameter \
	-O2 \
	-fpack-struct \
	-fshort-enums \
	-finline-small-functions \
	-std=gnu99 \
	-fshort-wchar \
	-fms-extensions \
	$(MCU_FLAGS) \
	$(INCLUDES)

ASFLAGS := -MMD -MP -DMCU_CORE_8258=1 -DMCU_STARTUP_8258=1 -Isrc -I$(SDK_PATH)/platform

LOCAL_C_SRCS := \
	src/main.c \
	src/oepl_mac.c \
	src/v2_link.c \
	src/block_cache.c \
	src/radio_802154.c \
	src/uart_hal.c \
	src/libc_mini.c

SHARED_C_SRCS := \
	$(SHARED_PATH)/tlsr_ota.c

SDK_C_SRCS := \
	$(SDK_PATH)/platform/chip_8258/adc.c \
	$(SDK_PATH)/platform/chip_8258/flash.c

SDK_S_SRCS := \
	$(SDK_PATH)/platform/boot/link_cfg.S \
	$(SDK_PATH)/platform/boot/8258/cstartup_8258.S \
	$(SDK_PATH)/platform/tc32/div_mod.S

OBJS := \
	$(patsubst %.c,$(OUT_DIR)/%.o,$(LOCAL_C_SRCS)) \
	$(patsubst $(SHARED_PATH)/%.c,$(OUT_DIR)/shared/%.o,$(SHARED_C_SRCS)) \
	$(patsubst $(SDK_PATH)/%.c,$(OUT_DIR)/sdk/%.o,$(SDK_C_SRCS)) \
	$(patsubst $(SDK_PATH)/%.S,$(OUT_DIR)/sdk/%.o,$(SDK_S_SRCS))

ELF := $(OUT_DIR)/$(PROJECT_NAME).elf
BIN := $(BIN_DIR)/$(PROJECT_NAME).bin

.PHONY: all clean flash ota test

all: $(BIN)

$(BIN): $(ELF) | $(BIN_DIR)
	$(OBJCOPY) -O binary $< $@
	python3 $(CHECK_FW) $@
	$(SIZE) $<
	@ls -lh $@

$(ELF): $(OBJS) $(LINK_SCRIPT)
	$(LD) --gc-sections -T $(LINK_SCRIPT) -o $@ $(OBJS) \
		-L$(SDK_PATH)/platform/lib -ldrivers_8258

$(OUT_DIR)/shared/%.o: $(SHARED_PATH)/%.c
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c $< -o $@

$(OUT_DIR)/sdk/%.o: $(SDK_PATH)/%.c
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c $< -o $@

$(OUT_DIR)/sdk/%.o: $(SDK_PATH)/%.S
	@mkdir -p $(dir $@)
	$(CC) $(ASFLAGS) -c $< -o $@

$(OUT_DIR)/%.o: %.c
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c $< -o $@

-include $(OBJS:.o=.d)

$(BIN_DIR):
	@mkdir -p $@

test:
	@mkdir -p $(OUT_DIR)
	gcc -Wall -Wextra -Werror -std=gnu11 -O2 -Isrc -I$(SHARED_PATH) \
		tests/test_tlsr_proto.c src/oepl_mac.c src/v2_link.c src/block_cache.c $(SHARED_PATH)/tlsr_ota.c \
		-o $(OUT_DIR)/test_tlsr_proto
	./$(OUT_DIR)/test_tlsr_proto

flash: $(BIN)
	python3 $(TLSRPGM) -p $(SERIAL_PORT) wf 0 $(BIN)

ota: $(BIN)
	curl -fsS --max-time 30 -X POST --data-binary @$(BIN) "http://$(AP_HOST)/tlsr_ota?wait=1$(if $(filter 1,$(FORCE)),&force=1,)" && echo ""

clean:
	rm -rf $(OUT_DIR) $(BIN_DIR)
