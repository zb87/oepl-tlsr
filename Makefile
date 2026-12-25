.PHONY: all tag tag-all tag-clean ap-radio test ota clean

TARGET ?= m3na
DEBUG ?= 0
DEBUG_PROTO ?= 0
CLEAN ?= 0
BAUD ?= 1000000
AP_HOST ?= oepl-ap-wt32.local
FORCE ?= 0

all: tag-all ap-radio

tag:
	@$(MAKE) -C tag build-target TARGET=$(TARGET) DEBUG=$(DEBUG) DEBUG_PROTO=$(DEBUG_PROTO) CLEAN=$(CLEAN)

tag-all:
	@$(MAKE) -C tag all DEBUG=$(DEBUG) DEBUG_PROTO=$(DEBUG_PROTO) CLEAN=$(CLEAN)

tag-clean:
	@$(MAKE) -C tag clean-target TARGET=$(TARGET)

ap-radio:
	@$(MAKE) -C ap-radio all BAUD=$(BAUD)

test: ap-radio
	@$(MAKE) -C tag test
	@$(MAKE) -C ap-radio test
	@$(MAKE) -C esphome/tests test

ota:
	@$(MAKE) -C ap-radio ota BAUD=$(BAUD) AP_HOST=$(AP_HOST) FORCE=$(FORCE)

clean:
	@$(MAKE) -C tag clean
	@$(MAKE) -C ap-radio clean
	@$(MAKE) -C esphome/tests clean
