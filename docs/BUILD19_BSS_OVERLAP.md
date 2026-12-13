# build19（遗弃之地 1.16 · build18 闪退根因修复）发布验证记录

> 子代理：yqzd-b19-crash · 2026-12-13 (~18:45 CST) · 仓库 GM888888456/yqzd-private-server
> 产物：`yqzd_pvt_v1.0.16_b19.ipa`（未签名）· sha256 `1d733739e279b4505d67d5b5dacac23612834f1d342cf293db0d89734aa2ae8b`
> 归档：`/root/yqzd-b19-release/` · 工具：`tools/patch_build19.py`

## 0. 准话

| 问 | 答 |
|---|---|
| build18 闪退（181350.ips）根因？ | **cave 补丁的 CFString 结构体与 KSCrash 全局变量 __bss 重叠**：gate 函数把 `'pvt_fake_comb'` 结构体（length=13）的 length 字段写进 `_g_userInfoJSON`（0x1B4F798）→ 之后任何崩溃触发 KSCrash `writeStandardReport` 读 `_g_userInfoJSON=0xd` → `addJSONElement` → `strlen(0xd)` → 向量化 strlen 对齐到 0 → `ldr q0,[x1]` 读 0x0 → EXC_BAD_ACCESS。**这是 KSCrash 报告写入器的二次崩溃，不是 BTHttpManager 的 NULL 解引用。** |
| BTHttpManager httpPOST 是根因吗？ | **否（证伪）**。181350 faultingThread=22 是 "KSCrash Exception Handler (Primary)"（strlen 崩溃）；主线程 T0 的 pc=0xa9ba4 是 `block_invoke_2` 的**尾声指令** `ldp x29,x30,[sp,#0x30]`（lr=0xa9ba0 与正常执行一致）——主线程当时在 HTTP 完成回调里**正常运行**，未崩溃。BTHttpManager 代码 build18 未改动。 |
| build18 崩溃是 build18 修复引入的吗？ | **否（pre-existing）**。重叠自 **build13** cave 补丁起存在（10 个结构体 @0x1B4F680 起，第 9/10 个落在 0x1B4F780/0x1B4F7A0）。build18 补丁只改 cave 区 4 个 MOVZ/MOVK→ADRP+ADD（32 字节）+ Info.plist，与 KSCrash 写入器/BTHttpManager 无关。**build18 的 _Block_copy 修复确实生效**（181350 崩溃链里 _Block_copy/UIAlertAction/cave 全部消失）。 |
| build16/17 也是同一根因吗？ | **是**。163409（build17）faultingThread=21 同为 KSCrash handler strlen(0xd)（x0=x2=0xd，pc 同 0x19e1448e4）；122938（build16）faultingThread=0 同为 strlen(0xd)。三 build 的 captured 崩溃都是这一二次崩溃，**原始崩溃被掩盖**。 |
| build19 修了什么？ | 把重叠的两个结构体（n=8 `'pvt_fake_comb'`、n=9 `'pvt_fake_user'`）从 0x1B4F780/0x1B4F7A0 **搬到 __bss 空闲带 0x1B4F7E0/0x1B4F800**，同步改 gate 填充 8 处 STR imm + 使用点 2 处 ADD imm（pvt_send JS 桥）。KSCrash 全局变量不再被写脏。 |
| 真机验证？ | **待用户**（不伪造）。反汇编级修复全项通过；真机需用户重签安装实测。 |

## 1. build18 闪退根因（181350.ips 实锤 + AppSDK 逐指令核实）

### 1.1 崩溃现场

- exception：EXC_BAD_ACCESS / SIGSEGV，KERN_INVALID_ADDRESS at 0x0
- **faultingThread=22**，`legacyInfo.threadTriggered.name = "KSCrash Exception Handler (Primary)"`
- faultingThread 调用链：
  ```
  _platform_strlen            (libsystem_platform +0x18e4)   <- 顶帧
  addJSONElement              (AppSDK +0x121294)
  wpk_kscrashreport_writeStandardReport (AppSDK +0x121030)
  onCrash                     (AppSDK +0x124968)
  wpk_kscm_handleException    (AppSDK +0xfb1f0)
  handleExceptions            (AppSDK +0x101730)
  _pthread_start
  ```
- T22 寄存器：x0=0xd、x1=0x0、x2=0xd、pc=0x19e1448e4。instructionByteStream.atPC 首指令 = `ldr q0, [x1]`（向量化 strlen 主体；前一行 `and x1, x0, #0xfffffffffffffff0` 把 x0=0xd 对齐成 x1=0）→ 读 0x0 崩溃。**strlen 的入参 = 0xd（13），不是 NULL，是小整数伪指针。**
- **主线程 T0（com.apple.main-thread）未崩溃**：pc=0x1076f1ba4 = AppSDK+0xa9ba4 = `__52-[BTHttpManager httpPOSTWithURLStr:params:finished:]_block_invoke_2` 的尾声 `ldp x29,x30,[sp,#0x30]`（函数 0xa9ab4-0xa9bb8），lr=0x1076f1ba0（=AppSDK+0xa9ba0，与"刚执行完 0xa9b9c 的 bl release、顺序执行到 0xa9ba4"一致）。调用链 delegate didCompleteWithError → HTAFHTTPSessionManager dataTask block → BTHttp block_invoke_2 —— 主线程在 HTTP 完成回调里**正常运行**。→ **BTHttpManager NULL 解引用假设证伪。**

### 1.2 strlen 入参 0xd 的来源（根因）

`writeStandardReport`（AppSDK 0x121010）读 KSCrash 全局 `_g_userInfoJSON`（__bss 0x1B4F798）：
```
0x121010: adrp x8, #0x1b4f000
0x121014: ldr  x2, [x8, #0x798]      ; x2 = _g_userInfoJSON
0x121018: cbz  x2, #0x12103c         ; 仅判 NULL —— 0xd 非 NULL，漏网
0x12101c-0x12102c: addJSONElement(writer, "user", x2, 0)
```
`addJSONElement`（0x121250）对 x2 调 `strlen`（0x121290 `bl` → 0x121294 返回地址 = 帧 #1）→ strlen(0xd) 崩溃。

`_g_userInfoJSON` 唯一写入者是 `_wpk_kscrashreport_setUserInfoJSON`（0x121344，存 `strdup(arg)`，合法堆指针）——**它不可能产出 0xd**。全二进制 adrp#0x1b4f000 引用扫描：除 KSCrash 自身的读/写外，**唯一把 13 写进 0x1B4F798 的是 cave gate 函数**：

```
; cave gate 0xCBE1E8 运行时填充 11 个手动 CFString 结构体（__bss 0x1B4F680 起，每个 0x20 字节）
; 结构体布局：isa+0x00 / flags+0x08 / str+0x10 / length+0x18
0xcbe2d0: add  x12, x11, #0x9c8       ; x12 = 0xCBE9C8 = "pvt_fake_comb"
0xcbe2d4: str  x12, [x8, #0x790]      ; n=8 str  字段 -> 0x1B4F790 (_g_introspectionRules.2)
0xcbe2d8: str  x9,  [x8, #0x780]      ; n=8 isa  字段 -> 0x1B4F780 (_g_introspectionRules.0)
0xcbe2dc: str  x10, [x8, #0x788]      ; n=8 flags字段 -> 0x1B4F788 (_g_introspectionRules.1)
0xcbe2e0: mov  x12, #0xd              ; length = 13 ("pvt_fake_comb" 长度)
0xcbe2e4: str  x12, [x8, #0x798]      ; n=8 length字段 -> 0x1B4F798 = _g_userInfoJSON !!!
```

**结构体 n=8/n=9 与 KSCrash/WPK 全局变量重叠（自 build13 起）：**

| 结构体字段地址 | 重叠的 KSCrash/WPK 全局 | gate 写入值 |
|---|---|---|
| 0x1B4F780 | `_g_introspectionRules.0` | n=8 isa |
| 0x1B4F788 | `_g_introspectionRules.1` | n=8 flags (0x7c8) |
| 0x1B4F790 | `_g_introspectionRules.2` | n=8 str (0xCBE9C8) |
| **0x1B4F798** | **`_g_userInfoJSON`** | **n=8 length = 13 = 0xd** |
| 0x1B4F7A0 | `_g_userSectionWriteCallback` | n=9 isa |
| 0x1B4F7A8 | `_sharedInstance._sharedClient` | n=9 flags |
| 0x1B4F7B0 | `_sharedInstance.onceToken` | n=9 str |
| 0x1B4F7B8 | `_g_installed` | n=9 length = 13 |

n=9 = `'pvt_fake_user'`（0xCBE9E8，长度 13）。结构体 n=10 `'textFields'` @0x1B4F7C0 落在空闲带（安全）。

### 1.3 触发时序

1. build13-18 的 cave 补丁（账号密码登录）在 __bss 0x1B4F680 放 11 个 CFString 结构体，由 gate 函数（hook 0x5E5E8 → 0xCBE1E8）运行时填充。
2. 官方平台死 → 登录 HTTP 请求完成（回调在主线程）→ 触达 cave UI → **gate 运行** → 结构体 n=8/n=9 填充 → `_g_userInfoJSON` 被写成 13、`_g_userSectionWriteCallback`/`_sharedClient`/`_g_installed` 等被写脏。
3. 之后**任何**崩溃（原始崩溃，build18 中不可见——报告写入器死前未写完）→ KSCrash handler 跑 `writeStandardReport` → 读 `_g_userInfoJSON=0xd` → strlen(0xd) → **二次 SIGSEGV**（即 181350 captured 崩溃）。
4. build13/14/16 登录前终止（cave 未运行）→ 未暴露；build16 首次触达 cave UI（叠加裸串 SEL bug）；build17 修 SEL 后暴露 _Block_copy（ASLR）；build18 修 _Block_copy 后暴露本重叠。**三次 captured 崩溃全是这一 strlen 二次崩溃。**

> 注：`_g_userSectionWriteCallback` 被写脏后，若报告写入器走过 0x121054/0x121074（`blr x8`）也会崩；`_sharedInstance._sharedClient` 被写脏（0x7c8）后若被解引用也会崩——它们都可能是 build18 "被掩盖的原始崩溃"的成因。搬迁结构体后这些全局不再被写脏。

## 2. build19 修复（tools/patch_build19.py）

**原则**：把重叠的两个结构体搬到 __bss 空闲带，同步改 gate 填充与使用点的立即数；KSCrash 代码零改动。

- n=8 `'pvt_fake_comb'`：0x1B4F780 → **0x1B4F7E0**
- n=9 `'pvt_fake_user'`：0x1B4F7A0 → **0x1B4F800**
- 新址位于 n=10 `'textFields'`（0x1B4F7C0-0x1B4F7DF）之后、`_g_shouldPrintPreviousLog`（0x1B4F9AD）之前的**无符号空闲带**（0x1B4F7E0-0x1B4F9AC）；全二进制 adrp#0x1b4f000 引用扫描确认 0x1B4F7E0-0x1B4F81F 无任何占用。

**10 处补丁（均 cave 区；STR imm12<<3 / ADD imm12 编码，独立编码器+解码器校验）：**

| 偏移 | 原始 | 新 | 说明 |
|---|---|---|---|
| 0xCBE2D4 | `str x12,[x8,#0x790]` | `#0x7F0` | n=8 str |
| 0xCBE2D8 | `str x9,[x8,#0x780]` | `#0x7E0` | n=8 isa |
| 0xCBE2DC | `str x10,[x8,#0x788]` | `#0x7E8` | n=8 flags |
| 0xCBE2E4 | `str x12,[x8,#0x798]` | `#0x7F8` | n=8 length（原 `_g_userInfoJSON` 写入点） |
| 0xCBE2EC | `str x12,[x8,#0x7B0]` | `#0x810` | n=9 str |
| 0xCBE2F0 | `str x9,[x8,#0x7A0]` | `#0x800` | n=9 isa |
| 0xCBE2F4 | `str x10,[x8,#0x7A8]` | `#0x808` | n=9 flags |
| 0xCBE2FC | `str x12,[x8,#0x7B8]` | `#0x818` | n=9 length |
| 0xCBE5D8 | `add x0,x0,#0x780` | `#0x7E0` | pvt_fake_comb 结构体使用点（pvt_send JS 桥 0xCBE610） |
| 0xCBE5E4 | `add x0,x0,#0x7A0` | `#0x800` | pvt_fake_user 结构体使用点 |

结构体使用点全二进制扫描确认仅 0xCBE5D8/0xCBE5E4 两处（其余 0x120FEC-0x124B10 的引用是 KSCrash 访问自己的全局变量，地址不变、无需改，修复后读到的是干净值）。

**保留不变**：b18 的 4 处 ADRP+ADD（0xCBE39C/B0/CC/E4，回读确认在位）、gate 门 0x5E5E8→b 0xCBE1E8、11 个结构体中其余 9 个（n=0-7、n=10，均在安全区）、block 字面量、KSCrash 全部代码、原生二进制+main.js（与 b18 逐字节一致）。

## 3. 验证（全绿）

**patch 级**（tools/patch_build19.py，输入 b18 IPA）：
- 输入 sha256 核对 OK（2007d49b…356da == b18 发布值）；UUID 7d109872-7f16-38ed-98fb-791c5e964f89 OK。
- 10 处原始字节逐点校验 OK；写入后重读重解码 OK；capstone 交叉反汇编 OK（见 §2 表）。
- **全文件 diff = 16 字节**（imm12 字段仅低字节变化；10 slot × ≤4 字节内），`diff_limited_to_slots=True`；descriptor/使用目标字节不变。
- 幂等：已修复/未修复/冲突三态识别。

**产物独立复核**（不经脚本自检，/tmp 全新解压）：
| # | 项 | 结果 |
|---|---|---|
| 1 | unzip 完整性 | OK（testzip 无错） |
| 2 | 10 slot 回读反汇编 | 全 OK（str→#0x7E0-818 / add→#0x7E0,#0x800） |
| 3 | b18 4 slot（ADRP+ADD）在位 | OK |
| 4 | AppSDK sha256 | `95ee9a6dec15a89080406261d8d0f0449405f2e713ef588ff34d1ce7e7e40a54`（b18 `aabef184…` → b19） |
| 5 | vs b18 AppSDK diff | 16 字节，全在 10 slot 内 |
| 6 | UUID | 7d109872-7f16-38ed-98fb-791c5e964f89（不变） |
| 7 | Info.plist | com.hortor.yqzd.pvt / 1.0.16 / **CFBundleVersion 19** |
| 8 | 条目数 | 389（与 b18 同） |
| 9 | 未签名 | 0 处 _CodeSignature / embedded.mobileprovision（与 b17/b18 一致） |
| 10 | 新结构体区 0x1B4F7E0-0x1B4F81F 占用扫描 | 无其它代码引用（无冲突） |
| 11 | sha256 + 归档 | `1d733739e279b4505d67d5b5dacac23612834f1d342cf293db0d89734aa2ae8b`；sidecar + 本记录在档 |
| 12 | 用户重签 + 真机 | **待用户**（不伪造真机结果） |

## 4. 真机验证清单（用户步骤）

1. 重签安装 build19（全能签/轻松签 或 ldid ad-hoc，见 RESIGN-GUIDE）。
2. 启动 → 账号密码登录弹窗正常弹出、**不闪退**（build16-18 的 cave 触达路径崩溃点已修）。
3. 若仍闪退：本次 KSCrash 报告写入器已不会再因 `_g_userInfoJSON` 崩溃 → **将产出完整 .ips**（不再被二次崩溃掩盖），把新 .ips 交给下一轮定位"原始崩溃"。
4. 预期：build18 被掩盖的原始崩溃若由本次写脏的全局（`_sharedClient`/`_g_installed` 等）引起，则 build19 一并不再复现。

## 5. 回退

- build18（pin 在档 `/root/yqzd-b18-work/out/yqzd_pvt_v1.0.16_b18.ipa`，sha256 2007d49b…356da）——但 build18 含同一结构体重叠 bug，cave UI 触达时复现闪退；**build19 为修复版，优先**。

## 6. 配套状态

- 服务端：未改动（本修复纯客户端 AppSDK 二进制补丁）。
- fakeonline：未改动（`pvt_fake_comb`/`pvt_fake_user` 字符串及其 JS 桥使用点保留，仅结构体地址搬迁）。
- 未含：build18 被掩盖的"原始崩溃"之独立修复（本 .ips 不可见；build19 修好报告写入器后，下一份 .ips 才能定位）。