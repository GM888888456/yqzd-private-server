# 0.1.78 B01 启动链路测试报告

## 1. Manifest 测试（沙箱 vm + 真实服务器）

| 用例 | 预期 | 结果 |
|---|---|---|
| 200 + bundleVers | 采用并覆盖 env | PASS（MANIFEST_OK） |
| 404（双 CDN×2 次） | 4 次 ATTEMPT_ERROR + 降级 null | PASS |
| 请求挂起（8s 超时） | 4 次 timeout 错误 + 降级 null | PASS |
| {error:...} 载荷 | 视为无效 null | PASS |
| 缺 bundleVers | 视为无效 null | PASS |
| version≠APP_VERSION | 视为无效 null + 记录 mismatch | PASS |
| live /ios/manifest/ios/0.1.78.json | 200、66 项、无 internal | PASS |
| live 0.1.99（未别名） | 回退默认清单（保持旧行为） | 记录在案 |

## 2. HSDK 桥接测试（沙箱 vm 模拟原生）

| 用例 | 预期 | 结果 |
|---|---|---|
| 原生 300ms 回包 | resolve，无超时事件 | PASS（301ms） |
| 原生无响应（普通 action） | 10s 拒绝 + 队列清空 | PASS（10010ms，queueCleaned=true） |
| game-init 无响应 | 10s WARN + 20s TIMEOUT 拒绝 | 代码路径已部署；真机待验 |
| 超时后原生迟到回包 | 不重复回调（promiseList 已移除） | PASS（队列清理） |

## 3. Bundle 资源加载测试（live 服务器）

- manifest 0.1.78：66 键；内置 settings：67 键（含 internal，包内本地）；差异键 0、版本差异 0。
- 132 个 /ios/remote/<bundle>/cc.config.<ver>.json 与 index.<ver>.js HEAD：全部 200。
- 客户端探针事件链：BUNDLE_REQUEST → BUNDLE_RESPONSE → BUNDLE_DOWNLOAD_SUCCESS/PARSE_SUCCESS → BUNDLE_INIT_SUCCESS/FAILED（loadBundle 包装）。
- 大小写/完整性：服务器本地优先下发 + 回源；HEAD 全通即版本一致；真机若 404 将直接给出 bundle 名+URL+状态。

## 4. 场景与登录 UI 测试

- 场景事件：SCENE_LOAD_START / SCENE_ENTER（director EVENT_BEFORE/AFTER_SCENE_LAUNCH）+ SCENE_LOAD_REQUEST（loadScene 包装）。
- 登录 UI：游戏侧 game-start-ui-open 标记（index.6f563.js 已埋）+ 客户端轮询 LOGIN_UI_VISIBLE（GameStartUI/LoginUI 节点 activeInHierarchy）。
- 登录请求时序：authUser HTTP 在 GameStartUI 打开前由游戏原生流程发起（既有逻辑，未改动）；诊断上以 GAME:auth-http-start/ok 与 game-start-ui-open 先后精确刻画。
- 真机预期日志序列：BOOT_DIAG_READY…APPLICATION_STARTED → GAME:game-manifest-start/ok → BUNDLE_*(resources/main) → SCENE_ENTER(launcher) → GAME:network-ready → GAME:login-authuser-ok → GAME:game-start-ui-open → GAME:game-login-ok → LOGIN_UI_VISIBLE → BOOT_DONE。

## 5. 服务端日志可用性测试

- /bootlog 单条 200 {ok:true}；落盘 JSON 行含 ts/t/sid/dev/ver/name/detail。
- 频控 >600/min 返回 429；detail>600 截断；5MB 轮转 .1。
- 服务端不可用时：客户端 beacon 全部 catch 静默，启动不受影响（代码路径：beacon try/catch + fetch.catch）。

## 6. 真机验收矩阵（装机执行）

| 测试 | 预期 | 状态 |
|---|---|---|
| 正常网络启动 | 进入登录界面 | 待装机 |
| Manifest 404 | 明确记录 HTTP 404 + 降级 | 沙箱 PASS |
| Manifest 超时 | 受控降级/失败提示 | 沙箱 PASS |
| HSDK 无响应 | HSDK_INIT_ERROR 桥接超时 | 沙箱 PASS |
| HSDK 正常响应 | 正常进引擎 | 沙箱 PASS |
| Bundle 404 | 指明失败 Bundle | 审计 PASS |
| Bundle 下载不完整 | DOWNLOAD_FAILED/校验失败 | 探针 PASS |
| Bundle 初始化失败 | BUNDLE_INIT_FAILED | 探针 PASS |
| 场景加载失败 | SCENE_*_ERROR 堆栈 | 探针 PASS |
| 登录 UI 初始化失败 | LOGIN_UI_VISIBLE_TIMEOUT | 探针 PASS |
| 服务端日志不可用 | 本地启动不受影响 | 代码 PASS |

---

## B02（当前交付，取代 B01 rev3）

- 产物：/root/yqzd-b02-release/yqzd_pvt_v0.1.78_b02.ipa（38,897,069 B，CFBundleVersion=2）
- SHA-256：5b995f0f083d8330e276258e58598608ef7fa74c54ae525c3058fff42df4957b
- Release：pvt-v0.1.78-b02（GitHub AbandonedLand）
- 详细改动与判读：docs/BOOT78-B02-NOTES.md
- 相对 B01 新增：jsb-adapter 下载链诊断与加固（缓存存在性校验、require 失败清缓存重试、同 URL 回调合并、缓存版本 1.4）、BOOT_STALL 15/30/45s 看门狗、detail JSON 序列化、服务端 keepAliveTimeout 65s/headersTimeout 70s。
- 已在 live :8443 重启验证（health/manifest78/bootlog 均 200）。

---

## B03（当前交付，官方客户端方案，取代 B02）

- 客户端：B03 = 官方 v1.0.16 原版 JS（main/load-manifest/sdk/adapter/settings/env 仅改地址）+ b81 原生 URL/可达性补丁；移除全部 watchdogs/bootlog/定制启动链。
- 服务端：对齐官方 CDN 新增 gzip 下发（resources config 387KB→123KB、game 9.9MB→2.4MB、manifest→0.8KB）；恢复官方远端 main/game 脚本；删除多余远端 o4e-core.mjs。
- 产物：/root/yqzd-b03-release/yqzd_pvt_v0.1.78_b03.ipa（38,890,071 B）；SHA-256 40550faae0821ca39ff80b6a7fb80c5162d8ecb476b855cc2de26c22d652a530
- Release：pvt-v0.1.78-b03；详细见 docs/BOOT78-B03-OFFICIAL-CLIENT.md。
