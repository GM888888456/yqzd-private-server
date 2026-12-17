# Build18: 修复 b17 原生登录 Block 的 ASLR 指针

## 崩溃证据

真机报告 `mousegame-mobile-2026-12-13-163409(1).ips` 中，主线程状态记录到：

`UIAlertAction actionWithTitle:style:handler:` → `objc_setProperty_nonatomic_copy` → `_Block_copy`

主线程 PC 位于 `_Block_copy`，其线程状态 `FAR=0x15cb978`；同时 KSCrash 异常处理线程在写报告时又出现了 `strlen(NULL)` 的二次故障，所以报告顶层异常地址显示为 0。用于定位原始登录崩溃的是主线程的 `_Block_copy` 状态。b17 在 `AppSDK` 的 `0xcbe39c` 把常量 `0x15cb970` 写进 Block 的 descriptor 字段；`0x15cb970 + 8 = 0x15cb978`，与崩溃 FAR 完全吻合。

## 根因

`AppSDK` 的 Mach-O `__TEXT vmaddr=0`，代码/数据地址（如 `0x15cb970`、`0x0cbe47c`）是 image-relative VM address。iOS ASLR 将映像加载到动态 slide 上。b17 却用 `MOVZ/MOVK` 把这些 VM address 原样当作绝对指针，导致运行时访问未映射的低地址。

不应把某一次运行的基址写死；应使用同一映像内的 PC-relative `ADRP+ADD`，让 dyld slide 自动体现在运行时地址里。

## 修复范围

`tools/patch_build18.py` 仅针对已核验的 b17 AppSDK UUID：

- UUID: `7d109872-7f16-38ed-98fb-791c5e964f89`
- descriptor slot `0xcbe39c`：改为 ADRP+ADD 指向 `0x15cb970`
- login invoke slot `0xcbe3b0`：改为 ADRP+ADD 指向 `0xcbe47c`
- cancel invoke slot `0xcbe3cc`：改为 ADRP+ADD 指向 `0xcbe5cc`
- task invoke slot `0xcbe3e4`：改为 ADRP+ADD 指向 `0xcbe6fc`
- `CFBundleVersion` 从 17 提升为 18

Block 的 isa、flags、capture、descriptor 内容以及登录/取消/网络请求逻辑均不改。脚本校验 Mach-O UUID、`__TEXT` 布局、descriptor 所在的 `__DATA,__const`、原始指令、登录 hook 分支目标，并对新 ADRP+ADD 反向解码验证；支持重复执行。

## 本轮验证

- b17 上传 IPA 的 AppSDK UUID 与崩溃报告一致。
- descriptor 在 `__DATA,__const` 范围内，描述符结构为 reserved=0、size=0x28，copy/dispose/signature 字段非空。
- 新指令由 LLVM ARM64 disassembler 回读，目标分别为上述四个 VM address。
- 脚本重复运行时四组均识别为 already patched。
- IPA ZIP 完整性检查通过。

这只是针对 b17 已证实崩溃点的原生指针修复；真机弹窗、登录认证、进入游戏仍需安装 b18 后实测，不能把静态验证等同于已验证可玩。
