# 0.1.78 B03：改用官方客户端 + 仅地址指向私服

时间：2026-12-18 19:45（UTC+8）。基线：官方 v1.0.16 瘦客户端（首版私服构建 yqzd_pvt_v1.0.16.ipa 保留官方原版 JS）+ b81 原生地址/可达性补丁。

## 1. 为什么换官方客户端

B02 真机日志（sid=smxswizvt，11:25:14 启动）给出明确证据：
- HSDK 15.4s 返回 game-init errCode=0；manifest 0.25s 成功（66 项）。
- internal bundle 本地加载成功（18ms）。
- resources 的 cc.config.4dec6.json（387,490 B）任务已创建（11:25:30.462），**直到 10 秒后用户退出都没有下载完成**；服务端无 finish 日志。
- 同时创建的 main 任务：1.8KB config 正常，159KB index 耗时 6.3s（客户端创建任务到服务端收到请求 2.9s）。
- 实测链路约 25–50KB/s；而我们的服务端下发的是**未压缩原文**。

对照官方：
- 官方 CDN 对 JSON/JS 全部 `content-encoding: gzip` + `vary: Accept-Encoding`。
- gzip 后：resources config 387,490→122,708B（3.2x）、main index 159,273→45,140B（3.5x）、game index 9,955,017→2,376,848B（4.2x）、manifest 2932→770B。
- 所以客户端在慢链路上要等 387KB config + 9.9MB game 脚本 + 其余资源，表现为长时间停在 Logo；再叠加我们之前对 main/sdk/manifest/adapter 的定制，变量过多。

结论：停止定制客户端启动链，改用官方原版 JS（只改地址）；服务端对齐官方 gzip；同时把此前被改写的远端 bundle 恢复为官方文件。

## 2. 客户端 B03（官方原版 JS，仅地址指向私服）

- 基座：b81_fix IPA 的 native/engine/internal/资源（含 AppSDK 平台 URL→私服 F1、可达性 F3；这些是"地址指向私服/防可达性弹窗"的 native 补丁）。
- 覆盖为官方原版文件（与首版 yqzd_pvt_v1.0.16.ipa 逐字节一致，md5 已核对）：
  - main.js（2265B，官方启动顺序：polyfill→env→load-manifest→SystemJS→application→cc→adapter→sdk→onPostBaseInitDelegate→HSDK.init→application.start）
  - hortor/env.js（2105B，官方值；APP_VERSION=0.1.77，APP_CDN/CDNS/SERVER/AUDIT=http://103.149.93.127:8443）
  - hortor/load-manifest.js（1669B 官方）
  - hortor/sdk.js（63595B 官方）
  - hortor/polyfill.js、application.4f911.js、jsb-adapter/engine-adapter.js（官方 1.1）、web-adapter.js、src/settings.674c3.json（assets.server=http://103.149.93.127:8443/ios/）
- 不含：boot-diagnostics、BOOT_STALL 看门狗、自定义 loadBundle 包装、自定义 manifest 校验、自定义 SDK 超时、adapter 改动（均已移除）。
- Info.plist：CFBundleIdentifier=com.hortor.yqzd.pvt，CFBundleShortVersionString=0.1.78，CFBundleVersion=3。
- 产物：/root/yqzd-b03-release/yqzd_pvt_v0.1.78_b03.ipa（38,890,071 B，未签名）
- SHA-256：40550faae0821ca39ff80b6a7fb80c5162d8ecb476b855cc2de26c22d652a530

## 3. 服务端 B03

1. **gzip 下发（核心）**：/ios/remote 下 .json/.js/.mjs/.plist/.txt/.xml/.atlas/.skel 等文本，以及 manifest，按 Accept-Encoding 返回 gzip；响应头 `Content-Encoding: gzip` + `Vary: Accept-Encoding`；压缩结果按 path+size+mtime 缓存（最多 24 条）；二进制资源不压缩。访问日志追加 `enc=gzip ae=...` 便于确认客户端是否请求 gzip。
2. **恢复官方远端 bundle**：
   - resources/main/index.6585a.js ← 官方 CDN 158,791B（md5 f1f30bca17056163cd4e0c2df8ca20db；去掉之前的 state-machine 改写/__pvtSM/内联）
   - resources/game/index.6f563.js ← 官方 CDN 9,955,017B（md5 7ea9dbe3ca02d30042bb536a6670c0cd；去掉 21 处 __pvtBootMark）
   - 删除远端 main/o4e-core.mjs、game/o4e-core.mjs（官方解析规则：./o4e-core.mjs → chunks:///_virtual/o4e-core.mjs，由客户端内置 src/chunks/bundle.d7717.js 预注册，零网络请求，见 O4E-RESOLVER-ROUTE.md）
   - 保留：resources/cc.config.4dec6.json（387,490B 旧闭包）、game/cc.config.6f563.json（701B 旧结构）、manifest 66 项（main=6585a/resources=4dec6/game=6f563，无 internal）。这些与官方 v1.0.16 内置 settings 匹配（A60 已核对闭包）。
3. 保留 keepAliveTimeout=65s / headersTimeout=70s。
4. 官方客户端不带 bootlog；服务端访问日志（data/server.log）仍逐条记录 manifest/remote 请求与 gzip 情况。

## 4. 验证记录

- B03 IPA 内 9 个 JS/配置与官方首版逐字节一致（SAME_OFFICIAL）；无 boot-diagnostics。
- 服务端模拟官方请求序列（Accept-Encoding: gzip）全部 200：
  - manifest 0.1.77 → 770B gzip（解压后 66 项、无 internal）
  - resources config → 122,708B gzip（解压 md5 = 本地 edb194d3…）
  - resources index → 306B gzip
  - main config → 886B gzip；main index → 45,140B gzip
  - game config → 460B gzip；game index → 2,376,848B gzip（解压 md5 = 官方 7ea9dbe3…）
- 不带 Accept-Encoding 时回退明文（387,490B），兼容不支持 gzip 的客户端。
- 官方客户端代码路径不变：loadManifest→main delegate 覆盖 remoteBundles/bundleVers（66/66）→ internal 本地 → resources/main 预加载 → launchScene；无自定义超时/降级/看门狗。

## 5. 装机与判读

- 覆盖安装 B03 即可；官方 adapter cache 版本 1.1 与此前 1.3/1.4 不同，会首次自动清空 gamecaches，不会复用旧补丁脚本缓存。
- 观察 data/server.log：
  - 正常：manifest 0.1.77 → main config/index、resources config/index、launch 资源、game config/index，均为 200，且带 `enc=gzip`（若 ae 为空则不压缩，需另行处理）。
  - 若停在某个 URL：最后一条 remote 请求即卡点；若有 404/5xx 或 gzip 未生效可直接定位。
- 注意：本版不再有 /bootlog 阶段上报（按"官方客户端"要求移除）；如需诊断，先看服务端访问日志，必要时再加最小化日志。

## 6. 已知取舍

- 保留 b81 的 native 补丁（AppSDK 平台 URL→私服、可达性三函数、bundleID/版本），否则平台登录门仍指官方（已失效）。
- 远端 main/game 脚本恢复官方旧版本（6585a/6f563），与本地 resources 旧闭包及 manifest 一致；如后续改用官方当前版本（resources ddde7/main 8ca0e 等），需整体更新资源闭包与 manifest，不能只改版本号。
- resources config 仍是 387KB（gzip 123KB）；若设备链路极慢，首次进入登录前仍需下载 game 等 bundle（gzip 后约 2.4MB），属官方正常流程。
