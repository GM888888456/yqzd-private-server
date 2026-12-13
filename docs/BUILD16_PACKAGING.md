# build16 正式可玩版打包流水线 — 遗弃之地 1.16 A1

> 状态：**流水线就绪，未产 IPA**（待 b15 诊断 IPA 真机定位 SIGKILL 根因 + A1/A2 修复闭环后触发）。
> 建立：2026-12-13，分支 `chore/build16-packaging-pipeline`（基线 main=712368a）。
> 命名规范（用户定）：build16 正式可玩版 = **遗弃之地 1.16 A1**，替代 "build16" 旧称。
> 版本标识：CFBundleShortVersionString=1.0.16，CFBundleVersion=**16**，BundleID=`com.hortor.yqzd.pvt`。

## 1. 流水线组成

| 组件 | 文件 | 来源 |
|---|---|---|
| 打包脚本 | `tools/build_b16_release_ipa.sh` | 基于 `tools/build_b15_diagnostic_ipa.sh`（约 90% 复用），按 R1–R6 调整 |
| CI workflow | `.github/workflows/build-b16-release-ipa.yml` | 复制 `build-b15-diagnostic-ipa.yml`，5 处调整（见 §2） |
| CI 语法/测试 | `.github/workflows/node-checks.yml` | 诊断版 + `release/**` 分支模式 + 诊断专属步骤条件化（见 §8.3） |
| 本文档 | `docs/BUILD16_PACKAGING.md` | 操作规程 + 回滚基线 + 重签流程 + 依赖缺口 |

**产物**：`dist/yqzd_pvt_v1.0.16_b16.ipa`（未签名）+ 同名 `.sha256` sidecar。
**artifact 名**：`yqzd-b16-release-unsigned`（retention 90 天；备选方案=发 GitHub release，需 `contents: write`，未启用）。

### 脚本与诊断版的差异（R1–R6 处置对照）

| # | 处置 | 位置 | 脚本/流水线中的落实 |
|---|---|---|---|
| R1 | main.js 15 处 `__pvtBootMark` 标记（1 定义 + 14 调用）→ 回退 git main 版 | IPA 内 `Payload/mousegame-mobile.app/main.js` | 脚本**不复制**诊断 main.js；三重守卫：构建分支提交版 cmp IPA 版、cmp origin/main、双方 0 标记断言（任一失败即拒绝打包） |
| R2 | 线上 `resources/game/index.6f563.js` 20 处标记（19 静态 + 1 动态 role-login-response-ok/error）→ `git show main:` 覆盖 | **服务端下发资源，不在 IPA 内** | 发布时操作步骤（§7 第 5 步），**必须晚于真机诊断**（诊断 IPA 的阶段 14–30 依赖它）；脚本不处理 |
| R3 | `/debug/boot` 端点保留休眠（决策点 A） | `server/http-server.js` L139–149 | 服务端代码保留（诊断栈分支内），build16 客户端无任何调用方；端点仍可 curl 手动探针 |
| R4 | access 日志 bytes/type 保留 | `server/http-server.js` L126 | 随诊断栈分支保留，无需动作 |
| R5 | 诊断工具留仓库、不进包 | `tools/patch_boot_diagnostics.py`、`tools/audit-startup-resources.js` 等 | IPA 仅打包 b14 release 的 Payload；工具文件天然不进包（脚本只操作 Payload） |
| R6 | 持久化修复 + ack 全保留 | `server/state.js`、`server/index.js`（persistRole/persistSessions、`ack: frame.seq \|\| 0`） | 纯服务端，已部署（§9）；注意 ack 实验改动自 main 基线即存在（main L107），非新增变量 |

### 范围边界

- **含**：D1+C1+C2 + 持久化服务器侧修复（PR #1/#3/#4 栈，CI success，已部署 VPS，§9）——但它们是**服务端**内容，build16 IPA 是纯客户端包，二者配套发布、互不打包。
- **不含**：A1/A2 SIGKILL 修复（待真机诊断确认根因；未确认不入 build16）。若诊断结论需要改原生二进制 → 依赖缺口 §8.1。

## 2. workflow 5 处调整（对照诊断版）

1. **触发分支**：`fix/build15-persistence-diagnostics` → `release/b16-playable`（paths 过滤同构：main.js / 脚本 / workflow 自身）。
2. **输出名 / CFBundleVersion=16 / artifact 名**：脚本输出 `yqzd_pvt_v1.0.16_b16.ipa`、plist 写 16；artifact `yqzd-b16-release-unsigned`。
3. **main.js 守卫**：诊断版 cmp `origin/main`（因诊断分支 main.js 被打了标记）→ build16 版 **cmp 构建分支提交版**（`$ROOT/game-resources/Payload/main.js`），另加 0 标记断言 + origin/main cmp 作基线正确性守卫。
4. **retention**：14 天 → **90 天**（备选：发 release，需 contents:write，未启用）。
5. **node-checks 分支模式补 `release/**`**（并条件化诊断专属步骤，见 §8.3）。

## 3. 切出 release/b16-playable（发布时执行）

```bash
# 前置：A1/A2 诊断闭环；若 A1/A2 为 JS 级修复，先合入 main（客户端 JS 修复必须先落 main 再打包）
git fetch origin
git checkout -b release/b16-playable origin/main
git merge origin/chore/build16-packaging-pipeline   # 带入 workflow + 脚本 + node-checks + 本文档
# 若诊断结论含二进制 patch：先完成 patch_build16 管道（§8.1）再合并
git push -u origin release/b16-playable             # 推送即触发首次 CI 打包（paths 过滤命中）
```

- 推送后 CI：`build-b16-release-ipa.yml` 打包 → artifact `yqzd-b16-release-unsigned`（90 天）；`node-checks.yml`（release/** 模式）语法/测试。
- 首次推送必然触发打包（workflow 文件本身在 paths 内）——**这是预期行为**：推送 release 分支 = 宣布进入正式发布窗口。若只想预检不产包，用 `workflow_dispatch` 前先确认分支未推送，或临时移除 workflow 文件的 paths 自触发。
- 本地已备演练分支 `release/b16-playable`（main + 流水线提交，**未推送**），脚本已在该分支内容上完整演练（§4 证据）。

## 4. 完整性验证 8 项

| # | 项 | 执行方 | 落实 |
|---|---|---|---|
| 1 | `unzip -t` 归档完整性 | 脚本自动 | 打包后对最终 IPA 执行 |
| 2 | plist 断言（BundleID/ShortVersion/**版本 16**/可执行名） | 脚本自动 | 从最终 artifact 回读 Info.plist 断言（非仅工作副本） |
| 3 | main.js 与构建分支提交版 cmp | 脚本自动 | R1 三重守卫（分支提交版 / origin/main / 0 标记） |
| 4 | 无客户端修复时二进制与 b14 逐字节 cmp | 脚本自动 | 全树 sha256 diff 审计：仅允许 Info.plist 变更 + 签名残留剥离；`mousegame-mobile` 原生二进制与 main.js 必须逐字节一致，否则拒绝 |
| 5 | 未签名确认 | 脚本自动 | artifact 清单 grep `_CodeSignature`/`embedded.mobileprovision` 必须为空 |
| 6 | `node --check` | 脚本（有 node 时）+ CI node-checks（权威） | 最终包内 main.js 语法；CI 在 release/** 上跑全量 |
| 7 | sha256 + 本地归档 | 脚本自动 | `sha256sum` 输出 + `$OUTPUT.sha256` sidecar；CI artifact 90 天；本地归档规程见 §5 |
| 8 | 用户重签后真机安装 | **用户**（子代理不可完成） | §6 重签流程 + §7 第 7–8 步；不伪造真机结果 |

### 4.1 流水线演练证据（2026-12-13，release/b16-playable 分支内容，隔离克隆执行）

- **正向演练**：脚本全绿通过——b14 sha256 pin OK；基线身份 OK（com.hortor.yqzd.pvt/1.0.16/14）；R1 守卫 OK（0 标记、与 origin/main 及 IPA 一致）；CFBundleVersion→16；**diff 审计：changed=仅 Info.plist，removed=4（全部为签名残留 CodeResources），added=0，原生二进制+main.js 与 build14 逐字节一致**；zip 完整性 OK；终包 plist 断言 OK（1.0.16/**16**）；未签名确认 OK；node --check OK。演练产物 sha256 `e451e8b690ed9198b4dc7d500ea627b903b38ed06031f89151e375e7a041644f`（347 文件 = b14 351 − 4 签名残留）。**演练 IPA 已按"不产 IPA"要求删除**，仅留校验记录；正式 sha256 以 CI 产出为准（zip 时间戳不同则字节不同）。
- **独立复核**（不经脚本自检）：解包后二进制/main.js 与 b14 `cmp` 逐字节一致；main.js 0 标记；plist 断言通过；签名残留 0；`unzip -t` OK。
- **负向演练（判别性）**：将诊断版 main.js（15 处标记，即 §8.2 "PR #1 未回退合入"场景）置于 release 分支后执行脚本 → **拒绝打包（exit 1），无产物**（"committed main.js differs from origin/main"）。守卫真实咬合，非纸面装饰。
- 演练中发现并修复 1 个脚本 bug（diff 审计的路径键未去除行尾换行导致误报），修复后复测全绿。

## 5. 回滚基线

| 基线 | 标识 | 位置/状态 |
|---|---|---|
| build14（当前正式版） | sha256 `3706ecb259deb65d519c181d9e6fcdb54ae8c6d0583b47ea3dab5bf46e58bcbe` | GitHub release `pvt-v1.0.16-b14`（GM888888456/AbandonedLand）+ 本地 `/data/ios-build/yqzd-private-server/yqzd_pvt_v1.0.16_b14.ipa`（2026-12-13 已复核 sha256 一致）。**build16 打包输入即此包，脚本硬编码 pin** |
| build15 诊断版 | sha256 `9b121853c7ba5b0a9967acd13072861b980855bd4923db3a27b99eeb2a8d26ea` | CI artifact `yqzd-b15-diagnostic-unsigned`（id 16652211855，**2026-12-27 过期**）；本地已归档 `/root/yqzd-b15-prep/ipa/yqzd_pvt_v1.0.16_b15_diag.ipa`（2026-12-13 复核 sha256 一致）。诊断 IPA 从未真机运行 |
| git 基线 | main=`712368a`（build14 基线）；诊断分支 `ec53f6c`（PR #1 open，**保留不删**）；D1=`23947ea`（PR #3）；C1+C2=`d716b26`/`98ddefa`（PR #4） | 全部 open PR 合入前不合并、不删除 |
| 服务器数据 | `/data/ios-build/yqzd-private-server/data/` | **切换任何服务端代码/分支前必须整目录备份**；`kms_keypair.json`（600 权限，2026-12-12T21:31 生成）**尤其不可重生成/丢失**——丢失即全部加密账号数据不可解。roles.json/sessions.json/accounts.json/role_seq.json 同备份 |
| build16 回滚 | build16 若真机失败 | 用户回退安装 build14（基线在上）；服务端回滚 = 切回诊断栈前代码前**先备份 data/**（§5 第 4 行）； IPA 层面无服务端依赖，客户端回滚零数据风险 |

## 6. 重签流程（沿用 b13/b14/b15 已走通流程）

VPS 无证书 → **"VPS 出未签名包 → 用户自己证书重签"**（b13/b14 已走通，b15 诊断包同流程）。

- **路线 A（推荐，非越狱真机）**：全能签/轻松签等手机端签名工具。下载 artifact → （建议）校验 sha256 → 导入签名工具 → 用户证书签名（自动处理主程序 + 4 个内嵌 framework + entitlements）→ 安装 → 设置→通用→VPN与设备管理→信任。**保持 BundleID `com.hortor.yqzd.pvt`**（与证书 profile 匹配；工具默认自动处理）。
- **路线 B（备用，越狱机/脚本化）**：ldid ad-hoc 签名（VPS `/data/ios-build/tp-ldid/ldid` 已实测跑通，命令见 `/root/yqzd-b15-prep/PHASE3_REALDEVICE_PREP.md` §2 路线 B）。非越狱设备不能直装 ad-hoc 包。
- **有效期提醒**：免费 Apple ID 证书 **7 天过期**，过期后应用无法启动，重签同一 IPA 即可（账号数据在服务端，不受影响）；付费证书 1 年。
- b16 与 b14 一样**主程序本就无签名**（b2–b14 历史一致），重签工具从干净状态开始（脚本已剥离 framework 签名残留）。

## 7. 发布时操作规程（时序，严格按序）

1. **真机诊断**（当前阶段）：用户证书重签 b15 诊断 IPA → 真机启动 → 采集 `[boot]` 标记序列 + `.ips` 崩溃日志（规程见 `/root/yqzd-b15-prep/PHASE3_REALDEVICE_PREP.md`）。**b15 诊断 IPA 从未真机运行，SIGKILL 根因未定位。**
2. **A1/A2 修复闭环**：按诊断结论修复并验证（JS 级 → 合入 main；原生二进制级 → 先建 patch_build16 管道，§8.1）。
3. **（决策）合并 PR #1/#3/#4 入 main**：正式版的服务器基线 = 诊断栈全量。合并时注意 §8.2（main.js 标记回退）与 §8.3（node-checks 版本分歧）。
4. **切 release/b16-playable 并推送**（§3 命令）→ CI 产出 `yqzd_pvt_v1.0.16_b16.ipa`（未签名）+ sha256。
5. **R2 线上资源回退**（服务端操作，**必须在第 1 步诊断完成之后**）：
   ```bash
   # VPS 上，先备份再覆盖
   cp /data/ios-build/yqzd-private-server/resources/game/index.6f563.js{,.b15-diag.bak}
   cd /data/ios-build/yqzd-private-server   # 或从仓库 git show main:resources/game/index.6f563.js 取净版
   git show main:resources/game/index.6f563.js > resources/game/index.6f563.js   # 净版 sha256=836015169892489781c7cf1ffa7ddc0d74240ee470a24d00b23d71bc6e54ea4c
   grep -c "__pvtBootMark" resources/game/index.6f563.js   # 期望 0（净版为 0 行匹配）
   # 重启服务前确认 data/ 已备份（§5）
   ```
   注意：回退后诊断 IPA 的阶段 14–30 标记消失（只剩 IPA 内 1–13）——诊断必须已完成。
6. **下载 b16 artifact → 校验 sha256（与 CI 输出一致）→ 本地归档**（建议 `/root/yqzd-b16-prep/archive/`，与 .sha256 sidecar 同存）。
7. **用户重签**（§6 路线 A）→ 真机安装 → 验证：登录/进游戏/无 close(1000) 循环（D1）/cave 账号角色复用（C1+C2）/重启不丢进度（持久化）。
8. **记录**：沿用 `/root/yqzd-b15-prep/PHASE3_REALDEVICE_PREP.md` §6 测试记录模板（版本号换 1.0.16(16)，sha256 换 b16 值）。

## 8. 依赖缺口与已知分歧

### 8.1 二进制 patch 能力（依赖缺口，明确未含）

build16 打包脚本**不含原生二进制 patch 能力**（历史 patch_build6–13.py 均为 JS bundle/文本级补丁，无 Mach-O patch 工具链）。是否触发取决于 A1/A2 诊断结论：

- **SIGKILL 根因在 JS 层**（A1 方向：main.js 启动链异常；A2 方向 c：JS 异常触发退出）→ 修复合入 main，本流水线直接可用，**无需新管道**。
- **SIGKILL 根因需改原生二进制**（A2 方向 b：AppSDK 退出抑制/cocos 关闭超时，诊断书标注"成本高"）→ **须另建 `patch_build16` 管道**（Mach-O patch 工具 + 脚本内二进制 patch 步骤 + 完整性第 4 项改为"与 b14+patch 差异集 cmp"），届时本流水线扩展，不推倒重来。

### 8.2 PR #1 合并时的 main.js 标记问题

诊断分支（PR #1）的 `game-resources/Payload/main.js` 含 15 处标记。若 PR #1 按现状合入 main，main 的 main.js 将带标记。R1 要求正式版客户端无埋点 → **合并 PR #1 时应同步将 main.js 回退为净版**（`git checkout 712368a -- game-resources/Payload/main.js` 于合并提交内）。脚本的 0 标记断言是最后防线：即使漏做，打包也会拒绝。服务端 R3/R4 代码（http-server.js）不受影响，保留。

### 8.3 node-checks.yml 版本分歧

本流水线在 main 基线上引入 `node-checks.yml`（诊断版 + `release/**` + 诊断专属步骤条件化）。fix 分支上现存的是诊断版（无条件步骤）。两者在 fix/** 分支上行为一致（条件守卫在文件存在时透传）。**PR #1/#3/#4 合入 main 时若遇 node-checks.yml 冲突：取条件化版本**（超集，main/release 分支也能跑）。

## 9. 配套服务器基线（build16 正式版对应的服务端状态）

2026-12-13 11:22 CST 实测（本 VPS）：

- 进程：pid **681164**（`node index.js`，cwd=/data/ios-build/yqzd-private-server/server），/health 200。
- 部署代码构成（逐文件 sha256 核验）：**fix/b15-auth 栈（98ddefa，= 诊断 ec53f6c + C1 d716b26 + C2）全量文件 + index.js 取 fix/b15-websocket（23947ea，D1）**。即"诊断栈 + D1 + C1 + C2"并集，与 PR #1+#3+#4 合并目标等价。
- 含 R6：持久化（persistRole/persistSessions）+ `ack: frame.seq || 0`（该实验改动自 main 基线即存在，非新增变量）。
- 含 R3/R4：`/debug/boot` 端点（http-server.js L139）+ access bytes/type 日志（L126）。
- 线上 `resources/game/index.6f563.js` 为诊断补丁版（9,955,934 B，20 处 `__pvtBootMark`，sha256 `caf13864…`）——**发布时按 §7 第 5 步回退**；净版（main）sha256 `83601516…`，9,954,962 B。
- PR 状态：#1（ec53f6c）、#3（23947ea）、#4（98ddefa）均 open、base=main、CI success；**未合并**。合并是 §7 第 3 步的用户/lead 决策。

## 10. 准话（流水线状态）

- workflow：就绪（复制诊断版 + 5 处调整，YAML 已校验）。
- 脚本：就绪（R1–R6 处置落实，8 项完整性中 7 项自动化；本地全量演练通过）。
- 完整性验证：就绪（第 8 项真机安装为用户步骤）。
- 回滚基线：在位（b14/b15 sha256 均于 2026-12-13 复核；git 基线全保留；data/ 备份规程明确）。
- 重签流程：就绪（沿用已走通流程，7 天证书提醒在案）。
- 依赖缺口：明确（二进制 patch 管道未含，视 A1/A2 诊断结论触发，§8.1）。
- **未产 IPA**：待真机诊断 + A1/A2 修复闭环（§7 时序）。