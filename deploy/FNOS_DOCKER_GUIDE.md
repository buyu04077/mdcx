# 飞牛 fnOS Docker 部署指南（含 Mihomo 旁挂轻量代理）

本指南适用于 **x86_64 (`linux/amd64`) 飞牛 fnOS**，采用「**本地卷直接挂载 `/media`** + **旁挂 Mihomo 代理容器**」架构：

- **极致性能**：视频文件直接挂载飞牛本地磁盘，整理移动走 Linux 内核原子 `rename`，毫秒级完成，零网络拷贝开销（同时保留 WebDAV 能力）。
- **单目录持久化**：通过 `MDCX_DATA_DIR=/data`，所有配置文件、历史记录数据库、WebDAV 配置与成功列表全部保存在一个目录，升级镜像零数据丢失。
- **独立轻量梯子**：Mihomo 容器与 MDCx 放在同一个 Docker 内部网络，MDCx 刮削走 `http://mihomo:7890`，**完全不改飞牛宿主机网络，也不影响 Emby/下载器等其他容器**。
- **免梯子离线导入**：GitHub Actions 每次推送都会同步生成可下载的 `mdcx-linux-amd64.tar.gz` 离线镜像包，飞牛无代理也能直接导入部署。

---

## 第一步：获取镜像（二选一）

### 方式 A：离线导入（NAS 无梯子时最推荐）

1. 打开仓库 GitHub Actions 页面：`https://github.com/buyu04077/mdcx/actions`
2. 点进最新一次绿色的 **Build & Publish Docker Image (linux/amd64)** 构建记录。
3. 在页面底部 **Artifacts** 区域下载 `mdcx-linux-amd64-image`（解压后得到 `mdcx-linux-amd64.tar.gz`）。
4. 打开飞牛 fnOS → **Docker** → **镜像** → **本地导入**，上传该 `.tar.gz` 文件。
5. 导入完成后，可在镜像列表中看到 `ghcr.io/buyu04077/mdcx:latest`。

> 提示：旁挂代理镜像 `metacubex/mihomo:latest` 如果飞牛拉取缓慢，可在飞牛 Docker 设置里配置国内镜像加速源，或在有梯子的电脑上 `docker pull --platform linux/amd64 metacubex/mihomo:latest` 后导出同样本地导入。

### 方式 B：直接在线拉取 GHCR 镜像

如果飞牛可访问 `ghcr.io`，直接由 Compose 拉取 `ghcr.io/buyu04077/mdcx:latest` 即可。

> 若拉取提示 `unauthorized` / `denied`，请前往 GitHub 个人主页 → **Packages** → `mdcx` → **Package settings** → 将可见性改为 **Public**（公开），或使用 GitHub PAT 执行 `docker login ghcr.io`。

---

## 第二步：准备飞牛目录与 Mihomo 配置

1. 在飞牛文件管理中新建项目目录，例如 `/vol1/1000/docker/mdcx`，并在其下新建两个子目录：
   - `data/`（存放 MDCx 所有持久化数据）
   - `mihomo/`（存放 Mihomo 代理配置）
2. 将仓库中的 `deploy/mihomo/config.example.yaml` 复制到飞牛的 `mihomo/config.yaml`。
3. 编辑 `mihomo/config.yaml`，把 `url: "https://replace-with-your-clash-subscription-url"` 替换为你的**机场 Clash / Mihomo 订阅链接**（保留双引号）。
4. （推荐）确认飞牛账号的 `PUID` 和 `PGID`：通过 SSH 登录飞牛执行 `id`，记下 `uid=` 和 `gid=` 的数字（第一个管理员通常为 `1000` / `1000` 或 `1000` / `1001`）。

---

## 第三步：在飞牛 Docker Compose 中启动

1. 打开飞牛 fnOS → **Docker** → **Compose** → **新增项目**。
2. 项目路径选择刚建好的 `/vol1/1000/docker/mdcx`。
3. 复制仓库中 `deploy/docker-compose.fnos-with-mihomo.yml` 的全部内容粘贴进编辑器，并按你的实际情况修改 3 处：
   - `PUID` / `PGID`：填入刚查到的数字
   - `MDCX_API_KEY`：改成你自己的登录密码
   - `/vol1/1000/Video:/media`：左侧改成你飞牛上**同时包含待刮削目录与输出目录的公共父目录**（确保同盘原子移动）
4. 点击 **创建并启动**。

> 如暂不需要代理，改用仓库根目录的 `docker-compose.yml` 即可单容器启动 MDCx。

---

## 第四步：首次进入 WebUI 必配 4 项

浏览器访问 `http://<你的飞牛IP>:8000`：

1. **输入密钥登录**：输入 Compose 里设置的 `MDCX_API_KEY`。
2. **设置本地刮削目录与成功目录**（`设置 → 目录` 或 `文件管理`）：
   - 待刮削目录：例如 `/media/待刮削`
   - 成功输出目录：例如 `/media/成品库`
   - 勾选「**刮削后清理源目录**」：成功视频秒移入成品库，广告小视频直接删除，失败视频扁平保留在待刮削目录根部，其余杂文件与空目录自动清理。
3. **配置代理**（`设置 → 网络`）：
   - 代理类型：`HTTP`（或直接填地址）
   - 代理地址：`http://mihomo:7890`
   - 点击测试连通性确认正常。
4. **配置 Emby 联动**（`设置 → Emby`）：
   - Emby 地址：填写飞牛宿主机局域网地址（例如 `http://192.168.x.x:8096`），**无需且不会走代理**。
   - 填入 Emby API Key 后点击「测试连接」验证。

---

## 常见问题排查

- **WebUI 打不开？**
  在飞牛 Docker → 容器 → `mdcx` → 日志中检查是否漏填 `MDCX_API_KEY`，或 8000 端口是否与其它服务冲突（可把 `ports` 改为 `"18000:8000"`）。
- **刮削文件提示 Permission denied？**
  检查 `PUID` / `PGID` 是否与飞牛上 `/vol1/1000/Video` 目录的属主一致；确认无误后重启容器。
- **想手动切换 Mihomo 节点或看测速？**
  浏览器打开 `https://metacubex.github.io/metacubexd/`，后端地址填 `http://<你的飞牛IP>:9090`，即可可视化选节点与看实时日志。
- **如何升级新版本？**
  重新下载最新 `mdcx-linux-amd64.tar.gz` 导入飞牛（或在线拉取最新 `latest`），在 Compose 中点击重建容器即可；`./data` 目录内的所有配置、历史记录和成功列表全部无损保留。
