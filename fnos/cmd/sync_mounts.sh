#!/bin/bash
set -u

# 飞牛 fnOS 动态挂载与配置同步脚本
# 1. 持久化安装向导变量（MDCX_API_KEY / MDCX_PORT / MDCX_DATA_HOST_DIR / PUID / PGID）
# 2. 不再自动创建或挂载默认 Video 目录；应用配置目录默认落在 /vol1/1000/Docker/MDCx，
#    升级时若旧套件内部 /var/apps/mdcx/shares/mdcx/data 已有配置则自动无损迁入新配置目录
# 3. 解析飞牛「文件夹访问权限」(TRIM_DATA_ACCESSIBLE_PATHS)，按宿主机同路径动态挂载并写入 MDCX_SAFE_DIRS
# 4. 完整保留 CI 锁定的不可变 image: sha-xxxxxxx 镜像标签，并在挂载变化时自动重建容器

RECREATE="false"
if [ "${1:-}" = "--recreate" ]; then
    RECREATE="true"
fi

APPDEST="${TRIM_APPDEST:-/var/apps/mdcx/target}"
PKGETC="${TRIM_PKGETC:-/var/apps/mdcx/etc}"
COMPOSE_TARGET="${APPDEST}/docker/docker-compose.yaml"
ENV_FILE="${PKGETC}/mdcx.env"
LOG_FILE="${PKGETC}/sync_mounts.log"
LEGACY_DATA_DIR="/var/apps/mdcx/shares/mdcx/data"
DEFAULT_DATA_HOST_DIR="/vol1/1000/Docker/MDCx"

mkdir -p "${PKGETC}" 2>/dev/null || true

log_msg() {
    printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo 'now')" "$*" >> "${LOG_FILE}" 2>/dev/null || true
}

# 读取上次持久化的向导与授权路径变量（刻意忽略旧版遗留的 SAVED_MEDIA_DIR，避免再次创建 Video 目录）
SAVED_API_KEY=""
SAVED_AUTH_MODE=""
SAVED_PORT=""
SAVED_DATA_HOST_DIR=""
SAVED_PUID=""
SAVED_PGID=""
SAVED_ACCESSIBLE_PATHS=""

if [ -f "${ENV_FILE}" ]; then
    # shellcheck disable=SC1090
    . "${ENV_FILE}" 2>/dev/null || true
fi

# 智能内外网鉴权（默认 lan_bypass：内网与飞牛客户端免密，外网访问校验 MDCX_API_KEY）：
# - 若环境变量或安装向导传入 MDCX_API_KEY，更新并记住；否则保留已保存密钥供外网校验（可在 WebUI 设置页随时调整）
EFF_API_KEY="${MDCX_API_KEY:-${SAVED_API_KEY:-}}"
EFF_AUTH_MODE="${MDCX_AUTH_MODE:-lan_bypass}"
EFF_PORT="${MDCX_PORT:-${SAVED_PORT:-8000}}"
EFF_DATA_HOST_DIR="${MDCX_DATA_HOST_DIR:-${SAVED_DATA_HOST_DIR:-${DEFAULT_DATA_HOST_DIR}}}"
EFF_DATA_HOST_DIR="$(printf '%s' "${EFF_DATA_HOST_DIR}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//;s:/*$::')"
if [ -z "${EFF_DATA_HOST_DIR}" ]; then
    EFF_DATA_HOST_DIR="${DEFAULT_DATA_HOST_DIR}"
fi
EFF_PUID="${MDCX_PUID:-${SAVED_PUID:-1000}}"
EFF_PGID="${MDCX_PGID:-${SAVED_PGID:-1000}}"

# 区分 TRIM_DATA_ACCESSIBLE_PATHS「未定义」与「空字符串」：
# 飞牛触发 config_callback / main start 时会显式注入当前全部授权路径
if [ -n "${TRIM_DATA_ACCESSIBLE_PATHS+x}" ]; then
    EFF_ACCESSIBLE_PATHS="${TRIM_DATA_ACCESSIBLE_PATHS}"
else
    EFF_ACCESSIBLE_PATHS="${SAVED_ACCESSIBLE_PATHS}"
fi

# 持久化保存最新有效配置，供下次升级或权限变更复用
{
    printf 'SAVED_API_KEY=%q\n' "${EFF_API_KEY}"
    printf 'SAVED_AUTH_MODE=%q\n' "${EFF_AUTH_MODE}"
    printf 'SAVED_PORT=%q\n' "${EFF_PORT}"
    printf 'SAVED_DATA_HOST_DIR=%q\n' "${EFF_DATA_HOST_DIR}"
    printf 'SAVED_PUID=%q\n' "${EFF_PUID}"
    printf 'SAVED_PGID=%q\n' "${EFF_PGID}"
    printf 'SAVED_ACCESSIBLE_PATHS=%q\n' "${EFF_ACCESSIBLE_PATHS}"
} > "${ENV_FILE}" 2>/dev/null || true

# 同步端口到桌面/手机 App 入口配置
if [ -n "${EFF_PORT}" ] && [ -f "${APPDEST}/ui/config" ]; then
    sed -i "s/\"port\": \"[0-9]*\"/\"port\": \"${EFF_PORT}\"/" "${APPDEST}/ui/config" 2>/dev/null || true
fi

# 提取原始 docker-compose.yaml 中已锁定的镜像标签（如 ghcr.io/...:sha-xxxxxxx）
PINNED_IMAGE=""
if [ -f "${COMPOSE_TARGET}" ]; then
    PINNED_IMAGE="$(grep -E '^[[:space:]]*image:' "${COMPOSE_TARGET}" | head -n 1 | sed 's/^[[:space:]]*image:[[:space:]]*//' | tr -d '\r' || true)"
fi
if [ -z "${PINNED_IMAGE}" ]; then
    PINNED_IMAGE="ghcr.io/buyu04077/mdcx:latest"
fi

# 获取包用户组 GID（用于在容器内追加辅助组，兼容飞牛共享目录 ACL）
PKG_GID="$(id -g "${TRIM_GROUPNAME:-docker-mdcx}" 2>/dev/null || echo '')"
EXTRA_GIDS=""
if [ -n "${PKG_GID}" ] && [ "${PKG_GID}" != "${EFF_PGID}" ] && [ "${PKG_GID}" != "0" ]; then
    EXTRA_GIDS="${PKG_GID}"
fi

# 检查是否需要从旧版套件内部目录无损迁移已有配置到 EFF_DATA_HOST_DIR
MOUNT_LEGACY_MIGRATION="false"
if [ "${EFF_DATA_HOST_DIR}" != "${LEGACY_DATA_DIR}" ] && [ -d "${LEGACY_DATA_DIR}" ]; then
    if [ -n "$(ls -A "${LEGACY_DATA_DIR}" 2>/dev/null || true)" ]; then
        MOUNT_LEGACY_MIGRATION="true"
        # 若包用户恰好已有宿主机目录写权限，直接先做一次无覆盖迁移（双重保障；无写权限时交由容器 entrypoint 以 root 迁入）
        if [ -d "${EFF_DATA_HOST_DIR}" ] && [ -w "${EFF_DATA_HOST_DIR}" ] && [ ! -f "${EFF_DATA_HOST_DIR}/config.json" ] && [ ! -f "${EFF_DATA_HOST_DIR}/vpn_config.json" ]; then
            cp -rn "${LEGACY_DATA_DIR}"/. "${EFF_DATA_HOST_DIR}"/ 2>/dev/null || true
            log_msg "Host-side migrated legacy data from ${LEGACY_DATA_DIR} to ${EFF_DATA_HOST_DIR}"
        fi
    fi
fi

# 构建动态挂载卷与 MDCX_SAFE_DIRS（仅挂载飞牛授权目录，绝不创建/挂载默认 Video 目录）
SAFE_DIRS_STR=""
VOLUME_LINES=""
SEEN_PATHS="|"

add_accessible_path() {
    local raw="$1"
    local p
    p="$(printf '%s' "${raw}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//;s:/*$::')"
    if [ -z "${p}" ] || [ "${p}" = "/" ]; then
        return 0
    fi
    if [ "${p}" = "${LEGACY_DATA_DIR}" ] || [ "${p}" = "/data" ] || [ "${p}" = "/media" ] || [ "${p}" = "/legacy_data" ]; then
        return 0
    fi
    case "${SEEN_PATHS}" in
        *"|${p}|"*) return 0 ;;
    esac
    SEEN_PATHS="${SEEN_PATHS}${p}|"

    local escaped
    escaped="$(printf '%s' "${p}" | sed 's/\\/\\\\/g;s/"/\\"/g')"
    VOLUME_LINES="${VOLUME_LINES}      - \"${escaped}:${escaped}\"\n"

    if [ -z "${SAFE_DIRS_STR}" ]; then
        SAFE_DIRS_STR="${p}"
    else
        SAFE_DIRS_STR="${SAFE_DIRS_STR},${p}"
    fi
}

if [ -n "${EFF_ACCESSIBLE_PATHS}" ]; then
    OLD_IFS="${IFS}"
    IFS=':'
    for ap in ${EFF_ACCESSIBLE_PATHS}; do
        add_accessible_path "${ap}"
    done
    IFS="${OLD_IFS}"
fi

if [ -n "${SAFE_DIRS_STR}" ]; then
    FINAL_SAFE_DIRS="${SAFE_DIRS_STR}"
else
    # 尚未在飞牛授予任何目录权限时，仅使用容器内部空目录 /media 兜底（不挂载宿主机，不创建宿主机目录）
    FINAL_SAFE_DIRS="/media"
fi

# 渲染最终 docker-compose.yaml 内容到临时文件
TMP_COMPOSE="${PKGETC}/docker-compose.generated.yaml"
ESCAPED_DATA_HOST_DIR="$(printf '%s' "${EFF_DATA_HOST_DIR}" | sed 's/\\/\\\\/g;s/"/\\"/g')"
{
    printf 'version: "3.8"\n\n'
    printf 'services:\n'
    printf '  mdcx:\n'
    printf '    image: %s\n' "${PINNED_IMAGE}"
    printf '    pull_policy: always\n'
    printf '    container_name: mdcx\n'
    printf '    restart: unless-stopped\n'
    printf '    ports:\n'
    printf '      - "%s:8000"\n' "${EFF_PORT}"
    printf '    extra_hosts:\n'
    printf '      - "host.docker.internal:host-gateway"\n'
    printf '    environment:\n'
    printf '      - TZ=Asia/Shanghai\n'
    printf '      - PUID=%s\n' "${EFF_PUID}"
    printf '      - PGID=%s\n' "${EFF_PGID}"
    if [ -n "${EXTRA_GIDS}" ]; then
        printf '      - EXTRA_GIDS=%s\n' "${EXTRA_GIDS}"
    fi
    printf '      - UMASK=002\n'
    printf '      - MDCX_AUTH_MODE=%s\n' "${EFF_AUTH_MODE}"
    printf '      - "MDCX_API_KEY=%s"\n' "$(printf '%s' "${EFF_API_KEY}" | sed 's/\\/\\\\/g;s/"/\\"/g')"
    printf '      - MDCX_DATA_DIR=/data\n'
    if [ "${MOUNT_LEGACY_MIGRATION}" = "true" ]; then
        printf '      - MDCX_LEGACY_DATA_DIR=/legacy_data\n'
    fi
    printf '      - "MDCX_SAFE_DIRS=%s"\n' "$(printf '%s' "${FINAL_SAFE_DIRS}" | sed 's/\\/\\\\/g;s/"/\\"/g')"
    printf '      - MDCX_CORS_ORIGINS=*\n'
    printf '    volumes:\n'
    printf '      - "%s:/data"\n' "${ESCAPED_DATA_HOST_DIR}"
    if [ "${MOUNT_LEGACY_MIGRATION}" = "true" ]; then
        printf '      - "%s:/legacy_data:ro"\n' "${LEGACY_DATA_DIR}"
    fi
    if [ -n "${VOLUME_LINES}" ]; then
        printf '%b' "${VOLUME_LINES}"
    fi
} > "${TMP_COMPOSE}"

ACTIVE_COMPOSE="${COMPOSE_TARGET}"
COMPOSE_CHANGED="false"

# 优先写回 TRIM_APPDEST/docker/docker-compose.yaml（供飞牛原生 docker-project 与重拉起共用）
if [ -d "${APPDEST}/docker" ]; then
    if ! cmp -s "${TMP_COMPOSE}" "${COMPOSE_TARGET}" 2>/dev/null; then
        if cp "${TMP_COMPOSE}" "${COMPOSE_TARGET}" 2>/dev/null; then
            COMPOSE_CHANGED="true"
            log_msg "Updated ${COMPOSE_TARGET} (DATA=${EFF_DATA_HOST_DIR} SAFE_DIRS=${FINAL_SAFE_DIRS})"
        else
            ACTIVE_COMPOSE="${PKGETC}/docker-compose.runtime.yaml"
            if ! cmp -s "${TMP_COMPOSE}" "${ACTIVE_COMPOSE}" 2>/dev/null; then
                COMPOSE_CHANGED="true"
            fi
            cp "${TMP_COMPOSE}" "${ACTIVE_COMPOSE}" 2>/dev/null || true
            log_msg "Target compose read-only; wrote fallback ${ACTIVE_COMPOSE} (DATA=${EFF_DATA_HOST_DIR} SAFE_DIRS=${FINAL_SAFE_DIRS})"
        fi
    fi
else
    ACTIVE_COMPOSE="${TMP_COMPOSE}"
fi

# 检查运行中的容器是否需要重建（/data 来源变化、密钥开关变化、仍残留旧 /media 宿主机绑定、或缺少刚授权目录）
NEEDS_RECREATE="${COMPOSE_CHANGED}"
if [ "${RECREATE}" = "true" ]; then
    LIVE_DATA_SRC="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}' mdcx 2>/dev/null || echo '')"
    LIVE_MEDIA_SRC="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/media"}}{{.Source}}{{end}}{{end}}' mdcx 2>/dev/null || echo '')"
    LIVE_API_KEY="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' mdcx 2>/dev/null | awk -F= '$1=="MDCX_API_KEY"{sub(/^[^=]*=/,""); print; exit}' || echo '')"
    LIVE_AUTH_MODE="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' mdcx 2>/dev/null | awk -F= '$1=="MDCX_AUTH_MODE"{sub(/^[^=]*=/,""); print; exit}' || echo '')"
    if [ "${LIVE_DATA_SRC}" != "${EFF_DATA_HOST_DIR}" ]; then
        NEEDS_RECREATE="true"
        log_msg "Data mount changed: live=${LIVE_DATA_SRC:-none} target=${EFF_DATA_HOST_DIR}"
    fi
    if [ "${LIVE_API_KEY}" != "${EFF_API_KEY}" ] || [ "${LIVE_AUTH_MODE}" != "${EFF_AUTH_MODE}" ]; then
        NEEDS_RECREATE="true"
        log_msg "Auth config changed (recreating container to apply MDCX_AUTH_MODE/MDCX_API_KEY)"
    fi
    if [ -n "${LIVE_MEDIA_SRC}" ]; then
        NEEDS_RECREATE="true"
        log_msg "Removing legacy host /media bind mount: ${LIVE_MEDIA_SRC}"
    fi
    if [ -n "${SAFE_DIRS_STR}" ]; then
        CURRENT_MOUNTS="$(docker inspect --format '{{range .Mounts}}{{.Destination}}|{{end}}' mdcx 2>/dev/null || echo '')"
        if [ -z "${CURRENT_MOUNTS}" ]; then
            NEEDS_RECREATE="true"
        else
            OLD_IFS="${IFS}"
            IFS=','
            for req_dir in ${SAFE_DIRS_STR}; do
                case "|${CURRENT_MOUNTS}" in
                    *"|${req_dir}|"*) ;;
                    *)
                        NEEDS_RECREATE="true"
                        log_msg "Missing live mount in mdcx container: ${req_dir}"
                        ;;
                esac
            done
            IFS="${OLD_IFS}"
        fi
    fi
fi

if [ "${RECREATE}" = "true" ] && [ "${NEEDS_RECREATE}" = "true" ]; then
    log_msg "Recreating mdcx container with ${ACTIVE_COMPOSE}"
    if docker compose version >/dev/null 2>&1; then
        docker compose -p mdcx -f "${ACTIVE_COMPOSE}" up -d --remove-orphans >> "${LOG_FILE}" 2>&1 || true
    elif command -v docker-compose >/dev/null 2>&1; then
        docker-compose -p mdcx -f "${ACTIVE_COMPOSE}" up -d --remove-orphans >> "${LOG_FILE}" 2>&1 || true
    fi
fi

exit 0
