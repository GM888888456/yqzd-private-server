# 部署说明（用户已有服务器）

## 环境要求

- **Node.js ≥ 18**（推荐 v24；本环境实测 v24.22.2）。**零依赖**——WebSocket / BON / LZ4 / 加密全自实现，**无需 `npm install`**，拷过去直接 `node index.js`。
- Linux / macOS 均可（本环境 Ubuntu 22.04，4 核 Xeon / 3.8GB，资源占用极低）。
- 端口可配（默认 8443）。**本台 103.149.93.127 无防火墙**，端口随便开，手机直连。

## 启动

```bash
cd yqzd-private-server/server

# 最简（默认端口 8443，config 用默认路径）
node index.js

# 完整（推荐，显式指定路径）
PORT=8443 \
HOST=0.0.0.0 \
YQZD_CFG_DIR="/data/ios-build/yqzd_official/v4_export/config数据" \
YQZD_DATA_DIR="/data/ios-build/yqzd-private-server/data" \
YQZD_RESOURCE_ROOT="/data/ios-build/yqzd-private-server/resources" \
LOG_REQUESTS=1 \
node index.js
```

后台常驻（生产）：

```bash
# systemd（推荐）
# /etc/systemd/system/yqzd.service:
#   [Unit]
#   Description=YQZD Private Server
#   After=network.target
#   [Service]
#   WorkingDirectory=/data/ios-build/yqzd-private-server/server
#   Environment=PORT=8443 YQZD_CFG_DIR=/data/ios-build/yqzd_official/v4_export/config数据 YQZD_DATA_DIR=/data/ios-build/yqzd-private-server/data
#   ExecStart=/usr/bin/node index.js
#   Restart=always
#   [Install]
#   WantedBy=multi-user.target
# systemctl enable --now yqzd

# 或 nohup
nohup node index.js > ../data/server.log 2>&1 &
```

## 配置（环境变量）

| 变量 | 默认 | 说明 |
|------|------|------|
| `PORT` | `8443` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `YQZD_CFG_DIR` | `.../v4_export/config数据` | config 数据目录（DrawCfg/RewardCfg/...） |
| `YQZD_DATA_DIR` | `../data` | 账号/角色持久化目录 |
| `YQZD_RESOURCE_ROOT` | `../resources` | 资源下发根目录 |
| `YQZD_CDN_ORIGIN` | `https://sw-yqzd-res.hortorgames.com` | 资源回源 CDN（本地未命中时回源） |
| `YQZD_START_GOLD/DIAMOND/ENERGY` | `100000000` | 新角色初始资源 |
| `LOG_REQUESTS` | `1` | 打印每条请求/响应（`0` 关闭） |

## 端口 / 防火墙

- 私服单端口 `8443` 同时承载：WS 游戏服(`/agent`) + HTTP 认证(`/login/*`) + 账号 API(`/api/*`) + 资源(`/ios/*`)。
- **有防火墙的服务器**只需放行一个 TCP 端口：`ufw allow 8443`（或云安全组放行 8443/TCP）。
- 本台 103.149.93.127 无防火墙，手机直连 `103.149.93.127:8443`。

## 客户端指向私服

客户端（`yqzd_pvt_v1.0.16.ipa`）已把官方地址全部改指私服（`tools/patch_client_v1016.py`，`SERVER_URL` 注入，默认 `http://103.149.93.127:8443`）：

| 位置 | 原值 | 改后 |
|------|------|------|
| `hortor/env.js` `APP_SERVER` | `https://sw-yqzd-ios.hortorgames.com` | `http://103.149.93.127:8443` |
| `hortor/env.js` `APP_SERVER_AUDIT` | `https://sw-yqzd-ios-audit.hortorgames.com` | `http://103.149.93.127:8443` |
| `hortor/env.js` `APP_CDN` | `https://sw-yqzd-res.hortorgames.com/ios` | `http://103.149.93.127:8443/ios` |
| `hortor/env.js` `APP_CDNS` | `["https://sw-yqzd-res-v1.hortorgames.com/ios"]` | `["http://103.149.93.127:8443/ios"]` |
| `src/settings.674c3.json` `assets.server`(remoteServerAddress) | `https://sw-yqzd-res.hortorgames.com/ios/` | `http://103.149.93.127:8443/ios/` |

> 换私服地址/端口出包：`SERVER_URL="http://<IP>:<端口>" python3 tools/patch_client_v1016.py` 后重新打包。
> iOS ATS 已是 `NSAllowsArbitraryLoads=true`，http/ws 直连私服无需证书。

## 资源完全离线（可选）

默认资源「本地优先 + 官方 CDN 回源」，只要官方 CDN 可达即可玩。若要**完全脱离官方 CDN**：

```bash
node tools/capture-resources.js ../resources   # 抓取 v1016 全量 bundle 到本地
```

抓取后私服纯本地下发（`capture-report.json` 列出待人工补抓项）。

## 验证私服存活

```bash
curl http://127.0.0.1:8443/health
# {"ok":true,"service":"yqzd-private-server","time":...}
```