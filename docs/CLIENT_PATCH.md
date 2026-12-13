# 客户端改动说明 — v1.0.16 瘦客户端 → 私服版

**基包**：`v1.0.16` 官方瘦客户端（`x_v1016`，39MB，资源服务器下发型，**未含 v1–v7 任何 mock**）。
**工作树**：`/data/ios-build/yqzd_official/v_pvt_work_x1016`（x_v1016 副本）。
**patch 脚本**：`tools/patch_client_v1016.py`（`SERVER_URL` 注入，默认 `http://103.149.93.127:8443`）。
**产物**：`yqzd-private-server/yqzd_pvt_v1.0.16.ipa`（**37MB**，ldid 签名，`unzip -t` 无错）。

## 一、改动清单（11 处，全部字节/plist 级回读验证）

| # | 文件 | 改动 | 目的 |
|---|------|------|------|
| A1 | `hortor/env.js` | `APP_SERVER` → `http://103.149.93.127:8443` | 游戏服（WS `/agent` + HTTP auth）指私服 |
| A2 | `hortor/env.js` | `APP_SERVER_AUDIT` → 同上 | audit 服指私服 |
| A3 | `hortor/env.js` | `APP_CDN` → `http://103.149.93.127:8443/ios` | 资源 CDN 指私服 |
| A4 | `hortor/env.js` | `APP_CDNS` → `["http://103.149.93.127:8443/ios"]` | 备用 CDN 指私服 |
| B1 | `src/settings.674c3.json` | `assets.server`(remoteServerAddress) → `http://103.149.93.127:8443/ios/` | 远程 bundle 基址指私服 |
| C1 | `Info.plist` | `CFBundleIdentifier` `com.hortor.yqzd` → **`com.hortor.yqzd.pvt`** | 与官方共存（手机同装不冲突） |
| C2 | `Info.plist` | `CFBundleShortVersionString` `0.1.77` → **`1.0.16`** | 版本标识清晰 |
| C3 | `Info.plist` | `CFBundleVersion` `169` → **`1`** | mod 专用 build（后续更新递增） |
| D1 | `AppSDK.framework/AppSDK` | `isReachable@0x82294` → `mov w0,#1; ret` | 恒可达（v7 同款，双保险） |
| D2 | 同上 | `networkReachabilityStatus@0x82754` → `mov w0,#2; ret` | 恒 ReachableViaWiFi |
| D3 | 同上 | `startMonitoring@0x82304` → `ret` | 不注册回调（阻断回调式弹窗） |

> ATS：v1016 `Info.plist` 已 `NSAllowsArbitraryLoads=true`，http/ws 直连私服无需证书/额外 patch。
> native 地址按 **v1016 AppSDK** 用 capstone 重新定位（v1016 AppSDK 与 v107 是不同 build，地址不同；但三函数原始字节与 v7 完全一致，故 v7 patch 字节直接适用，已字节断言）。

## 二、bundleID 改号连带检查

- **JS/plist 扫描**：无硬编码 `com.hortor.yqzd` 引用（bundleID 仅 Info.plist 定义）→ 改号无遗漏。
- **存档容器**：随 bundleID 变 → 私服版独立存档容器，与官方存档**天然隔离**（互不干扰，正好）。
- **keychain access group / UserDefaults suite**（AppSDK 原生层若硬编码旧 bid）：因私服版 bid 不同，容器天然分离；签名（ldid/TrollStore/轻松签）对 bid 不敏感，改号正常签。
- **服务器回调校验 bid**：私服 `authUser`/`roleLogin` **不校验 bid**（只映射平台 token→账号），不会被新 bid 卡住登录。

## 三、可精简的客户端 mock（对比 v7 离线包）

v1.0.16 基包本身**不含** v1–v7 mock（官方原样），所以私服版 IPA 天然干净。若与 **v7 离线包**（146MB，含全部 mock）对比，私服版**不再需要**以下客户端 patch（改由私服承担）：

| v7 里的 mock | 私服版处理 | 是否可去 |
|--------------|-----------|---------|
| v3 本地结算处理器 `__OFFLINE_HANDLERS`（抽卡/战斗/商店本地算） | **私服 handlers 算**（role_recruit/battle_*/mall_* 真实响应） | ✅ 可去 |
| v3 `sendEx` 拦截（结算 cmd 不进网络） | 客户端走真实 service → 私服 | ✅ 可去 |
| v1 货币/体力本地 1e8（`GDRole.gold/diamond`、`GDEnergy.energyValue`） | **私服权威状态**（roleLogin 返余额，结算入账） | ✅ 可去（私服初始资源已慷慨，可经 `YQZD_START_*` 调） |
| v2 假登录（`OFFLINE_FAKE_TOKEN`、跳过 websocket） | **私服真实 authUser + roleLogin** | ✅ 可去 |
| v4/v5 资源本地化（鬼仆/天书 bundle 打入 IPA） | **私服资源下发**（`/ios/remote/<bundle>/`） | ✅ 可去（IPA 更轻） |
| v6 JS 假在线（HSDK.init/weakLogin/getNetworkType 假成功） | 见下方「平台登录」说明 | ⚠️ 视情况 |
| **v7 原生 reachability 门拆除**（AppSDK 3 函数） | **已保留**（belt-and-suspenders，防设备 reachability 弹窗） | ❌ 保留 |

## 三点五、GM 指令的资源可见性（角色同步机制）

客户端角色/货币/背包视图由 `RoleDataView`（`role-data-view` 模块，`ObservableValue<GDRole>`）驱动：
`setValue(role)` → `updateView` → 依次 emit `SyncItemList`(背包)/`SyncGold`(铜钱)/`SyncDiamond`(黄金) 等全局信号，UI 组件 `SyncGold.on(refresh)` 刷新显示。

- **私服 GM 指令发放是服务器权威状态**（`RoleState` 持久化），指令使用已记日志、并以 `[GM]` 聊天回显确认。
- **客户端 HUD 余额实时刷新**依赖游戏自身角色同步触发（上述 `RoleDataView`/`SyncGold` 信号链）。GM 发放的资源在下次角色同步/重新登录时完整反映；如需聊天指令后**即时**刷新 HUD，可在私服 GM 处理后追加角色同步推送（同步链已定位，真机联调确认推送 cmd 后接入）。
- 备选即时可见通道：`POST /api/gm`（GM 备用通道）返回完整 `role`（含最新 gold/diamond/bag），调用方可直接读取。

## 四、平台登录说明（真机联调注意点）

> **更新（build9 登录认证私服实现后）**：官方 ucenter 已死（`/v1/account/login` 404，curl 实锤），「平台登录原生可用」不再成立。私服已直接实现 ucenter token 信封 + KMS RSA 公钥端点（见第十三节 + `server/platform-auth.js`），登录认证真走私服。用户选 **方案 B：保留官方 HSDK 登录界面，认证走私服**。

- v1.0.16 官方客户端走**真实平台登录**（HSDK：`getLoginInfo`/`weakLogin`）→ 私服 `authUser`。
- 平台服务地址（`ucenter-app-server` / `platform` / `kms-server` / `sapi` 等）硬编码在 **AppSDK 原生层**（机器码，JS 无法重定向）。这些是 HORTOR 平台服务（非游戏服 `sw-yqzd-ios`）——手机有网时平台登录**大概率原生可用**；游戏服门（弹窗根因）已由「指私服 + native patch」解决。
- **若真机平台登录仍失败**：备选① 对资源服下发的 main bundle 打 v6 式 JS 假在线 patch（HSDK.init/weakLogin 假成功）；② 私服 `/api/account/*` 账号密码登录作为备用入口（已实现，可作为独立登录通道）。

## 五、出包 / 替换源

```bash
# 重新出包（换地址/端口/bundleID/版本时）
SERVER_URL="http://103.149.93.127:8443" BUILD_VER="2" python3 tools/patch_client_v1016.py
cd /data/ios-build/yqzd_official/v_pvt_work_x1016
LDOID=/data/ios-build/tp-ldid/ldid
for f in mousegame-mobile Frameworks/*.framework/*; do file "$f"|grep -q Mach-O && $LDOID -S "$f"; done
rm -rf _CodeSignature
zip -qry ../yqzd-private-server/yqzd_pvt_v1.0.16.ipa Payload
```

- **版本 bump**：本次 `CFBundleShortVersionString=1.0.16`、`CFBundleVersion=1`、bundleID `com.hortor.yqzd.pvt`。**后续所有更新一律递增 `CFBundleVersion`**（iOS/全能签/轻松签 更新检测依赖）。
- **通知 source-builder**：用本私服版**替换源里的 v7**（用户定「替换不并存」）；源元数据 version 字段同步为 `1.0.16` / build `1` / bid `com.hortor.yqzd.pvt`。
## 六、build 2 弹窗修复追加 patch（用户实测 build 1 仍弹「未接入互联网」）

手机能到私服（{"ok":true}）→ 弹窗为纯客户端连接前网络门。build 2 追加（四层 belt-and-suspenders）：

| # | 文件 | 改动 | 工具 |
|---|------|------|------|
| F1 | AppSDK | 28 处 `*.hortorgames.com` URL → `http://103.149.93.127:8443`（平台登录/连接门指私服） | `tools/patch_appsdk_urls.py` |
| F2 | AppSDK | `SCNetworkReachabilityGetFlags` trampoline@0xffebe4→cave@0xc4e438，flags 恒可达（覆盖直接调 SCNetworkReachability 路径，15 调用点） | `tools/patch_scnetworkreach.py` |
| F3 | AppSDK | HTAFNetworkReachabilityManager 三函数恒可达（v7 同款，v1016 地址重定位 0x82294/0x82754/0x82304） | `tools/patch_client_v1016.py`（D 段） |
| F4 | main bundle（私服资源下发，非 IPA） | v6 式 JS 假在线：waitForNetworkReady 恒过 / getNetworkType 恒LAN / HSDK.init+weakLogin+getLoginInfo 假成功 | `tools/patch_main_bundle_fakeonline.py` |

- F1–F3 在 IPA 内（AppSDK.framework），F4 由私服资源下发 patched main bundle（`resources/main/index.6585a.js`，本地覆盖 CDN）。
- build 2：CFBundleVersion 1→2，直链 `pvt-v1.0.16-b2/yqzd_pvt_v1.0.16_b2.ipa`，SHA256 `7f991e2d…13900`。
- 定位工具：`tools/find_reachability2.py`（HTAF manager）、`tools/find_getflags_callers.py`（GetFlags 调用点）、`tools/analyze_appsdk_network.py`（网络类枚举）。

## 七、build 3 闪退修复（SCNetworkReachability cave x30 bug）

build 2 启动闪退（.ips：写只读 __TEXT，KERN_PROTECTION_FAILURE）。根因 = cave 手写汇编未保存 x30(lr)：`blr x16` 改写 x30 → 末尾 `ret` 跳错 → 死循环栈破坏 → x1=栈上代码地址 → `str w8,[x1]` 写 __TEXT → 闪退。

**build 3 修复**（`tools/fix_scnetworkreach_cave.py`）：cave 重写为保存/恢复 x29+x30：
```
stp x29,x30,[sp,#-16]!   ; 保存 caller fp/lr
stp x0,x1,[sp,#-16]!     ; 保存 ref/flagsPtr
blr x16                   ; 调真 GetFlags
ldp x0,x1,[sp],#16       ; 恢复
ldr w8,[x1] / cmp / b.eq done / cmp / b.eq done
mov w8,#1 / str w8,[x1]  ; flags 非 1/4 强制 Reachable
done: ldp x29,x30,[sp],#16 ; 恢复 caller fp/lr
      ret                  ; 返回原 caller（x30 已恢复）
```
栈平衡、x30 跨 blr 保存/恢复、str 写栈（flagsPtr）不写 __TEXT、无死循环。反汇编回读 13 指令验证。

教训：手写汇编 cave 必须保存/恢复 x30(lr)（任何 `blr/bl` 调用都会改写 x30）。build 3：CFBundleVersion=3，直链 `pvt-v1.0.16-b3/yqzd_pvt_v1.0.16_b3.ipa`，SHA256 `faf1539d…d56d8`。

## 八、build 4 GDT 广告 SDK 闪退修复

build 3 启动闪退（.ips：未捕获 NSException，`_SecKeyCheck`←`SecKeyGetBlockSize`←`-[GDTActionRSAHelper encrypt:]`）。GDT 广点通广告 SDK RSA 加密用无效 secretKey raise NSException→abort。build 1/v7 被弹窗挡住没走到 GDT init，build 3 修弹窗后 exposed。

**build 4 修复**（`tools/patch_disable_gdt.py` + RSA encrypt patch，GDT 非游戏必需）：
1. `+[GDTAction start]` imp@0x1bc2fc → `ret`（禁用 GDT 启动链；GDTAction 类 26 方法全广告上报）
2. `-[GDTActionRSAHelper encrypt:]` imp@0x1c875c → `mov w0,#0; ret`（return nil，不调 SecKeyGetBlockSize 不 raise，覆盖登录/建角等所有 reportXXXAction 调用路径）

定位工具：ObjC 类 struct(name@+56)→meths@+64→method list(24B)→imp（同 reachability 定位法）。build 4：CFBundleVersion=4，直链 `pvt-v1.0.16-b4/yqzd_pvt_v1.0.16_b4.ipa`，SHA256 `cec56fa6…de7e`。

**闪退修复谱系**：build 2 闪退=cave x30 bug（build 3 修）；build 3 闪退=GDT RSA NSException（build 4 修）。弹窗修复（四层）build 2 起保留。

## 九、build 5 弹窗根因修复（第五条原生路径 0xffea10）

build 4 四层仍弹（splash 原生层）。反汇编定位：`-[currentNetworkStatus]`/`-[currentReachabilityStatus]` 调 stub **0xffea10**（SCNetworkReachabilityGetFlags 类，la_symbol_ptr idx 393）取 reachability flags，w0==0 → return 0(不可达) → 弹窗。0xffea10 ≠ build-3 的 0xffebe4(idx 432)，故四层未覆盖。0xffea10 共 34 调用者。

**build 5 修复**（`tools/patch_fifth_path_reachability.py`）：trampoline 0xffea10 `br x16`@0xffea18 → `b cave@0xc4e46c`；cave 调真函数后强制 w0=1 + flags=2(可达)，保存 x29/x30 栈平衡。覆盖 34 调用者恒可达。

定位工具链：ObjC 类 struct(name@+56)→meths@+64→method list→imp（找 currentNetworkStatus/currentReachabilityStatus）；LC_DYLD_INFO_ONLY(0x80000022) lazy_bind→la_symbol_ptr→stub；capstone 反汇编调用链。

**闪退/弹窗修复谱系**：build 2 弹窗(四层)→build 3 cave x30 闪退→build 4 GDT RSA 闪退→build 5 弹窗第五条路径(0xffea10)。build 5：CFBundleVersion=5，直链 `pvt-v1.0.16-b5/yqzd_pvt_v1.0.16_b5.ipa`，SHA256 `030a2f55…cada`。

---

## 十、build 6 manifest TypeError 修复（游戏卡死根因，Phase1-5 系统排查产出）

**根因（静态实锤 + 模拟复现）**：私服 manifest 路由旧行为 404+JSON 体 `{error:...}` →
`hortor/load-manifest.js` 的 `fetch` 不检查 `v.ok` → 404 体被 `v.json()` 解析成 `{error:...}`（**truthy，不是 null**）→
`main.js` `onPostBaseInitDelegate` 回调 `if (!overrideSettings) return` 不拦 →
`Object.keys(overrideSettings.bundleVers)` 对 `undefined` 抛 **TypeError** →
引擎 `AsyncDelegate.dispatch` = `Promise.all`（cc.eabdf.js `class Cr`）reject →
`cc.game.init()` 整条 `.then` 链 reject → **`cc.game.run()` 永不执行 → 游戏卡死无法初始化**。
这是独立于「未接入互联网」弹窗（原生 HTTP 失败×5）的**第二故障**：即使弹窗修完，游戏也进不去。

**build 6 客户端修改**（`tools/patch_build6.py`，每处断言命中+字节回读；用户候选补丁规格已合入）：

| # | 文件 | 改动 | 目的 |
|---|------|------|------|
| J1 | `hortor/load-manifest.js` | fetch 后检查 `v.ok`，非 2xx throw（保留重试）；响应体结构校验：null/数组/含 `error` 键/无对象型 `bundleVers` → 视为无 Manifest（null） | 404/错误 JSON/畸形结构都不再被当 Manifest |
| J2 | `main.js` | delegate 守卫 `if (!overrideSettings) return` → `if (!overrideSettings \|\| !overrideSettings.bundleVers) return` | 崩溃点直接防御，任何畸形 manifest 不再触发 TypeError |
| N1 | AppSDK | 3 处 `http://`（非 https，build2 的 28 URL patch 正则只匹配 https://）残留官方 host 原地改写指私服+null 填充：platform-apm-test / platform-apm-dev / ucenter-app-admin-test | AppSDK hortorgames URL 残留 = **0**（31 处私服 URL） |
| V1 | `Info.plist` | CFBundleVersion 5 → **6** | 版本递增规则 |

**模拟验证**（`tools/sim_loadmanifest_b6.js`，用真实文件代码跑 loadManifest+delegate 全链）：**10/10 PASS**
- build6 代码 7 场景全 resolve（游戏可继续）：200 {bundleVers:{}}（现状）/ 404 {error} / 200 {error} / 官方完整 manifest / 网络错误 / 非 JSON 体 / 数组体
- build5 代码对照：404 {error} → **REJECT TypeError（原 bug 精确复现）**；200 {error} → REJECT；200 {bundleVers:{}} → resolve（**服务器修复后已装 build5 无需重装也能进游戏**）

**残留官方依赖扫描结论**（build6 工作副本）：
- AppSDK：https 28 处（build2）+ http 3 处（build6）全部指私服，残留 0
- mousegame-mobile 主二进制：`https://ios-app.hortorgames.com/yqzd/` 1 处——capstone 全 __text 157 万指令 **0 代码引用 + 0 指针引用 = 死数据**（wx AppID 旁的构建配置串），不 patch
- `hortor/sdk.js` APM：运行时拼 `https://platform-apm.hortorgames.com/apm/...` 直连官方上报（fire-and-forget 空回调，无害）；native 侧 APM URL 已指私服
- main bundle（私服下发）内 preview env 块有 `!globalThis.env` 守卫——只在 env 缺失时生效，**不会覆盖私服 env** ✓
- 广告 SDK（CSJ/百度/GDT）：GDT 已禁用（build4）；CSJ/百度 bundle 内 toutiao/baidu 外链与游戏弹窗无关，不处理
- JS env/settings：全部指私服，无官方残留

**build 6 交付**：tag `pvt-v1.0.16-b6`，release id 479812498，asset id 871686422
- 直链 `pvt-v1.0.16-b6/yqzd_pvt_v1.0.16_b6.ipa`，**SHA256 `da85c8f9a332db707255dcdefb3e39d4be062fae4a9e3168e760e00e513b5fc4`** · size 37,787,188
- 直链 HEAD 200 / range 206 / 下载回读 SHA256 一致；plist bid=com.hortor.yqzd.pvt / 1.0.16 / **buildVer=6**；LC_CODE_SIGNATURE 在位（ldid）
- 已通知 source-builder 替换 build 5→6

**服务器侧配套**（见 VERIFICATION.md build6 节）：manifest 200 {"bundleVers":{}} + 全量 access 日志 + push_message/gmv2 路由 + POST 兜底。

---

## 十一、build 7 path(a) 弹窗门源头击杀（真机实锤：工作室 logo splash = HTBaseViewController viewDidLoad）

**真机反馈**：build6 实测仍弹「当前未接入互联网」，时机 = **加载完工作室 logo（疯狂游戏/鼠玩工作室）立刻弹**；build5 同样。

**类身份实锤**：viewDidLoad(0x3d3b4) 所属 method list 0x1716350 → 类名 **'HTBaseViewController'**，属性含 **logoImageView**（工作室 logo）+ icpTextView（ICP 备案）+ accpetTextView（隐私同意）+ showPopView。**"加载完工作室 logo 就弹" = 该 VC viewDidLoad 的 isReachable 门**，时机吻合。

**弹窗门全链（反汇编，b6/b7 IPA 回读）**：
```
HTBaseViewController viewDidLoad(0x3d3b4):
  3d41c: bl stub 0x1066f80 → selref[0x1a69d90]="isReachable" → objc_msgSend
  → [BTRequestManager isReachable] IMP 0x7919c:
       adrp x8,#0x1b4d000; ldrb w8,[x8,#0x500]; mov w9,#1; bic w0,w9,w8; ret  ; w0=1&~byte
  3d420: tbnz w0,#0,+0xc        ; 可达跳过
  3d428: bl stub 0x10e2d60 → showNoNetworkAlert（唯一弹窗串）
```
- byte[0x1b4d500] ∈ __bss（初值 0）；唯一写者 0x79088（HTAF block setter 0x79010，invoke 指针唯一在 0x15cca20，无直接 bl 调用者）——穷尽扫描（adrp 页同寄存器 str/strb/stp + adrp→add 搬运 + __DATA 指针表）无漏
- HTAF setReachabilityStatusChangeBlock:(0x82690)=包装器→setNetworkReachabilityStatusBlock:(0x82774) 纯存储不立即回调；startMonitoring@0x82304=ret（build5 起）；networkReachabilityStatus@0x82754 已 patch——**静态链全灭但真机仍弹** → 运行时有未穷尽的写触发（block invoke 链注入点）或 msgSend 解析差异；**门级 patch 使写者无关**
- **关键盲区**：build2-5 patch 的是 **HTAFNetworkReachabilityManager**.isReachable@0x82294（另一个类！）；弹窗门调的是 **BTRequestManager**.isReachable@0x7919c——**五版从未 patch**

**path (b) 排除**：build6 真机会话（20:40）私服日志 = manifest 200 + 1 资源 200 + 1 个 `/ios/remote/...` 404，**零 BTRequestManager 流量**（无 authUser/平台请求）→ 失败计数器 [0x1b4d504]（bss 初值 0）不可能到 5；20:31 会话 225 请求全 200。build5 的 3 处 http:// 残留在两会话均无请求记录。

**build 7 修复**（`tools/patch_build7.py`，反汇编回读双确认）：

| # | 位置 | 改动 | 效果 |
|---|------|------|------|
| P1 | isReachable IMP 0x7919c | 前 8 字节 → `mov w0,#1; ret`（0x52800020 0xd65f03c0） | 恒可达；覆盖 3 调用者：viewDidLoad 门(0x3d41c) + readPlist 门(0x3a744) + upload 门(0x1c123c) |
| P2 | viewDidLoad 门 0x3d420 | `tbnz w0,#0,+0xc`(0x37000060) → `b #+0xc`(0x14000003) | 无条件跳过弹窗调用——IMP 映射有出入也灭门（双保险） |
| V1 | Info.plist | CFBundleVersion 6→**7** | 版本递增 |

**build 7 交付**：tag `pvt-v1.0.16-b7`，release 479825597，asset 871736868；SHA256 `50253dae1f6b62a8a29c1ba7ef06e89935d5e2bfcf5e75ed7e7c378e14850bf2` · 37,787,208 B；直链 HEAD 200 + 下载回读 SHA256 一致；含 build6 全部修复；b5/b6 未覆盖；source-builder 已通知替换 b6→b7。

**修复谱系更新**：build2-5 弹（HTAF 类 patch 没打在门上）→ build6 修 manifest TypeError（JS boot 卡死）仍弹 → **build7 门级击杀（BTRequestManager isReachable + viewDidLoad 门）**。若 build7 仍弹 → 只剩 path(b)（需 5 次 BTRequestManager 失败）→ 私服 access 日志会显示失败的 5 个请求，按日志补路由（server 侧改，免重装）。

---

## 十二、build 8 showNoNetworkAlert 源头击杀（真机 .ips 实锤 path(b) + exit 崩溃）

**真机反馈（build7，CFBundleVersion=7 确认）**：弹窗仍弹（path(a) 已灭——P1/P2 在位回读确认，但弹窗来自 **path(b)**：HTTP 失败链，BUILD6_RESIDUAL_ANALYSIS §4 预言的"唯一仍活路径"）。录屏 + **.ips**：弹窗确定按钮 handler → **exit()** → __cxa_finalize_ranges C++ 全局析构 → pointer authentication failure → SIGSEGV。

**path(b) 机制实锤**（反汇编 + 私服日志）：
- 日志 20:59:36 **`POST /sapi/test -> 404`**（AppSDK/BTRequestManager 请求，官方 sapi 无此 path，平台代理透传 404）
- getCryptParams:(0x791bc) → httpGetUrl(完成 block 0x7943c)；tryGetCryt:(0x79748)："crypt-serial" 队列 + 3s 超时 + 失败回调 0x7985c（计数器[0x1b4d504]++ → 重试）
- 完成 block：errCode!=0 → counter<4 重试 / **counter>=4 → performSelector showNoNetworkAlert(2s) → 弹窗**
- showNoNetworkAlert 调用点穷尽（selref 全节扫描）：**仅 2 处**（viewDidLoad 门 b7 已灭 + HTTP 失败 path(b)）——无第三触发点
- 弹窗确定 handler = exit()（**原有 AppSDK 行为**：无网络→退出；非 patch 引入；P1/P2 为 __text 指令 patch，主二进制 C++ 全局未动）

**build 8 修复**（`tools/patch_build8.py`，回读验证）：

| # | 位置 | 改动 | 效果 |
|---|------|------|------|
| P3 | showNoNetworkAlert IMP 0x790a8 | 首指令 adrp → **ret**（0xd65f03c0） | 两触发点共用入口 → 弹窗永不创建 → 确定 handler(exit) 永不执行 → **exit 崩溃路径死代码**；计数器不自增 → 重试有界终止 |
| 服务器 | http-server.js | 平台代理回源非 200 → 通用成功兜底 | /sapi/test 404 不再透传（失败计数源头之一消除） |

保留 b7 P1/P2 + build6 全部修复。CFBundleVersion=8。

**build 8 交付**：tag `pvt-v1.0.16-b8`，release 479837312，asset 871792476；SHA256 `1ccb609fec79ed225a5fef8d2e1dd74b4f6ccbe3f2d7c24594cf8f0abef3c2c4` · 37,787,283 B；直链 HEAD 200 + 回读 SHA256 一致；b1-b7 未覆盖；source-builder 已通知替换 b7→b8。

**弹窗修复全谱系**：build2-5 HTAF/STReachability 四层+五层（灭 path(a) 的 reachability 源，但门在 BTRequestManager 自己的 isReachable）→ build6 manifest TypeError（JS boot）→ build7 门级击杀（P1 isReachable + P2 viewDidLoad 门，灭 path(a)）→ **build8 showNoNetworkAlert→ret（灭 path(b) + exit 崩溃，弹窗源头绝杀）**。

---

## 十三、build9 登录认证私服实现（server 侧，免重装，无需 build9 客户端包）

**背景**（yqzd-login 排查，docs/LOGIN_AUTH_ANALYSIS.md）：登录认证 URL 层 ✅ 已全 patch（31 处，AppSDK 残留 `*.hortorgames.com`=0，请求确实到达私服）；但认证实现层 ❌ 没走私服——私服平台代理只「回源官方 + 兜底 `{code:0}` 空数据」，官方 ucenter 已死（`/ucenter-app-server/v1/account/login` → **404**，20:59/21:24 真机会话日志实锤），客户端拿不到 token，登录断。**用户选方案 B：保留官方 HSDK 登录界面（HTMainLoginVC 原生 UI），认证走私服。补 server 侧即可，免重装、不需要 build9 客户端包。**

**客户端期望信封（AppSDK 反汇编实锤）**：
- `errCode` selector @0x119457b → 客户端解析 `{meta:{errCode,…}, data:{…}}`（官方 ucenter 根路径 pong 即此格式）
- JSON key cstring 实锤：`accessToken`（0x11c211a/0x12d52b6）、`token`（0x130c66f）、`userInfo`（0x130cbc4）、`platformId`（0x130c5fe）
- RSA：`bu_rsaEncryptWithString:publicKeyBase64:`（0x122d1bf）→ 公钥为 base64 SPKI；`getPublicKey`/`getPublicKey:withHandler:`（0x1252f2a）
- ucenter path 运行时拼接（二进制无 `/v1/account/login` 整串）：真机实测 `POST /ucenter-app-server/v1/account/login`；另有 `/api/v1/login/verify/code`、`/api/v3/appLoginSwitch/icp`、`/api/v1/account/bind/try`

**服务器侧实现（`server/platform-auth.js` 新模块 + `http-server.js` 接线，已重启生效）**：

| # | 端点/改动 | 实现 |
|---|---|---|
| ① | `POST/GET /ucenter-app-server/*`（全部子路径） | 回 token 信封 `{meta:{errCode:0,errMsg:"success"},code:0,data:{token,accessToken,platformToken,roleToken,platformId,uid,uId,accountId,isExist,encryptUserInfo,userInfo{…}}}`；token 复用 `accountManager.mapPlatformToken + createSession`（与 `/login/authuser` 同款映射，平台账号持久化 accounts.json）；身份提取三级 best-effort：明文 JSON → JSON 内 base64 密文段 RSA 私钥解密 → 整体 RSA 密文解密；全失败回退设备头/匿名身份（**保证官方登录 UI 走完全链路，永不因凭证解析失败卡死**） |
| ② | `GET /kms-server/api/v1/key/public` | 回**私服自己的 RSA-2048 公钥**（不再透传官方「参数错误」）；密钥对持久化 `data/kms_keypair.json`（0600，重启不变）；`data` 多别名 `publicKey/publicKeyPem/rsaPublicKey/pubKey/key`（base64 SPKI + PEM）；客户端用公钥加密凭证 → 私服私钥可解（RSA 往返 curl 实锤：密文里 `platformId=rsa_device_42` 被正确解出）；即使不解密也直接发 token |
| ③ | PLATFORM_PROXY 补 11 前缀 | `/comb-platform/`、`/comb-login-server/`、`/platform/`、`/platform-stat/`、`/platform-apm/`、`/community-server/`、`/wxlog/`、`/group-chat-server/`、`/capi/`、`/external/`、`/comb-share/` → 回源官方 + 兜底（GET 不再落 serveResource→404） |
| ④ | 兜底信封升级（超集） | `{code:0,result:{},data:{}}` → `{code:0,result:{},data:{},meta:{errCode:0,errMsg:"success"},message:"success"}`——BTRequestManager 看 `code==0`、AppSDK 看 `meta.errCode==0`，两种解析都过（build8 弹窗链修复语义不变） |
| ⑤ | 透传纠错 | 回源 200 但业务信封出错（`meta.errCode!=0`，如 community-server「参数错误」）→ 也走兜底信封（与 build8「不透传官方错误」同理；实测 `/community-server/api/v1/game/account/background/config` 从透传 10001 → 兜底 success） |

**验证**（详见 VERIFICATION.md 十六）：ucenter login → `{meta:{errCode:0},data:{token,…}}` ✅；kms 公钥 → 私服 RSA 公钥 ✅；RSA 凭证往返解密 ✅；11 前缀兜底 ✅；引擎协议回归 **30/30 PASS** ✅。

**诚实声明**：静态/curl/日志级验证 PASS；**真机登录全链路 NOT TESTED**——需用户装 b8（客户端无改动）后真机复测：官方 HSDK 登录界面应正常走完，私服日志应出现 `[platform-auth] ucenter POST /ucenter-app-server/v1/account/login … -> token=pvt_…`，随后 `/login/authuser` + WS 连接。

**附带观察（既有行为，非本次引入）**：`state.js` 的 `saveRoleSeq()` 定义但从未被调用 → 重启后 roleId 从 100001 重新发号（accounts.json 账号映射不受影响）。如需 roleId 跨重启稳定，在 `RoleState` 构造后调用 `saveRoleSeq()` 即可（一行）。
