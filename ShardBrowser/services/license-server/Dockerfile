FROM node:24-bookworm-slim
WORKDIR /app
COPY scripts/install-proxy-engine.mjs /tmp/install-proxy-engine.mjs
RUN node /tmp/install-proxy-engine.mjs && rm /tmp/install-proxy-engine.mjs
COPY --chown=node:node package.json server.mjs store.mjs admin-data.mjs proxy-probe.mjs network-catalog.mjs public-key.pem ./
ENV LICENSE_PUBLIC_KEY_PATH=/app/public-key.pem
COPY --chown=node:node admin ./admin
COPY --chown=node:node scripts ./scripts
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 8790
CMD ["node", "server.mjs"]
