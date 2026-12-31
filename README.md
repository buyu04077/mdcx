# MDCx Web / Docker / 飞牛 fnOS

![Version](https://img.shields.io/badge/Version-v2.12.0-2563EB?style=flat)
![Python](https://img.shields.io/badge/Python-3.13%2B-3776AB?style=flat&logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-Backend-009688?style=flat&logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React-19%20WebUI-61DAFB?style=flat&logo=react&logoColor=black)
![Docker](https://img.shields.io/badge/Docker-linux%2Famd64-2496ED?style=flat&logo=docker&logoColor=white)
![fnOS](https://img.shields.io/badge/fnOS-.fpk%20Native-1D4ED8?style=flat)
![License](https://img.shields.io/badge/License-GPLv3-blue?style=flat)

基于 [sqzw-x/mdcx](https://github.com/sqzw-x/mdcx) 深度重构的 **纯 WebUI + 内置双通道分流私有代理 + A/B/C 三目录与 `.strm` 元数据仓库 + 飞牛 fnOS 原生应用（`.fpk`）/ Docker 单容器** 媒体刮削与片库整理中心，重点针对 **飞牛 fnOS** 及各类 `x86_64` NAS / Linux 服务器打磨。

项目已完全移除旧版桌面 GUI 依赖，采用 **FastAPI + React 19（飞牛原生浅色 Bento 风格，桌面端与手机竖屏统一体验）** 单容器交付：内嵌私有 `mihomo` 代理内核（仅监听 `127.0.0.1`），兼顾 **本地磁盘直挂（原子秒移）** 与 **原生 WebDAV 多源管理**，开箱即支持内网免密直达。

---

## ✨ 核心亮点

- **四页签极简 Bento 界面（隐私无图优先）**：全站重构为 `刮削 / 片库 / 整理 / 设置` 四大核心页签，日志、代理、文件浏览与进阶工具收拢至二级页面并按需懒加载；默认开启无图隐私保护，兼顾桌面端与飞牛手机 App 流畅触控体验。
- **内置私有 `mihomo` 代理 + 智能刮削分流**：单容器内嵌 `mihomo` 内核（强制 `bind-address: 127.0.0.1` + `allow-lan: false`，绝不对外开放代理端口），支持机场订阅一键导入（Clash YAML / V2Ray Base64 / 节点 URI）、**日/非日智能分流**（DMM / MGStage / 片商走日本通道 `JP_PROXY`，JavDB / GitHub 等走非日主通道 `PROXY`）与**一键双通道测速配对**，局域网 Emby / WebDAV 自动直连。
- **A / B / C 三目录分离与 `.strm` 影子元数据仓库**：支持传统双目录与分离三目录双模式——待刮削目录 **A**、纯视频目录 **B**、独立元数据仓库 **C**（NFO + 封面 + `.strm` + 字幕）；支持无视频纯番号建档、只读视频盘扫描绑 `.strm`、换盘一键改前缀、老库安全分家迁移与目录 B 一键平铺安全清理。
- **全链路片库维护与 Emby / Jellyfin 深度联动**：内置**刮削前只读预演与人工校对台**、**媒体库体检与重复洗版中心**、**多源聚合挑片与隐私换封面器**、**Emby/Jellyfin 智能合集引擎**、**演员收藏雷达**及 **Graphis 高清写真 / Gfriends 演员头像**补全。
- **飞牛 fnOS 原生深度适配**：GitHub Actions 自动构建 `.fpk` 安装包（锁定不可变 `:sha-xxxxxxx` 镜像标签避免旧缓存）；动态同步飞牛「文件夹访问权限（`TRIM_DATA_ACCESSIBLE_PATHS`）」按原路径挂载；默认配置落盘 `/vol1/1000/Docker/MDCx`、不再擅自创建 `Video` 目录，并自动无损迁移旧套件配置。
- **内外网智能鉴权 + WebUI 安全管理**：默认启用 `lan_bypass` 智能分流——家庭局域网直连、私网隧道与飞牛客户端 / FN Connect 官方入口自动免密直达，外网直连或自建公网反代自动拦截并校验密钥；并可在 **设置 → 访问安全（内外网密钥）** 查看当前通道识别、一键生成强密钥并热切换策略（无需重启容器）。

---

## 🖼️ 四大核心 UI 页面介绍

全站统一为 **飞牛原生浅色 Bento 风格**（支持浅色 / 深色 / 跟随系统）与 **底部 4 页签极简架构**，桌面端浏览器与飞牛手机 App 竖屏体验完全一致；日志、文件管理、内置代理与进阶维护工具全部收进二级页面按需懒加载：

```mermaid
flowchart LR
    Root["MDCx WebUI (v2.12.0)"] --> Tab1["1. 刮削 /"]
    Root --> Tab2["2. 片库 /library"]
    Root --> Tab3["3. 整理 /organize"]
    Root --> Tab4["4. 设置 /settings"]

    Tab1 --> T1A["刮削前预演 & 人工校对台"]
    Tab1 --> T1B["实时日志终端 /logs"]
    Tab1 --> T1C["SQLite 任务历史 & 失败重试"]

    Tab2 --> T2A["全库统一预览 (目录 C + 目录 B)"]
    Tab2 --> T2B["右侧检视抽屉 (NFO 编辑 / 单部重刮)"]
    Tab2 --> T2C["原始文件 & WebDAV 管理 /files"]

    Tab3 --> T3A["元数据仓库 & .strm 影子库"]
    Tab3 --> T3B["Emby / Jellyfin 智能合集引擎"]
    Tab3 --> T3C["媒体库体检 & 重复洗版中心"]
    Tab3 --> T3D["演员收藏雷达 (已收统计 & 缺片清单)"]
    Tab3 --> T3E["多源聚合挑片 & 隐私换封面"]
    Tab3 --> T3F["更多维护工具箱 /tool"]

    Tab4 --> T4A["A/B/C 三目录 & 命名翻译 & 定时巡检"]
    Tab4 --> T4B["内置私有代理 & 66 站测通 /network"]
    Tab4 --> T4C["多配置方案 & 迁移包导入导出"]
    Tab4 --> T4D["访问安全（内外网密钥）& 140+ 专家参数 & 关于 /about"]
```

### 1. 刮削（`/` · 核心工作台）

日常批量整理的主入口，顶部一目了然呈现 **内置代理智能分流状态**、**一键隐私隐藏（快捷键 `H`）**、**SQLite 任务历史** 与 **实时日志终端（`/logs`）**：

- **双模式主操作卡**：直观显示当前 `A → B 平铺纯视频 · C 元数据仓`（或传统双目录）路径流向，提供 **「预检校对」** 与 **「一键开始刮削」** 双入口。
- **刮削前预演与人工校对台**：只读扫描待刮削目录，自动识别库内已有与同批重复影片并择优勾选、支持手改番号与手动清理重复项；未勾选的大视频受保护不会被源目录清理误删。
- **高可靠队列与失败重试**：运行期采用 WebSocket 双通道鉴权重连 + 每 2 秒后端权威快照兜底同步，不掉进度；点击任意条目滑出右侧检视抽屉，支持失败清单一键查看、导出与重刮。

![刮削主页面](docs/screenshots/01-scrape.png)

### 2. 片库（`/library` · 全库统一预览）

合并展示 **目录 C 独立元数据仓库** 与 **目录 B 传统整理库** 的全部已刮削作品，分页加载并内置 15 秒内存缓存，大库浏览丝滑流畅：

- **多维筛选与实时检索**：支持按 `全部 / 已绑视频 (.strm) / 纯资料 / 整理库 / 断链` 一键筛选，并按番号、标题、演员、系列模糊检索，直观标注 `中字` 与所属系列标签。
- **隐私无图优先**：默认完全不加载封面图片（零图请求）；按需点击右上角眼睛图标解锁本地封面缩略图，仅对可视区懒加载并在卸载时自动释放 Blob 内存，按 `H` 一键复锁。
- **直达检视与文件管理**：点击任意作品打开右侧检视抽屉（在线编辑 NFO、单部重刮、换封面），顶部快捷直达 **仓库管理** 与 **原始文件 / WebDAV 管理（`/files`）**。

![片库主页面](docs/screenshots/02-library.png)

### 3. 整理（`/organize` · 片库整理中心）

以 2×2 Bento 卡片聚合四大高阶媒体库引擎，全部功能均为 **纯手动按需触发**、操作前均有预览与安全确认护栏，绝不后台擅动文件：

- **元数据仓库**：无视频纯番号建档、只读视频盘扫描绑 `.strm`、换盘批量改前缀、老库安全分家迁移，以及目录 B 一键平铺与已迁移旧旁车安全清理。
- **Emby 智能合集**：清洗归并已有系列 + 挖掘番号前缀/标题模式隐性系列，支持直调 Emby / Jellyfin Collections API 与回写 `.nfo` 双保险同步。
- **体检与洗版**：同番号多副本按画质/字幕/体积综合打分推荐删旧留新（人工勾选确认）、缺图/缺 NFO 批量补刮、孤儿残留文件清理。
- **演员收藏雷达**：统计 Emby / Jellyfin 与本地演员已收作品，联网比对缺失番号清单（按字幕/磁链/已收筛选），支持一键复制番号或直接入仓建档。
- **多源聚合挑片 & 更多维护工具箱（`/tool`）**：并发比对 JavDB / JavBus / DMM / MGStage / Jav321 / Airav / JavLib / FC2 / Prestige / TPDB 等站点并按字段采纳、SSRF 安全图床代理隐私换封面并刷新 Emby；二级工具箱提供单文件精准补刮、软链接助手、字幕与剧照/主题视频维护、Emby 演员头像（Graphis / Gfriends）与 Cookie 真实检测。

![整理中心主页面](docs/screenshots/03-organize.png)

### 4. 设置（`/settings` · 极简分组控制中心）

将原本繁杂的配置项收拢为清晰的三组列表，顶部集成 **多配置方案切换 / 新建 / 删除** 与 **配置导入导出（完整迁移包，支持浏览 NAS/WebDAV 导入、保护迁入旧版 `config.json`/`config.ini` 与直存 NAS 备份）**：

- **核心链路组**：`A / B / C 三目录与分离刮削`、`内置私有代理与智能分流（/network，含 66 站并发测通）`、`Emby / Jellyfin 与站点凭据`。
- **规则与自动化组**：`命名模板（24 字段可视化积木编辑器）、翻译（LLM / DeepL 等）与刮削风格`、`定时巡检与运行参数`、`全部 140+ 专家参数（按需懒加载与关键词检索）`。
- **安全与系统组**：`访问安全（内外网密钥）`（实时识别内网/飞牛中继/外网反代通道、一键生成随机强密钥并热切换策略无需重启）、`原始文件与 WebDAV 管理`、`外观主题（浅色 / 深色 / 跟随系统）` 与 `关于 MDCx（/about）`。

![设置主页面](docs/screenshots/04-settings.png)

---

## 📂 A / B / C 三目录分离与 `.strm` 工作流

除经典的「待刮削目录 → 成品库」双目录模式外，MDCx 现已完整支持 **A / B / C 三目录分离刮削与 `.strm` 影子库架构**，特别适合将大体积视频存放在机械盘 / 只读盘，同时把海量小体积元数据（NFO、封面、字幕、`.strm`）集中放在 SSD 以大幅提升 Emby / Jellyfin 扫库与海报墙加载速度：

```mermaid
flowchart LR
    A["目录 A：待刮削下载目录"] -->|"1. 只读预演 / 一键刮削（过滤广告小视频）"| Engine["MDCx 刮削引擎"]
    Engine -->|"2. 成功大视频原子移入（支持一键平铺）"| B["目录 B：纯视频仓库（HDD / 只读盘）"]
    Engine -->|"3. NFO / 封面 / 字幕 / .strm 写入"| C["目录 C：独立元数据仓库（推荐 SSD）"]
    Engine -.->|"失败单文件平铺保留在目录 A 根部（未勾选大视频自动保护）"| A
    C -->|"Emby / Jellyfin 仅挂载目录 C 扫库，播放指向目录 B"| Emby["Emby / Jellyfin 媒体服务器"]
```

- **传统双目录模式**：关闭三目录分离即可沿用传统工作流（成功移入成品库，失败视频单文件平铺保留在原目录根部，广告小视频与其余杂文件/空子目录自动清理）。
- **三目录分离模式**：新刮削影片的视频自动移入目录 B，元数据与 `.strm` 自动落盘目录 C；已有老库可通过「整理 → 元数据仓库」的 **老库安全分家迁移** 与 **目录 B 一键平铺安全清理** 无损过渡（清理旧旁车前会先校验对应番号已安全落盘目录 C，绝不误删未迁移数据）。

---

## 🚀 快速部署

### 方式一：飞牛 fnOS 原生应用（`.fpk`）一键安装（推荐飞牛用户）

1. 前往 [GitHub Actions](https://github.com/buyu04077/mdcx/actions) 点进最新绿色构建，在页面底部 **Artifacts** 下载 **`mdcx-fnos-fpk`** 并解压得到 `.fpk` 文件。
2. 打开飞牛 fnOS 网页端 **应用中心 → 手动安装应用**，上传 `.fpk` 文件并按 2 步向导填写：
   - **外网访问密钥（`MDCX_API_KEY`）**：内网和飞牛客户端直接访问自动免密；填写密钥后仅外网直连/自建公网反代访问时需要输入（留空即完全免密，安装后也可在 **设置 → 访问安全** 随时热修改）。
   - **WebUI 访问端口（`MDCX_PORT`）**：默认 `8000`（内置代理仅监听容器内 `127.0.0.1`，不对外开放）。
   - **应用配置与数据目录（`MDCX_DATA_HOST_DIR`）**：默认 `/vol1/1000/Docker/MDCx`（挂载至容器 `/data`；不再自动创建 `Video` 目录；从旧版套件升级时会自动无损迁移原内部配置）。
   - **运行用户权限（`PUID` / `PGID`）**：飞牛首个管理员通常为 `1000` / `1000`。
3. 安装完成后，进入飞牛 **系统设置 → 应用 → MDCx → 文件夹访问权限**，勾选需要刮削与整理的媒体文件夹并授予 **读写（RW）权限**。套件脚本会自动将授权目录按宿主机原路径动态挂载进容器并更新 `MDCX_SAFE_DIRS`。
4. 在飞牛桌面或 **飞牛手机 App → 全部应用** 点击 **MDCx** 图标即可直接打开使用。

> 详细图文步骤与升级排查见 [deploy/FNOS_DOCKER_GUIDE.md](deploy/FNOS_DOCKER_GUIDE.md)。

---

### 方式二：Docker Compose 单容器部署（通用 NAS / Linux）

镜像托管于 GitHub Container Registry（**公开镜像，免登录直接拉取**）：

- **在线镜像**：`ghcr.io/buyu04077/mdcx:latest`（架构：`linux/amd64`）
- **离线镜像包**：如 NAS 拉取 `ghcr.io` 受限，可前往 [GitHub Actions](https://github.com/buyu04077/mdcx/actions) 最新绿色构建底部 **Artifacts** 下载 `mdcx-linux-amd64-image`（解压得 `mdcx-linux-amd64.tar.gz`）本地导入。

新建项目目录（如 `mdcx`）与子目录 `data`，创建 `docker-compose.yml`（仓库默认模板见 [docker-compose.yml](docker-compose.yml)）：

```yaml
services:
  mdcx:
    image: ghcr.io/buyu04077/mdcx:latest
    container_name: mdcx
    restart: unless-stopped
    ports:
      - "8000:8000"
    extra_hosts:
      # 方便容器内直接通过 http://host.docker.internal:8096 连接宿主机 Emby / Jellyfin
      - "host.docker.internal:host-gateway"
    environment:
      - TZ=Asia/Shanghai
      # 宿主机用户权限（SSH 执行 `id` 查看，飞牛首个管理员通常为 1000 / 1000）
      - PUID=1000
      - PGID=1000
      - UMASK=002
      # 鉴权模式：lan_bypass=内网/飞牛免密外网需密（默认推荐），always=全量需密，none=关闭
      - MDCX_AUTH_MODE=lan_bypass
      # 选填：外网访问密钥（lan_bypass 下仅外网/公网反代访问生效；留空即全免密，亦可在设置页热改）
      - MDCX_API_KEY=
      # 统一持久化根目录，请保持 /data
      - MDCX_DATA_DIR=/data
      # 允许 WebUI 访问的容器内目录（逗号分隔）
      - MDCX_SAFE_DIRS=/media
      # 允许通过局域网 IP 或反代域名访问 WebUI
      - MDCX_CORS_ORIGINS=*
    volumes:
      # 单目录持久化（升级镜像或重建容器零数据丢失）
      - ./data:/data
      # 替换为宿主机媒体总目录（建议同时包含待刮削目录与成品库，保证同盘原子秒移）
      - /vol1/1000/Video:/media
```

启动与日常更新：

```bash
# 首次启动
docker compose up -d

# 日常更新至最新镜像
docker compose pull && docker compose up -d
```

浏览器访问 `http://<你的NAS_IP>:8000` 即可使用（若配置了 `MDCX_API_KEY` 则先输入对应密钥）。

---

### 环境变量说明

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `MDCX_AUTH_MODE` | `lan_bypass` | 鉴权策略：`lan_bypass`（默认，家庭局域网与飞牛官方入口免密，外网直连/反代验密）、`always`（内外网全量强制密钥）、`none`（完全免密）；支持在 WebUI「设置 → 访问安全」热更新并持久化 |
| `MDCX_API_KEY` | *(空)* | 初始访问密钥；在 `lan_bypass` 下填密钥即可实现内网免密 + 外网验密，留空或设为 `none` / `off` / `false` / `disabled` 则关闭鉴权（亦可在设置页随时修改/一键生成） |
| `MDCX_TRUSTED_RELAY_DOMAINS` | `fnos.net,5ddd.com,fnnas.com` | `lan_bypass` 模式下信任的飞牛官方中继域名后缀列表（逗号分隔，前提仍要求 TCP 对端为本机/内网隧道，防公网伪造） |
| `MDCX_DATA_DIR` | `/data` | 单目录持久化根目录，统一存放配置、SQLite 历史库、内置代理订阅、WebDAV 配置与 `userdata/` |
| `MDCX_SAFE_DIRS` | `/media` | 允许在 WebUI 中浏览与刮削的容器内本地目录（逗号分隔；自动容忍单个离线外接盘而不阻断启动） |
| `MDCX_CORS_ORIGINS` | `*` | 允许跨域访问的来源白名单（默认 `*` 方便局域网 IP 或反代访问） |
| `MDCX_HOST` / `MDCX_PORT` | `0.0.0.0` / `8000` | 容器内监听地址与端口（内置无鉴权健康检查 `GET /health`） |
| `PUID` / `PGID` / `UMASK` | `1000` / `1000` / `002` | 容器降权运行用户 UID/GID 与新建文件默认权限掩码；启动时仅修正 `/data` 属主，绝不递归触碰海量媒体文件 |
| `EXTRA_GIDS` | *(空)* | 可选附加用户组 GID（逗号或空格分隔；飞牛 `.fpk` 套件会自动注入包用户组以兼容共享目录 ACL） |
| `TZ` | `Asia/Shanghai` | 容器时区 |

---

### 持久化目录结构（`./data` → `/data`）

所有状态与配置均集中落盘在 `/data`，删除容器、升级镜像或重装 `.fpk` 均**零数据丢失**：

```text
data/
├── config.json            # 核心刮削、A/B/C 目录、命名、翻译、代理与 Emby 配置（可多方案并存）
├── MDCx.config            # 当前激活配置方案指针
├── auth_settings.json     # 内外网访问安全策略与密钥配置（设置页热更新自动落盘）
├── mdcx_history.db        # SQLite 任务历史与刮削明细数据库
├── webdav_profiles.json   # WebDAV 多源配置（如启用）
├── vpn/                   # 内置 mihomo 代理订阅、策略组配置与运行时状态
└── userdata/              # 成功列表 success.txt、演员映射表与封面水印素材
```

---

### 代理配置说明

1. **首选：内置私有 `mihomo` 代理（推荐，告别双容器）**
   - 打开 **设置 → 内置私有代理与智能分流**（`/network`），粘贴机场订阅链接（Clash YAML / V2Ray Base64 / 节点 URI）点击导入即可生效。
   - 推荐切换至 **智能刮削分流** 模式并点击「一键双通道配对」：自动将 `DMM / MGStage / 片商官网` 走日本低延迟节点（`JP_PROXY`），将 `JavDB / GitHub` 等走非日低延迟节点（`PROXY`），局域网 Emby / WebDAV 自动直连。
   - 内核强制仅监听容器内 `127.0.0.1`、不对外暴露代理端口，安全省心。
2. **备选：连接 NAS 外部代理容器**
   - 关闭内置代理后，在代理设置中填入 `http://<代理容器名>:<端口>`（需加入同一自定义 Docker 网络）或 `http://<NAS局域网IP>:<端口>`（代理需开启 `allow-lan`）。
   - ⚠️ **切勿填写 `127.0.0.1`**（在外部代理模式下，容器内的 `127.0.0.1` 指向的是 `mdcx` 自身）。

---

## ⚙️ 引擎与容器化工程加固

- **高可靠状态同步**：WebSocket 断线自动重连（兼容鉴权与免密双通道）+ 刮削运行期每 2 秒自动拉取后端权威快照兜底，彻底杜绝手机 App 或反代环境下的进度条停滞与收尾丢失。
- **高并发与异常兜底**：修复同番号并发失败死锁、间歇刮削门控卡顿与单文件无限阻塞；精简镜像无 Chrome 时，DMM 等站点自动平滑降级为 HTTP 请求。
- **防误删安全护栏**：刮削前预演保护未勾选大视频不被源目录清理误删；目录 B 一键平铺在清理旧旁车前强制校验目录 C 已完成落盘；洗版清理始终需人工确认。
- **单端口原生托管**：FastAPI 8000 端口直接托管前端生产构建与 SPA History 回退，任意子路由刷新不 404，并提供无鉴权 `GET /health` 供 Docker HEALTHCHECK 与反代探活。

---

## 📋 近期版本里程碑（v2.2 – v2.12.0）

| 版本 | 核心更新内容 |
| :--- | :--- |
| **v2.12.0** | 新增内外网智能鉴权（`MDCX_AUTH_MODE=lan_bypass`，局域网与飞牛客户端免密、外网直连/公网反代自动验密）及 **设置 → 访问安全** 实时通道诊断与密钥热管理 |
| **v2.11.4** | 支持关闭访问密钥（默认内网免密直达，按需选填 `MDCX_API_KEY`） |
| **v2.11.3** | 修复一键刮削进度停滞问题（WS 双通道鉴权重连 + 运行期 2 秒快照兜底同步 + 状态机修复） |
| **v2.11.2** | 刮削前预演保护未勾选大视频不被清理误删，同批重复自动择优勾选并支持手动删除 |
| **v2.11.1** | 移除飞牛套件自动创建 `Video` 目录，配置目录默认挂载 `/vol1/1000/Docker/MDCx` 并支持旧数据无损迁移 |
| **v2.11.0** | 重构 4 页签极简 Bento 架构、统一 A/B/C 三目录与全库片库预览、全面前端懒加载性能优化 |
| **v2.10.x** | 补齐 A/B/C 三目录分离刮削闭环、目录 B 一键平铺安全清理助手，以及飞牛文件夹权限（`TRIM_DATA_ACCESSIBLE_PATHS`）动态挂载 |
| **v2.9.0** | 新增独立元数据仓库与 `.strm` 影子库模式（无视频纯番号建档、只读盘绑 `.strm`、换盘改前缀、老库安全分家迁移） |
| **v2.8.0** | 新增 Emby / Jellyfin 智能合集引擎（已有系列清洗归并、隐性系列挖掘、直调 API + NFO 双保险与宿主机直连） |
| **v2.7.0** | 新增 Emby / Jellyfin 与本地演员收藏雷达（已收统计、缺失番号清单、筛选与一键复制/建档） |
| **v2.6.0** | 新增多源聚合挑片与隐私保护手动换封面器（并发搜源、按字段采纳、SSRF 安全图床代理、刷新 Emby） |
| **v2.5.0** | 新增媒体库体检与洗版中心（重复画质打分删旧留新、缺损补刮、孤儿残留清理） |
| **v2.4.0** | 新增刮削前预演与人工校对台（只读预检、库内查重、手改番号与精准执行） |
| **v2.3.0** | 新增内置 VPN 智能刮削分流（DMM/片商走日本，JavDB 走非日）与一键双通道配对 |
| **v2.2.x** | 重构飞牛原生浅色 Bento 界面、新增 `.fpk` 套件打包与完整配置迁移包（支持 NAS/WebDAV 导入与直存备份） |

---

## 🛠️ 本地开发与源码运行

环境要求：**Python >= 3.13.4**（推荐 `uv`）、**Node.js >= 22**（`pnpm 10`）。

```bash
# 1. 启动后端开发服务（默认监听 localhost:8000，开发模式默认密钥为 test，设 MDCX_API_KEY=none 可免密）
uv sync
MDCX_DEV=true uv run uvicorn server:app --host localhost --port 8000

# 2. 启动前端 WebUI 开发服务（新开终端）
cd ui
pnpm install
pnpm dev

# 3. 构建前端生产产物（输出至 ui/dist，由 8000 端口直接托管）
pnpm build

# 4. 运行后端自动化单元测试
MDCX_DEV=true uv run pytest
```

> 本地源码运行时如需调试内置代理功能，可将对应平台的 `mihomo` 可执行文件放入仓库 `bin/mihomo`（Windows 为 `bin/mihomo.exe`），或通过环境变量 `MDCX_MIHOMO_BIN` 指定路径。Docker / 飞牛镜像默认已内置，无需手动放置。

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
