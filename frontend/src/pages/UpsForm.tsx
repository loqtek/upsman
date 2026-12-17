import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, errorText } from '../api';
import { useLive } from '../live';
import type { SystemInfo, UpsInput, UpsLive, UsbDevice } from '../types';

const EMPTY: UpsInput = {
  displayName: '',
  driver: 'usbhid-ups',
  vendorId: '',
  productId: '',
  serial: '',
  bus: '',
  usbPort: '',
  extraOptions: '',
  enabled: true,
};

/** Devices that cannot be told apart by vendor, product and serial number. */
const sameIdentity = (a: UsbDevice, b: UsbDevice) =>
  a.vendorId === b.vendorId && a.productId === b.productId && (a.serial ?? '') === (b.serial ?? '');

export default function UpsForm() {
  const params = useParams();
  const editId = params.id ? Number(params.id) : null;
  const navigate = useNavigate();
  const { ups: all } = useLive();
  const existing = editId ? all.get(editId) : undefined;

  const [form, setForm] = useState<UpsInput>(EMPTY);
  const [loaded, setLoaded] = useState(!editId);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [devices, setDevices] = useState<UsbDevice[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [system, setSystem] = useState<SystemInfo | null>(null);

  useEffect(() => {
    api<SystemInfo>('/api/system').then(setSystem).catch(() => undefined);
  }, []);

  // Load the UPS being edited once
  useEffect(() => {
    if (!editId || loaded) return;
    const fill = (u: UpsLive) => {
      setForm({
        displayName: u.displayName,
        driver: u.driver,
        vendorId: u.config.vendorId ?? '',
        productId: u.config.productId ?? '',
        serial: u.config.serial ?? '',
        bus: u.config.bus ?? '',
        usbPort: u.config.usbPort ?? '',
        extraOptions: u.config.extraOptions,
        enabled: u.enabled,
      });
      if (u.config.bus || u.config.extraOptions) setShowAdvanced(true);
      setLoaded(true);
    };
    if (existing) fill(existing);
    else api<UpsLive>(`/api/ups/${editId}`).then(fill).catch((e) => setError(errorText(e)));
  }, [editId, existing, loaded]);

  const set = <K extends keyof UpsInput>(k: K, v: UpsInput[K]) => setForm((f) => ({ ...f, [k]: v }));

  const scan = async () => {
    setScanning(true);
    setError('');
    try {
      setDevices(await api<UsbDevice[]>('/api/usb/devices'));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setScanning(false);
    }
  };

  const hasTwin = (d: UsbDevice) => (devices ?? []).some((o) => o !== d && sameIdentity(o, d));
  const anyTwins = (devices ?? []).some(hasTwin);

  const pickDevice = (d: UsbDevice) => {
    // Identical units can only be told apart by the physical port they are plugged into
    const twin = hasTwin(d);
    setForm((f) => ({
      ...f,
      driver: 'usbhid-ups',
      displayName: f.displayName || [d.manufacturer, d.product].filter(Boolean).join(' ') || 'UPS',
      vendorId: d.vendorId,
      productId: d.productId,
      serial: d.serial ?? '',
      usbPort: twin ? d.port : '',
      bus: '',
    }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const usb = form.driver === 'usbhid-ups';
    const body = {
      ...form,
      vendorId: usb ? form.vendorId || null : null,
      productId: usb ? form.productId || null : null,
      serial: form.serial || null,
      usbPort: usb ? form.usbPort?.trim() || null : null,
      bus: usb && !form.usbPort?.trim() ? form.bus || null : null,
      extraOptions: usb ? form.extraOptions : '',
    };
    try {
      const saved = editId
        ? await api<UpsLive>(`/api/ups/${editId}`, { method: 'PUT', body })
        : await api<UpsLive>('/api/ups', { method: 'POST', body });
      navigate(`/ups/${saved.id}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (!loaded) return <div className="page muted">{error || 'Loading…'}</div>;
  const usb = form.driver === 'usbhid-ups';
  const showPortField = !!form.usbPort || anyTwins;

  return (
    <div className="page narrow">
      <header className="page-head">
        <h1>{editId ? 'Edit UPS' : 'Add UPS'}</h1>
      </header>

      {usb && system && !system.nutAvailable && (
        <div className="alert warn">
          NUT is not installed where the server is running, so USB UPS units cannot be read here. Run upsman in its
          Docker container on the machine the UPS is plugged into, or add a simulated UPS for testing.
        </div>
      )}

      {usb && (
        <section className="card">
          <div className="row between">
            <div>
              <h2>Find your UPS</h2>
              <p className="muted small">Scans the USB devices passed into the container.</p>
            </div>
            <button type="button" className="btn" onClick={scan} disabled={scanning}>
              {scanning ? 'Scanning…' : 'Scan USB'}
            </button>
          </div>
          {devices && devices.length === 0 && (
            <div className="alert warn">
              No UPS found. Check the USB cable and that <code>/dev/bus/usb</code> is mounted in docker-compose.yml. On
              the host, <code>./scripts/find-ups.sh</code> shows what the system sees.
            </div>
          )}
          {anyTwins && (
            <div className="alert info">
              <strong>Identical units found.</strong> Some UPS units report the same model and serial number, so upsman
              tells them apart by the <strong>USB port</strong> each one is plugged into. Add each one with{' '}
              <em>Use this</em> and keep its cable in that port. Not sure which is which? After adding both, unplug one
              USB cable for a moment: the unit that shows <em>No connection</em> is the one in that port.
            </div>
          )}
          {devices && devices.length > 0 && (
            <div className="device-list">
              {devices.map((d) => (
                <div key={d.port} className="device">
                  <div className="truncate">
                    <strong>{[d.manufacturer, d.product].filter(Boolean).join(' ') || 'Unknown device'}</strong>
                    <div className="muted small mono">
                      {d.vendorId}:{d.productId} · S/N {d.serial ?? '(none)'} · USB port {d.port}
                    </div>
                  </div>
                  {d.addedAs && d.addedAs.id !== editId ? (
                    <span className="muted small">Added as {d.addedAs.displayName}</span>
                  ) : (
                    <button type="button" className="btn small primary" onClick={() => pickDevice(d)}>
                      Use this
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <form className="card form-grid" onSubmit={submit}>
        <label>
          Name
          <input
            value={form.displayName}
            onChange={(e) => set('displayName', e.target.value)}
            placeholder="e.g. Rack UPS"
            maxLength={64}
            required
          />
        </label>

        <label>
          Type
          <select value={form.driver} onChange={(e) => set('driver', e.target.value as UpsInput['driver'])}>
            <option value="usbhid-ups">USB UPS</option>
            <option value="simulated">Simulated (for testing)</option>
          </select>
        </label>

        {usb && (
          <>
            <div className="form-row">
              <label>
                Vendor ID
                <input
                  className="mono"
                  value={form.vendorId ?? ''}
                  onChange={(e) => set('vendorId', e.target.value)}
                  placeholder="0764"
                  maxLength={4}
                  required
                />
              </label>
              <label>
                Product ID
                <input
                  className="mono"
                  value={form.productId ?? ''}
                  onChange={(e) => set('productId', e.target.value)}
                  placeholder="0501"
                  maxLength={4}
                />
              </label>
            </div>
            <label>
              Serial number
              <input
                className="mono"
                value={form.serial ?? ''}
                onChange={(e) => set('serial', e.target.value)}
                placeholder="Leave empty if the UPS reports none"
                maxLength={64}
              />
            </label>

            {showPortField && (
              <label>
                USB port
                <input
                  className="mono"
                  value={form.usbPort ?? ''}
                  onChange={(e) => set('usbPort', e.target.value)}
                  placeholder="e.g. 1-1.3 (from Scan USB)"
                  maxLength={32}
                />
                <span className="hint">
                  Used to tell identical units apart. If you move this UPS's cable to another port, update this field
                  (Scan USB shows the new port).
                </span>
              </label>
            )}

            <button type="button" className="btn ghost small align-start" onClick={() => setShowAdvanced((v) => !v)}>
              {showAdvanced ? 'Hide' : 'Show'} advanced options
            </button>
            {showAdvanced && (
              <>
                {!showPortField && (
                  <label>
                    USB port
                    <input
                      className="mono"
                      value={form.usbPort ?? ''}
                      onChange={(e) => set('usbPort', e.target.value)}
                      placeholder="e.g. 1-1.3 (from Scan USB)"
                      maxLength={32}
                    />
                    <span className="hint">Only needed for identical units that report the same serial number.</span>
                  </label>
                )}
                {form.bus && !form.usbPort && (
                  <label>
                    USB bus (older setting)
                    <input
                      className="mono"
                      value={form.bus ?? ''}
                      onChange={(e) => set('bus', e.target.value)}
                      maxLength={3}
                    />
                    <span className="hint">Replaced by USB port, which also works when both units share one bus.</span>
                  </label>
                )}
                <label>
                  Extra NUT driver options
                  <textarea
                    className="mono"
                    rows={4}
                    value={form.extraOptions}
                    onChange={(e) => set('extraOptions', e.target.value)}
                    placeholder={'pollinterval = 15\n# one option per line (usbhid-ups ups.conf syntax)'}
                  />
                </label>
              </>
            )}
          </>
        )}

        <label className="check">
          <input type="checkbox" checked={form.enabled} onChange={(e) => set('enabled', e.target.checked)} />
          Monitoring enabled
        </label>

        {error && <div className="alert error">{error}</div>}
        <div className="row gap">
          <button className="btn primary" disabled={busy}>
            {busy ? 'Saving…' : editId ? 'Save changes' : 'Add UPS'}
          </button>
          <Link to={editId ? `/ups/${editId}` : '/'} className="btn ghost">
            Cancel
          </Link>
        </div>
      </form>
    </div>
  );
}
