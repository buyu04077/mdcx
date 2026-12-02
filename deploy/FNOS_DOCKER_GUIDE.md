# 飞牛 fnOS Docker 部署指南

本指南适用于 **x86_64 (`linux/amd64`) 飞牛 fnOS**，采用单容器 + 本地卷直挂 `/media` 方案：

- **极致性能**：视频文件直接挂载飞牛本地磁盘，整理移动走 Linux 内核原子 `rename`，毫秒级完成，零网络拷贝开销（同时保留 WebDAV 能力）。
- **单目录持久化**：通过 `MDCX_DATA_DIR=/data`，所有配置文件、历史记录数据库、WebDAV 配置与成功列表全部保存在 `./data` 单一目录，升级镜像零数据丢失。
- **双渠道交付**：支持直接从 `ghcr.io/buyu04077/mdcx:latest` 在线拉取，也支持从 GitHub Actions 下载离线包 `mdcx-linux-amd64.tar.gz` 本地导入。

---

## 第一步：在飞牛新建目录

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
3. **网络代理**（`设置 → 网络`）：如你的代理运行在宿主机/局域网其他容器上，填入对应的局域网代理地址（如 `http://<代理IP>:<端口>`）即可。
4. **Emby 联动**（`设置 → Emby`）：填入飞牛局域网 Emby 地址（如 `http://192.168.x.x:8096`）与 API Key（默认直连不走代理）。

---

## 日常升级

- **在线更新**：飞牛 **Docker → Compose** 里找到 `mdcx` 项目执行拉取更新并重建（或 SSH 运行 `docker compose pull && docker compose up -d`）。
- **离线更新**：从 Actions 下载最新 `mdcx-linux-amd64.tar.gz` 本地导入后重建容器，再清理旧的 `<none>` 镜像。
- 所有配置、历史数据库与成功列表都在 `./data` 中，升级零丢失。
