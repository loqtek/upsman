/**
 * Drop-in script templates. Each one is a small form whose values are inserted
 * into a bash script; the result is a normal script the user can still edit.
 * Field patterns are strict because values end up inside the script.
 */

export interface TemplateField {
  key: string;
  label: string;
  default: string;
  placeholder?: string;
  help?: string;
  pattern: RegExp;
  patternHelp: string;
}

export interface ScriptTemplate {
  id: string;
  name: string;
  description: string;
  /** Where this template is normally used */
  use: 'shutdown' | 'restore' | 'any';
  fields: TemplateField[];
  timeoutSec: (v: Record<string, string>) => number;
  render: (v: Record<string, string>) => string;
}

const HOST: TemplateField = {
  key: 'host',
  label: 'Host or IP',
  default: '',
  placeholder: '192.168.1.10',
  pattern: /^[A-Za-z0-9._:-]+$/,
  patternHelp: 'A host name or IP address',
};
const USER = (def = 'root'): TemplateField => ({
  key: 'user',
  label: 'SSH user',
  default: def,
  pattern: /^[A-Za-z0-9._-]+$/,
  patternHelp: 'Letters, numbers, . _ -',
});
const PORT: TemplateField = {
  key: 'port',
  label: 'SSH port',
  default: '22',
  pattern: /^\d{1,5}$/,
  patternHelp: 'A port number',
};
const IDS = (key: string, label: string, placeholder: string): TemplateField => ({
  key,
  label,
  default: '',
  placeholder,
  help: 'Separate with spaces or commas. Leave empty for none.',
  pattern: /^[0-9 ,]*$/,
  patternHelp: 'Numeric IDs separated by spaces or commas',
});
const SECONDS = (key: string, label: string, def: string, help?: string): TemplateField => ({
  key,
  label,
  default: def,
  help,
  pattern: /^\d{1,5}$/,
  patternHelp: 'A number of seconds',
});

const ids = (s: string) => s.split(/[\s,]+/).filter(Boolean).join(' ');

const SSH_NOTE = `# Needs upsman's SSH public key in ~/.ssh/authorized_keys of the target user
# (Scripts page -> SSH key). The first connection trusts the host's key.`;

export const ENV_HELP = `# Environment variables set by upsman:
#   UPSMAN_EVENT        shutdown | restore | test
#   UPSMAN_STAGE_NAME   the stage that triggered this run
#   UPSMAN_UPS_NAME     UPS display name
#   UPSMAN_UPS_STATE    online | on_battery | low_battery
#   UPSMAN_UPS_CHARGE   battery charge (%)
#   UPSMAN_UPS_RUNTIME  estimated runtime (seconds)
#   UPSMAN_UPS_LOAD     load (%)
# Tools available: ssh, wakeonlan, curl, ping, nc
# A non-zero exit code marks the run as failed.`;

export const TEMPLATES: ScriptTemplate[] = [
  {
    id: 'linux-shutdown',
    name: 'Shut down a Linux server',
    description: 'Logs in over SSH and powers the machine off.',
    use: 'shutdown',
    fields: [
      HOST,
      USER(),
      PORT,
      {
        key: 'command',
        label: 'Shutdown command',
        default: 'shutdown -h now',
        help: 'For a non-root user use "sudo shutdown -h now" with passwordless sudo for that command.',
        pattern: /^[^'\n\r]+$/,
        patternHelp: 'One line, no single quotes',
      },
    ],
    timeoutSec: () => 60,
    render: (v) => `#!/bin/bash
# Shut down ${v.host} over SSH.
${SSH_NOTE}
set -uo pipefail

HOST="${v.host}"
SSH_USER="${v.user}"
PORT=${v.port}

echo "Shutting down $HOST"
ssh -p "$PORT" "$SSH_USER@$HOST" '${v.command}'
rc=$?
# The connection usually drops while the host powers off (exit 255).
if [ $rc -ne 0 ] && [ $rc -ne 255 ]; then
  echo "Shutdown command failed with exit code $rc"
  exit $rc
fi
echo "Shutdown sent to $HOST"
`,
  },
  {
    id: 'proxmox-stop',
    name: 'Proxmox: shut down VMs and containers',
    description: 'Gracefully stops selected guests on a Proxmox host; forces them off after a timeout.',
    use: 'shutdown',
    fields: [
      { ...HOST, placeholder: 'pve.lan' },
      USER(),
      PORT,
      IDS('vms', 'VM IDs (qm)', '101 102'),
      IDS('cts', 'Container IDs (pct)', '200 201'),
      SECONDS('timeout', 'Shutdown timeout per guest (seconds)', '180', 'After this the guest is forced off.'),
    ],
    timeoutSec: (v) => Number(v.timeout || 0) + 60,
    render: (v) => `#!/bin/bash
# Proxmox: shut down guests on ${v.host}. All guests shut down at the same time;
# each gets TIMEOUT seconds to stop cleanly before it is forced off.
${SSH_NOTE}
# A non-root user needs passwordless sudo for qm/pct (prefix them with sudo below).
set -uo pipefail

HOST="${v.host}"
SSH_USER="${v.user}"
PORT=${v.port}
VMS="${ids(v.vms)}"
CTS="${ids(v.cts)}"
TIMEOUT=${v.timeout}

ssh -p "$PORT" "$SSH_USER@$HOST" bash -s <<EOF
for id in $VMS; do echo "Shutting down VM \\$id"; qm shutdown "\\$id" --timeout $TIMEOUT --forceStop 1 & done
for id in $CTS; do echo "Shutting down CT \\$id"; pct shutdown "\\$id" --timeout $TIMEOUT --forceStop 1 & done
wait
echo "Done"
EOF
`,
  },
  {
    id: 'proxmox-start',
    name: 'Proxmox: start VMs and containers',
    description: 'Waits for the Proxmox host to answer, then starts the selected guests if they are not running.',
    use: 'restore',
    fields: [
      { ...HOST, placeholder: 'pve.lan' },
      USER(),
      PORT,
      IDS('vms', 'VM IDs (qm)', '101 102'),
      IDS('cts', 'Container IDs (pct)', '200 201'),
      SECONDS('wait', 'Wait for the host up to (seconds)', '300', 'Useful right after waking the host with Wake-on-LAN.'),
    ],
    timeoutSec: (v) => Number(v.wait || 0) + 180,
    render: (v) => `#!/bin/bash
# Proxmox: start guests on ${v.host} once it is reachable.
${SSH_NOTE}
set -uo pipefail

HOST="${v.host}"
SSH_USER="${v.user}"
PORT=${v.port}
VMS="${ids(v.vms)}"
CTS="${ids(v.cts)}"
WAIT_FOR_HOST=${v.wait}

echo "Waiting for $HOST to accept SSH (up to \${WAIT_FOR_HOST}s)"
deadline=$((SECONDS + WAIT_FOR_HOST))
until ssh -p "$PORT" -o ConnectTimeout=5 "$SSH_USER@$HOST" true 2>/dev/null; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "$HOST did not come up in time"
    exit 1
  fi
  sleep 10
done

ssh -p "$PORT" "$SSH_USER@$HOST" bash -s <<EOF
for id in $VMS; do
  if qm status "\\$id" | grep -q running; then echo "VM \\$id already running"; else echo "Starting VM \\$id"; qm start "\\$id"; fi
done
for id in $CTS; do
  if pct status "\\$id" | grep -q running; then echo "CT \\$id already running"; else echo "Starting CT \\$id"; pct start "\\$id"; fi
done
EOF
`,
  },
  {
    id: 'wol',
    name: 'Wake-on-LAN',
    description: 'Sends magic packets to wake machines that were shut down.',
    use: 'restore',
    fields: [
      {
        key: 'macs',
        label: 'MAC addresses',
        default: '',
        placeholder: 'aa:bb:cc:dd:ee:ff',
        help: 'Separate several with spaces or commas.',
        pattern: /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}([\s,]+([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2})*$/,
        patternHelp: 'MAC addresses like aa:bb:cc:dd:ee:ff',
      },
      {
        key: 'broadcast',
        label: 'Broadcast address',
        default: '255.255.255.255',
        help: 'Use your subnet broadcast (e.g. 192.168.1.255) if the default does not work.',
        pattern: /^[0-9.]+$/,
        patternHelp: 'An IPv4 address',
      },
      { ...PORT, key: 'wolport', label: 'UDP port', default: '9' },
    ],
    timeoutSec: () => 30,
    render: (v) => `#!/bin/bash
# Wake-on-LAN. Needs WoL enabled in each machine's BIOS/NIC settings.
set -euo pipefail

MACS="${v.macs
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((m) => m.replace(/-/g, ':').toLowerCase())
      .join(' ')}"
BROADCAST="${v.broadcast}"
PORT=${v.wolport}

for mac in $MACS; do
  echo "Sending magic packet to $mac"
  wakeonlan -i "$BROADCAST" -p "$PORT" "$mac"
done
`,
  },
  {
    id: 'windows-shutdown',
    name: 'Shut down a Windows PC',
    description: 'Uses the Windows OpenSSH server to power the machine off.',
    use: 'shutdown',
    fields: [HOST, USER('Administrator'), PORT],
    timeoutSec: () => 60,
    render: (v) => `#!/bin/bash
# Shut down the Windows machine ${v.host} via its OpenSSH server.
${SSH_NOTE}
# For an administrator account the key goes in C:\\ProgramData\\ssh\\administrators_authorized_keys.
set -uo pipefail

HOST="${v.host}"
SSH_USER="${v.user}"
PORT=${v.port}

echo "Shutting down $HOST"
ssh -p "$PORT" "$SSH_USER@$HOST" 'shutdown /s /t 0 /f'
rc=$?
if [ $rc -ne 0 ] && [ $rc -ne 255 ]; then
  echo "Shutdown command failed with exit code $rc"
  exit $rc
fi
`,
  },
  {
    id: 'self-shutdown',
    name: 'Shut down the upsman host',
    description: 'Powers off the machine upsman itself runs on. Use it in the last stage.',
    use: 'shutdown',
    fields: [
      USER(),
      PORT,
      SECONDS('delay', 'Delay before power-off (minutes)', '1', 'Gives other stages and logs a moment to finish.'),
    ],
    timeoutSec: () => 60,
    render: (v) => `#!/bin/bash
# Shut down the host running upsman. The container uses host networking, so
# 127.0.0.1 is the host itself; its SSH server must be running.
${SSH_NOTE}
set -uo pipefail

SSH_USER="${v.user}"
PORT=${v.port}
DELAY_MIN=${v.delay}

echo "Scheduling host shutdown in $DELAY_MIN minute(s)"
ssh -p "$PORT" "$SSH_USER@127.0.0.1" "shutdown -h +$DELAY_MIN"
`,
  },
  {
    id: 'custom',
    name: 'Blank script',
    description: 'Write your own bash script.',
    use: 'any',
    fields: [],
    timeoutSec: () => 120,
    render: () => `#!/bin/bash
${ENV_HELP}
set -euo pipefail

echo "$UPSMAN_EVENT on $UPSMAN_UPS_NAME: charge \${UPSMAN_UPS_CHARGE}%"
`,
  },
];

export function fieldErrors(t: ScriptTemplate, values: Record<string, string>): Record<string, string> {
  const errs: Record<string, string> = {};
  for (const f of t.fields) {
    const v = (values[f.key] ?? '').trim();
    const allowEmpty = f.pattern.test('');
    if (!v && !allowEmpty) errs[f.key] = 'Required';
    else if (v && !f.pattern.test(v)) errs[f.key] = f.patternHelp;
  }
  return errs;
}
