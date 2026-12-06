# SyncPad — 跨端实时同步共享 Web 记事本

轻量级、**零第三方依赖**（仅需 Node.js >= 18）的局域网/公网实时同步共享记事本。  
打开网页即可直接输入并自动保存，同一局域网（或公网）下的手机、平板、电脑打开页面即可毫秒级自动同步，就像在同一台电脑上编辑一样。

## 核心特性

- **开箱即用，零依赖**：不依赖任何 npm 包或数据库，直接 `node server.js` 启动
- **毫秒级跨端实时同步**：基于 SSE (Server-Sent Events) 实时推送，支持智能光标位置保持与中文输入法（IME）防打断
- **自动持久化保存**：输入自动防抖保存并原子写入本地 `data/notes/*.json`，重启服务不丢失数据
- **多端在线状态**：实时显示在线设备数量与「其他设备正在输入…」提示
- **多记事本管理**：支持新建、搜索、切换、重命名、删除多个记事本，URL 自动绑定当前记事本（`/?note=xxx`）
- **历史版本快照**：支持 `Ctrl+S` 手动保存快照、定时自动备份和删改前自动备份，可一键回滚任意历史版本
- **离线防丢失**：断网时自动暂存到浏览器 `localStorage`，网络恢复后自动重连并同步
- **实用编辑功能**：一键复制（兼容局域网 HTTP 环境）、导入/导出 `.txt` / `.md`、深色/浅色主题、等宽/默认字体切换
- **可选口令保护**：公网部署时可设置环境变量 `ACCESS_TOKEN` 开启口令验证

## 快速启动

```bash
cd web-notepad
node server.js
```

启动后终端会打印本机和局域网访问地址，例如：

```text
  访问地址（同一局域网下的手机/电脑可直接打开）：
    -> http://localhost:3000
    -> http://192.168.1.100:3000
```

在电脑上打开 `http://localhost:3000`，在手机或其他电脑上打开 `http://192.168.1.100:3000`（同一 Wi-Fi 下），即可实时同步文字。

> **Windows 防火墙提示**：如果手机或局域网其他电脑无法打开，可在 Windows 防火墙中放行 `3000` 端口的入站 TCP 连接（或在首次启动弹窗时勾选允许专用网络访问）。

## 常用环境变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址（`0.0.0.0` 允许局域网其他设备访问） |
| `DATA_DIR` | `./data` | 记事本 JSON 数据存储目录 |
| `ACCESS_TOKEN` | 空（免密） | 设置后访问网页和 API 需要输入该口令（推荐公网部署时开启） |

示例（PowerShell）：

```powershell
$env:PORT = "8080"
$env:ACCESS_TOKEN = "my-secret-pass"
node server.js
```

## 亚马逊云 (AWS) / 云服务器部署

项目同时提供原生 Node.js 启动（`npm start` / `node server.js`）和 `Dockerfile`，可直接对接云平台或云服务器部署：

### 方式一：AWS App 平台（从 GitHub 仓库直接拉取部署）

1. 在控制台选择仓库 `billshen454232-netizen/onlineNote`，分支选 `main`
2. 构建方式：
   - **Node.js 运行时**：构建命令可留空（零依赖），启动命令填 `node server.js`（或 `npm start`），端口填 `3000`（若平台自动注入 `PORT` 环境变量，服务会自动监听该端口）
   - **Dockerfile 部署**：平台会自动识别根目录 `Dockerfile`，暴露端口 `3000`，健康检查路径 `/health`
3. （推荐）在平台环境变量中配置：
   - `ACCESS_TOKEN=你的访问口令`（防止公网陌生人随意读写）
4. **注意**：若使用无状态容器平台且未挂载持久化存储卷，容器重建或休眠重启后本地 `data/notes` 会重置；如需长期持久保存，建议挂载卷到 `/app/data` 或部署到 EC2 / Lightsail。

### 方式二：AWS EC2 / Linux 云服务器直接拉取运行

```bash
git clone https://github.com/billshen454232-netizen/onlineNote.git
cd onlineNote
# 使用 Docker 启动（数据持久化在宿主机 ./data 目录）
docker build -t syncpad .
docker run -d --name syncpad --restart unless-stopped -p 3000:3000 -v $(pwd)/data:/app/data -e ACCESS_TOKEN="你的口令" syncpad
```

或直接用 Node.js + systemd / pm2 运行：

```bash
PORT=3000 ACCESS_TOKEN="你的口令" node server.js
```

## 公网部署与 Nginx 反向代理提示

若部署到云服务器并用 Nginx 反向代理，建议关闭代理缓冲以确保 SSE 实时推送无延迟：

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
}
```
