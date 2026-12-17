interface SimState {
  onBattery: boolean;
  charge: number;
  load: number;
  lastTick: number;
}

/**
 * In-process fake UPS that answers with the same variables a CyberPower
 * unit reports through NUT. Used for development and for testing shutdown
 * stages without pulling the plug on real hardware.
 */
export class Simulator {
  private units = new Map<number, SimState>();

  private get(id: number): SimState {
    let s = this.units.get(id);
    if (!s) {
      s = { onBattery: false, charge: 100, load: 28, lastTick: Date.now() };
      this.units.set(id, s);
    }
    return s;
  }

  private tick(s: SimState) {
    const now = Date.now();
    const dt = (now - s.lastTick) / 1000;
    s.lastTick = now;
    // Load wanders between 15% and 45%
    s.load = Math.min(45, Math.max(15, s.load + (Math.random() - 0.5) * 2));
    if (s.onBattery) {
      // ~14 minutes from full to empty at 30% load: quick enough to test stages
      s.charge = Math.max(0, s.charge - dt * (s.load / 100) * 0.4);
    } else {
      s.charge = Math.min(100, s.charge + dt * 0.08);
    }
  }

  read(id: number, serial: string): Record<string, string> {
    const s = this.get(id);
    this.tick(s);
    const charge = Math.round(s.charge);
    const status: string[] = [];
    if (s.onBattery) {
      status.push('OB', 'DISCHRG');
      if (charge <= 10) status.push('LB');
    } else {
      status.push('OL');
      if (charge < 100) status.push('CHRG');
    }
    // Runtime scales with charge and inversely with load (full charge @ 25% load ~ 40 min)
    const runtime = Math.round((s.charge / 100) * 2400 * (25 / Math.max(5, s.load)));
    const jitter = () => (Math.random() - 0.5) * 2;
    return {
      'device.mfr': 'upsman',
      'device.model': 'Simulated UPS 1500VA',
      'device.type': 'ups',
      'ups.mfr': 'upsman',
      'ups.model': 'Simulated UPS 1500VA',
      'ups.serial': serial,
      'ups.status': status.join(' '),
      'ups.load': String(Math.round(s.load)),
      'ups.realpower.nominal': '900',
      'battery.charge': String(charge),
      'battery.charge.low': '10',
      'battery.charge.warning': '20',
      'battery.runtime': String(runtime),
      'battery.runtime.low': '300',
      'battery.voltage': (22 + (s.charge / 100) * 2.5).toFixed(1),
      'battery.voltage.nominal': '24',
      'battery.type': 'PbAcid',
      'input.voltage': s.onBattery ? '0.0' : (120 + jitter()).toFixed(1),
      'input.voltage.nominal': '120',
      'output.voltage': (120 + jitter() * 0.5).toFixed(1),
      'driver.name': 'upsman-simulator',
    };
  }

  setPower(id: number, onBattery: boolean) {
    const s = this.get(id);
    this.tick(s);
    s.onBattery = onBattery;
  }

  setCharge(id: number, charge: number) {
    const s = this.get(id);
    this.tick(s);
    s.charge = Math.min(100, Math.max(0, charge));
  }

  remove(id: number) {
    this.units.delete(id);
  }
}
