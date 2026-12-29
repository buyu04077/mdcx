# ==================== Stage 1: Build WebUI ====================
FROM node:22-alpine AS ui-builder

WORKDIR /app/ui
RUN npm install -g pnpm@10

COPY ui/package.json ui/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY ui/ ./
RUN pnpm run build


# ==================== Stage 2: Pure Python Web Runtime ====================
FROM python:3.13-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    MDCX_DATA_DIR=/data \
    MDCX_HOST=0.0.0.0 \
    MDCX_PORT=8000 \
    MDCX_SAFE_DIRS=/media \
    MDCX_CORS_ORIGINS=* \
    PUID=1000 \
    PGID=1000 \
    UMASK=002 \
    TZ=Asia/Shanghai

WORKDIR /app

# 安装最小运行依赖（ca-certificates 证书、tzdata 时区、gosu 用于 PUID/PGID 降权）
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    tzdata \
    gosu \
    && rm -rf /var/lib/apt/lists/*

# 安装 uv 以秒级复现锁定依赖，并内置 mihomo 单二进制（仅绑定 127.0.0.1 供应用内部私有代理转发）
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
COPY --from=metacubex/mihomo:latest /mihomo /usr/local/bin/mihomo
RUN chmod +x /usr/local/bin/mihomo

COPY pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --no-install-project

COPY mdcx/ ./mdcx/
COPY resources/ ./resources/
COPY server.py ./
COPY docker/entrypoint.sh /app/docker/entrypoint.sh
COPY --from=ui-builder /app/ui/dist ./ui/dist

# 消除 Windows 仓库换行符风险（CRLF -> LF）并预建持久化与媒体挂载目录
RUN sed -i 's/\r$//' /app/docker/entrypoint.sh \
    && chmod +x /app/docker/entrypoint.sh \
    && mkdir -p /data /media

VOLUME ["/data", "/media"]

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD /app/.venv/bin/python -c 'import os, urllib.request; urllib.request.urlopen("http://127.0.0.1:" + os.environ.get("MDCX_PORT", "8000") + "/health", timeout=4)' || exit 1

ENTRYPOINT ["/app/docker/entrypoint.sh"]
