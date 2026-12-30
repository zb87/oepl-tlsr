COMP_DIR  := ../components/oepl_ap
SHARED    := ../../shared
AP_RADIO  := ../../ap-radio/src
CJSON_DIR ?= $(HOME)/.platformio/packages/framework-espidf/components/json/cJSON

OUT_DIR := build
BIN     := $(OUT_DIR)/test_esp32_ap

CXX ?= g++
CC  ?= gcc

CXXFLAGS := -Wall -Wextra -Werror -std=c++17 -O2 -I. -I$(COMP_DIR) -I$(SHARED) -I$(AP_RADIO) -I$(CJSON_DIR)
CFLAGS   := -Wall -Wextra -Werror -std=gnu11 -O2 -I$(AP_RADIO) -I$(SHARED) -I$(CJSON_DIR)

.PHONY: test clean

test: $(BIN)
	./$(BIN)

$(BIN): test_esp32_ap.cpp $(COMP_DIR)/tag_db.cpp $(COMP_DIR)/image_pipeline.cpp $(COMP_DIR)/v2_transport.cpp $(COMP_DIR)/firmware_updater.cpp \
        $(SHARED)/oepl_g5.c $(SHARED)/tlsr_ota.c $(AP_RADIO)/oepl_mac.c $(AP_RADIO)/v2_link.c $(AP_RADIO)/block_cache.c $(CJSON_DIR)/cJSON.c
	@mkdir -p $(OUT_DIR)
	$(CC) $(CFLAGS) -I$(SHARED) -c $(SHARED)/oepl_g5.c -o $(OUT_DIR)/oepl_g5.o
	$(CC) $(CFLAGS) -I$(SHARED) -c $(SHARED)/tlsr_ota.c -o $(OUT_DIR)/tlsr_ota.o
	$(CC) $(CFLAGS) -c $(AP_RADIO)/oepl_mac.c -o $(OUT_DIR)/oepl_mac.o
	$(CC) $(CFLAGS) -c $(AP_RADIO)/v2_link.c -o $(OUT_DIR)/v2_link.o
	$(CC) $(CFLAGS) -c $(AP_RADIO)/block_cache.c -o $(OUT_DIR)/block_cache.o
	$(CC) -std=gnu11 -O2 -I$(CJSON_DIR) -c $(CJSON_DIR)/cJSON.c -o $(OUT_DIR)/cJSON.o
	$(CXX) $(CXXFLAGS) test_esp32_ap.cpp $(COMP_DIR)/tag_db.cpp $(COMP_DIR)/image_pipeline.cpp $(COMP_DIR)/v2_transport.cpp $(COMP_DIR)/firmware_updater.cpp \
		$(OUT_DIR)/oepl_g5.o $(OUT_DIR)/tlsr_ota.o $(OUT_DIR)/oepl_mac.o $(OUT_DIR)/v2_link.o $(OUT_DIR)/block_cache.o $(OUT_DIR)/cJSON.o \
		-o $(BIN)

clean:
	rm -rf $(OUT_DIR)
