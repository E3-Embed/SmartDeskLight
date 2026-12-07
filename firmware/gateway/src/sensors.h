// VL53L0X (distance), INA219 (lamp power) and presence from distance or the node's PIR.
// SensorTask is the only user of the I2C bus on the gateway.
#pragma once

namespace sensors {

void begin();
void task(void *);

}  // namespace sensors
