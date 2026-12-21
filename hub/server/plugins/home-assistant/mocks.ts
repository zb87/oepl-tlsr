import type { HaEntityState } from '../../ha/types.js';

export const HA_MOCK_SCENARIOS = [
  { id: 'normal', label: 'Home Normal' },
  { id: 'alert', label: 'Alerts Active (High CO₂ / Door Open / Leak)' },
] as const;

function makeEntities(entries: Array<Omit<HaEntityState, 'last_changed' | 'last_updated'>>): Record<string, HaEntityState> {
  const out: Record<string, HaEntityState> = {};
  const ts = '2026-12-21T09:00:00Z';
  for (const e of entries) {
    out[e.entity_id] = {
      ...e,
      last_changed: ts,
      last_updated: ts,
    };
  }
  return out;
}

export function buildHaMockEntities(scenarioId: string): Record<string, HaEntityState> {
  const isAlert = scenarioId === 'alert';
  return makeEntities([
    {
      entity_id: 'sensor.living_room_temperature',
      state: isAlert ? '27.8' : '22.4',
      attributes: {
        friendly_name: 'Living Room Temp',
        unit_of_measurement: '°C',
        device_class: 'temperature',
      },
    },
    {
      entity_id: 'sensor.living_room_humidity',
      state: isAlert ? '68' : '48',
      attributes: {
        friendly_name: 'Living Room Humidity',
        unit_of_measurement: '%',
        device_class: 'humidity',
      },
    },
    {
      entity_id: 'sensor.office_co2',
      state: isAlert ? '1420' : '640',
      attributes: {
        friendly_name: 'Office CO₂',
        unit_of_measurement: 'ppm',
        device_class: 'carbon_dioxide',
      },
    },
    {
      entity_id: 'sensor.solar_power',
      state: isAlert ? '120' : '2840',
      attributes: {
        friendly_name: 'Solar Power',
        unit_of_measurement: 'W',
        device_class: 'power',
      },
    },
    {
      entity_id: 'sensor.battery_soc',
      state: isAlert ? '14' : '82',
      attributes: {
        friendly_name: 'Home Battery',
        unit_of_measurement: '%',
        device_class: 'battery',
      },
    },
    {
      entity_id: 'binary_sensor.front_door',
      state: isAlert ? 'on' : 'off',
      attributes: {
        friendly_name: 'Front Door',
        device_class: 'door',
      },
    },
    {
      entity_id: 'binary_sensor.someone_home',
      state: 'on',
      attributes: {
        friendly_name: 'Someone Home',
        device_class: 'occupancy',
      },
    },
    {
      entity_id: 'binary_sensor.water_leak',
      state: isAlert ? 'on' : 'off',
      attributes: {
        friendly_name: 'Kitchen Leak',
        device_class: 'moisture',
      },
    },
  ]);
}
