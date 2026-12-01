# ==================== Stage 1: Build WebUI ====================
FROM node:22-alpine AS ui-builder

WORKDIR /app/ui
RUN corepack enable

COPY ui/package.json ui/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY ui/ ./
RUN pnpm run build


# ==================== Stage 2: Pure Python Web Runtime ====================
FROM python:3.13-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    MDCX_HOST=0.0.0.0 \
    MDCX_PORT=8000 \
    MDCX_SAFE_DIRS=/media \
    TZ=Asia/Shanghai

WORKDIR /app

# 安装最小运行依赖（含 tzdata 与 ffmpeg 用于视频分辨率兜底）
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    tzdata \
    && rm -rf /var/lib/apt/lists/*

# 安装 uv 以秒级复现锁定依赖
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY mdcx/ ./mdcx/
COPY resources/ ./resources/
COPY server.py ./
COPY --from=ui-builder /app/ui/dist ./ui/dist

RUN mkdir -p /app/userdata /media

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/')" || exit 1

CMD [".venv/bin/uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8000"]
