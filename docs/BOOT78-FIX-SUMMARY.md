# 遗弃之地 0.1.78（B01）启动链路专项修复方案落地总结

基线：0.1.77（b81_fix 客户端线 · import-map.18174 / application.4f911 / settings.674c3）
目标：0.1.78 · 新工程计数 B01（CFBundleVersion=1）
产物：/root/yqzd-b01-release/yqzd_pvt_v0.1.78_b01.ipa（38,895,050 B，未签名）
SHA-256：9901e75dfc887db8404951040c99df0cc9756a0eed235d0cbaf7a0628909c704
发布：GitHub Release pvt-v0.1.78-b01（AbandonedLand 仓库）；全能签源已切 B01 条目。

## 一、修改文件清单

| 文件 | 动作 | 说明 |
|---|---|---|
| game-resources/Payload/main.js | 重写 | 阶段化 async boot()；保留 importMap/System.warmup/onPostBaseInitDelegate；HSDK 等待加诊断分支（APP_DEBUG 或 localStorage PVT_HSDK_FALLBACK=1 才受控降级，默认不放行）；引擎探针安装 |
| game-resources/Payload/hortor/boot-diagnostics.js | 新增 | P0 诊断系统：阶段日志/console/​/bootlog 上报（设备 ID+版本+会话）、fetch+XHR 网络探针（BUNDLE_* 事件）、__pvtBootMark 钩子 |
| game-resources/Payload/hortor/load-manifest.js | 重写 | 单请求 8s 超时、JSON 5s、HTTP 非 2xx 抛错、每 CDN 2 次、全 CDN 失败降级内置 settings、bundleVers/版本字段校验、版本不匹配视为无效 |
| game-resources/Payload/hortor/sdk.js | 外科补丁 | _() 原生请求加超时（普通 10s / game-init 20s+10s 警告）、超时清理 promiseList 队列、防重复回调、HSDK_REQUEST_SENT / HSDK_NATIVE_RESPONSE / HSDK_REQUEST_TIMEOUT 事件；保留原 action 与 meta.errCode 逻辑 |
| game-resources/Payload/hortor/env.js | 修改 | APP_VERSION 0.1.77→0.1.78；新增 PVT_BUILD=B01 |
| resources/game/index.6f563.js | 外科补丁 | GameStartUI open 前埋 __pvtBootMark("game-start-ui-open")（live 与仓库同步） |
| server/http-server.js | 外科补丁 | /bootlog 增强：name/detail(600)/id/v/sid 解析、IP 频控 600/min、data/bootlog-YYYY-MM-DD.log 落盘(5MB 轮转)、结构化访问日志；manifest 别名新增 0.1.78（与 0.1.77 同：66 项、无 internal） |

## 二、启动链路流程图（0.1.78）

BOOT_DIAG_READY → BOOT_START → SYSTEM_INIT → CC_IMPORT → APPLICATION_INIT
→ [引擎探针: assetManager.loadBundle / director 场景事件 / 登录UI轮询]
→ HSDK_LOAD → onPostBaseInitDelegate(注册) → HSDK_INIT_START
→ HSDK.init(game-init 10s WARN / 20s TIMEOUT+失败) →(默认 reject 终止并落 BOOT_ERROR)
→ APPLICATION_START → application.start() → 场景: SCENE_LOAD_START/ENTER
→ Bundle: BUNDLE_REQUEST/RESPONSE/DOWNLOAD_SUCCESS|FAILED/PARSE_SUCCESS + BUNDLE_INIT_*
→ 游戏状态机: GAME:game-manifest-start/ok → network-ready → login-authuser → game-start-ui-open
→ GAME:game-login-ok → LOGIN_UI_VISIBLE(轮询命中) → BOOT_DONE

失败路径：任一阶段异常 → BootDiagnostics.error(STAGE_ERROR) 含堆栈 → /bootlog 上报
→ 最后一个成功阶段 + 第一个失败阶段均可从服务端 data/bootlog-*.log 直接读出。

## 三、服务端配合（已部署 live :8443）

- GET /bootlog?ev=stage&name=&detail=&t=&id=&v=&sid= → 200 {ok:true}；落盘 data/bootlog-<date>.log；IP 频控。
- GET /ios/manifest/ios/0.1.78.json 与 0.1.77 同响应（66 项、删 internal）。
- 验证记录：重启后 M78=200(66 项无 internal)、bootlog 落盘字段齐全、频控生效。

## 四、验收测试结论（服务端/沙箱侧）

- Manifest 矩阵（tools/boot78-selftest.js）：ok/404×4/超时×4/错误载荷/缺 bundleVers/版本不匹配 全部符合预期（降级返回 null 且不抛）。
- HSDK 桥接：原生无响应 10.01s 拒绝 + 队列清空 + SENT/TIMEOUT 事件；有响应 301ms 正常 resolve。
- Bundle 审计（tools/boot78-audit.js）：manifest 66 键 vs 内置 settings 差异 0；132 个 config/index HEAD 全部 200。
- 真机矩阵（Manifest404/HSDK 无响应/Bundle404/场景失败/UI 初始化失败/日志不可用）需装机执行，预期日志序列见 BOOT78-TEST-REPORT.md。

## 五、禁止事项遵守

未删 HSDK；未伪造 game-init 成功；超时默认不放行（仅诊断开关降级）；原始场景/资源版本未动；网络上报全部 catch 静默、不阻塞启动；基线备份于 /root/yqzd-deploy-backups/boot78-20261218085218/。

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
