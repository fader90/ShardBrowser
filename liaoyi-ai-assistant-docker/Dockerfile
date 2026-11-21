FROM node:22-bookworm-slim

# 升级 Node、依赖或业务代码后需重新构建；配置目录可写挂载以支持原子保存。
WORKDIR /app

COPY package.json package-lock.json ./
# better-sqlite3 13 随包提供 Linux 预编译库；避免 npm ci 误触发隐式 node-gyp。
# 安装后实际打开 SQLite，缺少目标平台二进制时构建直接失败。
RUN npm ci --registry=https://registry.npmmirror.com --fetch-retries=3 --fetch-timeout=120000 --omit=dev --ignore-scripts --no-audit --no-fund \
    && node -e "const D=require('better-sqlite3');const db=new D(':memory:');db.prepare('SELECT 1').get();db.close()"

COPY snapshot-retention.js snapshots.js server.js store.js connections.js runtime-config.js runtime-defaults.json translation.js read-worker.js admin-store.js proxy.js security.js ./
COPY admin ./admin
COPY scripts/check-config.mjs ./scripts/check-config.mjs
COPY scripts/snapshot-lock.mjs scripts/snapshot-chunks.mjs scripts/data-transfer.mjs scripts/migrate-data-volume.sh ./scripts/
COPY scripts/prepare-config.mjs ./scripts/prepare-config.mjs
COPY scripts/docker-entrypoint.sh /usr/local/bin/niuniu-entrypoint

RUN mkdir -p /data && chown -R node:node /app /data \
    && chmod -R u=rwX,go=rX /app \
    && chmod 755 /usr/local/bin/niuniu-entrypoint \
    && command -v setpriv
# 启动器修复root:600配置权限后，立即降为UID1000运行服务。
USER root
ENTRYPOINT ["/usr/local/bin/niuniu-entrypoint"]

# 容器内部端口固定8787，与 Compose target 和健康检查一致；改端口须同时修改这三处并重建。
ENV PORT=8787
ENV NODE_ENV=production
# SQLite永久数据由宿主机 DATA_DIR bind mount 保存；删除容器不会删除宿主机目录。
ENV DB_PATH=/data/cache.db
# 以下是首次启动的默认值，Compose部署后可在 .env 热更新缓存参数与八个模型字段。
ENV CACHE_DEFAULT_TTL_DAYS=15
ENV CACHE_MAX_ENTRIES_PER_NAMESPACE=100000
ENV GEMINI_DEFAULT_TEXT_MODEL=gemini-3.1-flash-lite
ENV GEMINI_DEFAULT_VOICE_MODEL=gemini-3.1-flash-lite
ENV OPENAI_DEFAULT_TEXT_MODEL=gpt-5.6-luna
ENV OPENAI_DEFAULT_VOICE_MODEL=gpt-transcribe
ENV GEMINI_FALLBACK_TEXT_MODEL=gemini-2.5-flash-lite
ENV GEMINI_FALLBACK_VOICE_MODEL=gemini-2.5-flash-lite
ENV OPENAI_FALLBACK_TEXT_MODEL=gpt-4.1-mini
ENV OPENAI_FALLBACK_VOICE_MODEL=whisper-1

VOLUME ["/data"]
EXPOSE 8787

CMD ["node", "server.js"]
