# A60 清单修复部署与回滚说明

更新时间：2026-12-17 15:05（UTC+8）。客户端仍为已发布的 A52 后续诊断包 A60/build75，SHA-256 为 `bf67acb2745568a339d440beca1ff38d22ff5ab3cde725bf36ea9cb8c2b34eff`。本轮不重新签发 IPA，不修改资源镜像或账号数据。

## 已部署的单变量变更

文件：`server/http-server.js`。仅在 `/ios/manifest/ios/0.1.77.json` 与 `/manifest/ios/0.1.77.json` 的响应副本中删除 `bundleVers.internal` 和 `bundleVersion.internal`。其余 66 个远程条目、版本号、`APP_HOT_UPDATE_VERSION`、`BATTLE_VERSION` 及资源路由保持不变；1.0.7 的 `0.1.12` 空覆盖响应保持不变。

变更前的清单包含 67 项，响应 SHA-256 为 `3569b6c56ff04b420d3efb1197765a6ee4b8062cf485fa0688b85bff29cca279`；当前清单为 66 项，SHA-256 为 `32060dfd2bac13d015b2d833ae44a8d68563655bed1f22954484842a9c4668e7`。两次 GET/HEAD 的正文长度均为 2932 字节与 2970 字节，长度差来自移除的内部版本条目。

该变更让 `main.js` 的 `Object.keys(overrideSettings.bundleVers)` 不再把 `internal` 加入 `remoteBundles`；包内 `internal` 仍为版本 `fb5c6`，其他版本合并结果不变。

## 部署前验证

- `node --check server/http-server.js` 通过。
- `server/manifest-layout.test.js`：两条清单别名、GET/HEAD、1.0.7 空覆盖、66 项版本保留、真实合并行为均通过。
- `server/legacy-resources.test.js`：资源读取、路径与符号链接保护通过。
- `server/state.persistence.test.js`：角色、会话快照重启恢复与损坏快照保护通过。

## 回滚步骤

仅在确认需要撤销该单变量时执行；不要覆盖 `data/` 中的账号、角色或会话文件。

1. 将 `/root/yqzd-deploy-backups/http-server.before-a60-internal-local.js` 复制回 `server/http-server.js`，保留原文件权限 `0600 root:root`。回滚副本 SHA-256 为 `69a75f1dab33a6e187dc82546e8847ff1b78ac01c6a4ba8b0b761fe20f77fc50`。
2. 运行 `node --check server/http-server.js`。
3. 执行 `systemctl restart yqzd.service`，确认服务为 `active`。
4. 请求 `http://103.149.93.127:8443/ios/manifest/ios/0.1.77.json`，确认重新出现 `internal:fb5c6` 且响应摘要恢复为上述 67 项 SHA-256。

本次重启前已确认 8443 端口没有活跃游戏连接；服务当前主 PID 为 `2327155`。若后续重启时存在连接，应先等待自然断开或安排维护窗口。

## 尚未完成的真机验收

本轮只证明服务端清单响应正确，尚未证明 A60 真机已越过厂商 logo。下一次冷启动应首先请求 `0.1.77` 清单，然后不再请求远程 `/ios/remote/internal/cc.config.fb5c6.json` 和 `/ios/remote/internal/index.fb5c6.js`；之后继续观察 `resources`、`main`、登录与 WebSocket。若仍停留，保留首个非 2xx 请求、请求顺序及对应 .ips，不能把 HTTP 200 当作业务成功。
