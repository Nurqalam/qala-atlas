FROM node:24.22.3-bookworm-slim AS build
WORKDIR /app
ENV NODE_ENV=production \
    npm_config_audit=false \
    npm_config_fund=false \
    npm_config_update_notifier=false \
    SHARP_IGNORE_GLOBAL_LIBVIPS=1
COPY . .
# Only a verified source bundle is an installation candidate. Windows package
# junctions, state, credentials and previous artifacts are excluded by context.
RUN node server/verify-release.mjs . && \
    test "$(node -p process.versions.node)" = '24.22.3' && \
    sha256sum package-lock.json > /tmp/qala-lock.sha256 && \
    npm ci --include=dev --include=optional --workspaces=false --no-audit --no-fund && \
    sha256sum -c /tmp/qala-lock.sha256 && \
    node scripts/district-build.mjs node --publish dist-node

FROM node:24.22.3-bookworm-slim AS runtime
ARG SOURCE_TREE_SHA256
LABEL org.opencontainers.image.title="QALA Atlas" \
      org.opencontainers.image.version="0.29.0" \
      org.qala.profile="standalone-node-v1" \
      org.qala.schema="1" \
      org.qala.source-tree-sha256="${SOURCE_TREE_SHA256}"
ENV NODE_ENV=production QALA_LISTEN_HOST=0.0.0.0 QALA_PORT=3000 \
    QALA_DATA_DIR=/var/lib/qala-atlas QALA_CONFIG=/etc/qala-atlas/config.json \
    QALA_DIST_DIR=/app/dist-node QALA_CONTAINER=1
WORKDIR /app
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "server/healthcheck.mjs"]
CMD ["node", "scripts/standalone-server.mjs"]
