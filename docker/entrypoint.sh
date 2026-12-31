#!/bin/sh
set -eu

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
UMASK="${UMASK:-002}"
MDCX_DATA_DIR="${MDCX_DATA_DIR:-/data}"
MDCX_HOST="${MDCX_HOST:-0.0.0.0}"
MDCX_PORT="${MDCX_PORT:-8000}"

umask "$UMASK"

# 确保单目录持久化根目录与默认媒体挂载点存在
mkdir -p "$MDCX_DATA_DIR" /media

# 一次性无损迁移旧配置目录（如飞牛旧版 /var/apps/mdcx/shares/mdcx/data → 自定义 /vol1/1000/Docker/MDCx）
if [ -n "${MDCX_LEGACY_DATA_DIR:-}" ] && [ -d "$MDCX_LEGACY_DATA_DIR" ] && [ ! -f "$MDCX_DATA_DIR/config.json" ] && [ ! -f "$MDCX_DATA_DIR/vpn_config.json" ]; then
  if [ -n "$(ls -A "$MDCX_LEGACY_DATA_DIR" 2>/dev/null || true)" ]; then
    echo "[MDCx] Migrating legacy data from $MDCX_LEGACY_DATA_DIR to $MDCX_DATA_DIR ..."
    cp -rn "$MDCX_LEGACY_DATA_DIR"/. "$MDCX_DATA_DIR"/ 2>/dev/null || cp -r "$MDCX_LEGACY_DATA_DIR"/. "$MDCX_DATA_DIR"/ 2>/dev/null || true
  fi
fi

# 若配置了自定义 MDCX_SAFE_DIRS，确保对应挂载点目录存在，避免首次启动报目录无效
if [ -n "${MDCX_SAFE_DIRS:-}" ]; then
  OLD_IFS="$IFS"
  IFS=','
  for raw_dir in $MDCX_SAFE_DIRS; do
    trimmed="$(printf '%s' "$raw_dir" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
    if [ -n "$trimmed" ] && [ ! -d "$trimmed" ]; then
      mkdir -p "$trimmed" 2>/dev/null || true
    fi
  done
  IFS="$OLD_IFS"
fi

if [ "$#" -eq 0 ]; then
  if [ -z "${MDCX_API_KEY:-}" ] && [ "${MDCX_DEV:-false}" != "true" ]; then
    echo "[MDCx] ERROR: 未设置环境变量 MDCX_API_KEY！请在 Docker Compose 或飞牛容器环境变量中设置登录密钥后重启。" >&2
    exit 1
  fi
  set -- /app/.venv/bin/uvicorn server:app --host "$MDCX_HOST" --port "$MDCX_PORT"
fi

if [ "$(id -u)" = "0" ] && [ "$PUID" != "0" ]; then
  # 仅修正 /data 持久化目录属主，绝不递归 chown /media（避免海量媒体文件拖慢启动或破坏 NAS 权限）
  if ! getent group "$PGID" >/dev/null 2>&1; then
    groupadd -g "$PGID" mdcx 2>/dev/null || true
  fi
  RUN_USER="$(getent passwd "$PUID" | cut -d: -f1 || true)"
  if [ -z "$RUN_USER" ]; then
    useradd -u "$PUID" -g "$PGID" -d "$MDCX_DATA_DIR" -s /bin/sh -M mdcx 2>/dev/null || true
    RUN_USER="mdcx"
  fi
  # 若飞牛套件传入了包用户组 GID（EXTRA_GIDS），将其加为辅助组以兼容共享目录 ACL
  if [ -n "${EXTRA_GIDS:-}" ]; then
    OLD_IFS="$IFS"
    IFS=', '
    for egid in $EXTRA_GIDS; do
      if [ -n "$egid" ] && [ "$egid" != "0" ] && [ "$egid" != "$PGID" ]; then
        EGNAME="$(getent group "$egid" | cut -d: -f1 || true)"
        if [ -z "$EGNAME" ]; then
          EGNAME="fnos_g_${egid}"
          groupadd -g "$egid" "$EGNAME" 2>/dev/null || true
        fi
        usermod -aG "$EGNAME" "$RUN_USER" 2>/dev/null || true
      fi
    done
    IFS="$OLD_IFS"
  fi
  chown -R "$PUID:$PGID" "$MDCX_DATA_DIR"
  export HOME="$MDCX_DATA_DIR"
  echo "[MDCx] Starting as USER=${RUN_USER} UID=${PUID} GID=${PGID} EXTRA_GIDS=${EXTRA_GIDS:-none} UMASK=${UMASK} DATA_DIR=${MDCX_DATA_DIR} (${MDCX_HOST}:${MDCX_PORT})"
  exec gosu "$RUN_USER" "$@"
fi

export HOME="$MDCX_DATA_DIR"
echo "[MDCx] Starting as UID=$(id -u) GID=$(id -g) UMASK=${UMASK} DATA_DIR=${MDCX_DATA_DIR} (${MDCX_HOST}:${MDCX_PORT})"
exec "$@"
