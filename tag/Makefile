TARGET ?= m3na
DEBUG ?= 0
DEBUG_PROTO ?= 0
CLEAN ?= 0
SERIAL_PORT ?= /dev/ttyUSB0
TLSRPGM ?= TlsrPgm.py

ifeq ($(TARGET),xm3na)
	BOARD := BOARD_HANSHOW_E31A
	EPD_DRIVER := ssd1680
	PROJECT_NAME := tlsr-oepl-xm3na
else ifeq ($(TARGET),xl3na)
	BOARD := BOARD_HANSHOW_E31PA
	EPD_DRIVER := uc8176
	PROJECT_NAME := tlsr-oepl-xl3na
else ifeq ($(TARGET),endor0420)
	BOARD := BOARD_ENDOR_0420
	EPD_DRIVER := ssd1683
	PROJECT_NAME := tlsr-oepl-endor0420
else ifeq ($(TARGET),endor0750)
	BOARD := BOARD_ENDOR_0750
	EPD_DRIVER := uc8179
	PROJECT_NAME := tlsr-oepl-endor0750
else ifeq ($(TARGET),endor0750-nfc)
	BOARD := BOARD_ENDOR_0750_NFC
	EPD_DRIVER := uc8179
	PROJECT_NAME := tlsr-oepl-endor0750-nfc
else
	BOARD := BOARD_HANSHOW_E31HA
	EPD_DRIVER := uc8151
	PROJECT_NAME := tlsr-oepl-m3na
endif

ifneq ($(TC32PATH),)
	TC32_PATH := $(TC32PATH)/
else ifneq ($(wildcard /opt/tc32/bin/tc32-elf-gcc),)
	TC32_PATH := /opt/tc32/bin/
else
	TC32_PATH := tc32/bin/
endif

CC      := $(TC32_PATH)tc32-elf-gcc
LD      := $(TC32_PATH)tc32-elf-ld
OBJCOPY := $(TC32_PATH)tc32-elf-objcopy
OBJDUMP := $(TC32_PATH)tc32-elf-objdump
NM      := $(TC32_PATH)tc32-elf-nm
SIZE    := $(TC32_PATH)tc32-elf-size
PYTHON  ?= python3

SDK_PATH    := ../sdk
SHARED_PATH := ../shared
AP_SRC      := ../ap-radio/src
LINK_SCRIPT := src/boot_8258.link
CHECK_FW    := $(SDK_PATH)/tools/tl_check_fw.py
MEM_INFO    := make/TlsrMemInfo.py

OUT_DIR := build/$(PROJECT_NAME)
BIN_DIR := bin

FLAGS_FILE  := $(OUT_DIR)/.build_flags
BUILD_FLAGS := DEBUG=$(DEBUG) DEBUG_PROTO=$(DEBUG_PROTO) CFLAGS_EXTRA=$(CFLAGS_EXTRA)
PREV_FLAGS  := $(if $(wildcard $(FLAGS_FILE)),$(strip $(file < $(FLAGS_FILE))),)

ifneq ($(PREV_FLAGS),$(strip $(BUILD_FLAGS)))
.PHONY: $(FLAGS_FILE)
endif

MCU_FLAGS := -DMCU_CORE_8258=1 -DMCU_STARTUP_8258=1 -DCHIP_TYPE=CHIP_TYPE_8258 -DBOARD=$(BOARD) -DDEBUG=$(DEBUG) -DDEBUG_PROTO=$(DEBUG_PROTO)

INCLUDES := \
	-Isrc \
	-Isrc/epd \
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
	-funsigned-char \
	-fshort-wchar \
	-fms-extensions \
	$(CFLAGS_EXTRA) \
	-nostartfiles \
	-nostdlib \
	$(MCU_FLAGS) \
	$(INCLUDES)

ASFLAGS := -MMD -MP -DMCU_CORE_8258=1 -DMCU_STARTUP_8258=1 -DBOARD=$(BOARD) -Isrc -I$(SDK_PATH)/platform

LOCAL_C_SRCS := \
	src/main.c \
	src/oepl_tag.c \
	src/radio_802154.c \
	src/ota_flash.c \
	src/flash_hal.c \
	src/settings.c \
	src/battery.c \
	src/led.c \
	src/led_pattern.c \
	src/ext_flash.c \
	src/nfc_wake.c \
	src/debug_uart.c \
	src/debug_proto.c \
	src/debug_handler.c \
	src/libc_mini.c \
	src/epd/epd.c \
	src/epd/epd_cache.c \
	src/epd/epd_spi.c \
	src/epd/epd_$(EPD_DRIVER).c \
	src/epd/epd_pixel_map.c \
	src/epd/epd_splash.c \
	src/epd/one_bit_display.c

SHARED_C_SRCS := \
	$(SHARED_PATH)/oepl_g5.c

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

.PHONY: all m3na xm3na xl3na endor0420 endor0750 endor0750-nfc build-target test flash clean clean-target

all: m3na xm3na xl3na endor0420 endor0750 endor0750-nfc

m3na:
	@$(MAKE) --no-print-directory build-target TARGET=m3na

xm3na:
	@$(MAKE) --no-print-directory build-target TARGET=xm3na

xl3na:
	@$(MAKE) --no-print-directory build-target TARGET=xl3na

endor0420:
	@$(MAKE) --no-print-directory build-target TARGET=endor0420

endor0750:
	@$(MAKE) --no-print-directory build-target TARGET=endor0750

endor0750-nfc:
	@$(MAKE) --no-print-directory build-target TARGET=endor0750-nfc

ifeq ($(CLEAN),1)
build-target:
	@$(MAKE) --no-print-directory clean-target TARGET=$(TARGET)
	@$(MAKE) --no-print-directory $(BIN) TARGET=$(TARGET) DEBUG=$(DEBUG) DEBUG_PROTO=$(DEBUG_PROTO) CLEAN=0
else
build-target: $(BIN)
endif

$(BIN): $(ELF) | $(BIN_DIR)
	$(OBJCOPY) -O binary $< $@
	$(PYTHON) $(CHECK_FW) $@
	$(PYTHON) $(MEM_INFO) -t $(NM) $<
	@ls -lh $@

$(ELF): $(OBJS) $(LINK_SCRIPT)
	$(LD) --gc-sections -Map $(OUT_DIR)/$(PROJECT_NAME).map -T $(LINK_SCRIPT) -o $@ $(OBJS) \
		-L$(SDK_PATH)/platform/lib -ldrivers_8258

$(OUT_DIR)/shared/%.o: $(SHARED_PATH)/%.c $(FLAGS_FILE)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c $< -o $@

$(OUT_DIR)/sdk/%.o: $(SDK_PATH)/%.c $(FLAGS_FILE)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c $< -o $@

$(OUT_DIR)/sdk/%.o: $(SDK_PATH)/%.S $(FLAGS_FILE)
	@mkdir -p $(dir $@)
	$(CC) $(ASFLAGS) -c $< -o $@

$(OUT_DIR)/%.o: %.c $(FLAGS_FILE)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c $< -o $@

$(FLAGS_FILE):
	@mkdir -p $(OUT_DIR)
	@printf '%s\n' '$(subst ','\'',$(strip $(BUILD_FLAGS)))' > $@

-include $(OBJS:.o=.d)

$(BIN_DIR):
	@mkdir -p $@

TEST_BIN := build/test_oepl_tag

test:
	@mkdir -p build
	gcc -Wall -Wextra -Werror -std=gnu11 -O2 -DHOST_TEST=1 -DDEBUG_PROTO=1 \
		-Isrc -Isrc/epd -I$(SHARED_PATH) -I$(AP_SRC) \
		tests/test_oepl_tag.c \
		src/oepl_tag.c \
		src/debug_proto.c \
		src/debug_handler.c \
		src/led_pattern.c \
		src/ota_flash.c \
		src/epd/epd_cache.c \
		src/epd/epd_pixel_map.c \
		$(SHARED_PATH)/oepl_g5.c \
		$(SHARED_PATH)/tlsr_ota.c \
		$(AP_SRC)/oepl_mac.c \
		$(AP_SRC)/v2_link.c \
		$(AP_SRC)/block_cache.c \
		-o $(TEST_BIN)
	./$(TEST_BIN)

flash: $(BIN)
	$(PYTHON) $(TLSRPGM) -p $(SERIAL_PORT) unprotect
	$(PYTHON) $(TLSRPGM) -p $(SERIAL_PORT) -v wf 0 $(BIN)

clean-target:
	rm -rf $(OUT_DIR) $(BIN)

clean:
	rm -rf build $(BIN_DIR)
