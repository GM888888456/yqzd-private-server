# build17-cave（遗弃之地 1.16 A1 · 账号密码登录版 · build16 崩溃修复）发布验证记录

> 子代理：yqzd-b16-cave-release · 2026-12-13 (~12:55 CST) · 仓库 GM888888456/yqzd-private-server
> 产物：`yqzd_pvt_v1.0.16_b17_cave.ipa`（未签名）· sha256 `7bb7dcaca00bc0ffb44c1616ce5f2d745c7afbf6e365c543793fbd3d8806f2a3`
> 归档：`/root/yqzd-b17-cave-release/`

## 0. 准话

| 问 | 答 |
|---|---|
| build16 崩溃根因？ | **cave msgSend 以裸 char\* 串作 SEL → objc 指针键查找不命中 → `-[UIAlertController addTextFieldWithConfigurationHandler:] unrecognized selector`**（receiver 0x112eade00 实为合法 UIAlertController、方法也存在——纯 SEL 未 intern）。详见 §1 |
| build17 修了什么？ | **7 处 msgSend 的 SEL 改从二进制现成 `__objc_selrefs` 槽加载 interned SEL**（adrp+ldr，dyld 绑定）；`textFields`（无 selref/stub）改走 `valueForKey:` KVC。b13 其余特征全保留。详见 §2 |
| build17 产出？ | **是** — `yqzd_pvt_v1.0.16_b17_cave.ipa`，CFBundleVersion=17，cave 修复反汇编回读全项通过 |
| 真机验证？ | **待用户**（不伪造）。build16 崩溃点（atcf）已在反汇编级修复；真机确认需用户重签安装 |

## 1. build16 崩溃根因（.ips incident 0802F19E 实锤）

**崩溃现场**（mousegame-mobile-2026-12-13-122938.ips，iPhone15,4 / iOS 27.0 24A437，build 16，team R56Z8XYR5P 用户证书重签）：

- exception：EXC_BAD_ACCESS / SIGSEGV，KERN_INVALID_ADDRESS at 0x0
- exceptionReason：`-[UIAlertController %s]: unrecognized selector sent to instance 0x112eade00`（NSInvalidArgumentException；"%s" 为 format placeholder，实际 selector = **addTextFieldWithConfigurationHandler:**）
- 崩溃链（lastExceptionBacktrace + faultingThread 0）：
  ```
  HTAFURLSessionManagerTaskDelegate URLSession:task:didCompleteWithError:   (AppSDK)
  → __118-[HTAFHTTPSessionManager dataTaskWithHTTPMethod:...]_block_invoke_2 (AppSDK)
  → _Oo0fl_62896…+524  @ AppSDK 0xCBE348                                   (cave gate 函数)
  → _CF_forwarding_prep_0 → ___forwarding___ → -[UIResponder doesNotRecognizeSelector:]
  → objc_exception_throw → (未捕获 → app 内建 wpk_kscrashreport 崩溃处理器自身 strlen(NULL) 二次 SIGSEGV)
  ```

**反汇编定位**（0xCBE348 = gate 函数内 `blr x16`（objc_msgSend）的返回地址，指令 88）：

```
0xcbe344: blr x16                 ; msgSend(x0=alert, x1=SEL, x2=0)  ← 崩溃调用
  其中 x0 = x19 = alert（bl 0x1015ee0 alertControllerWithTitle… 的返回，合法 UIAlertController）
       x1 = 0xCBE7E8               ; ← 裸 char*（cave 数据区 "addTextFieldWithConfigurationHandler:\0"）
       x2 = 0                      ; NULL configurationHandler
```

**根因**：objc 方法查找以 **SEL 指针为键**（cache/方法表均指针比较）。cave 把**裸字符串地址**（0xCBE7E8，非 interned SEL）当 SEL 传入 → 指针不匹配 → 查找失败 → `doesNotRecognizeSelector`。**receiver 与方法本身均合法**——纯 SEL 未 intern。

**为何 build13–16 一直未暴露**：b13 cave 从未真机运行（build13/14/16 均**登录前终止**，cave 在 pushLoginVC 之后才运行）。build16 是 cave UI **首次被真机触达**（fakeonline 被回退/绕过），裸串 SEL bug 随即暴露。b9–12 崩在字符串构造（未到 msgSend），b13 修好字符串构造但 msgSend 裸串 SEL 是**另一处独立潜伏 bug**。

## 2. build17 修复（tools/patch_b17_cave.py）

**原则**：SEL 改从二进制**现成 `__objc_selrefs` 槽**加载（`adrp x1,page + ldr x1,[x1,#lo12]` → dyld 启动期绑定的 interned SEL），msgSend 路径（GOT 0x15C84C0 + blr）不变。槽位地址经 selrefs+methname 逐字节反查：

| selector | selref 槽 | 使用处 | build16 | build17 |
|---|---|---|---|---|
| addTextFieldWithConfigurationHandler: | 0x1A55390 | gate ×2 | 裸串 0xCBE7E8 | **selref** |
| text | 0x1A8C380 | login ×2 | 裸串 | **selref** |
| class | 0x1A5A2E8 | login ×1 | 裸串 | **selref** |
| stringWithFormat: | 0x1A8B5E0 | login ×1 | 裸串 | **selref** |
| valueForKey: | 0x1A8F5E0 | login ×1（新增）| —（原 textFields 裸串）| **selref** |
| ~~textFields~~ | **无 selref/stub**（AppSDK 不用）| login | 裸串（崩）| **改 valueForKey: KVC** |

**textFields 处理**：AppSDK 二进制无 `textFields` 的 selref/stub（且 `sel_registerName` 是死导入、无 la 槽）→ login 改 `[alert valueForKey:@"textFields"]`（KVC 内部调 `-textFields` getter，返回数组）+ 现成 `objectAtIndexedSubscript:` stub（0x107C0E0）取 tf0/tf1。key `@"textFields"` 用 b13 同款手动 CFString 结构体（第 11 个，__bss 0x1B4F7C0）。

**编码修复（开发中自查捕获）**：LDR imm12 字段 = 偏移//8（与 ADD 不同）——首版误把 lo12 直接入字段（0x390→偏移 0x1c80 错位），已修（`//8`）。valueForKey key 首版误载 chars 数据（0xCBE9F8）而非 CFString 结构体（0x1B4F7C0），已修。

**保留不变**：gate 门 0x5E5E8→b 0xCBE1E8、alert/action/addAction/present 全部现成 stub、b13 手动 CFString 结构体（10→11 个）、block 字面量运行时填充、getTopViewController presenter、ucenter query 凭证登录串、pvt_send JS 桥、cancel 匿名兜底。

## 3. 验证（全绿）

**patch 级**（tools/patch_b17_cave.py，b14 AppSDK 副本）：
- b13 cave 检测 → b17 覆盖写入（sha256 8e05c0c6… → 1639d2ce…）；重跑幂等（零字节变化）。
- 判别性：cave 区清零 → 重打 → **精确复现 1639d2ce…**。
- 回读全项：gate `b 0xcbe1e8`；5 函数头；CFString 结构体 str **44/44**（11 串含 textfields）+ block **13/13**；invoke 常量（mov+movk）命中 login/cancel/task；getTopViewController presenter（classref ldr + bl 0x104ee00）；数据区 **16/16** 串；**selref SEL 加载 gate{atcf:2} login{vkf:1,text:2,class:1,fmt:1}**（interned，非裸串）。
- 反汇编目检：gate atcf `adrp x1,#0x1a55000 + ldr x1,[x1,#0x390]`（=0x1A55390 ✓）；login valueForKey `adrp x1,#0x1a8f000 + ldr x1,[x1,#0x5e0]`（=0x1A8F5E0 ✓）+ key `adrp x2,#0x1b4f000 + add x2,x2,#0x7c0`（=0x1B4F7C0 结构体 ✓）。

**流水线级**（tools/build_b17_cave_release_ipa.sh，b14 pin 3706ecb2… 本地归档）：
- 基线身份 OK（com.hortor.yqzd.pvt/1.0.16/14）；R1 三重守卫 OK（main.js 0 标记、==origin/main）。
- CFBundleVersion 14→**17**；cave b13→b17 覆盖 + 回读全项 PASS。
- **AppSDK delta 审计 OK：919 字节变更全部在 gate 字 + cave blob 足迹 [0x5E5E8,0x5E5EC)+[0xCBE1E8,0xCBEAE8) 内**。
- build14 diff 审计 OK：changed=[AppSDK, Info.plist]，removed=4（签名残留），added=0；**原生二进制 + main.js 与 b14 逐字节一致**。
- zip 完整性 OK；终包 plist OK（1.0.16/**17**）；未签名 OK；node --check OK；**终包 cave 回读 PASS**。

**产物独立复核**（不经脚本自检）：
| # | 项 | 结果 |
|---|---|---|
| 1 | unzip -t | OK |
| 2 | Info.plist | OK — com.hortor.yqzd.pvt / 1.0.16 / **17** / mousegame-mobile |
| 3 | AppSDK sha256 | `1639d2ce…`（b17 cave）|
| 4 | 原生二进制 + main.js vs b14 | 逐字节一致；main.js 0 标记 |
| 5 | 未签名 | 0 处 _CodeSignature/embedded.mobileprovision |
| 6 | 终包 cave 回读 | PASS（b17 完整在位）|
| 7 | 条目数 | 389（与 b16-cave 同）|
| 8 | sha256 + 归档 | `7bb7dcac…2a3`；sidecar + 本记录 + RESIGN-GUIDE 在档 |
| 9 | 用户重签 + 真机 | **待用户**（不伪造真机结果）|

## 4. 配套状态

- **服务端**：pid 681164，/health 200；部署 == origin/main 8fb2486（D1+C1+C2+R1）。cave 登录认证链（C1+C2）在位：ucenter query 凭证 → platformId 稳定、authUser info → token 稳定。
- **fakeonline**：服务端 `resources/main/index.6585a.js` 仍带 pvt_fake ×4（== repo main）。build16 崩溃说明本次 cave UI 已被触达（fakeonline 被回退/绕过——`yqzd-fakeonline-rollback` 代理职责）。build17 在同一触达路径上修复崩溃，**未改动服务端**。
- **未含**：A1/A2 SIGKILL 修复（登录前终止，pre-existing，非 cave；若复现用 [boot] 标记定位）。
- **回退**：build14（pin 在档）——但注意 build14 含 b13 cave（同有 atcf 裸串 bug），cave UI 触达时会重现崩溃；**build17 为修复版，优先**。

## 5. 真机验证清单（用户步骤）

1. 重签安装 build17 → 启动 → **账号密码登录弹窗正常弹出、不闪退**（build16 崩溃点已修）。
2. 输入私服账号密码 → Login → 进游戏；同账号角色复用（C1+C2）。
3. 无 close(1000) 循环（D1）；重启不丢进度。
4. 版本号 1.0.16(17)。
5. 若仍闪退 → 采集新 .ips（cave 函数地址 0xCBE1E8-0xCBEAE8；崩溃点若转移属新路径问题）。
6. 记录模板：`/root/yqzd-b15-prep/PHASE3_REALDEVICE_PREP.md` §6（版本 1.0.16(17)，sha256 7bb7dcac…）。

## 6. 直链/下载地址（2026-12-13 13:17 更新）

| 途径 | 位置 |
|---|---|
| **GitHub release 直链** | https://github.com/GM888888456/yqzd-private-server/releases/download/pvt-v1.0.16-b17-cave/yqzd_pvt_v1.0.16_b17_cave.ipa |
| GitHub Actions artifact（90 天） | https://github.com/GM888888456/yqzd-private-server/actions/runs/49070535880 → artifact `yqzd-b17-cave-unsigned`（id 16657747324） |
| API 直链（需 token） | `curl -sL -H "Authorization: Bearer <TOKEN>" https://api.github.com/repos/GM888888456/yqzd-private-server/actions/artifacts/16657747324/zip -o b17cave-artifact.zip` |
| VPS 归档 | `/root/yqzd-b17-cave-release/yqzd_pvt_v1.0.16_b17_cave.ipa` |

- release 直链下载实测 sha256 = `7bb7dcaca00bc0ffb44c1616ce5f2d745c7afbf6e365c543793fbd3d8806f2a3`（与 VPS 归档一致）✓
- CI artifact 内容树（347 文件）与 VPS 归档/release **逐字节一致**（仅 zip 时间戳不同 → artifact IPA sha256 `7f7e1974…` 相异属正常）。
- 流水线已入库：GM888888456/yqzd-private-server 分支 `release/b17-cave`（commit 5b62022：tools/patch_b17_cave.py + tools/build_b17_cave_release_ipa.sh + .github/workflows/build-b17-cave-release-ipa.yml）。
