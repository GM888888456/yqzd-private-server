# 遗弃之地 1.0.16 私服启动修复总报告（A60 / build75）

更新时间：2026-12-17 15:30（UTC+8）。本报告汇总本轮"对照官方加载规则 + 教程"后确认的根因、已部署修复、验证方法与剩余真机判定点。客户端仍是已发布的 A60/build75（SHA `bf67acb2…4eff`），本轮全部为**服务端单变量修复**，不需要重新签名安装。

## 一、对照官方规则确认的三个差异

### 1. 清单把内置 `internal` 错标成远程（已修复）
官方启动脚本 `main.js` 第 43 行：

```js
const remoteBundles = [...new Set([...result.assets.remoteBundles, ...Object.keys(overrideSettings.bundleVers)])];
```

它把清单 `bundleVers` 的**每个键**都并入远程列表。官方包 `settings.674c3.json` 的 `remoteBundles` 有 66 项、**不含 `internal`**；而私服此前回的 `0.1.77` 清单有 67 项、**多了一个 `internal:fb5c6`**。于是引擎把本应读包内 `assets/internal/` 的启动资源改走 `/ios/remote/internal/`，加载路径变了。两个官方 CDN 的当前清单均不含 `internal`，证实这是私服清单独有偏差。

**修复**：`server/http-server.js` 仅对 `0.1.77` 两条清单别名，在响应副本中删除 `bundleVers.internal` 与 `bundleVersion.internal`，其余 66 项与版本不变；`0.1.12` 空覆盖不变。部署后公网清单为 66 项、SHA `32060dfd…668e7`。

### 2. 资源版本别名（已核对，未改动）
A60 settings 用 `main=6585a`、`resources=4dec6`、`game=6f563`。私服镜像用旧版内容做别名映射（`resources/4dec6` 实为 `f6663` 内容、`game/6f563` 配置为旧结构）。逐文件核对：`main` 场景包、`resources`、`game` 的 import/native 闭包**均完整无真实缺失**（详见 `docs/A60-RESOURCE-CLOSURE.md`）。`resources` 配置里 2 个"native 缺失"是字体已打包进 import，属正常。本轮未改这些别名。

### 3. 原生可达性/加密门（b75 已打补丁）
b75 AppSDK 已补丁：`BTRequestManager.isReachable=1`、`showNoNetworkAlert=ret`、`HTAF.isReachable=1`、`networkReachabilityStatus=2`、`startMonitoring=ret`；服务端新增 `crypt/mix` 回真 KMS 公钥。这两条解决"无法连接网络"误报与登录加密取钥。

## 二、教程/官方来源对照

- Cocos 官方 Asset Bundle 规则（`jsb-adapter/engine-adapter.js` 1864–1898）：`remoteBundles` 成员才走 `${remoteServerAddress}remote/${bundle}`，否则读 `assets/${bundle}`；`cc.config.<version>.json` → `index.<version>.js`（`hasPreloadScript` 时）→ 按 `importBase/nativeBase` 取相对资源。私服镜像目录结构与此一致。
- 官方清单字段：`APP_HOT_UPDATE_VERSION`、`APP_MANIFEST_COMMIT_ID`、`bundleVers`、`BATTLE_VERSION`。私服清单刻意只回 `bundleVers/bundleVersion`，让客户端沿用包内 env，避免热更版本号把入口改到不存在的新版本。

## 三、已部署与回滚

- 部署：`server/http-server.js`（清单单变量），服务 `yqzd.service` 已重启，主 PID `2327155`，公网/回环 GET+HEAD 均 200。
- 回滚副本：`/root/yqzd-deploy-backups/http-server.before-a60-internal-local.js`（SHA `69a75f1d…7fc50`）。
- 操作说明：`docs/A60-MANIFEST-ROLLBACK.md`。

## 四、下一步真机判定（同一 A60 冷启动）

缓存机制核对（`engine-adapter.js` cacheManager）：缓存键是**完整下载 URL**（`cacheFile(url,…)` / `getCache(url)`），不是 bundle 名。清单修复后 `internal` 的加载从远程 URL 变回包内 `assets/internal/…`，旧缓存里的远程 internal 条目不会再被命中，因此**冷启动即可生效，不必清缓存**。`gamecaches/cacheList.json` 里残留的旧远程 internal 记录是死条目，无害；如要彻底干净可删除该文件，但非必需。

按顺序观察私服日志：
1. `GET /ios/manifest/ios/0.1.77.json` → 200（66 项）。
2. **不应再出现** `GET /ios/remote/internal/cc.config.fb5c6.json` 与 `index.fb5c6.js`。
3. 应继续出现 `main`、`resources` 的 `cc.config` 与 `index`（200）。
4. 登录链：`crypt/mix`（200）→ `POST /login/authuser`（200）→ WebSocket `/agent` → `game_rolelogin` → `game_enterworld`。

判定：
- 若第 2 步后仍**没有任何新请求**且 main/resources 已 200 → 卡点在 JS 执行或原生 HSDK 回调，不是资源下载；此时取 .ips 或 iOS 控制台日志，不要再补资源。
- 若出现某资源 404 → 按 `docs/A60-RESOURCE-CLOSURE.md` 的闭包规则补对应 import/native 文件。
- 若登录 200 但进游戏闪退 → 取 .ips，按 enqueue_detached 的 QoS 剥离补刀。
