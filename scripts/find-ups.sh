#!/usr/bin/env bash
# find-ups.sh - list USB UPS units connected to this host and print the
# docker-compose settings needed to pass them into the upsman container.
#
# Usage:  ./scripts/find-ups.sh          (list likely UPS devices)
#         ./scripts/find-ups.sh --all    (list every USB device)
#
# Only reads /sys; needs no root and no extra packages.

set -u

SHOW_ALL=0
[ "${1:-}" = "--all" ] && SHOW_ALL=1

# Vendor IDs of common UPS manufacturers (usbhid-ups / NUT compatible)
declare -A UPS_VENDORS=(
  [0764]="CyberPower"
  [051d]="APC"
  [0463]="Eaton / MGE"
  [09ae]="Tripp Lite"
  [06da]="Phoenixtec / Liebert"
  [10af]="Liebert"
  [0665]="Cypress (various UPS)"
  [0925]="Richcomm (various UPS)"
  [050d]="Belkin"
  [0592]="Powerware"
  [0d9f]="Powercom"
  [2b2d]="Ablerex"
  [1cb0]="Legrand"
)

if [ ! -d /sys/bus/usb/devices ]; then
  echo "error: /sys/bus/usb/devices not found - run this on the Linux host that the UPS is plugged into." >&2
  exit 1
fi

read_attr() { [ -r "$1/$2" ] && tr -d '\n' < "$1/$2" || echo ""; }

has_hid_interface() {
  local dev="$1" iface
  for iface in "$dev":*; do
    [ -r "$iface/bInterfaceClass" ] || continue
    [ "$(cat "$iface/bInterfaceClass")" = "03" ] && return 0
  done
  return 1
}

found=0
declare -a SERIALS=()
declare -a NODES=()

printf "\n%-6s %-10s %-22s %-28s %-20s %s\n" "BUS" "VID:PID" "MANUFACTURER" "PRODUCT" "SERIAL" "DEVICE NODE"
printf "%s\n" "-----------------------------------------------------------------------------------------------------------------------"

for dev in /sys/bus/usb/devices/*; do
  [ -r "$dev/idVendor" ] || continue
  # skip interfaces (they contain ':')
  case "$(basename "$dev")" in *:*) continue ;; esac

  vid=$(read_attr "$dev" idVendor)
  pid=$(read_attr "$dev" idProduct)
  mfr=$(read_attr "$dev" manufacturer)
  prod=$(read_attr "$dev" product)
  serial=$(read_attr "$dev" serial)
  busnum=$(read_attr "$dev" busnum)
  devnum=$(read_attr "$dev" devnum)

  # root hubs are never UPS units
  [ "$vid" = "1d6b" ] && continue

  likely=0
  if [ -n "${UPS_VENDORS[$vid]:-}" ] && has_hid_interface "$dev"; then
    likely=1
  elif has_hid_interface "$dev" && echo "$prod $mfr" | grep -qiE 'ups|uninterruptible|battery|power'; then
    likely=1
  fi

  [ $likely -eq 0 ] && [ $SHOW_ALL -eq 0 ] && continue

  [ -z "$mfr" ] && mfr="${UPS_VENDORS[$vid]:-?}"
  node=$(printf "/dev/bus/usb/%03d/%03d" "$busnum" "$devnum")
  marker=""
  [ $likely -eq 1 ] && marker=" <- UPS" && found=$((found + 1)) && SERIALS+=("$vid:$pid:$serial") && NODES+=("$node")

  printf "%-6s %-10s %-22.22s %-28.28s %-20.20s %s%s\n" \
    "$(printf %03d "$busnum")" "$vid:$pid" "$mfr" "${prod:-?}" "${serial:-(none)}" "$node" "$marker"
done

echo
if [ $found -eq 0 ]; then
  echo "No UPS detected. Check the USB cable (use the data cable that came with the UPS),"
  echo "then run '$0 --all' to see every USB device."
  exit 2
fi

echo "Found $found UPS device(s)."

# Warn when two identical units cannot be told apart by serial number
dupes=$(printf "%s\n" "${SERIALS[@]}" | sort | uniq -d)
if [ -n "$dupes" ]; then
  echo
  echo "WARNING: two or more UPS units report the same vendor/product/serial:"
  echo "$dupes" | sed 's/^/  /'
  echo "  upsman cannot tell them apart by serial. When adding them in the UI,"
  echo "  set the 'USB bus' field for each one and plug them into different USB buses."
fi

cat <<EOF

---------------------------------------------------------------------------
docker-compose.yml settings (already in the repo's compose file):

    volumes:
      - /dev/bus/usb:/dev/bus/usb
    device_cgroup_rules:
      - "c 189:* rmw"

This passes the whole USB bus, so the UPS keeps working when its device node
(e.g. ${NODES[0]}) changes after a replug or reboot. In the upsman UI use
"Detect USB UPS" to add each unit; it matches by vendor/product/serial.

If you prefer to pass only specific device nodes instead (breaks on replug):

    devices:
EOF
for n in "${NODES[@]}"; do
  echo "      - $n:$n"
done
echo "---------------------------------------------------------------------------"
