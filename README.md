# MDCx Web / Docker

![Python](https://img.shields.io/badge/Python-3.13%2B-3776AB?style=flat&logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-Backend-009688?style=flat&logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React-19%20WebUI-61DAFB?style=flat&logo=react&logoColor=black)
![Docker](https://img.shields.io/badge/Docker-linux%2Famd64-2496ED?style=flat&logo=docker&logoColor=white)
![License](https://img.shields.io/badge/License-GPLv3-blue?style=flat)

基于 [sqzw-x/mdcx](https://github.com/sqzw-x/mdcx) 深度现代化重构的 **纯 WebUI + Docker / NAS 容器化版本**（重点适配 **飞牛 fnOS** 及各类 x86_64 NAS / Linux 服务器）。移除了旧版桌面 GUI 依赖，改为单容器开箱即用的 FastAPI 后端 + React 19 现代化前端，支持本地磁盘卷直挂与原生 WebDAV 双模式高效刮削整理。

---

## ✨ 全新 WebUI 与核心改动

### 1. 全新现代化 WebUI（React 19 + MUI）
- **全宽工作台与检视抽屉**：直观展示刮削进度、成功/失败队列与影片元数据，点击条目侧滑查看封面与详情；支持明暗主题切换与隐私「无图模式」。
- **常用精简 / 专家全量双模式设置**：常用高频选项聚合为卡片化配置，降低上手门槛；同时保留全量专家参数与多套配置方案管理。
- **可视化命名模板编辑器**：所见即所得配置目录与文件命名规则（如 `actor/number`），实时预览最终路径。
- **清爽可折叠的实时日志终端**：
  - 按影片聚合折叠详细日志，支持 `全部 / 成功 / 错误 / 提示 / Emby / 网络` 分类筛选与关键词搜索；
  - 进度条、顶部按钮与日志百分比统一按**真实已完成数**同步，高并发下不再虚标或提前跳 100%；
  - 静默候选封面/预告片 `HEAD` 探测的无效刷屏，并完整呈现所有站点的真实失败原因；
  - 刷新页面自动保持登录态并回放实时进度与日志快照，原生支持 `8000` 端口 SPA 任意子路由刷新。

### 2. 存储与目录工作流升级
- **本地卷直挂 `/media`（推荐）**：直接挂载 NAS 本地媒体卷，整理移动走 Linux 内核同盘原子 `rename`，毫秒级完成、零网络拷贝开销。
- **原生异步 WebDAV 引擎**：内置 WebDAV 多存储源管理、远程文件浏览/预览，以及 NAS 服务端零流量 `MOVE` 整理。
- **多目录刮削与极简源目录清理**：
  - 支持同时勾选多个待刮削目录；
  - 开启「刮削完成后清理源目录」后：成功影片移入成品库，扫描阶段自动预过滤并直接删除小于阈值（如 `< 100MB`）的广告/样片小视频，**刮削失败的视频以单独文件扁平保留在原待刮削目录根部**（不再创建独立失败目录），其余杂文件与空子目录全部自动清理。

### 3. Emby 联动与无人值守
- **Emby 刷库与演员头像自动补全**：刮削完成后自动触发 Emby 媒体库刷新并补全缺失演员头像，支持 **Graphis 高清写真** 与 Gfriends 兜底；仅过滤真实演员（`PersonTypes=Actor`）避免导演噪音，且 Emby 通信强制直连不走代理。
- **定时巡检与 SQLite 历史回溯**：内置轻量异步定时自动巡检调度器，所有历史刮削任务与明细持久化至 SQLite 数据库，随时可查。

### 4. 容器化与高并发稳定性加固
- **单目录持久化（`MDCX_DATA_DIR=/data`）**：配置文件、方案指针、SQLite 历史库、WebDAV 源配置与 `userdata/` 统一落盘到 `/data`，升级镜像或删除容器重建**零数据丢失**。
- **宿主机权限映射**：内置 `gosu` 支持 `PUID` / `PGID` / `UMASK`，启动时仅修正 `/data` 属主、不触碰海量 `/media` 文件。
- **高并发防卡死**：彻底修复同番号并发失败死锁、间歇刮削 `0` 秒门控卡顿与单文件无限阻塞（新增单文件超时兜底）。
- **无 Chrome 自动平滑降级**：精简容器内未安装 Chrome 时，默认开启浏览器的站点（如 `dmm`）自动平滑降级为 HTTP 请求，不再因缺浏览器直接崩溃。

---

## 🐳 Docker 快速部署（推荐）

镜像已托管于 GitHub Container Registry（公开镜像，无需登录即可拉取）：
- **在线镜像**：`ghcr.io/buyu04077/mdcx:latest`（架构：`linux/amd64`）
- **离线镜像包**：如 NAS 无法直接拉取 `ghcr.io`，可前往本仓库 [GitHub Actions](https://github.com/buyu04077/mdcx/actions) 点进最新一次绿色构建，在页面底部 **Artifacts** 下载 `mdcx-linux-amd64-image`（解压得到 `mdcx-linux-amd64.tar.gz`）后在 NAS 中本地导入。

### 方式一：Docker Compose 部署（通用 x86_64 NAS / Linux）

新建项目目录（如 `mdcx`）并创建子目录 `data`，在目录内新建 `docker-compose.yml`（可参考仓库根目录的 [docker-compose.yml](docker-compose.yml)）：

```yaml
services:
  mdcx:
    image: ghcr.io/buyu04077/mdcx:latest
    container_name: mdcx
    restart: unless-stopped
    ports:
      - "8000:8000"
    environment:
      - TZ=Asia/Shanghai
      # 宿主机用户权限（SSH 执行 `id` 查看，飞牛首个管理员通常为 1000 / 1000）
      - PUID=1000
      - PGID=1000
      - UMASK=002
      # 请务必修改为你自己的强密钥（登录 WebUI 时输入）
      - MDCX_API_KEY=change-me-to-a-strong-key
      # 统一持久化根目录，请保持 /data
      - MDCX_DATA_DIR=/data
      # 允许 WebUI 访问的容器内目录（逗号分隔）
      - MDCX_SAFE_DIRS=/media
      # 允许通过局域网 IP 或反代域名访问 WebUI
      - MDCX_CORS_ORIGINS=*
    volumes:
      # 单目录持久化（升级/重装零数据丢失）
      - ./data:/data
      # 替换为宿主机媒体总目录（建议同时包含待刮削目录与成品库，保证同盘秒移）
      - /vol1/1000/Video:/media
```

启动服务：

```bash
docker compose up -d
```

启动后浏览器访问 `http://<你的NAS_IP>:8000`，输入 `MDCX_API_KEY` 即可进入 WebUI。

> **飞牛 fnOS 图形化部署**：请直接参考详细图文流程 [deploy/FNOS_DOCKER_GUIDE.md](deploy/FNOS_DOCKER_GUIDE.md)。

---

### 环境变量说明

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `MDCX_API_KEY` | *(必填)* | WebUI 登录与 API 鉴权密钥（生产模式必须设置） |
| `MDCX_DATA_DIR` | `/data` | 统一持久化目录，存放配置、SQLite 历史库、成功列表与映射表 |
| `MDCX_SAFE_DIRS` | `/media` | 允许在 WebUI 中浏览与刮削的容器内本地目录（逗号分隔） |
| `MDCX_CORS_ORIGINS` | `*` | 允许跨域访问的来源白名单（默认 `*` 方便局域网 IP / 反代访问） |
| `MDCX_HOST` / `MDCX_PORT` | `0.0.0.0` / `8000` | 容器内监听地址与端口（内置无鉴权健康检查 `GET /health`） |
| `PUID` / `PGID` / `UMASK` | `1000` / `1000` / `002` | 容器运行用户 UID/GID 与新建文件默认权限掩码 |
| `TZ` | `Asia/Shanghai` | 容器时区 |

---

### 持久化目录结构（`./data` → `/data`）

所有运行数据均集中保存在宿主机的 `./data` 目录中，**删除容器、升级镜像或重建 Compose 均会自动继承，不会丢失任何配置与记录**：

```text
data/
├── config.json            # 核心刮削、命名、代理、翻译与 Emby 配置
├── MDCx.config            # 当前激活配置方案指针
├── mdcx_history.db        # SQLite 任务历史与刮削明细数据库
├── webdav_profiles.json   # WebDAV 存储源配置（如启用）
└── userdata/              # 成功列表 success.txt、演员映射表与封面水印
```

---

### 容器网络代理配置提示

如果在 NAS 上运行了代理容器（如 Mihomo / Clash）：
1. **推荐同网络直连**：将 `mdcx` 加入代理容器所在的自定义 Docker 网络（在 Compose 中添加 `networks`），然后在 MDCx WebUI **设置 → 网络** 开启代理，地址填写 `http://<代理容器名>:<端口>`（例如 `http://mihomo:7890`）。
2. **或走宿主机局域网 IP**：代理开启 `allow-lan: true` 并映射端口后，填写 `http://<NAS局域网IP>:<端口>`。
3. ⚠️ **切勿填写 `127.0.0.1`**（在容器内部 `127.0.0.1` 指向的是 `mdcx` 容器自身）。

---

### 日常更新镜像

- **命令行更新**：
  ```bash
  docker compose pull && docker compose up -d
  ```
- **飞牛 fnOS 图形化更新**：在 **Docker → 本地镜像** 更新或重新拉取 `ghcr.io/buyu04077/mdcx:latest`（或删除旧容器与旧镜像后），回到 **Compose** 重新构建/启动即可。

---

## 🛠️ 本地开发与源码运行

环境要求：**Python >= 3.13.4**（推荐 `uv`）、**Node.js >= 22**（`pnpm 10`）。

```bash
# 1. 安装后端依赖并启动开发服务器（默认监听 localhost:8000，开发密钥为 test）
uv sync
MDCX_DEV=true uv run uvicorn server:app --host localhost --port 8000

# 2. 启动前端 WebUI 开发服务器（新开终端）
cd ui
pnpm install
pnpm dev

# 3. 构建前端生产静态产物（输出至 ui/dist，由 8000 端口直接托管）
pnpm build

# 4. 运行自动化单元测试
MDCX_DEV=true uv run pytest
```

---

## 🙏 上游项目与致谢

- [sqzw-x/mdcx](https://github.com/sqzw-x/mdcx)：本仓库直接 Fork 的上游项目，完成了从旧版脚本到现代化 Python 架构与服务端雏形的大幅重构。
- `@Hermit/MDCx`：早期在 `anyabc/something` 分发的源码与可执行版本（已停更）。
- [moyy996/AVDC](https://github.com/moyy996/AVDC)：早期 PyQt 图形界面 Fork（已停更）。
- [yoshiko2/Movie_Data_Capture](https://github.com/yoshiko2/Movie_Data_Capture)：最早的开源 CLI 工具。

向以上所有开发者表示诚挚敬意。

---

## 📄 授权许可

本项目在 **GPLv3** 许可授权下发行。此外，使用本项目表明同时接受以下条款：

- 本项目仅供学习与技术交流使用
- 请勿在公共社交平台上宣传此项目
- 使用本软件时请遵守当地法律法规
- 法律及使用后果由使用者自行承担
- 禁止将本软件用于任何商业用途
