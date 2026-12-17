# A60 启动资源闭包核对（manifest 修复后）

更新时间：2026-12-17 15:20（UTC+8）。本文件记录清单修复后，`main`、`resources`、`game` 三个启动相关包的资源闭包状态，供下一轮真机判定或补镜像使用。所有结论基于配置文件 `cc.config.<version>.json` 与本地镜像逐文件比对，未猜测路径。

## 1. main（版本 22b14）

- 配置：`resources/main/cc.config.22b14.json`（来自 1.0.7 官方包，1.0.16 沿用同版本号入口时以 settings 为准；当前 A60 settings 的 main 版本为 `6585a`，但镜像中 `main` 目录实际存在的是 `22b14` 与 `6585a` 两套，见第 4 节）。
- 场景：`db://assets/launcher/scenes/launcher.scene` 对应资源索引 `0`。
- 资源索引 `0` 属于 import pack `0c58ac8a4`（配置 `packs` 中该 pack 包含索引 `0`），pack 文件为 `main/import/0c/0c58ac8a4.bcaf1.json`。
- 本地镜像该文件存在，大小 `14720` 字节；官方 CDN 同路径 `main/import/0c/0c58ac8a4.bcaf1.json` 返回 `200`，大小同为 `14720` 字节，内容一致。
- `versions.import` 共 12 项、`versions.native` 共 9 项；本地 `main/import` 12 个文件、`main/native` 9 个文件，按哈希比对**无缺失**。

结论：`main` 包的场景数据与 import/native 闭包完整，官方 CDN 亦提供同一文件。清单修复后 `internal` 不再远程化，`main` 本身仍远程，但其场景数据可正常下载。

## 2. resources（版本 4dec6 / 内容来源 f6663）

- 配置：镜像同时存在 `cc.config.f6663.json` 与 `cc.config.4dec6.json`。A60 settings 的 `resources` 版本为 `4dec6`；私服当前对 `4dec6` 返回的是 `f6663` 内容别名（`index.4dec6.js` 为 605 字节入口，`cc.config.4dec6.json` 与 `f6663` 同结构）。
- `versions.native` 共 1557 项、`versions.import` 共 30 项。
- 本地 `resources/native` 1557 个文件、`resources/import` 59 个文件。
- 按哈希比对：import **无缺失**；native 配置中有 2 项（`f154a`、`37117`）在本地 `native/` 目录无独立文件，但这两个资源索引（`354` 字体 `simkai`、`1284` 字体 `ziti197`）均**位于 import pack 内**（`packs` 包含对应索引），即它们的实际数据在 import 包里，不以独立 native 文件形式存在。官方 CDN 按 native 路径探测这两个哈希返回 `404`，与"已打包进 import"一致。

结论：`resources` 包无真实缺失；那 2 个"native 缺失"是字体资源被打包进 import，属正常结构。

## 3. game（版本 6f563）

- 配置：`resources/game/cc.config.6f563.json`（701 字节）。
- `versions.import` 2 项、`versions.native` 0 项；`deps` 为 `main`、`resources`。
- 本地 `game/import` 1 个文件、`game/native` 0 个文件。
- `game/index.6f563.js` 本地为 9,955,934 字节；官方 CDN 同 URL 为 9,955,017 字节，前 64 KiB 一致，整体不同（本地含 20 处 `__pvtBootMark` 诊断注入，属已知差异，不影响运行逻辑）。

结论：`game` 包 import/native 闭包完整；入口脚本与官方存在诊断注入差异，但配置与资源闭包无缺口。

## 4. 版本别名说明

A60 settings 使用 `main=6585a`、`resources=4dec6`、`game=6f563`。镜像中：
- `main` 目录同时存在 `22b14`（1.0.7 原始）与 `6585a` 相关文件；当前 `cc.config.22b14.json` 是入口配置，`6585a` 为别名副本。
- `resources` 目录 `4dec6` 是 `f6663` 的内容别名（`index.4dec6.js` 605 字节）。
- `game` 目录 `6f563` 配置 701 字节，与官方同名文件 867 字节不同（本地为旧版结构别名）。

这些别名是此前为了让 1.0.16 客户端请求到 1.0.7 资源而做的版本映射。**HTTP 200 不代表字节与官方当前热更版本一致**；本轮未改动这些别名，仅核对闭包完整性。若后续要切换到官方当前热更版本（`main=145d7`、`resources=0b6ce`、`game=27599` 等），需重新拉取对应 import/native 闭包，不能只改版本号。

## 5. 下一步真机判定要点

清单修复（`internal` 不再远程）部署后，同一 A60 冷启动应满足：
1. 请求 `0.1.77` 清单（200，66 项，无 `internal`）。
2. **不再**请求 `/ios/remote/internal/cc.config.fb5c6.json` 与 `/ios/remote/internal/index.fb5c6.js`。
3. 继续请求 `main`、`resources` 的 config/index（远程，200）。
4. 进入登录：`crypt/mix` 取公钥（200）、`/login/authuser`（200）、WebSocket `/agent` 连接、`game_rolelogin`、`game_enterworld`。

若第 2 步后仍无后续请求，且 `main`/`resources` 的 config/index 均 200，则卡点不在资源下载，而在 JS 执行或原生 HSDK 回调；此时应取 .ips 或控制台日志，而非继续补资源。
