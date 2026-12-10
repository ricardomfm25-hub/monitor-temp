"use strict";

// Alarm (critical) limits, shared by Core and dashboard (no dependencies, so
// it can also run in the browser). Missing values use the firmware defaults:
// warning limit -/+ 2 °C and -/+ 5 %RH (humidity kept inside 0..100).
const DEFAULT_ALARM_DELAY_MIN = 5;

function optionalNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function resolveCriticalLimits(cfg = {}) {
  const tempLow = Number(cfg.temp_low_c);
  const tempHigh = Number(cfg.temp_high_c);
  const humLow = Number(cfg.hum_low);
  const humHigh = Number(cfg.hum_high);
  return {
    temp_critical_low_c: optionalNumber(cfg.temp_critical_low_c) ?? tempLow - 2,
    temp_critical_high_c: optionalNumber(cfg.temp_critical_high_c) ?? tempHigh + 2,
    hum_critical_low: optionalNumber(cfg.hum_critical_low) ?? Math.max(0, humLow - 5),
    hum_critical_high: optionalNumber(cfg.hum_critical_high) ?? Math.min(100, humHigh + 5),
    alarm_delay_min: optionalNumber(cfg.alarm_delay_min) ?? DEFAULT_ALARM_DELAY_MIN,
  };
}

module.exports = { DEFAULT_ALARM_DELAY_MIN, resolveCriticalLimits };
