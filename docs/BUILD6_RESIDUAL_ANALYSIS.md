# Build 6 残留排查报告（build 5 之后）

排查对象（build 5 报告提及的两处残留）：
1. `currentReachabilityStatus` 经 0x107aac0（ObjC msgSend，"忽略 flags"）是否弹窗门
2. CTTelephonyNetworkInfo 是否用于判网络/弹窗门

分析对象：`/data/ios-build/yqzd_official/v_pvt_work_x1016/Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK`
（= build 5 已 patch 的工作副本：trampoline 0xffea18 → cave 0xc4e46c 已验证在位）

## 结论（TL;DR）

| 残留 | 是否弹窗门 | 处置 |
|---|---|---|
| 残留1：currentReachabilityStatus 经 0x107aac0 | **否** | 不 patch |
| 残留2：CTTelephonyNetworkInfo | **否** | 不 patch |

**build 5 够用，不出 build 6。** 两处残留均不在弹窗触发链上（反汇编证据见下）。
唯一仍"活"的弹窗触发路径是 HTTP 请求失败路径（与 reachability stub 无关，见 §4），私服 URL 正常时不会触发。

---

## 1. 弹窗显示点与触发链全图

### 1.1 弹窗字符串引用点（唯一）

- 弹窗串：`当前未接入互联网。请接入wifi或蜂窝网络以开始`
  - UTF-16 数据 @ `__TEXT,__ustring` **0x139e4c0**（len=24）
  - CFString 结构 @ `__DATA,__cfstring` **0x163dd70**（isa=0, flags=0x7d0, str=0x139e4c0, len=24）
- 全二进制扫描 0x163dd70 的代码引用（adrp+add）：**仅 1 处 = 0x790e4**
- 0x790e4 所在函数 **0x790c4** = 弹窗显示函数：

```
790d4: ldr  x0, [classref 0x1a91c78]        ; UIAlertController
790dc: x2 = cfstring 0x163b1d0              ; title
790e4: x3 = cfstring 0x163dd70              ; "当前未接入互联网。请接入wifi或蜂窝网络以开始"  <<<<
790ec: w4 = 1                               ; UIAlertControllerStyleAlert
790f0: bl   alertControllerWithTitle:message:preferredStyle:
79104: ldr  x0, [classref 0x1a91c80]        ; UIAlertAction
7910c: x2 = cfstring 0x163b1f0              ; button title
7911c: bl   actionWithTitle:style:handler:
7913c: ldr  x0, [classref 0x1a918b0]
79140: bl   getTopViewController
7915c: bl   presentViewController:animated:completion:
```

### 1.2 显示函数唯一入口：showNoNetworkAlert

- 0x790c4 无直接 bl 调用者；其入口为 **0x790a8 = `showNoNetworkAlert`**（重试计数门）：

```
790a8: ldr  w9, [0x1b4d504]     ; 重试计数
790b0: w10 = w9+1; str w10      ; 计数+1
790b8: cmp  w9, #4
790bc: b.le 0x790c4             ; 计数<=4 → 弹 UIAlertController（最多 5 次）
790c0: ret                      ; 计数>4 → 静默
```

- `showNoNetworkAlert` 是 **BTRequestManager** 类的实例方法
  （方法列表 0x171f1a8，32 条；类身份确认：class-info 结构 0x171f4b0 =
  {0x0000002800000081, 0x28, 0, name='BTRequestManager'@0x11685b2, **method_list=0x171f1a8**}；
  触发 receiver classref 0x1a919f0 → class 0x1ab1270，其 +0x48 → 0x171f4b0）。
  同类方法：checkNetwork(空 ret)、getCodeBook、didFinishLauchCheckNetwork、isReachable、
  getNetworkType、getCryptParams:、tryGetCryt: 等。

### 1.3 showNoNetworkAlert 的全部触发点（仅 2 处）

selref 0x1a88d08（showNoNetworkAlert）全文件 msgSend 装载点扫描（adrp+ldr 任意寄存器）：**仅 2 处**。

**(a) viewDidLoad 门 @ 0x3d41c-0x3d428**（BTRequestManager 某 VC 子类的 `viewDidLoad`，方法列表 0x1716350）：

```
3d418: ldr  x0, [classref 0x1a919f0]   ; BTRequestManager (0x1ab1270)
3d41c: bl   isReachable                ; stub 0x1066f80 → IMP 0x7919c
3d420: tbnz w0, #0, 0x3d42c            ; 可达 → 跳过
3d424: ldr  x0, [classref 0x1a919f0]
3d428: bl   showNoNetworkAlert         ; stub 0x10e2d60 → 0x790a8  <<== 弹窗
```

**(b) HTTP 请求失败路径 @ 0x79528-0x7953c**（BTRequestManager `getCryptParams:`(0x791bc) 内
`httpGetUrl:params:Finished:` 的完成 block，invoke=0x7943c）：

```
7949c: w23 = [resp errCode]
794ac: cbz  w23, success               ; errCode==0 → 成功路径
     ; errCode != 0:
794b0: ldr  w8, [0x1b4d504]            ; 重试计数（与 showNoNetworkAlert 同一计数器）
794b8: cmp  w8, #4
794bc: b.lt 0x79548                    ; <4 → 重试路径
     ; >=4:
794f4: bl   createError:withDesc:
7951c: blr  x8                         ; delegate 回调（可选）
79528: ldr  x0, [x21+0x28]             ; target
79530: x2 = @selector(showNoNetworkAlert)   ; selref 0x1a88d08
79534: d0 = 2.0
7953c: bl   performSelector:withObject:afterDelay:   ; 延迟 2s 弹弹窗  <<== 弹窗
```

---

## 2. 残留1：currentReachabilityStatus 经 0x107aac0 —— 不是弹窗门

### 2.1 0x107aac0 与 currentReachabilityStatus 的身份

- **0x107aac0** = ObjC stub，sel = **`networkStatusForFlags:`**（selref 0x1a6ec60 → methname 0x1277d61）。
- **`currentReachabilityStatus`**（IMP 0x1c9290）属于 **GDTActionReachability** 类
  （GDT 广告 SDK 内嵌的 Tony Million 风格 reachability 类；实例方法列表 0x175d9b8，17 条：
  dealloc / initWithReachabilityRef: / startNotifier / stopNotifier / isEqual: /
  networkStatusForFlags:(0x1c9210) / currentReachabilityStatus / isReachable / isConnectionRequired /
  connectionRequired / isConnectionOnDemand / isInterventionRequired / isReachableViaWWAN /
  isReachableViaWiFi / reachabilityFlags / **key / setKey:**；类名确认：class-info 结构
  0x175dbb8 → name='GDTActionReachability'@0x116a343 + list 0x175d9b8；另有工厂方法列表 0x175d8f0）。
- currentReachabilityStatus 实现（0x1c9290）：

```
1c92a8: ldr  x0, [self+0x10]      ; reachabilityRef（ivar，属性 T@^{__SCNetworkReachability=}）
1c92ac: x1 = &flags
1c92b0: bl   0xffea10             ; GetFlags 类 stub —— build5 cave：强制 w0=1, flags=2
1c92b4: cbz  w0 → ret             ; 失败返回 0
1c92b8: w2 = flags (=2)
1c92c0: bl   0x107aac0            ; [self networkStatusForFlags:2]
```

- **networkStatusForFlags: 的 GDT IMP = 0x1c9210**（"忽略 flags"的出处）：

```
1c9210: tbnz w2, #1, 0x1c921c     ; bit1(0x02)=主可达位；未置位 → return 0
1c9214: mov w0, #0; ret
     ; bit1 置位:
1c922c: bl   [self key]           ; GDTActionReachability 自己的 key 属性（key_，T@"NSString",C）
1c9230: x8 = cfstring 0x1656db0   ; str=0x131ff7a "LocalWiFiConn"（GDT 广告定向用的 reachability 实例 key 常量）
1c927c: cmp  x0, x8
1c9280: csel w0, w9, w10, ne      ; key != "LocalWiFiConn" → w9（flags=2 时 =2 可达）；否则 0
```

  即：该实现**忽略标准 SCNetworkReachability 的 Reachable 位（bit0），以 bit1 为主可达位**
  ——build 5 报告"忽略 flags"即指此。build-5 已强制 flags=2（bit1 置位）→ 此路径返回 2（可达），
  且与弹窗无关（见下）。

### 2.2 为什么不在弹窗链上（穷尽性证明）

弹窗门 (a) 的判据是 **BTRequestManager isReachable@0x7919c**：

```
7919c: adrp x8, 0x1b4d000
791a0: ldrb w8, [x8, #0x500]      ; 全局字节 [0x1b4d500]
791a4: w0 = 1 & ~w8               ; 字节=1 → 不可达 → 弹窗
```

- 全 __text 扫描（adrp 0x1b4d000 页 + 任意 str/strb/ldr/ldrb #0x500 同寄存器）：
  **[0x1b4d500] 唯一写者 = 0x79088**（`strb w10,[x9,#0x500]`，位于 0x79010）；唯一读者 = 0x791a0。
  无指针间接写（0x1b4d500 的 8 字节引用仅在 symtab）。
- 0x79010 = "Rechability : %@"（cfstring 0x163dd10，str 0x130d5c4）状态设置函数：
  入参 x1：1→"WiFi"、2→"4g"（字节=0 可达）；其它→"unknown"（字节=1 不可达）。
- 0x79010 无直接 bl 调用者；它是 block **0x15cca10** 的 invoke（block 布局 invoke@+0x10=0x79010），
  该 block 全二进制唯一引用点 = 0x78fd4（`didFinishLauchCheckNetwork` 内
  `[[HTAFNetworkReachabilityManager sharedManager] setReachabilityStatusChangeBlock:block]`，
  随后 `startMonitoring`）。
- 该 block 的唯一调用链（原始设计）：
  `startMonitoring(0x82304)` → `SCNetworkReachabilitySetCallback(stub 0xffea28, cb=0x82524)` →
  cb 0x82524 → 0x82574（flags→status 计算，bit1 主可达位）→ dispatch_async(block invoke **0x82788**) →
  调用注册的 block(0x79010, status)。
- **build 5 已把这条链全部杀死**（二进制实测）：
  - `HTAFNetworkReachabilityManager startMonitoring` IMP 0x82304 首指令 = **`ret`**（build5 三函数 patch 之一）
    → callback 0x82524 永不注册（0xffea28 的 12 个 bl 调用者中只有 0x823b8 在 startMonitoring 死体内）。
  - refresh 函数 0x82530（另一条走 0xffea10→0x82574 的路径）：**bl 调用者 = 0**；
    0x82530/0x82574/0x82788/0x82524 的指针引用全部落在 symtab 区（__LINKEDIT），无运行时引用。
  - 即使链路活着：0xffea10 已被 build-5 cave 强制 flags=2 → 0x82574 算出 status=2 →
    0x79010(2) → 字节=0（可达）→ 仍不弹窗。
- **GDTActionReachability / currentReachabilityStatus / 0x107aac0 不在此链的任何环节**：
  字节唯一写者是 0x79010；showNoNetworkAlert 仅 (a)(b) 两个触发点，均不涉及 GDT。
- GDTActionReachability 的消费方（currentReachabilityStatus stub 0x1033fa0 的 13 个 bl 调用者：
  0x18b5c8、0x1cd074、0x9bfa68、0x9c3778、0x9c806c、0x9c833c、0x9c8c98、0x9c8d00、0x9e2aa4、
  0xb17e84、0xb17f24、0xdb1650、0xdb1738）全部是广告/网络监控代码，无一写字节、无一调
  showNoNetworkAlert。
- isReachable stub（0x1066f80）仅 3 个调用者：0x3d41c（viewDidLoad 门，见上）、
  0x3a744（BTRequestManager readPlist 前置门——读同一死字节，build5 下恒可达）、
  0x1c123c（上传管理器 `[[self reachability] isReachable]` 门——上传排队逻辑，非弹窗）。

**判定：残留1 不是弹窗门。** build-5 的 0xffea10 cave（flags=2）已覆盖该路径的语义
（GDT 路径在 flags=2 下返回可达），且该路径本来就不接弹窗。

---

## 3. 残留2：CTTelephonyNetworkInfo —— 不是弹窗门

- AppSDK 内 "CTTelephonyNetworkInfo"（0x119405f）出现在**属性类型编码**中：
  `T@"CTTelephonyNetworkInfo",&,N,V_info`（某广告/视频类的 `info` 属性，邻近
  durationWatched/sharedStyle/dynamicAbstractView:videoMuted 等视频广告方法名）。
- `currentRadioAccessTechnology`（selref 0x1a5d190，stub 0x1033f80）的 bl 调用者（7 个）：
  **0x1cd118、0x46f740、0x9a8aa8、0x9e2118、0x9e28e4、0xcef3ac、0xec2040**
  —— 均为广告 SDK 网络状态代码。其中 0x9e2xxx 区域是组合型网络监控
  （同区域有 SetCallback 0x9e24a4、GetFlags 0x9e29f8/0x9e2a60/0x9e2de4、
  networkStatusForFlags: stub 0x9e2540/0x9e2a70、currentReachabilityStatus stub 0x9e2aa4），
  服务于广告拉取的网络判断。
- GDTMobSDK.framework（0x5aed62）、LitemizeSDK.framework（0xfa0b5）、Tquic.framework（0x240b39）
  也各自引用 CTTelephonyNetworkInfo（SDK 自用）。
- **穷尽性**：弹窗字节 [0x1b4d500] 唯一写者 = 0x79088（0x79010 内）；
  showNoNetworkAlert 仅 (a) 0x3d428 与 (b) 0x7952c 两个触发点。
  上述 7 个 CT 调用者无一写字节、无一调 showNoNetworkAlert、无一在弹窗链上。
- 弹窗串（UTF-16/UTF-8 双编码）在 mousegame-mobile、GDTMobSDK、LitemizeSDK、Tquic 中均不存在
  —— AppSDK 的这个 UIAlertController 是全 app 唯一弹窗。

**判定：残留2 不是弹窗门。**

---

## 4. 附带发现（不在本次两处残留范围内，仅记录）

唯一仍"活"的弹窗触发路径 = §1.3(b) **HTTP 请求失败路径**：
BTRequestManager `getCryptParams:` → `httpGetUrl:params:Finished:` → 完成 block 0x7943c：
errCode≠0 且重试计数 [0x1b4d504]≥4 → `[target performSelector:@selector(showNoNetworkAlert)
withObject:nil afterDelay:2.0]` → 弹窗（受同一计数器限制，最多 5 次）。

- 该路径由**真实 HTTP 请求失败**驱动，与任何 reachability stub（0xffea10/0xffebe4/0x107aac0）无关。
- build 5 已把 28 个 URL 指到私服：私服可用时请求成功 → 不弹窗；
  私服真不可达时弹窗属于"如实告知断网"的正确行为。
- 不建议 patch：patch 它会掩盖真实网络错误，且不属于本次排查的两处残留。
  （若后续真机测试仍见弹窗，第一嫌疑是此路径——检查私服连通性，而非再补 reachability stub。）

## 5. build 5 既有 patch 复核（本次顺带验证，均在位）

- 0xffea10 trampoline：0xffea18 = `b 0xc4e46c`（build5 cave，cave 内强制 w0=1+flags=2）✓
- HTAFNetworkReachabilityManager 三函数：
  - isReachable@0x82294 = `mov w0,#1; ret` ✓
  - networkReachabilityStatus@0x82754 = `mov w0,#2; ret` ✓
  - startMonitoring@0x82304 = `ret`（空）✓
- isReachableViaWWAN@0x822cc / isReachableViaWiFi@0x822e8 未 patch，但派生自
  networkReachabilityStatus=2 → WiFi=true / WWAN=false，语义一致 ✓

## 6. 处置

- 两处残留均非弹窗门 → **不出 build 6**，build 5 即为交付版本。
- 无需通知 source-builder 替换（无新版本）。
- 验证状态：本结论为静态反汇编分析（PASS）；真机弹窗行为需用户实测（NOT TESTED）。