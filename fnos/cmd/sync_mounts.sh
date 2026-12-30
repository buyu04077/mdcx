#!/bin/bash
set -u

# 飞牛 fnOS 动态挂载与配置同步脚本
# 解决飞牛应用中心「文件夹访问权限」(TRIM_DATA_ACCESSIBLE_PATHS) 不会自动挂载进 Docker 容器的问题：
# 1. 持久化安装向导变量，防止升级或仅改文件夹权限时丢失 MDCX_API_KEY / MDCX_MEDIA_DIR
# 2. 解析 TRIM_DATA_ACCESSIBLE_PATHS（冒号分隔），按宿主机同路径动态挂载进容器并排在 MDCX_SAFE_DIRS 首位
# 3. 完整保留 CI 锁定的不可变 image: sha-xxxxxxx 镜像标签
# 4. 当挂载变化且传入 --recreate 时自动重建容器使新授权目录立刻生效

RECREATE="false"
if [ "${1:-}" = "--recreate" ]; then
    RECREATE="true"
fi

APPDEST="${TRIM_APPDEST:-/var/apps/mdcx/target}"
PKGETC="${TRIM_PKGETC:-/var/apps/mdcx/etc}"
COMPOSE_TARGET="${APPDEST}/docker/docker-compose.yaml"
ENV_FILE="${PKGETC}/mdcx.env"
LOG_FILE="${PKGETC}/sync_mounts.log"

mkdir -p "${PKGETC}" 2>/dev/null || true

log_msg() {
    printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo 'now')" "$*" >> "${LOG_FILE}" 2>/dev/null || true
}

# 读取上次持久化的向导与授权路径变量（不覆盖当前环境里刚传入的新值）
SAVED_API_KEY=""
SAVED_PORT=""
SAVED_MEDIA_DIR=""
SAVED_PUID=""
SAVED_PGID=""
SAVED_ACCESSIBLE_PATHS=""

if [ -f "${ENV_FILE}" ]; then
    # shellcheck disable=SC1090
    . "${ENV_FILE}" 2>/dev/null || true
fi

EFF_API_KEY="${MDCX_API_KEY:-${SAVED_API_KEY:-mdcx-change-me}}"
EFF_PORT="${MDCX_PORT:-${SAVED_PORT:-8000}}"
EFF_MEDIA_DIR="${MDCX_MEDIA_DIR:-${SAVED_MEDIA_DIR:-/vol1/1000/Video}}"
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
    printf 'SAVED_PORT=%q\n' "${EFF_PORT}"
    printf 'SAVED_MEDIA_DIR=%q\n' "${EFF_MEDIA_DIR}"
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

# 构建动态挂载卷与 MDCX_SAFE_DIRS（已授权目录排在最前，让文件选择器默认直接看到授权目录）
SAFE_DIRS_STR=""
VOLUME_LINES=""
SEEN_PATHS="|"

add_accessible_path() {
    local raw="$1"
    # 去掉首尾空白与末尾斜杠
    local p
    p="$(printf '%s' "${raw}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//;s:/*$::')"
    if [ -z "${p}" ] || [ "${p}" = "/" ]; then
        return 0
    fi
    if [ "${p}" = "/var/apps/mdcx/shares/mdcx/data" ] || [ "${p}" = "/data" ] || [ "${p}" = "/media" ]; then
        return 0
    fi
    case "${SEEN_PATHS}" in
        *"|${p}|"*) return 0 ;;
    esac
    SEEN_PATHS="${SEEN_PATHS}${p}|"

    # YAML 双引号转义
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
    FINAL_SAFE_DIRS="${SAFE_DIRS_STR},/media"
else
    FINAL_SAFE_DIRS="/media"
fi

# 渲染最终 docker-compose.yaml 内容到临时文件
TMP_COMPOSE="${PKGETC}/docker-compose.generated.yaml"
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
    printf '      - "MDCX_API_KEY=%s"\n' "$(printf '%s' "${EFF_API_KEY}" | sed 's/\\/\\\\/g;s/"/\\"/g')"
    printf '      - MDCX_DATA_DIR=/data\n'
    printf '      - "MDCX_SAFE_DIRS=%s"\n' "$(printf '%s' "${FINAL_SAFE_DIRS}" | sed 's/\\/\\\\/g;s/"/\\"/g')"
    printf '      - MDCX_CORS_ORIGINS=*\n'
    printf '    volumes:\n'
    printf '      - "/var/apps/mdcx/shares/mdcx/data:/data"\n'
    printf '      - "%s:/media"\n' "$(printf '%s' "${EFF_MEDIA_DIR}" | sed 's/\\/\\\\/g;s/"/\\"/g')"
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
            log_msg "Updated ${COMPOSE_TARGET} (SAFE_DIRS=${FINAL_SAFE_DIRS})"
        else
            ACTIVE_COMPOSE="${PKGETC}/docker-compose.runtime.yaml"
            if ! cmp -s "${TMP_COMPOSE}" "${ACTIVE_COMPOSE}" 2>/dev/null; then
                COMPOSE_CHANGED="true"
            fi
            cp "${TMP_COMPOSE}" "${ACTIVE_COMPOSE}" 2>/dev/null || true
            log_msg "Target compose read-only; wrote fallback ${ACTIVE_COMPOSE} (SAFE_DIRS=${FINAL_SAFE_DIRS})"
        fi
    fi
else
    ACTIVE_COMPOSE="${TMP_COMPOSE}"
fi

# 检查运行中的容器是否缺少刚授权的挂载路径
NEEDS_RECREATE="${COMPOSE_CHANGED}"
if [ "${RECREATE}" = "true" ] && [ -n "${SAFE_DIRS_STR}" ]; then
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

if [ "${RECREATE}" = "true" ] && [ "${NEEDS_RECREATE}" = "true" ]; then
    log_msg "Recreating mdcx container with ${ACTIVE_COMPOSE}"
    if docker compose version >/dev/null 2>&1; then
        docker compose -p mdcx -f "${ACTIVE_COMPOSE}" up -d --remove-orphans >> "${LOG_FILE}" 2>&1 || true
    elif command -v docker-compose >/dev/null 2>&1; then
        docker-compose -p mdcx -f "${ACTIVE_COMPOSE}" up -d --remove-orphans >> "${LOG_FILE}" 2>&1 || true
    fi
fi

exit 0
