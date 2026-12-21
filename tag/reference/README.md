# Tag Hardware & Stock Firmware References

Per-board hardware analyses, 512 KB factory SPI flash dumps, PCB teardown photographs, and display controller datasheets for all ESL tag targets supported by `oepl-tlsr`.

## Supported Boards

| Make Target | Canonical Device | Board Macro | `DEV_NAME` | Display & Controller | Reference | Stock Dump | PCB Photos |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `m3na` | Hanshow Stellar-M3N@ (`E31HA`) | `BOARD_HANSHOW_E31HA` | `TLSR-OEPL-M3Na` | 2.13" 250×122 BWR (`UC8151`) | [m3na/README.md](./m3na/README.md) | `m3na/stock.bin` | [`pcb-back.jpg`](./m3na/pcb-back.jpg) |
| `xm3na` | Hanshow Stellar-XM3N@ (`E31A`) | `BOARD_HANSHOW_E31A` | `TLSR-OEPL-XM3Na` | 2.66" 296×152 BWR (`SSD1680`) | [xm3na/README.md](./xm3na/README.md) | `xm3na/stock.bin` | [`pcb-front-closeup.jpg`](./xm3na/pcb-front-closeup.jpg), [`pcb-front-1.jpg`](./xm3na/pcb-front-1.jpg), [`pcb-front-2.jpg`](./xm3na/pcb-front-2.jpg), [`pcb-back.jpg`](./xm3na/pcb-back.jpg) |
| `xl3na` | Hanshow Stellar-XL3N@ (`E31PA`) | `BOARD_HANSHOW_E31PA` | `TLSR-OEPL-XL3Na` | 4.2" 400×300 BWR (`UC8176`) | [xl3na/README.md](./xl3na/README.md) | `xl3na/stock.bin` | [`pcb-front.jpg`](./xl3na/pcb-front.jpg), [`pcb-back.jpg`](./xl3na/pcb-back.jpg) |
| `endor0420` | BLOZI Endor 4.2" (`Endor-0420`) | `BOARD_ENDOR_0420` | `TLSR-OEPL-Endor0420` | 4.2" 400×300 BWR (`SSD1683`) | [endor0420/README.md](./endor0420/README.md) | `endor0420/stock.bin` | [`pcb-back.jpg`](./endor0420/pcb-back.jpg), [`pcb-back-nfc.jpg`](./endor0420/pcb-back-nfc.jpg) |
| `endor0750` / `endor0750-nfc` | BLOZI Endor 7.5" (`Endor-0750` / `Endor-0750-NFC`) | `BOARD_ENDOR_0750` / `BOARD_ENDOR_0750_NFC` | `TLSR-OEPL-Endor0750` / `TLSR-OEPL-Endor0750-NFC` | 7.5" 800×480 BWR (`UC8179`) | [endor0750/README.md](./endor0750/README.md) | `endor0750/stock.bin` *(NFC variant)* | [`pcb-1-overview.jpg`](./endor0750/pcb-1-overview.jpg), [`pcb-2-boost-fpc.jpg`](./endor0750/pcb-2-boost-fpc.jpg), [`pcb-3-p6-nfc-flash.jpg`](./endor0750/pcb-3-p6-nfc-flash.jpg), [`pcb-4-soc-rf-flash.jpg`](./endor0750/pcb-4-soc-rf-flash.jpg) |

> [!NOTE]
> Each `<target>/stock.bin` file is an authentic 512 KB (`524,288`-byte) internal SPI NOR flash dump preserved locally for reference and factory restoration. Note that `*.bin` files are currently ignored by the repository-wide `.gitignore` rule.

## Display Datasheets

- [GDEW075Z08.pdf](./GDEW075Z08.pdf) — Good Display 7.5" 800×480 BWR E-Paper Display (`UC8179` / `GD7965` reference)
- [GDEY075Z08.pdf](./GDEY075Z08.pdf) — Good Display 7.5" 800×480 BWR E-Paper Display (`UC8179` / `SSD1677`-series revision reference)
