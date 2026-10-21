FROM node:24-bookworm-slim
WORKDIR /app
ARG TARGETARCH
COPY proxy-engine/sing-box-linux-${TARGETARCH}.tar.gz /tmp/sing-box.tar.gz
COPY proxy-engine/COPYING /usr/local/share/licenses/sing-box/COPYING
RUN mkdir -p /tmp/sing-box \
    && tar -xzf /tmp/sing-box.tar.gz -C /tmp/sing-box --strip-components=1 \
    && install -m 0755 /tmp/sing-box/sing-box /usr/local/bin/sing-box \
    && rm -rf /tmp/sing-box /tmp/sing-box.tar.gz
COPY --chown=node:node package.json server.mjs store.mjs admin-data.mjs proxy-probe.mjs network-catalog.mjs public-key.pem ./
ENV LICENSE_PUBLIC_KEY_PATH=/app/public-key.pem
COPY --chown=node:node admin ./admin
COPY --chown=node:node scripts ./scripts
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 8790
CMD ["node", "server.mjs"]
