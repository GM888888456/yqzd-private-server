# 0.1.78 B02：卡 Logo 复现证据与下载链诊断修复

更新时间：2026-12-18 18:00（UTC+8）。基线 0.1.77（b81_fix 客户端线），B02 为 0.1.78 新工程第 2 个构建。

产物：/root/yqzd-b02-release/yqzd_pvt_v0.1.78_b02.ipa（38,897,075 B，CFBundleVersion=2）
SHA-256：5b995f0f083d8330e276258e58598608ef7fa74c54ae525c3058fff42df4957b
Release：pvt-v0.1.78-b02（资产 900451116）；全能签源已切 B02。

## 1. 真机证据链（服务端 bootlog + access）

| 时间(UTC) | 客户端 | 最后请求/阶段 | 说明 |
|---|---|---|---|
| 12-17 09:33 | 0.1.77 旧包 | main config/index → resources config → **resources/index.4dec6.js** → main 资源 10 个 → 停止 | 唯一一次越过 resources bundle |
| 12-18 08:36 | b81（A66） | manifest → main config/index → resources config → **无后续** | 卡在 resources 配置之后 |
| 12-18 09:06 | rev1 | HSDK 15s 成功 → MANIFEST_OK → BUNDLE_INIT_START → BOOT_ERROR（loadBundle 回调模式 .then 崩溃） | 我们的包装器 bug，rev2 修复 |
| 12-18 09:13 | rev2 | main 命中缓存（BUNDLE_INIT_SUCCESS 37ms）；resources START 后 7.3s 请求 config 200；**再无 resources/index.4dec6.js 请求** | 当前卡点 |

关键事实：**0.1.77 b81 与 rev2 都停在 resources config 之后，均没有请求 resources/index.4dec6.js**；不是 0.1.78 引入。
rev2 的 detail 全部是 [object Object]（report 未序列化对象），无法区分 3 个 BUNDLE 分别是谁——B02 已修。

## 2. 引擎/适配器下载链（Cocos 3.8.5 + 本包 jsb-adapter）

1. game.init → onPostBaseInitDelegate（manifest 覆盖 settings）→ assetManager.init → loadBuiltinAssets(internal) → **_loadProjectBundles(resources, main)** → game.run()。
2. JSB 下 bundle 下载由 jsb-adapter/engine-adapter.js 接管：
   - downloadBundle：先 downloadJson(<url>/cc.config.<ver>.json)，成功且 hasPreloadScript 时，再 downloadScript(<url>/index.<ver>.js)，两者都完成才 onComplete。
   - downloadScript：走 download() → 命中缓存则直接 globalThis.require(缓存路径)，否则原生 jsb.Downloader 下载到 Documents/gamecaches/<bundle>/ 后 require。
   - 任一步抛错/回调丢失：原实现**无 try/catch、无超时兜底**，Promise 永远不结束 → _loadProjectBundles 永不 resolve → 引擎不进入 launchScene → 永远厂商 Logo。
3. 因此 resources config 之后无 index 请求，只可能是：① 缓存命中但 require 失败；② 原生下载回调丢失（onSuccess 的 requestURL 与登记键不匹配或 createDownloadTask 未发出）；③ config 下载/回调未真正完成。B02 对三者全部加事件与兜底。

## 3. B02 改动

### 3.1 jsb-adapter/engine-adapter.js（核心）
- 诊断事件：BUNDLE_DL_CONFIG_START/OK/FAIL、BUNDLE_DL_SCRIPT_START/OK/FAIL、ASSET_SCRIPT_START/OK/RETRY/REQUIRE、ASSET_DL_MODE（local/cache/network）、ASSET_DL_START/OK/FAIL、ASSET_CACHE_MISSING/FAILED、DL_OK/FAIL/ORPHAN_SUCCESS/ORPHAN_ERROR/DUPLICATE/CREATE_TASK；全部带 bundle 名、URL、耗时、错误堆栈。
- 缓存版本 1.1 → 1.4：首次启动强制清空 gamecaches（排除历史坏缓存/半截文件）。
- 缓存命中前校验文件存在（jsb.fileUtils.isFileExist）；文件缺失自动移出缓存并改走网络。
- downloadScript 的 require() 包 try/catch：失败则移除缓存、以 reload:true 重下一次并重试一次；仍失败把错误上抛（不再静默悬挂）。
- download() 所有 func 调用包 try/catch，同步异常转成 onComplete(err) 并上报。
- downloadFile：同 URL 重复登记改为链式回调（原实现第二次覆盖第一次，首次 onComplete 永久丢失）；createDownloadTask 同步异常转为失败回调。
- 原生回调增加孤儿检测：DL_ORPHAN_SUCCESS/ERROR 直接暴露 requestURL 键不匹配。

### 3.2 hortor/boot-diagnostics.js
- serializeDetail()：对象 detail 以 JSON 上报（修掉 [object Object]），截断 900 字符；state.build 默认 B02。

### 3.3 main.js
- 恢复 b81 的 remoteBundles.filter(b !== "internal")。
- ASSET_STATE 修正 bundles 枚举（assetManager.bundles 是 Cache，需 forEach/_map）。
- BOOT_STALL：15/30/45s 未完成 application.start() 时上报当前阶段、已加载 bundles、场景名——即使完全无请求也能定位卡点。
- 保留：阶段化 boot、onPostBaseInitDelegate、BUNDLE_INIT_* 包装、HSDK 超时策略。

### 3.4 server/index.js
- keepAliveTimeout=65s, headersTimeout=70s, requestTimeout=0, timeout=0：启动期 5–10s 请求间隔不再因 Node 默认 5s keep-alive 关闭导致原生下载器复用半关闭连接。

## 4. 装机后如何判读（sid 过滤）

- BUNDLE_DL_CONFIG_OK{bundle:resources} 后无 BUNDLE_DL_SCRIPT_START → 卡在 config 回调（看 ASSET_DL_OK/异常）。
- 有 ASSET_SCRIPT_START + ASSET_DL_MODE:cache + ASSET_SCRIPT_REQUIRE_ERROR → 缓存/require 问题，B02 自动重下重试；仍失败看堆栈。
- ASSET_DL_START 后既无 ASSET_DL_OK 也无 DL_FAIL，但有 BOOT_STALL → 原生下载回调丢失（看 DL_ORPHAN_*）。
- BOOT_STALL{bundles:"internal,main"} 且无 resources → resources 下载未完成；bundles:"internal,resources,main" 则三者已加载、卡在后续 scene/preload。
- 场景未进入看 SCENE_*；进入后看 ASSET_STATE.scene 与 GAME:*。

## 5. B02 自检

- 5 个文件 node --check 全过；IPA 内文件与仓库 md5 一致。
- boot-diagnostics detail 序列化 vm 测试 PASS（对象→JSON、字符串原样、错误带堆栈）。
- Manifest/HSDK 自检矩阵重跑 PASS（tools/boot78-selftest.js）。
- Bundle 审计 132 文件 HEAD 200（tools/boot78-audit.js）。
- live :8443 已带 keep-alive 重启；/bootlog 落盘正常。
