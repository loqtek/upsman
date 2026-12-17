import path from 'node:path';

const env = process.env;

export const config = {
  port: Number(env.UPSMAN_PORT ?? 8484),
  host: env.UPSMAN_HOST ?? '0.0.0.0',
  dataDir: path.resolve(env.UPSMAN_DATA_DIR ?? './data'),
  /** Built frontend. Unset in development (Vite serves the UI). */
  staticDir: env.UPSMAN_STATIC_DIR ? path.resolve(env.UPSMAN_STATIC_DIR) : null,
  /** Port of the NUT server (upsd) running inside the container, bound to 127.0.0.1. */
  nutPort: Number(env.UPSMAN_NUT_PORT ?? 13493),
  nutConfDir: env.UPSMAN_NUT_CONF_DIR ?? '/etc/nut',
  nutStateDir: env.UPSMAN_NUT_STATE_DIR ?? '/run/nut',
  sysUsbDir: env.UPSMAN_SYS_USB_DIR ?? '/sys/bus/usb/devices',
  sessionDays: Number(env.UPSMAN_SESSION_DAYS ?? 7),
  version: '0.1.0',
};
