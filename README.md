# upsman (UPS Manager)

Monitor USB-connected UPS units, keep a history of charge, runtime, load and voltage,
and run staged shutdown and restore scripts when thresholds are reached.

Runs as a single Docker container. UPS communication uses
[Network UPS Tools (NUT)](https://networkupstools.org/) **inside the container only**:
its server listens on `127.0.0.1`, nothing about the UPS is exposed on the network.
Only USB UPS units are supported.

## Status

| Milestone | Scope | State |
|---|---|---|
| M1 | Web UI, multiple UPS units, history graphs, live log, retention, default admin with forced password change | Done |
| M2 | Staged shutdown scripts (e.g. 80% → stop VMs, 20% → shut down host) and restore scripts (WoL, Proxmox start) | Done |
| M3 | Polish: setup checklist, typical-plan starter, in-app dialogs, mobile layout, tests, CI with prebuilt arm64/amd64 image | Done |

## Quick start (Ubuntu host, e.g. Libre Computer board)

Requirements: Docker Engine with the compose plugin, the UPS connected with its USB data cable.

```sh
git clone git@github.com:Loqtek/upsman.git
cd upsman

# 1. Confirm the host sees the UPS
bash scripts/find-ups.sh

# 2. Log in to GitHub's container registry once (the package is private).
#    Use a personal access token with the read:packages scope as the password.
docker login ghcr.io -u <github-user>

# 3. Set your timezone in docker-compose.yml (TZ), then start
docker compose up -d

# 4. Open the UI
#    http://<host-ip>:8484
```

`docker compose up -d` pulls the prebuilt image (`ghcr.io/loqtek/upsman:latest`, built for
arm64 and amd64 by GitHub Actions). To build on the machine instead, skip the login and run
`docker compose up -d --build` (slow on a single-board computer).

Sign in with **admin / admin**. You must choose a new password (and can rename the
user) before anything else is reachable. The dashboard then shows a **Getting started**
checklist: add the UPS (**Add UPS → Scan USB → Use this**), create scripts, build a power
plan, rehearse it.

**Monitor** (sidebar) shows every UPS on one screen: charge, runtime, load, voltages,
1-hour charge and load trends, and power plan status, as tiles or a table. Readings that
stop updating are flagged. **Full screen** hides the sidebar for a wall display (Esc
leaves it); the browser tab title also shows when a UPS is on battery.

### Updating

```sh
docker compose pull && docker compose up -d
```

The database is migrated automatically on start.

### Backups

Everything lives in `./data` next to the compose file: the SQLite database (users,
UPS units, scripts, power plans, history, logs) and `ssh/` (upsman's SSH key). Back up
that folder; to restore, stop the container and put it back.

## USB passthrough

`docker-compose.yml` mounts the whole USB bus and allows USB character devices:

```yaml
volumes:
  - /dev/bus/usb:/dev/bus/usb
device_cgroup_rules:
  - "c 189:* rmw"
```

A UPS's device node (`/dev/bus/usb/001/004`) changes when it is replugged or the host
reboots, so upsman never pins a node. Each UPS is matched by **vendor ID, product ID and
serial number** instead. `scripts/find-ups.sh` lists what the host sees and prints the
alternative per-device `devices:` lines if you prefer those.

**Listing each UPS explicitly (`devices:`)** is option B in `docker-compose.yml`:
`find-ups.sh` prints one ready-to-paste line per UPS it found. Those paths contain the
device number, which changes on replug and often on reboot, so after either you must re-run
the script and update the lines. Option A (the whole bus) needs no upkeep and is the default.

**Two identical UPS units** (e.g. two CyberPower of the same model, often reporting the
same serial number): upsman tells them apart by the **USB port** each is plugged into
(`1-1.2`, `1-1.3`, …; the USB PORT column of `find-ups.sh`). **Scan USB → Use this** fills
the port in automatically when it sees identical units. Each time the driver starts, upsman
looks up which device is in that port right now, so replugging or rebooting is fine as long
as each cable goes back into the same port. If a port is empty, that UPS shows *No
connection*. It never falls back to the other unit, so one UPS's power plan can't act on the
other's battery.

If USB access still fails, `privileged: true` (commented in the compose file) is the
blunt fallback.

## Configuration

Environment variables (see `docker-compose.yml`):

| Variable | Default | Purpose |
|---|---|---|
| `UPSMAN_PORT` | `8484` | Web UI port (host networking) |
| `UPSMAN_NUT_PORT` | `13493` | Internal NUT server port on 127.0.0.1 (not 3493, to avoid clashing with a host NUT install) |
| `TZ` | `UTC` | Timezone for logs |

In the UI (**Settings**): history/log retention (default **30 days**, pruned hourly),
poll interval (default 5 s) and history sample interval (default 30 s; state changes are
always recorded).

The container uses `network_mode: host` so that Wake-on-LAN broadcasts reach your LAN and
`127.0.0.1` is the host itself (for the "shut down the upsman host" script).

## Power plans (staged shutdown and restore)

Each UPS has a **power plan** (sidebar → Power plans) made of stages, and each stage runs one
or more **scripts** (sidebar → Scripts).

The plan is shown as two timelines: **When the power goes off** (from the power cut, through
each shutdown stage, to the battery running empty) and **When the power comes back**. Each
stage lists the scripts it runs and an estimated time, worked out from the UPS's current load
and runtime (for example "≈ 21m" after the power cut). A stage expected to fire after the
battery runs out is flagged. During an outage the timeline marks what has run, where things
are now, and what is next. The Scripts page groups scripts the same way.

**Shutdown stages** run while the UPS is on battery. A stage fires as soon as *any* of its
triggers is met, whichever comes first:

- battery charge at or below X %
- estimated runtime at or below Y minutes
- on battery for Z minutes
- the UPS signals low battery

A typical plan:

| # | Stage | Trigger | Scripts |
|---|---|---|---|
| 1 | Stop non-critical VMs | charge ≤ 80% | Proxmox: shut down VMs 105 106 |
| 2 | Shut down servers | charge ≤ 30% or runtime ≤ 5 min | Shut down NAS, Proxmox: shut down all guests |
| 3 | Shut down hypervisor + upsman host | charge ≤ 15% or low battery | Shut down Proxmox host, Shut down the upsman host |

**Restore stages** run after power returns, once *all* their conditions hold: power back
for N minutes and, optionally, the battery recharged to X %. By default they only run if a
shutdown stage ran, so a 5-second blip never wakes anything.

Rules:

- Each stage fires **at most once per outage**. Stages of one UPS run one at a time, in the
  order they fired; the scripts inside a stage run in order (or all at once if *parallel*).
  If several stages come due in the same reading (a sudden drop, or upsman restarting
  mid-outage), they run in timeline order, so VMs stop before their host is shut down.
- If power returns mid-outage, the remaining shutdown stages are skipped and the restore
  stages take over. If power fails again before any restore stage ran, it is the same
  outage (nothing re-runs); after a restore stage ran, it counts as a new outage.
- A UPS with no data (cable unplugged, driver down) never triggers anything.
- Plan state lives in memory: if upsman restarts during an outage it re-evaluates from the
  current readings, so stages whose triggers are still met run again. Scripts should be
  safe to run twice (the templates are).

**Dry run mode** (Settings) logs which stages would trigger without executing scripts:
use it with a simulated UPS to rehearse a plan against your real servers.

### Scripts

Scripts are bash, run inside the container as root with a timeout. New scripts start from
a template (a short form generates the script, which you can then edit) or from scratch:

- Shut down a Linux server (SSH)
- Proxmox: shut down VMs and containers (`qm`/`pct shutdown`, forced after a timeout)
- Proxmox: start VMs and containers (waits for the host first)
- Wake-on-LAN
- Shut down a Windows PC (OpenSSH)
- Shut down the upsman host (SSH to 127.0.0.1)

Variables available to scripts: `UPSMAN_EVENT` (`shutdown`/`restore`/`test`),
`UPSMAN_STAGE_NAME`, `UPSMAN_UPS_NAME`, `UPSMAN_UPS_STATE`, `UPSMAN_UPS_CHARGE`,
`UPSMAN_UPS_RUNTIME`, `UPSMAN_UPS_LOAD`. Tools in the image: `ssh`, `wakeonlan`, `curl`,
`ping`, `nc`. Output of every run is kept (Scripts → Recent runs) and streamed to the live log.

### SSH key

upsman generates its own ed25519 key on first start (stored in `./data/ssh`). Copy the
public key from the Scripts page into `~/.ssh/authorized_keys` of the user each script logs
in as, then use **Test connection**. The first connection to a host records its host key;
later changes are refused (`./data/ssh/known_hosts`). Logins are key-only and
non-interactive, so a missing key fails fast instead of hanging.

To let upsman shut down **its own host**, run the host's SSH server and add the key to
root's `authorized_keys` there (or a user with passwordless `sudo shutdown`). Put that script
in the last stage.

## Testing without hardware

Add a UPS with type **Simulated (for testing)**. Its detail page has buttons to cut and
restore power and set the charge, which exercise the same logging and power plan stages
as a real outage. A simulated unit drains about 1% every 8 seconds on battery; use **Set
charge** to jump straight to a stage's threshold. Turn on dry run mode first if the plan's
scripts point at real servers.

## Development

The backend is Node.js + Fastify + SQLite (TypeScript); the UI is React + Vite (TypeScript).
npm workspaces: `backend/`, `frontend/`.

```sh
npm install
npm run dev:backend     # http://localhost:8484 (API + WebSocket)
npm run dev:frontend    # http://localhost:5173 (proxies /api and /ws)
npm run typecheck
npm test                # power plan engine, NUT client, script templates
npm run build
```

Without NUT installed (e.g. on Windows/macOS) only simulated UPS units work.
Docker Desktop cannot pass USB devices into containers, so test real hardware on Linux.

### CI and releases

`.github/workflows/ci.yml` runs typecheck, tests and build on every push and pull request.
Pushes to `main` publish `ghcr.io/loqtek/upsman:latest` (plus a `sha-…` tag) for amd64 and
arm64; a tag like `v1.2.0` also publishes `1.2.0` and `1.2`. The arm64 build runs under QEMU
emulation, so it takes several minutes and counts against the repository's Actions minutes.

### Layout

```
backend/src/
  index.ts           server bootstrap, WebSocket, static UI
  auth.ts            scrypt passwords, sessions, forced password change
  db.ts              SQLite schema + migrations
  ups/monitor.ts     polling loop, state transitions, history samples
  ups/simulator.ts   fake UPS for testing
  nut/supervisor.ts  writes /etc/nut/*.conf, runs usbhid-ups + upsd, recovery with back-off
  nut/client.ts      NUT protocol client (LIST VAR)
  plans/engine.ts    staged power plan: when shutdown/restore stages fire (engine.test.ts)
  plans/runner.ts    runs scripts (bash, timeout, output capture, run records)
  plans/ssh.ts       upsman's SSH key and client config
  usb.ts             sysfs USB scan for the "Scan USB" button
  routes/            REST API
frontend/src/        React UI (templates.ts: drop-in script templates)
scripts/find-ups.sh  host-side USB UPS finder
```

## License

MIT, see [LICENSE](LICENSE).
