# 启动阶段诊断（build15 diagnostic）

目的：定位 iOS 客户端在 build14 中、WebSocket 建连前退出的问题。客户端只发送固定阶段标签到私服，不上传账号、密码、roleToken、设备标识或游戏内容。

## 当前改动

- `server/http-server.js` 新增 `GET /debug/boot?stage=<label>`，仅接受 1–48 位小写字母、数字和连字符，返回 204，并在 `server.log` 写入 `[boot] stage=<label>`。
- `game-resources/Payload/main.js` 已加入引擎启动、Manifest、HSDK 初始化和 Application 启动标记。
- `tools/patch_boot_diagnostics.py` 用于给私服远程下发的 `resources/game/index.6f563.js` 加入 GameManifest、GameLogin、认证和 WebSocket 阶段标记。
- 诊断请求是异步 fire-and-forget，不阻塞游戏启动；若 `fetch` 不可用则静默跳过。

## 在 VPS 仓库工作副本执行

先确认处于 `fix/build15-persistence-diagnostics` 分支，且已备份当前线上资源。下面只修改 Git 工作副本，不会自动重启服务：

```bash
python3 tools/patch_boot_diagnostics.py --check
python3 tools/patch_boot_diagnostics.py
node --check resources/game/index.6f563.js
git diff --stat
git diff -- resources/game/index.6f563.js | head -c 4000
```

确认 diff 只有预期的启动标记后，再按现有发布流程提交并部署分支中的服务端与资源。不要直接覆盖 main 或清理 data 目录。新的诊断 IPA 由 `.github/workflows/build-b15-diagnostic-ipa.yml` 从已发布的 build14 重打包：校验原始 `main.js` 与 main 分支基线一致，替换诊断版 `main.js`，将 `CFBundleVersion` 提升为 15，并移除旧签名。Actions artifact 名称为 `yqzd-b15-diagnostic-unsigned`。它是**未签名 IPA**，必须用用户自己的证书重签后才能安装；不要直接安装未签名包。

## 日志阶段解释

| 最后看到的标记 | 下一处重点 |
|---|---|
| 没有 `main-js-enter` | IPA 内 main.js 未替换、原生启动或 JS 引擎启动失败 |
| `system-import-start` 后停止 | SystemJS / application 模块导入 |
| `engine-import-ok` 后停止 | Cocos 初始化或 adapter |
| `post-base-init` / `manifest-start` 后停止 | Manifest 请求、响应或 delegate |
| `hsdk-init-start` 后停止 | 原生 HSDK.init 未完成 |
| `application-start` 后停止 | Cocos Application.start / preload |
| `game-manifest-start` 后停止 | 游戏网络管理器 manifest 初始化 |
| `game-login-start` 后没有 `network-ready` | waitForNetworkReady |
| `auth-user-start` 后没有 `login-info-ok` | 原生 getLoginInfo |
| `auth-http-start` 后没有 `auth-http-ok` | 平台 authUser HTTP 请求/响应 |
| `ws-connect-start` 后没有 `ws-connect-ok` | WebSocket 建连 |
| `role-login-start` 后没有响应标记 | rolelogin RPC 或响应解析 |

服务端日志会同时出现 `[access] GET /debug/boot?stage=... -> 204` 和 `[boot] stage=...`。只看最后一个成功阶段即可，不需要分享账号密码。

## 验证边界

GitHub Actions 只验证 JS/Python 语法和 patcher 的唯一锚点，不等于真机已启动成功。只有拿到新 IPA 的真机阶段日志，才能确定 build14 的退出点。