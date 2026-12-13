# Build18（从零）：b17 原生登录 Block 崩溃——独立确认 + ASLR 指针修复

> 子代理：yqzd-b18-aslr · 2026-12-13 · 分支 `fix/build18-from-scratch`（基于 `release/b17-cave`@b55560a）
> 本文档为**从零独立核实**结果：不盲信历史偏移/旧 `fix/build18-block-aslr` 脚本，全部结论以
> 实际输入二进制（b17 IPA sha256 `7bb7dcac…f2a3`）与 163409.ips 崩溃报告为准。

## 0. 准话（验收矩阵 1–6 静态/构建项）

| # | 项 | 结果 |
|---|---|---|
| 1 | 原始二进制分析 → 真实崩溃原因 | **确认**：cave 用 MOVZ/MOVK 把 image-relative VM address 写成静态绝对指针；_Block_copy 从 blk+0x18 读到静态 descriptor 值 0x15CB970 并解引用 → ASLR slide 下崩溃（详见 §2/§3） |
| 2 | ASLR 分析 → 地址生成问题 | **确认存在**：4 处 MOVZ/MOVK 静态绝对指针（§2.3）；AppSDK 自带编译产物对同一 descriptor 用 ADRP+ADD（slide-safe，§2.4）——cave 写法与厂商写法不一致即根因 |
| 3 | 补丁实现 → 指令+目标地址正确 | **完成**：4 处 MOVZ/MOVK → ADRP+ADD，capstone 回读目标全部正确（§4.2） |
| 4 | 静态检查 → Mach-O 校验全过 | **完成**：UUID/架构/地址映射/原始指令/写入后重解码/全文件 diff 32 字节仅限 slot/目标字节不变/gate 在位（§4.3） |
| 5 | IPA 构建 → 结构完整 | **完成**：389 entries 保持、Payload/ 唯一顶层、ZIP 完整性 OK、Info.plist 二进制格式保持、CFBundleVersion 17→18（§5） |
| 6 | 签名 → 真机能装 | **结构检查完成**：未签名产物（与 b17 同流程），需用户重签（全能签/轻松签 或 ldid）；Linux 无 Apple codesign，签名链完整验证未执行（§5.3） |
| 7–12 | 启动/登录/WS/游戏 API/场景/稳定性 | **未验证**——需用户重签安装后真机实测（本环境无 iOS 设备） |

## 1. 输入与崩溃报告

- 输入 IPA：`yqzd_pvt_v1.0.16_b17_cave.ipa`（release pvt-v1.0.16-b17-cave）
  sha256 `7bb7dcaca00bc0ffb44c1616ce5f2d745c7afbf6e365c543793fbd3d8806f2a3`（VPS 归档核对一致；构建全程未改动，结束后复验仍一致）。
- 崩溃报告：`mousegame-mobile-2026-12-13-163409.ips`（build_version=17，iOS 27.0 24A437，
  incident A7E64C5A-5A66-4430-9B48-E0AA360F2F55）。
  - **注意**：.ips 顶层 exception 为 `KERN_INVALID_ADDRESS at 0x0`，但 triggered 线程是
    **KSCrash Exception Handler 线程**（`_platform_strlen` ← `addJSONElement` ←
    `wpk_kscrashreport_writeStandardReport` ← `onCrash`，x1=0 → strlen(NULL) 二次故障）。
    顶层 exception 记录的是**二次崩溃**；原始（主线程）崩溃状态保存在主线程 threadState 中。
    计划书所记 "FAR 0x15cb978" 与主线程寄存器 x8=0x15CB970 一致（descriptor+8 = size 字段），
    为原始崩溃的解引用地址（推算值；.ips 未直接记录主线程 faulting address 字段）。

### 1.1 主线程崩溃现场（.ips threadState，逐寄存器核对）

```
pc = 0x2d4a85c64  = libsystem_blocks.dylib(base 0x2d4a85000) + 0xc64  → _Block_copy 内
lr = 0x1921d7da4  = libobjc.A.dylib(base 0x1921d0000) + 0x7da4        → objc_setProperty_nonatomic_copy
x8  = 0x00000000015cb970   ← 静态 descriptor 值（未 slide！）
x14 = x15 = 0x2e0310230 = _NSConcreteStackBlock（libsystem_blocks）  ← block isa（GOT 绑定，slide-safe）
x2 = 0, x3 = 0x38
```

调用链（主线程 frames）：

```
_Block_copy (libsystem_blocks+0xc64)
objc_setProperty_nonatomic_copy (libobjc+0x7da4)
+[UIAlertAction _actionWithTitle:descriptiveText:image:style:handler:shouldDismissHandler:] (UIKitCore+0x8ea54c)
+[UIAlertAction _actionWithTitle:image:style:handler:shouldDismissHandler:] (UIKitCore+0x8ea698)
+[UIAlertAction actionWithTitle:style:handler:] (UIKitCore+0x8ea7e0)
_Oo0fl_62896… (AppSDK+0xcbe410)          ← cave gate 函数（bl 0x100fd60 的返回地址）
__118-[HTAFHTTPSessionManager dataTaskWithHTTPMethod:…]_block_invoke_2 (AppSDK+0x817a4)
__74-[HTAFURLSessionManagerTaskDelegate URLSession:task:didCompleteWithError:]_block_invoke (AppSDK+0x11c64)
→ libdispatch → CFRunLoop → UIApplicationMain
```

### 1.2 ASLR slide（usedImages 实锤）

| image | base | 说明 |
|---|---|---|
| AppSDK | **0x104aec000** | UUID 7d109872-7f16-38ed-98fb-791c5e964f89（与输入二进制一致）|
| libsystem_blocks | 0x2d4a85000 | _Block_copy 所在 |
| libobjc | 0x1921d0000 | objc_setProperty_nonatomic_copy 所在 |
| mousegame-mobile | 0x100350000 | 主程序 |

AppSDK 首选 vmaddr=0 → **slide = 0x104aec000**（约 4.2GB）。此 slide 下：
- 静态值 0x15CB970（descriptor）→ 未映射（远低于 image base 0x104aec000）→ 解引用即崩。
- 真实 descriptor 运行时地址 = 0x104aec000 + 0x15CB970 = 0x116FA5970。
- 静态 invoke 0xCBE47C/E5CC/E6FC 同样未映射（block 调用时的第二潜伏崩溃点）。

## 2. 二进制独立核实（b17 AppSDK，sha256 `1639d2ce…39b1`）

### 2.1 容器/架构/UUID

- thin arm64 dylib（**非 FAT**；cputype=0x0100000C, cpusubtype=0, filetype=6），49,640,432 字节。
  （脚本仍实现 FAT/Universal → ARM64 slice 选择，含自动化测试，供其他输入复用。）
- LC_UUID = `7d109872-7f16-38ed-98fb-791c5e964f89` ✓ 与崩溃报告一致。

### 2.2 地址映射（load commands 实核，绝不混用）

| segment | vmaddr | vmsize | fileoff | filesize |
|---|---|---|---|---|
| __TEXT | 0x0 | 0x15c8000 | 0x0 | 0x15c8000 |
| __DATA | 0x15c8000 | 0x5ec000 | 0x15c8000 | 0x588000 |
| __LINKEDIT | 0x1bb4000 | 0x1408000 | 0x1b50000 | 0x14073f0 |

**本二进制 __TEXT 与 __DATA 均 vmaddr==fileoff** → 对全部补丁目标而言 VM address 与 file offset
数值相同（仅 __LINKEDIT 不同）。历史偏移在两种解释下均成立；脚本仍按 load commands 显式映射
（`vm_to_off`/`off_to_vm`），不依赖该巧合。

关键 section：`__TEXT,__text` 0x4000..0xffd7a4；`__DATA,__got` 0x15c8000（size 0x1290）；
`__DATA,__const` 0x15cb6b0（size 0x6b580）；`__DATA,__bss` 0x1b4d330（size 0x64660，无文件映射）。

### 2.3 四处补丁位点（实际字节核实）

| slot | VM=file offset | 原始指令（实读字节） | 合成值 | 寄存器 |
|---|---|---|---|---|
| descriptor | 0xCBE39C | `0xD2972E0B` MOVZ x11,#0xB970 + `0xF2A02B8B` MOVK x11,#0x15C,lsl#16 | **0x15CB970** | x11 |
| login invoke | 0xCBE3B0 | `0xD29C8F8C` MOVZ x12,#0xE47C + `0xF2A0196C` MOVK x12,#0xCB,lsl#16 | **0xCBE47C** | x12 |
| cancel invoke | 0xCBE3CC | `0xD29CB98C` MOVZ x12,#0xE5CC + 同上 MOVK | **0xCBE5CC** | x12 |
| task invoke | 0xCBE3E4 | `0xD29CDF8C` MOVZ x12,#0xE6FC + 同上 MOVK | **0xCBE6FC** | x12 |

四处均位于 `__TEXT,__text`（cave 死区代码内），历史偏移**全部核实无误**。

### 2.4 目标对象核实

- **Descriptor 0x15CB970**（`__DATA,__const`）：`{reserved=0, size=0x28, copy=0x4FE0,
  dispose=0x4FE8, signature=0x130A5F9}`。symtab 符号实锤：
  `___block_descriptor_40_e8_32s_e34_v24\x01?0\x01"NSDictionary"8\x01"NSError"16`
  （section 18 = `__DATA,__const`）——**编译器生成的真实 Block descriptor**
  （类型编码 `v24@?0@"NSDictionary"8@"NSError"16` = NSDictionary/NSError 回调型 block）。
  copy/dispose 指向 `___copy_helper_block_e8_32s`/`___destroy_helper_block_e8_32s`
  （0x4FE0/0x4FE8，__text 内 thunk，尾调用 `__stubs` 懒绑定符号——stub 间接层 slide-safe）。
- **invoke 目标**：0xCBE47C（`sub sp,sp,#0x60` 完整函数头，读 `[x0+0x20]` capture）、
  0xCBE5CC（`sub sp,sp,#0x30` 完整函数头）、0xCBE6FC（**单条 `ret`**——task block 为空操作占位，
  b13 起即如此，b18 不改其行为，仅记录）。三者均在 `__TEXT,__text` cave 区。
- **Gate 0x5E5E8**：symtab 符号 `-[HTLoginUtils pushLoginVCisOutOPen:withHandler:]`（type N_SECT，
  section 1）实锤；指令 `0x14317F00` = `b 0xCBE1E8`（cave 入口）✓。
- **GOT 0x15C8510**（cave isa 来源）：AppSDK 自身编译代码约 600 处 `adrp+ldr [GOT+0x510]`
  引用；崩溃寄存器 x14/x15=`_NSConcreteStackBlock` 实锤其运行时绑定值。**dyld 管理、slide-safe，
  不是崩溃原因，b18 不改**。
- **GOT 0x15C84C0**：objc_msgSend（cave msgSend 路径），同样不改。

### 2.5 Block ABI（本二进制实证）+ 厂商对照

cave 与 AppSDK 自带 block 构造使用同一布局（block literal，40 字节 = descriptor size 0x28）：

```
+0x00  isa        = _NSConcreteStackBlock（GOT 0x15C8510，dyld 绑定，slide-safe）
+0x08  flags      = 0xC2000000（AppSDK 自带 block 同值——常量 @0x1105718）
+0x10  invoke     = block 函数指针
+0x18  descriptor = Block descriptor 指针   ← _Block_copy 从这里读（崩溃寄存器 x8 实锤）
+0x20  captures   = 捕获对象（alert VC 等）
```

**AppSDK 自带构造**（如 0x8ACD0，`__118-[HTAFHTTPSessionManager dataTaskWith…]` 系 block）：

```asm
0x8ace4: ldr  x9, [x9, #0x510]      ; isa = GOT[0x15C8510] = _NSConcreteStackBlock
0x8acec: str  x9, [sp, #8]          ; block+0x00
0x8acf4: ldr  d0, [x9, #0x718]      ; d0 = 0xC2000000（flags 常量）
0x8ad00: str  d0, [sp, #0x10]       ; block+0x08
0x8ad04: adrp x10, #0x15cb000       ; ┐
0x8ad08: add  x10, x10, #0x970      ; ┘ descriptor 0x15CB970 —— ADRP+ADD（slide-safe!）
0x8ad0c: stp  x9, x10, [sp, #0x18]  ; block+0x10 invoke / block+0x18 descriptor
0x8ad10: str  x0, [sp, #0x28]       ; block+0x20 capture
```

**对照结论**：厂商代码对同一 descriptor 用 **ADRP+ADD**；b13 cave 却用 **MOVZ/MOVK 硬编码**
（descriptor + 3 个 invoke 共 4 处）。flags 0xC2000000 与厂商 block 相同 → 运行时不会对该
descriptor 触发静态 copy helper 调用路径（厂商 block 在 ASLR 下正常工作即为实证），故
**修 4 处指针即可，flags/isa/capture 均无需改动**。

## 3. 根因链（逐指令）

1. HTTP 回调（`HTAFURLSessionManagerTaskDelegate` → `HTAFHTTPSessionManager block_invoke_2`）
   调用 `-[HTLoginUtils pushLoginVCisOutOPen:withHandler:]`（IMP 0x5E5E8）→ gate `b 0xCBE1E8` 入 cave。
2. cave（0xCBE1E8 起）构造 UIAlertController + 3 个 block（__bss 0x1B4F600/628/650）：
   - isa ← GOT[0x15C8510]（`adrp+ldr`，slide-safe ✓）
   - flags = 0xC2000000（常量 ✓）
   - **invoke ← MOVZ/MOVK 静态 0xCBE47C/E5CC/E6FC**（0xCBE3B0/CC/E4 写入，✗ ASLR 下错误）
   - **descriptor ← MOVZ/MOVK 静态 0x15CB970**（0xCBE39C 写入 x11，✗ ASLR 下错误）
   - capture ← alert VC（运行时对象 ✓）
3. cave 调 `+[UIAlertAction actionWithTitle:style:handler: blk_login]`（0xCBE40C `bl`，
   返回地址 0xCBE410 = 崩溃栈帧 ✓）。
4. UIKitCore → `objc_setProperty_nonatomic_copy`（handler copy 属性）→ `_Block_copy(blk)`：
   读 isa（_NSConcreteStackBlock ✓）→ **读 blk+0x18 descriptor = 0x15CB970（静态，x8 ✓）**
   → 解引用（descriptor size 字段 +8 = 0x15CB978）→ slide 0x104AEC000 下未映射 →
   **主线程 EXC_BAD_ACCESS（原始崩溃）**。
5. AppSDK 内建 KSCrash 捕获 → 写报告线程 `strlen(NULL)` → **二次崩溃 0x0**（.ips 顶层 exception，
   triggered 线程）。二次故障掩盖了原始 faulting address 的记录。

**根因**：b13–b17 cave 用 MOVZ/MOVK 把 image-relative VM address 当静态绝对指针写入 Block
literal（descriptor + 3 invoke），未做 ASLR slide 调整。b16 崩溃（SEL 未 intern）发生在 gate
更早阶段（block 构造之前），掩盖了此问题；b17 修复 SEL 后流程首次走到 block copy → 暴露本崩溃。

## 4. 修复（tools/patch_build18.py，从零实现）

### 4.1 方案

4 处 MOVZ/MOVK → **ADRP+ADD**（PC-relative，运行时 = slide + 目标；与厂商写法一致）：

| slot | 新指令 | 目标 | delta（页） |
|---|---|---|---|
| 0xCBE39C | `adrp x11,#0x15cb000; add x11,x11,#0x970` | 0x15CB970（__DATA,__const） | +0x90D (2317) |
| 0xCBE3B0 | `adrp x12,#0xcbe000; add x12,x12,#0x47c` | 0xCBE47C（__TEXT,__text） | 0（同页） |
| 0xCBE3CC | `adrp x12,#0xcbe000; add x12,x12,#0x5cc` | 0xCBE5CC | 0 |
| 0xCBE3E4 | `adrp x12,#0xcbe000; add x12,x12,#0x6fc` | 0xCBE6FC | 0 |

目标均与补丁指令在**同一 Mach-O image** 内（同文件 segment 映射核实）；ADRP 可达范围 ±2^20 页
（±4GB）——最大 delta 2317 页，远小于上限；ADD 立即数 0x970/0x47C/0x5CC/0x6FC 均 ≤ 0xFFF。
寄存器沿用原始 MOVZ/MOVK 目标（x11/x12），不额外破坏寄存器状态。

### 4.2 安全机制（任务书 §6 十项，全部实现）

① IPA 输入检查（存在/ZIP testzip/app 定位/输入 sha256 核对/输出路径≠输入）
② Mach-O 识别（FAT→ARM64 slice 选择+slice 内偏移补丁；thin 直用；b17 实际为 thin）
③ UUID 校验（不符终止）
④ 地址映射（load commands → VM↔file offset↔segment↔section；slot/target 全部显式映射）
⑤ 原始指令校验（字节级+语义级 MOVZ/MOVK 解码核对；不符即停不覆盖）
⑥ ADRP+ADD 独立编码器+解码器（范围/符号扩展/寄存器/对齐校验）+ 自动化测试 24 项
⑦ 写入后验证（重读重解码 + capstone 交叉反汇编 + 全文件 diff 仅限 slot 区域 +
   descriptor/invoke 目标/gate 字节不变 + 目标仍可定位）
⑧ 幂等性（未修复/已正确修复/未知冲突 三态；真实 b18 输出重打 → 4×already_patched、0 字节变化、
   输出 IPA sha256 不变）
⑨ 完整性报告（patch_report.json/.txt：输入输出 SHA-256、UUID、架构、segment、每 slot 原始/新
   字节+反汇编+地址计算过程、验证状态）
⑩ 签名/结构检查（Bundle ID、CFBundleVersion、Embedded Frameworks、entitlements、
   provisioning、_CodeSignature、SC_Info、LC_CODE_SIGNATURE；Linux 无 codesign——仅结构检查，
   如实标注）

### 4.3 自动化测试（tools/test_patch_build18.py，24 项全过）

ADRP/ADD 往返（多 pc/target/rd）；±2^20 页边界（含拒绝）；ADD 0..0xFFF 边界（含拒绝）；
寄存器编码 0..31（含拒绝）；页内偏移对齐；真实二进制已知向量（厂商 ADRP+ADD 模式 + cave
MOVZ/MOVK 4 对）；4 slot 新指令对；三态识别；幂等双打；FAT 选择/优先级/回退/拒绝/slice 偏移；
capstone 交叉反汇编。

## 5. Build 18 产物

### 5.1 输出

- **IPA**：`/root/yqzd-b18-work/out/yqzd_pvt_v1.0.16_b18.ipa`
  - sha256 **`2007d49b7da1fe487982b56a9c9ed6ed92c4e749f2b0b4b2288abccd65b356da`**
  - size 37,703,445；389 entries（与 b17 相同）；Payload/ 唯一顶层；ZIP 完整性 OK
- **AppSDK（b18）**：sha256 `aabef1844c6344808de069947e4cc53847a32d0d729c9789a215cbb8462403c1`
  （b17 为 `1639d2ce…39b1`）；diff **恰 32 字节**，全部位于 4 个 slot 区域；UUID 不变；
  descriptor/gate/invoke 目标字节不变。
- **报告/日志**：`out/patch_report.json`、`out/patch_report.txt`、`logs/build_log.txt`
- **回滚保留**：原始 IPA（`input/`，sha256 复验未变）、原始 AppSDK（`backup/AppSDK.b17.orig`
  + `.sha256`）；输出全部在独立目录，未在已打补丁 IPA 上叠加。

### 5.2 变更清单（b17 → b18）

| 项 | b17 | b18 |
|---|---|---|
| AppSDK 0xCBE39C/B0/CC/E4 | MOVZ/MOVK 静态绝对指针 | ADRP+ADD（slide-safe） |
| Info.plist CFBundleVersion | 17 | 18（二进制 plist 格式保持；BundleID com.hortor.yqzd.pvt 不变；ShortVersion 1.0.16 不变） |
| 其余 387 个 zip entries | — | 逐字节原样保留 |

### 5.3 签名状态（如实）

- b18 与 b17 同为**未签名发布产物**：无 `_CodeSignature` 资源目录、无 `embedded.mobileprovision`、
  无 entitlements 文件；SC_Info（App Store dump 残留）原样保留。
- 主程序 + AppSDK/GDTMobSDK/LitemizeSDK 二进制内仍留有旧 LC_CODE_SIGNATURE blob
  （Tquic 无）——b17 即如此；b18 补丁后 AppSDK 的旧签名残迹相对新字节失效（与 b17 同状态）。
- **安装前必须用户重签**（全能签/轻松签 用户证书，或 ldid ad-hoc，流程同 b17 RESIGN-GUIDE；
  保持 BundleID com.hortor.yqzd.pvt）。Linux 环境无 Apple codesign——签名链完整验证未执行。

## 6. 未验证/未完成项（明确列出）

1. **真机验证（验收 7–12）未执行**：登录弹窗显示、Login 私服会话、Cancel 匿名进游戏、
   WebSocket 建连、游戏 API、场景加载、多轮稳定性——全部需用户重签安装后实测。本环境无 iOS 设备，
   不伪造任何真机结果。
2. 163409.ips 主线程原始 faulting address 无直接字段记录（顶层 exception 为 KSCrash 二次崩溃
   0x0）；"0x15CB978" 为 descriptor+8 推算值（与 x8=0x15CB970 寄存器实锤一致）。若需逐指令
   复核主线程 faulting address，需崩溃当场的 mach exception 记录（现有材料已足够定位根因）。
3. TASK_FN 0xCBE6FC 为单条 `ret`（task block 空操作占位，b13 起即如此）——b18 未改其行为；
   若私服流程需要 task block 实际功能，属后续需求（非本修复范围）。
4. 未上传 Release、未更新全能签源、未生成任何公网下载链接（按任务书要求）。
5. 分支 `fix/build18-from-scratch` 提交于本地 worktree；是否 push/开 PR 由 lead/用户决定。

## 7. 复现命令

```bash
# 测试（24 项）
python3 tools/test_patch_build18.py
# 构建（独立输出目录，不覆盖输入）
python3 tools/patch_build18.py <b17.ipa> <output_dir>
# 产物：output_dir/yqzd_pvt_v1.0.16_b18.ipa + patch_report.json/.txt
```