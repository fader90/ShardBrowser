FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node package.json server.mjs store.mjs admin-data.mjs public-key.pem ./
ENV LICENSE_PUBLIC_KEY_PATH=/app/public-key.pem
COPY --chown=node:node admin ./admin
COPY --chown=node:node scripts ./scripts
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 8790
CMD ["node", "server.mjs"]
