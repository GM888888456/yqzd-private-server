# B03 诊断主包 6585b：定位启动场景卡点（服务端热更新，无需重装）

时间：2026-12-18 20:35（UTC+8）。B03 客户端不变（IPA 仍为 B03）；只把服务端 `resources/main` 的主包版本从 6585a 切到 6585b，manifest 的 main 改为 6585b。

## 背景（B03 真机 12:25:13–12:25:33 服务端日志）

- manifest(0.1.77, gzip) → main config/index(gzip) → resources config/index(gzip) → main 全部 import/native 资源 → `resources/import/0d/0d901a6c7.b21e1.json`(gzip 419KB) 全部 200。
- 之后 40 秒内**无任何请求**（没有 game bundle，也没有任何平台/HSDK 请求）。
- 说明资源加载已经走通；卡点在 launcher 场景加载后/启动状态机。官方 launcher: PlatformInit → PlatformLogin(weakLogin/user-visitorlogin) → CheckSwitch(getSwitchData) → LoadGameScene(game bundle)。
- 旧会话已有 fakeonline 补丁记录（A waitForNetworkReady 恒过 / B getNetworkType 恒 LAN / C weakLogin 假成功 / D HSDK.init / E getLoginInfo），其中 A/B 正是针对 `cc.sys.getNetworkType()===0` 时 `waitForNetworkReady` 循环 300×500ms=150s；fakeonline 在 build16 被回退，B03 恢复官方主包后该等待重新生效。另 native cave（build9-13）会把 `pushLoginVCisOutOPen` 换成账号密码弹窗。

## 6585b 改动（只在官方主包上插入阶段上报，不改业务逻辑；仅等待网络改为直接通过）

- 顶部注入 `__pvtStage(name, detail)`：`fetch(APP_SERVER + /bootlog?ev=stage&name=...&detail=...&v=B03DIAG&sid=...)`，带防递归保护、最多 300 条、对象 JSON 序列化。并挂 window error / unhandledrejection / console.error / console.warn 上报。
- 事件：MAIN_BUNDLE_START、LAUNCHER_ONLOAD、NETWORK_TYPE（含 cc.sys.getNetworkType() 与 jsb.device.getNetworkType() 原值）、PLATFORM_INIT_ENTER/NET_OK/DONE、PLATFORM_BASE_INIT_START/OK/FAIL、PLATFORM_LOGIN_ENTER/NET_OK/CALL/OK/FAIL、WEAKLOGIN_TRY/OK/ERR/DONE、GET_LOGIN_INFO(_ERR)、GET_PLATFORM_LOGIN_INFO(_ERR)、SWITCHES_ENTER、SWITCH_INIT_CALL/DONE、SWITCHES_DONE、GAME_SCENE_ENTER/LOADED、WIN_ERROR、UNHANDLED_REJECTION、CONSOLE_ERROR/WARN。
- `waitForNetworkReady` 改为直接通过（保留 NETWORK_TYPE 上报），避免 150s 等待。
- 文件：`resources/main/index.6585b.js`（官方 6585a + 注入）、`cc.config.6585b.json`（6585a config 副本）；manifest 的 main 6585a→6585b。旧 6585a 保留。

## 验证

- `node --check` 通过；gzip 下发 46,186B；index 内含 13 处 __pvtStage。
- manifest 0.1.77/0.1.78 → main=6585b；`/bootlog` 落盘正常（data/bootlog-YYYY-MM-DD.log）。
- 服务端重启后监听 0.0.0.0:8443（pid 2834598），访问日志继续写 data/server.log。

## 判读（重启 B03 后）

- 有 MAIN_BUNDLE_START + LAUNCHER_ONLOAD：主包已执行、launcher 场景已加载；看后续 NETWORK_TYPE / PLATFORM_INIT / PLATFORM_LOGIN / WEAKLOGIN 到哪一步。
- 只有 MAIN_BUNDLE_START、无 LAUNCHER_ONLOAD：卡在 launcher 场景/资源（看 CONSOLE_ERROR/WARN、UNHANDLED_REJECTION、WIN_ERROR）。
- WEAKLOGIN_TRY 后无 OK/ERR：原生 `user-visitorlogin` 无响应；WEAKLOGIN_ERR 连续 5 次：原生存登录失败（应出现 cave 账号密码弹窗或登录失败提示）。
- 到达 GAME_SCENE_ENTER/LOADED 后应出现 game bundle 请求。

## 后续

- 若 NETWORK_TYPE 显示原始网络类型为 0 且绕过等待后流程继续：保留 A/B 的最小修正（仅网络门），不恢复 fakeonline 的 C/D/E 假登录。
- 若卡在 weakLogin 原生：按 build9-13 cave 契约核查弹窗/原生返回；必要时修复原生或改为服务端/JS 可控登录入口。
- 若卡在 game bundle/场景：继续按服务端日志定位。
