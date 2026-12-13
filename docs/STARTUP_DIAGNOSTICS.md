# 启动阶段诊断（repair/startup-observability）

本分支只增加可观测性与资源路径安全检查，不会自动重启服务，也不会修改账号或角色数据。

## 本次改动

- 本地/回源的 `.js`、`.json` 资源增加 SHA-256 日志与 `X-Resource-SHA256` 响应头。
- JS/JSON 使用 `Cache-Control: no-cache`，避免调试时一直命中旧的 HTTP 缓存。
- 资源日志记录请求路径、来源（local/cdn）、响应状态、字节数和哈希。
- 用 `path.resolve` + `path.relative` 检查资源路径，替代存在前缀碰撞风险的字符串 `startsWith` 判断。

## 部署后验证

重启服务后，在 iPhone 上只复现一次启动问题，然后查看服务端日志：

```sh
grep -E '\\[resource\\]|/manifest/|/login/authuser|/agent|\\[ws\\]' data/server.log | tail -n 250
```

重点确认：

1. `main/index.6585a.js` 是否由 `source=local` 返回，字节数与 SHA-256 是否稳定。
2. `game/index.6f563.js` 是否由 `source=local` 返回。
3. `cc.config.*.json` 与其他启动资源是否意外走 CDN、是否有非 200。
4. 资源加载结束后是否出现 `POST /login/authuser`。
5. `/login/authuser` 成功后是否出现 `GET /agent?... Upgrade` 对应的 WS connect 日志。

## 日志判读

- 没有 `/login/authuser`：问题在 Cocos 启动/PlatformLogin 之前，优先检查资源版本、缓存和原生退出链。
- 有 `/login/authuser`，没有 WS connect：检查登录响应 frame 解码、`rawData.roleToken` 和客户端 connectServer 异常。
- 有 WS connect：再查 `game_rolelogin`、ack 和客户端 close code。

不要把完整账号密码、roleToken、私钥或整个 `data/` 目录发到公开位置。回传上述筛选后的日志即可。
