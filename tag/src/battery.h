#ifndef _BATTERY_H_
#define _BATTERY_H_

#include <stdint.h>

void battery_init(void);
uint16_t battery_get_mv(void);
uint16_t battery_measure_mv(void);

#endif // _BATTERY_H_
