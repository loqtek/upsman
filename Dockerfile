# syntax=docker/dockerfile:1

# Debian 13 (trixie): NUT 2.8.1. Needed for identical UPS units: NUT 2.8.0 accepts
# the usbhid-ups `device=` option but never fills in the device number, so two units
# with the same vendor/product/serial could not be told apart.

# ---------- build stage ----------
FROM node:22-trixie-slim AS build
# Toolchain in case better-sqlite3 has no prebuilt binary for this arch
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci
COPY backend backend
COPY frontend frontend
RUN npm run build && npm prune --omit=dev

# ---------- runtime stage ----------
FROM node:22-trixie-slim
# nut-server: usbhid-ups driver, upsdrvctl, upsd (run inside the container only)
# usbutils: lsusb for troubleshooting
# openssh-client, wakeonlan, curl, ping, netcat: tools for user shutdown/restore scripts
RUN apt-get update \
 && apt-get install -y --no-install-recommends nut-server nut-client usbutils tini ca-certificates \
      openssh-client wakeonlan netbase curl iputils-ping netcat-openbsd \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/backend/package.json ./backend/
COPY --from=build /app/backend/dist ./backend/dist
COPY --from=build /app/frontend/dist ./frontend/dist
COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

ENV NODE_ENV=production \
    UPSMAN_DATA_DIR=/data \
    UPSMAN_PORT=8484 \
    UPSMAN_NUT_PORT=13493 \
    UPSMAN_STATIC_DIR=/app/frontend/dist

VOLUME ["/data"]
EXPOSE 8484

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.UPSMAN_PORT||8484)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--", "/entrypoint.sh"]
CMD ["node", "backend/dist/index.js"]
