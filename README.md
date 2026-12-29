# MDCx Web / Docker

![Python](https://img.shields.io/badge/Python-3.13%2B-3776AB?style=flat&logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-Backend-009688?style=flat&logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React-19%20WebUI-61DAFB?style=flat&logo=react&logoColor=black)
![Docker](https://img.shields.io/badge/Docker-linux%2Famd64-2496ED?style=flat&logo=docker&logoColor=white)
![License](https://img.shields.io/badge/License-GPLv3-blue?style=flat)

基于 [sqzw-x/mdcx](https://github.com/sqzw-x/mdcx) 重构的 **纯 WebUI + 内置私有代理 + 飞牛 fnOS 原生应用 (`.fpk`) / Docker 容器化版本**（重点适配 **飞牛 fnOS** 及各类 x86_64 NAS / Linux 服务器）。移除了旧版桌面 GUI 依赖，采用 FastAPI 后端 + React 19 响应式前端（兼容桌面端与飞牛手机 App 竖屏）单容器打包，内置私有 `mihomo` 代理内核支持机场一键订阅导入，支持 **本地磁盘卷直挂 `/media`** 与 **原生 WebDAV** 双模高效刮削整理。

---

## 🖼️ 全新 WebUI 界面预览

### 1. 工作台（全宽队列 · 定时巡检 · 任务历史）
全宽刮削队列与状态总览，支持一键切换明暗主题、隐私「无图模式」、SQLite 任务历史回溯，以及点击任意影片滑出右侧检视抽屉（刷新网页自动回放进度与队列快照）。

![工作台界面](docs/screenshots/01-workbench.png)

### 2. 实时日志终端（按影片折叠 · 分类筛选 · 真实报错）
每部影片的详细日志自动聚合折叠，支持 `全部 / 成功 / 错误 / 跳过 / Emby / 网络` 分类筛选与搜索；进度条统一按真实已完成数推进，预过滤并直删广告小视频汇总一行展示，静默候选封面 `HEAD` 探测刷屏，多站点失败时完整呈现各站点真实原因。

![实时日志界面](docs/screenshots/04-logs.png)

### 3. 文件管理（本地挂载卷 & 原生 WebDAV 多源）
统一浏览与管理容器本地卷 `/media` 和多套 NAS WebDAV 存储源，支持一键加入多选待刮削目录、指定整理成功目录、在线新建/编辑/删除及服务端零流量 `MOVE`。

![文件管理界面](docs/screenshots/02-files.png)

### 4. 偏好设置（精简卡片模式 · 目录工作流 · 定时巡检）
提供「常用精简设置 / 全部专家设置」双模式与多方案切换；集成多选待刮削目录、**「成功移入成品库、失败视频单文件平铺保留在原目录根部、其余杂文件与空子目录自动删除」** 极简清理流，以及内置 NAS 无人值守定时巡检调度器。

![偏好设置界面](docs/screenshots/06-settings.png)

### 5. 可视化目录 / 文件命名模板编辑器（所见即所得）
下拉选择常用预设或点击 24 个字段变量积木自由拼接，实时预览落盘路径、配套 NFO / 封面文件名与 Emby 标题。

![可视化命名模板编辑器](docs/screenshots/07-naming-editor.png)

### 6. 工具箱（单文件补刮 · 软链接 · 缺失查询 · Emby 联动）
整合单文件精准补刮、网盘软链接助手、演员缺失番号查询、目录清理与字幕匹配，以及 Emby 刷库与 **Graphis 高清写真 / Gfriends 演员头像**自动补全（仅针对真实演员过滤导演噪音，且 Emby 请求默认直连不走代理）。

![工具箱界面](docs/screenshots/03-tool.png)

### 7. 代理与网络（内置私有 VPN 一键导入 · 66 站并发测通）
单容器内置私有 `mihomo` 代理内核（强制仅监听 `127.0.0.1`，不对外开放任何代理端口），支持粘贴机场一键导入链接（Clash YAML / V2Ray Base64 / 节点 URI），可视化查看剩余流量、按地区筛选、并发测速与一键热切节点，外网全局走所选节点、局域网 Emby / WebDAV 自动直连；同时保留 66 个数据源测试地址与自定义域名测通。

![网络状态与连通性检测界面](docs/screenshots/05-network.png)

---

## ⚙️ 容器化与引擎核心加固

- **单目录持久化（`MDCX_DATA_DIR=/data`）**：配置文件、方案指针、SQLite 历史库、WebDAV 配置、内置代理订阅（`vpn/`）与 `userdata/` 统一落盘到 `/data`，升级镜像或 `.fpk` 重装**零数据丢失**。
- **内置私有代理（告别双容器）**：内嵌 `mihomo` 单二进制，强制 `bind-address: 127.0.0.1` + `allow-lan: false`，仅 MDCx 应用内部流量转发、绝不对外开放；一键导入订阅即可选节点生效。
- **飞牛 fnOS 原生应用（`.fpk`）与手机端适配**：提供 `fnos/` 官方规范封装与 CI 自动打包（Actions Artifact `mdcx-fnos-fpk`），安装后直接出现在飞牛桌面与手机 App「全部应用」；全站前端针对手机竖屏自动切换为底部 5-Tab 导航与触控卡片视图。
- **宿主机权限映射**：内置 `gosu` 支持 `PUID` / `PGID` / `UMASK`，启动时仅修正 `/data` 属主、绝不递归触碰海量 `/media` 媒体文件。
- **高并发稳定性**：根治同番号并发失败死锁、间歇刮削 `0` 秒门控卡顿与单文件无限阻塞（内置单文件超时兜底）。
- **无 Chrome 自动平滑降级**：精简容器内无 Chrome 时，`dmm` 等站点自动降级为 HTTP 请求，不再因缺浏览器直接崩溃。
- **原生 8000 端口托管**：集成生产构建产物与 SPA History 回退，刷新任意子路由均正常访问，内置无鉴权健康检查 `GET /health`。

---

## 🐳 Docker 快速部署（推荐）

镜像已托管于 GitHub Container Registry（**公开镜像，免登录拉取**）：
- **在线镜像**：`ghcr.io/buyu04077/mdcx:latest`（架构：`linux/amd64`）
- **离线镜像包**：如 NAS 无梯子拉不动 `ghcr.io`，前往 [GitHub Actions](https://github.com/buyu04077/mdcx/actions) 点进最新绿色构建，在页面底部 **Artifacts** 下载 `mdcx-linux-amd64-image`（解压得 `mdcx-linux-amd64.tar.gz`）后在 NAS 中本地导入。

### Docker Compose 一键部署

新建项目目录（如 `mdcx`）并创建子目录 `data`，在目录内新建 `docker-compose.yml`（同步见 [docker-compose.yml](docker-compose.yml)）：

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

浏览器访问 `http://<你的NAS_IP>:8000`，输入 `MDCX_API_KEY` 即可使用。

> **飞牛 fnOS 图形化部署详细步骤**：见 [deploy/FNOS_DOCKER_GUIDE.md](deploy/FNOS_DOCKER_GUIDE.md)。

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

删除容器、升级镜像或重建 Compose 均会自动读取 `./data`，不会丢失任何配置与记录：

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
1. **推荐同网络直连**：将 `mdcx` 加入代理容器所在的自定义 Docker 网络（在 Compose 中配置 `networks`），然后在 MDCx WebUI **偏好设置 → 网络** 开启代理，地址填 `http://<代理容器名>:<端口>`（如 `http://mihomo:7890`）。
2. **或走宿主机局域网 IP**：代理开启 `allow-lan: true` 并映射端口后，填写 `http://<NAS局域网IP>:<端口>`。
3. ⚠️ **切勿填写 `127.0.0.1`**（容器内 `127.0.0.1` 指向的是 `mdcx` 自身）。

---

### 日常更新镜像

- **命令行更新**：
  ```bash
  docker compose pull && docker compose up -d
  ```
- **飞牛 fnOS 图形化更新**：在 **Docker → 本地镜像** 拉取或更新 `ghcr.io/buyu04077/mdcx:latest`（或停止删除旧容器与旧镜像后），回到 **Compose** 重新构建/启动即可。

---

## 🛠️ 本地开发与源码运行

环境要求：**Python >= 3.13.4**（推荐 `uv`）、**Node.js >= 22**（`pnpm 10`）。

```bash
# 1. 启动后端开发服务（默认监听 localhost:8000，开发密钥为 test）
uv sync
MDCX_DEV=true uv run uvicorn server:app --host localhost --port 8000

# 2. 启动前端 WebUI 开发服务（新开终端）
cd ui
pnpm install
pnpm dev

# 3. 构建前端生产产物（输出至 ui/dist，由 8000 端口直接托管）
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
