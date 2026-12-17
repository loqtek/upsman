export type UpsDriver = 'usbhid-ups' | 'simulated';

export interface UpsRow {
  id: number;
  name: string;
  display_name: string;
  driver: UpsDriver;
  vendor_id: string | null;
  product_id: string | null;
  serial: string | null;
  bus: string | null;
  /** Physical USB port path (e.g. "1-1.3"); set for identical units that share vendor/product/serial */
  usb_port: string | null;
  extra_options: string;
  enabled: number;
  created_at: number;
}

export type UpsState = 'online' | 'on_battery' | 'low_battery' | 'offline' | 'unknown' | 'disabled';

/** Current state of a UPS as shown in the UI and used by the (M2) stage engine. */
export interface UpsLive {
  id: number;
  name: string;
  displayName: string;
  driver: UpsDriver;
  enabled: boolean;
  config: {
    vendorId: string | null;
    productId: string | null;
    serial: string | null;
    bus: string | null;
    usbPort: string | null;
    extraOptions: string;
  };
  state: UpsState;
  /** Raw NUT ups.status tokens, e.g. ["OL", "CHRG"] */
  flags: string[];
  charge: number | null;
  runtime: number | null;
  load: number | null;
  inputVoltage: number | null;
  outputVoltage: number | null;
  batteryVoltage: number | null;
  outputCurrent: number | null;
  manufacturer: string | null;
  model: string | null;
  serialNumber: string | null;
  lastUpdate: number | null;
  /** Since when the UPS has been in its current state. */
  stateSince: number;
  error: string | null;
  vars: Record<string, string>;
}

export const STATUS_FLAG_TEXT: Record<string, string> = {
  OL: 'Online',
  OB: 'On battery',
  LB: 'Low battery',
  HB: 'High battery',
  RB: 'Replace battery',
  CHRG: 'Charging',
  DISCHRG: 'Discharging',
  BYPASS: 'On bypass',
  CAL: 'Calibrating',
  OFF: 'Output off',
  OVER: 'Overloaded',
  TRIM: 'Trimming voltage',
  BOOST: 'Boosting voltage',
  FSD: 'Forced shutdown',
};
