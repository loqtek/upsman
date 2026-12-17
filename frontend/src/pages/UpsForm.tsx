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
  extraOptions: '',
  enabled: true,
};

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

  const pickDevice = (d: UsbDevice) => {
    // Two identical units without distinct serials need the bus to be told apart
    const twins = (devices ?? []).filter(
      (o) => o !== d && o.vendorId === d.vendorId && o.productId === d.productId && o.serial === d.serial,
    );
    setForm((f) => ({
      ...f,
      driver: 'usbhid-ups',
      displayName: f.displayName || [d.manufacturer, d.product].filter(Boolean).join(' ') || 'UPS',
      vendorId: d.vendorId,
      productId: d.productId,
      serial: d.serial ?? '',
      bus: twins.length ? d.bus : '',
    }));
    if (twins.length) setShowAdvanced(true);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const body = {
      ...form,
      vendorId: form.driver === 'usbhid-ups' ? form.vendorId || null : null,
      productId: form.driver === 'usbhid-ups' ? form.productId || null : null,
      serial: form.serial || null,
      bus: form.driver === 'usbhid-ups' ? form.bus || null : null,
      extraOptions: form.driver === 'usbhid-ups' ? form.extraOptions : '',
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

  if (!loaded) return <div className="page muted">{error || 'Loadingâ€¦'}</div>;
  const usb = form.driver === 'usbhid-ups';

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
              {scanning ? 'Scanningâ€¦' : 'Scan USB'}
            </button>
          </div>
          {devices && devices.length === 0 && (
            <div className="alert warn">
              No UPS found. Check the USB cable and that <code>/dev/bus/usb</code> is mounted in docker-compose.yml. On
              the host, <code>./scripts/find-ups.sh</code> shows what the system sees.
            </div>
          )}
          {devices && devices.length > 0 && (
            <div className="device-list">
              {devices.map((d) => (
                <div key={`${d.bus}-${d.device}`} className="device">
                  <div className="truncate">
                    <strong>{[d.manufacturer, d.product].filter(Boolean).join(' ') || 'Unknown device'}</strong>
                    <div className="muted small mono">
                      {d.vendorId}:{d.productId} Â· bus {d.bus} Â· S/N {d.serial ?? '(none)'}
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
              <span className="hint">Needed to tell two units of the same model apart.</span>
            </label>

            <button type="button" className="btn ghost small align-start" onClick={() => setShowAdvanced((v) => !v)}>
              {showAdvanced ? 'Hide' : 'Show'} advanced options
            </button>
            {showAdvanced && (
              <>
                <label>
                  USB bus
                  <input
                    className="mono"
                    value={form.bus ?? ''}
                    onChange={(e) => set('bus', e.target.value)}
                    placeholder="e.g. 001"
                    maxLength={3}
                  />
                  <span className="hint">
                    Only for identical units with the same serial: plug them into different USB buses and set each bus.
                  </span>
                </label>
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
            {busy ? 'Savingâ€¦' : editId ? 'Save changes' : 'Add UPS'}
          </button>
          <Link to={editId ? `/ups/${editId}` : '/'} className="btn ghost">
            Cancel
          </Link>
        </div>
      </form>
    </div>
  );
}
