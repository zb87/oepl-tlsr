#ifndef _NFC_WAKE_H_
#define _NFC_WAKE_H_

#include <stdbool.h>
#include <stdint.h>

bool nfc_wake_init(bool is_cold_boot);
bool nfc_wake_is_present(void);
bool nfc_wake_check_and_clear(void);
void nfc_wake_arm_sleep(void);

#endif // _NFC_WAKE_H_
