# 6585b → 6585c 诊断演进（B03 客户端不变）

## 6585b 真机结果（2026-12-18 13:08 UTC，sid=smxt07ps2）

- 请求：manifest 0.1.77 → main/cc.config.6585b.json → main/index.6585b.js（其余资源已缓存，无请求属正常）。
- bootlog：MAIN_BUNDLE_START 1 条 + CONSOLE_WARN 40 条（[platform]×8 + getReportUrl×32，APM 报 https://platform-apm-test.hortorgames.com），13:08:28.27 之后无任何事件；无 LAUNCHER_ONLOAD / NETWORK_TYPE / PLATFORM_*。
- 说明：13:08 时主包已执行，但 launcher 的 onLoad 未到达或后续 fetch 未发出；console.warn 风暴来自 sdk.js APM（getReportUrl 每次报告都 warn），6585b 把它逐条转成 bootlog，干扰判读。

## 6585c 调整

- 移除 console.warn 逐条上报（过滤 getReportUrl/[platform]，避免 APM 风暴）；保留 console.error（过滤 getReportUrl）。
- 新增 1.5s 心跳（最多 200 次）：HB{n, stage(最后阶段), scene}，用于区分 JS 线程存活/冻结。
- 新增 LAUNCHER_MODULE_EXEC、LAUNCHER_ONENABLE、cc 场景事件（SCENE_BEFORE_LAUNCH/SCENE_AFTER_LAUNCH）、GAME_INITED/ENGINE_INITED、CC_IMPORT_ERR、CC_HOOK_ERR。
- 保留全部状态机标记与 waitForNetworkReady 直接通过 + NETWORK_TYPE 上报。
- 版本：main 6585b→6585c；cc.config.6585c.json（6585a 副本）、index.6585c.js（162,233B，gzip 46,648B）。
- 部署：live 重启 pid 2853992；manifest 0.1.77 main=6585c。

## 判读

- 有 HB 但无 LAUNCHER_MODULE_EXEC：主包脚本已加载，但 launcher 模块未实例化（场景/资源加载阶段）。
- 有 LAUNCHER_MODULE_EXEC 无 LAUNCHER_ONLOAD：场景脚本实例化执行，但组件 onLoad 未到（场景加载/实例化卡住或报错，看 CONSOLE_ERROR/SCENE_*/UNHANDLED）。
- 有 LAUNCHER_ONLOAD 无 PLATFORM_INIT_ENTER：状态机未启动（cc.director/game 状态；看 SCENE_AFTER_LAUNCH/HB.scene）。
- 有 PLATFORM_INIT_ENTER：继续看 NETWORK_TYPE / PLATFORM_BASE_INIT_OK / PLATFORM_LOGIN_CALL / WEAKLOGIN_* / SWITCH_* / GAME_SCENE_*。
- HB 在某一时刻停止：JS 线程被阻塞/崩溃（或 app 被关闭）。
