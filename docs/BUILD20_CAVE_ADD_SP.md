# build20 — cave 尾声 `add wsp`（32 位）破坏 SP 根因修复

> 子代理：yqzd-b20-crash · 2026-12-13 · 仓库 GM888888456/yqzd-private-server
> 产物：`yqzd_pvt_v1.0.16_b20.ipa`（未签名）· sha256 `8117992b0b52f3083b85877d6e33cb7fd92d55213810006c035a77f56ca0d830`
> 崩溃报告：`mousegame-mobile-2026-12-13-190156.ips`（build 19，iPhone15,4 / iOS 27.0）

## 0. 准话

| 问 | 答 |
|---|---|
| build19 闪退（190156.ips）根因？ | **cave 4 个函数的尾声复位指令是 `add wsp, wsp, #imm`（32 位 ADD，sf=0）而非 `add sp, sp, #imm`（64 位，sf=1）**。AArch64 写 WSP 会把 SP 高 32 位零扩展——cave 函数一返回，主线程 SP（真实栈 0x16dxxxxxx）高 32 位被清零，指向未映射低 4GB；返回后第一条栈读取（BTHttpManager block 尾声 `ldp x29,x30,[sp,#0x30]` @0xa9ba4）即 EXC_BAD_ACCESS（far=0x6d1fa340=sp+0x30，Translation fault）。 |
| 崩溃链？ | 官方平台死 → `BTHttpManager httpPOSTWithURLStr:params:finished:` 的 POST 失败 → 完成回调 block_invoke_2（0xa9ab4-0xa9bb8）→ `finished` block 尾调用链 → `-[HTLoginUtils pushLoginVCisOutOPen:withHandler:]`（IMP 0x5E5E8，被 hook 成 `b pvt_gate`）→ cave gate（0xCBE1E8）present 私服登录 UI → gate 尾声 `add wsp,wsp,#0x40`（0xCBE474）清零 sp 高 32 位 → `ret` 回 block 0xa9b98 → block 尾声 `ldp` 读 0x6d1fa340 → 崩。 |
| 数值核对？ | block 入口 sp=0x16d1fa310（fp=0x16d1fa340=入口sp-0x10 反推）；尾调用链不改 sp，gate 帧 sp=0x16d1fa2d0；`add wsp,wsp,#0x40` = (0x16d1fa2d0+0x40) 零扩展 = **0x6d1fa310 = .ips sp**；far=sp+0x30=**0x6d1fa340 = .ips far**；lr=0xa9ba0 = 0xa9b9c `bl release` 的返回地址。全部吻合。 |
| bug 来源？ | **patch_build13.py 的 `add_sp()` 编码器 base 误用 0x11000000（32 位 ADD），正确应为 0x91000000（64 位）**；同文件 `sub_sp()` 用 0xD1000000（64 位，正确）。build13 写 cave 时 4 个函数尾声全部经此编码器 → 4 处坏编码。 |
| build19 修复引入？ | **否（pre-existing，build13 引入）**。build13-18 期间 gate 一运行、一返回就坏 sp，但 build16-18 的崩溃被 KSCrash `_g_userInfoJSON=0xd` 二次崩溃掩盖（见 build19 报告）；build19 搬走重叠结构体后 KSCrash 报告写入器恢复正常，本崩溃才以完整 .ips 现身。**build19 的 __bss 修复本身有效**（190156.ips 是干净的原始崩溃报告，KSCrash handler 线程正常等待，无 strlen(0xd) 二次崩溃）。 |
| BTHttpManager 是根因吗？ | **否**。block_invoke_2 代码本身无 bug（尾声 ldp 是正常的函数收尾）；它只是"第一个在 sp 被破坏后读栈的帧"。build20 修 sp 后该 block 正常走完。 |
| x1/x2=UIAlertController、x8=0 何解？ | 符号表噪声/无害残值：x1=0x0b000001f8d263cd、x2=0x1f8d263c8 是堆地址（不在任何 image 范围），"OBJC_CLASS_$_UIAlertController" 是崩溃报告符号器对非指针值的最近邻误配（x1 的 symbolLocation 是天文数字即露馅）；x8=0/x22=0/x21=tagged pointer 均为被调函数留下的正常残值（gate 正确保存/恢复了 x19-x24）。**不是根因线索**。 |
| 其余 9 个 cave 结构体要搬吗？ | **不要**。全二进制 adrp#0x1b4f000 引用扫描：n=0..n=7（0x1B4F680-0x1B4F77F）、n=10 'textFields'（0x1B4F7C0-0x1B4F7DF）、3 个静态 block（0x1B4F600-0x1B4F66F）**仅 cave 代码引用**，无全局重叠（0x1B4F7B0/0x1B4F7B9 是厂商代码对 KSCrash 全局的正常引用，build19 后 cave 已不写该带）。build19 只搬 n=8/n=9 是充分的。 |
| 真机验证？ | **待用户**（不伪造）。反汇编级修复 + 判别性 sp 演算全项通过；真机需用户重签安装实测（登录全链路：账号密码登录 → rolelogin → 进主城）。 |

## 1. 崩溃现场（190156.ips）

- exception：EXC_BAD_ACCESS，esr=`(Data Abort) byte read Translation fault`，far=0x6d1fa340
- faultingThread=0（主线程，matchesCrashFrame=1）
- 帧：`__52-[BTHttpManager httpPOSTWithURLStr:params:finished:]_block_invoke_2`+240（=0xa9ba4）
  ← `__118-[HTAFHTTPSessionManager dataTaskWithHTTPMethod:...]_block_invoke_2`+132
  ← `__74-[HTAFURLSessionManagerTaskDelegate URLSession:task:didCompleteWithError:]_block_invoke`+120
  ← dispatch ← UIApplicationMain
- 关键寄存器：pc=AppSDK+0xa9ba4、lr=AppSDK+0xa9ba0、**fp=0x16d1fa340、sp=0x6d1fa310**、far=0x6d1fa340
- fp/sp 矛盾：fp 表明 block 入口 sp=0x16d1fa310（真实主线程栈 0x16d1fxxxx），崩溃时 sp 高 32 位被清零 → "写 WSP 零扩展"特征
- T21 = KSCrash handler 线程（handleExceptions，mach_msg 等待）——报告写入器正常（build19 修复生效）

## 2. 指令级定位

```
; cave gate 尾声（0xCBE464-0xCBE478）——build19 现场
0xcbe464: ldp  x29, x30, [sp, #0x30]
0xcbe468: ldp  x23, x24, [sp, #0x20]
0xcbe46c: ldp  x21, x22, [sp, #0x10]
0xcbe470: ldp  x19, x20, [sp]
0xcbe474: add  wsp, wsp, #0x40      ; 0x110103FF —— sf=0！写 WSP 零扩展 SP 高 32 位
0xcbe478: ret
```

BTHttpManager block 尾声（0xa9ba4，崩溃点）：

```
0xa9b94: blr  x8                    ; 调 finished block（尾调用链 -> gate）
0xa9b98: mov  x0, x21               ; gate 返回后从这里继续（sp 已坏）
0xa9b9c: bl   objc_release          ; stub 不读栈 -> 幸存（lr=0xa9ba0 与 .ips 一致）
0xa9ba0: mov  x0, x20
0xa9ba4: ldp  x29, x30, [sp, #0x30] ; 读 0x6d1fa340 -> Translation fault（.ips pc/far）
```

全 AppSDK __text 逐字扫描（capstone word-by-word）：32 位 sp 写指令仅 cave 4 处 +
0xF2F554（ret 之后的数据字，无分支目标，后随非法指令 0xa164eafc，厂商代码不触碰）；
其余命中均在 __text 之外的 __const/__cstring 数据区（误译）。**cave 4 处即全部根因。**

## 3. build20 修复（4 处，仅 sf 位 0->1）

| 位点 | 原 | 新 | 函数 |
|---|---|---|---|
| 0xCBE474 | 0x110103FF | 0x910103FF | pvt_gate（0xCBE1E8）尾声 `add sp,sp,#0x40` |
| 0xCBE5C4 | 0x110183FF | 0x910183FF | pvt_login_invoke（0xCBE47C）尾声 `add sp,sp,#0x60` |
| 0xCBE608 | 0x1100C3FF | 0x9100C3FF | pvt_cancel_invoke（0xCBE5CC）尾声 `add sp,sp,#0x30` |
| 0xCBE6F4 | 0x110183FF | 0x910183FF | pvt_send 核心（0xCBE610）尾声 `add sp,sp,#0x60` |

+ Info.plist CFBundleVersion 19 -> 20。imm/Rn/Rd 不变、控制流不变（直线尾声）。
全文件 diff = 4 字节（每处仅最高字节 0x11->0x91）。另修 patch_build13.py `add_sp()`
base 0x11000000 -> 0x91000000（防重跑构建链复发；三态补丁脚本会识别 already-patched）。

登录链覆盖：gate（显示 UI）、登录按钮（pvt_login_invoke：读 TextField -> 私服 ucenter
POST（fire-and-forget）-> pvt_send(acc,acc,acc) 通知 JS）、取消按钮（pvt_cancel_invoke：
pvt_send(fake_comb,fake_user,fake_user) 匿名兜底）、pvt_send 核心（HTSDKProcessor 桥 ->
JS promiseList.resolve -> 进游戏）——4 条路径的返回全部修复。

## 4. 自检查清单（逐项）

1. **反汇编复核** ✓：最终 IPA 提取 AppSDK，4 函数序言/尾声对称（帧 0x40/0x60/0x30/0x60），
   尾声全部 64 位 `add sp`，wsp 残留 0；环境断言（hook 0x5E5E8=b gate、gate 序言、4 处 ret）全过。
2. **IPA 完整性** ✓：testzip 通过；389 条目（=输入）；Info.plist CFBundleVersion=20、
   BundleID com.hortor.yqzd.pvt、1.0.16；无 _CodeSignature/mobileprovision（未签名，同 b19）；
   sha256 `8117992b0b52f3083b85877d6e33cb7fd92d55213810006c035a77f56ca0d830`。
3. **修复逻辑复核** ✓：4 处是全部手写 32 位 sp 写；修复后 cave 函数返回 sp 完整复位；
   判别性演算：修复前 (0x16d1fa2d0+0x40)&0xFFFFFFFF=0x6d1fa310（复现 .ips sp），
   修复后 0x16d1fa310（复位，尾声 ldp 0x16d1fa340 落真实栈）。无回归面（仅 sf 位，imm/流不变）。
4. **一致性** ✓：b20 vs b19 逐条目对比——仅 AppSDK（4 字节）+ Info.plist（版本）不同；
   原生二进制/main.js/其余 387 条目字节一致。
5. **node --check**：N/A（build20 无 JS 改动）。补丁脚本三态 ✓：b20 自身为输入 ->
   4 处 already-patched、输出 bit 一致。
6. **判别性验证** ✓：sp 演算复现/修复两态（见 3）；capstone 对原/新字交叉反汇编
   （add wsp vs add sp）入报告。
7. **诚实标注** ✓：真机验证待用户（重签安装实测登录全链路），未伪造。

## 5. 已知边界

- 本修复只解决"gate/登录/取消/pvt_send 返回即坏 sp"。登录链后续环节（私服 ucenter
  响应、JS fakeonline、rolelogin、进主城）若有问题，需下一轮 .ips/日志定位——build20
  后 KSCrash 报告写入器已正常（build19 生效），任何新崩溃都会有完整现场。
- build13-15 若有其他未现身的崩溃面，build20 同样会放行到下一步；以真机实测为准。