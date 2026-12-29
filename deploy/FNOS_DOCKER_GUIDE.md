# 飞牛 fnOS 部署指南（原生 `.fpk` 应用 / Docker 单容器）

本指南适用于 **x86_64 (`linux/amd64`) 飞牛 fnOS**，提供**飞牛原生 `.fpk` 一键安装（推荐）**与 **Docker Compose 单容器**两种方式：

- **内置私有代理（告别双容器）**：单容器内置 `mihomo` 代理内核，在 WebUI「**代理与网络**」页粘贴机场一键导入链接即可测速选节点生效；内核强制仅绑定 `127.0.0.1`（不对外暴露任何代理端口），外网全局走所选节点、局域网 Emby / WebDAV 自动直连。
- **桌面 & 飞牛手机 App 自适应**：安装 `.fpk` 后直接出现在飞牛桌面及手机 App「全部应用」中，WebUI 针对手机竖屏自动切换为底部 5-Tab 导航与触控卡片视图。
- **极致性能**：视频文件直接挂载飞牛本地磁盘，整理移动走 Linux 内核原子 `rename`，毫秒级完成，零网络拷贝开销（同时保留 WebDAV 能力）。
- **单目录持久化**：通过 `MDCX_DATA_DIR=/data`，所有配置文件、历史记录数据库、WebDAV 配置、内置代理订阅与成功列表全部保存在持久化目录，升级零数据丢失。

---

## 方式 A：飞牛应用中心 `.fpk` 一键安装（推荐）

1. 前往 [GitHub Actions](https://github.com/buyu04077/mdcx/actions) 点进最新绿色构建，在页面底部 **Artifacts** 下载 **`mdcx-fnos-fpk`**（解压得到 `.fpk` 文件）。
2. 登录飞牛 fnOS 网页端，打开 **应用中心 → 右上角设置 → 手动安装应用**，上传 `.fpk` 文件。
3. 按图形化安装向导填入：
   - **WebUI 登录密钥 (`MDCX_API_KEY`)**
   - **WebUI 访问端口**（默认 `8000`）
   - **宿主机媒体总目录路径**（如 `/vol1/1000/Video`）
4. 安装完成后，进入 **系统设置 → 应用 → MDCx**，为 MDCx 勾选并授予对应媒体文件夹的 **读写（RW）权限**。
5. 直接在飞牛桌面或 **飞牛手机 App → 全部应用** 点击 **MDCx** 图标即可打开使用！

---

## 方式 B：Docker Compose 手动部署

### 第一步：在飞牛新建目录

1. 打开飞牛 **文件管理**，在 Docker 目录（如 `/vol1/1000/docker`）下新建文件夹 `mdcx`，并在里面新建子文件夹 `data`。
2. 右键你的**媒体总目录**（建议选同时包含“待刮削目录”和“成品库”的公共上级目录）→ **详细信息 → 复制原始路径**（例如 `/vol1/1000/Video`）。

---

## 第二步：在飞牛 Docker Compose 中创建并启动

1. 打开飞牛 **Docker → Compose → 新增项目**：
   - **项目名称**：`mdcx`
   - **路径**：选择刚才建好的 `mdcx` 目录
   - **来源**：选择 **创建 docker-compose.yml**
2. 粘贴以下配置（修改 `MDCX_API_KEY` 和 `/media` 左侧宿主机路径）：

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
      - PUID=1000
      - PGID=1000
      - UMASK=002
      - MDCX_API_KEY=change-me-to-a-strong-key
      - MDCX_DATA_DIR=/data
      - MDCX_SAFE_DIRS=/media
      - MDCX_CORS_ORIGINS=*
    volumes:
      - ./data:/data
      - /vol1/1000/你的媒体总目录:/media
```

3. 勾选 **创建项目后立即启动** 并确认。

> 如需离线导入镜像：打开 `https://github.com/buyu04077/mdcx/actions` 下载最新构建底部的 `mdcx-linux-amd64-image`（解压得 `mdcx-linux-amd64.tar.gz`），在飞牛 **Docker → 镜像 → 本地镜像 → 从本地上传** 导入后再启动 Compose。

---

## 第三步：首次打开 WebUI 完成配置

浏览器访问 `http://<你的飞牛IP>:8000`：

1. **登录**：输入 Compose 里设置的 `MDCX_API_KEY`。
2. **目录设置**（`设置 → 目录` 或 `文件管理`）：
   - 待刮削目录：`/media/你的待刮削目录`
   - 成功输出目录：`/media/你的成品库`
   - 勾选「**刮削后清理源目录**」：成功视频秒移入成品库，广告小视频直接删除，失败视频单文件保留在待刮削目录根部，其余杂文件与空目录自动清理。
3. **内置代理（一键导入订阅）**：打开「**代理与网络**」页，粘贴机场提供的一键导入链接（支持 Clash / Mihomo / V2Ray Base64）并点击「**一键导入并启用**」，即可测速、按地区筛选并秒切节点（仅 MDCx 自身生效，不对外开放端口）。
4. **Emby 联动**（`设置 → Emby`）：填入飞牛局域网 Emby 地址（如 `http://192.168.x.x:8096`）与 API Key（局域网自动直连不走代理）。

---

## 日常升级

- **在线更新**：飞牛 **Docker → Compose** 里找到 `mdcx` 项目执行拉取更新并重建（或 SSH 运行 `docker compose pull && docker compose up -d`）。
- **离线更新**：从 Actions 下载最新 `mdcx-linux-amd64.tar.gz` 本地导入后重建容器，再清理旧的 `<none>` 镜像。
- 所有配置、历史数据库与成功列表都在 `./data` 中，升级零丢失。
