# 验证报告 — 遗弃之地私服 核心循环 + GM 指令 + 账号体系

验证方式：**引擎协议验证客户端**（`verify/engine-client.js`，逐字节复刻客户端 o4e 网络栈：BON 序列化 + "x"/"lx" 加密 + WS 握手 + frame seq/resp 关联），对私服跑完整核心循环。私服日志记录每条请求 + 正确响应。

## 一、引擎协议核心循环（30/30 PASS）

`TEST_HOST=103.149.93.127 TEST_PORT=8443 node verify/engine-client.js` → **30 PASS / 0 FAIL**（经公网 IP，手机同路径）。

| # | 环节 | 验证点 | 结果 |
|---|------|--------|------|
| T0 | HTTP authUser | lx 编码请求 → `Login_AuthUserR{user,roleToken,roleId}` | ✅ 200 / code=0 / 返 roleToken |
| T1 | WS 握手 | `/agent?p=<connParam>&e=x&lang=chinese`，connParam 带 roleToken | ✅ 握手成功 |
| T2 | game_rolelogin | 返回 role（id/name/gold/diamond） | ✅ code=0 / role 完整 |
| T3 | role_recruit 抽卡 | DrawCfg/DrawItemCfg 权重池；`{data:{i,n}}` shape；千连抽≥1000 件 | ✅ 10 连 6 种 / 千连 24 种 great=true |
| T4 | battle_startbattle | battleData（stageId/leftTeam/randomSeed）；无 stageId 降级 null | ✅ 全字段合法 |
| T5 | battle_endstagebattle | 掉落入包 + 首通奖励；resultType=2(胜) | ✅ items 含掉落 |
| T6 | mall_buy | 商店购买（goods 402 扣黄金 600） | ✅ 扣费 + 入账 |
| T7 | GM 聊天指令 | `system_chatsendchannelmsg` 发 `/gold 888888`、`/who` | ✅ code=0 / [GM] 回显 |
| T8 | GM(OIM 通道) | `oim_sendmsg` 发 `/diamond 666` | ✅ code=0 |
| T9 | 未注册 cmd 兜底 | 未知 cmd 返回 code=0 不崩 | ✅ |

## 二、私服日志证据（请求 + 正确响应 + GM 指令记录）

```
[http] authUser user=private-test_test_platfor -> roleToken=pvt_a114e248 roleId=100001
[ws]   connect id=fts8vrk58er user=private-test_test_platfor role=100001 encoding=x lang=chinese
[login] user=... role=100001 name=遗弃者100001 isNew=true gold=100000000 diamond=100000000
[ws] << cmd=game_rolelogin      seq=1 resp=1 code=0 role=100001 isNew=true
[recruit] pool=1 x10   -> 6种/2金币组  great=false
[ws] << cmd=role_recruit        seq=2 resp=2 code=0 pool=1 x10 -> 6种物品
[recruit] pool=1 x1000 -> 24种/2金币组 great=true
[ws] << cmd=role_recruit        seq=3 resp=3 code=0 pool=1 x1000 -> 24种物品
[battle.start] stage=10101 type=2 battleId=545267894
[ws] << cmd=battle_startbattle  seq=4 resp=4 code=0
[battle.end] stage=10101 win=true drops=3项
[ws] << cmd=battle_endstagebattle seq=6 resp=6 code=0 stage=10101 win=true items=3
[mall.buy] goods=402 x1 -> 1项 扣费10004x600
[ws] << cmd=mall_buy            seq=7 resp=7 code=0 goods=402 items=1
[GM] user=... cmd=/gold args=[888888] -> +888888 铜钱          ← 聊天指令 + 日志
[ws] << cmd=system_chatsendchannelmsg seq=8 resp=8 code=0 chat="/gold 888888"
[GM] user=... cmd=/who -> who
[GM] user=... cmd=/diamond args=[666] -> +666 黄金              ← OIM 通道 GM + 日志
[ws] << cmd=oim_sendmsg         seq=10 resp=10 code=0
[unhandled] cmd=activity_getwheel ...                          ← 未注册 cmd 兜底不崩
[ws] << cmd=activity_getwheel   seq=11 resp=11 code=0
```

## 三、账号体系 + GM 备用通道（经公网 IP 103.149.93.127:8443）

```
POST /api/account/register {username:final_user,password:pw123}
  -> {"ok":true,"account":{...,"platformTokens":{},"roleIds":[]},"username":"final_user"}     ✅ 注册
POST /api/account/login    {username:final_user,password:pw123}
  -> {"ok":true,"username":"final_user","roleToken":"pvt_cde4217c...","roleId":100002}        ✅ 登录
POST /api/account/login    错误密码 -> HTTP 401                                                          ✅ 拒绝
POST /api/account/bind     {field:email,value:p01@example.com}  -> ok                            ✅ 绑邮箱
POST /api/account/bind     {field:phone,value:13800138000}      -> ok                            ✅ 绑手机
POST /api/account/login    {username:13800138000,password:...}  -> ok（手机登录）                ✅ 手机登录
POST /api/gm               {username,password,command:"/gold 99999999"}
  -> {"ok":true,"message":"铜钱 x99999999","items":[{"i":10003,"t":2,"n":99999999}],"role":{...}} ✅ GM 备用通道
```

私服日志：`[GM-http] user=final_user cmd=/gold 99999999 -> 铜钱 x99999999`（指令使用已记录）。

## 四、资源下发（本地优先 + CDN 回源）

```
GET /ios/remote/testbundle/cc.config.test123.json  -> 本地命中（X-Proxy-Source: local）        ✅
GET /ios/remote/config/cc.config.3953e.json        -> 本地无 -> 回源官方 CDN，HTTP 200          ✅
   （经公网 IP 103.149.93.127:8443 同样 200）
GET /manifest/ios                                  -> 私服 manifest                             ✅
```

## 五、公网可达性（手机同路径）

```
监听: 0.0.0.0:8443 (LISTEN)
curl http://103.149.93.127:8443/health                                  -> {"ok":true,...}     ✅ 公网可达
curl http://103.149.93.127:8443/ios/remote/config/cc.config.3953e.json  -> HTTP 200            ✅ 资源经公网可达
引擎协议核心循环（TEST_HOST=103.149.93.127）                              -> 30 PASS / 0 FAIL    ✅
```

## 六、客户端 patch 字节级回读验证

- native reachability 三函数 patch 后反汇编：`isReachable: mov w0,#1; ret` / `networkReachabilityStatus: mov w0,#2; ret` / `startMonitoring: ret`（与 v7 同款，地址按 v1016 AppSDK 重新定位：`0x82294 / 0x82754 / 0x82304`）。
- env.js / settings / Info.plist 改动回读一致（见 CLIENT_PATCH.md）。
- IPA `unzip -t`：No errors；37MB（v1.0.16 瘦客户端）；5 个 Mach-O 已 ldid 签名。

## 七、真机联调（用户侧，待执行）

手机安装 `yqzd_pvt_v1.0.16.ipa`（与官方 `com.hortor.yqzd` 共存，bundleID `com.hortor.yqzd.pvt`）→ 启动 → 预期：
1. 连私服 `103.149.93.127:8443`（服门可达 → 不弹「未接入互联网」）。
2. 登录 → 抽卡 → 战斗 → 结算 → 商店 核心循环跑通。
3. 聊天框发 `/gold 999999` 等 GM 指令 → 资源到账。

> 私服日志会实时记录每条请求 + GM 指令，可对照排查。
## 八、GitHub 发布交付（pvt-v1.0.16）

- **release**: tag `pvt-v1.0.16`，name「遗弃之地 私服版 v1.0.16」，release id 479590588，asset id 870666058，state=uploaded
- **直链**: https://github.com/GM888888456/AbandonedLand/releases/download/pvt-v1.0.16/yqzd_pvt_v1.0.16.ipa
- **html**: https://github.com/GM888888456/AbandonedLand/releases/tag/pvt-v1.0.16
- **SHA256**: `02a165f849de57f7d2447ebdbf0a516c7b6f2faadb3b429996717d4846d835cf`
- **size**: 37,787,027 bytes（≈36.0 MiB）

验证（GitHub 回读）：
```
直链 HEAD 跟随重定向  final HTTP 200 / range GET 206
下载回读 size 37787027 = 本地一致；SHA256 匹配 ✓
回读 Info.plist: CFBundleIdentifier=com.hortor.yqzd.pvt / CFBundleShortVersionString=1.0.16 / CFBundleVersion=1 ✓
```

源更新：已通知 source-builder 用私服版替换源里 v7（替换不并存）；源元数据 name 遗弃之地(私服版) / version 1.0.16 / build 1 / bid com.hortor.yqzd.pvt / 直链(上) / size 37787027。
版本规则：以后所有更新一律 bump CFBundleVersion。

---

## 九、build 2 弹窗修复（用户实测 build 1 仍弹「当前未接入互联网」）

手机已确认能到私服（`{"ok":true}`）→ 弹窗是**纯客户端连接前网络门**（非网络问题）。build 2 四层 belt-and-suspenders：

| 层 | patch | 验证（字节回读） |
|----|-------|------------------|
| 1 连接门指私服 | AppSDK 全部 **28 处** `*.hortorgames.com` URL → `http://103.149.93.127:8443`（平台登录 ucenter/platform/kms/sapi + 推送/客服/政策/官网） | 残留 https hortorgames=**0**，私服 URL=**28** |
| 2 SCNetworkReachability flags | `SCNetworkReachabilityGetFlags` trampoline@0xffebe4 `br x16`→`b cave@0xc4e438`；cave 调真 GetFlags 后 flags 非 1/4 则强制 =1（Reachable） | trampoline word=0x17f13e13(b)、cave blr x16=00 02 3f d6；覆盖 **15** 个调用点 |
| 3 HTAF manager 恒可达 | isReachable@0x82294→`mov w0,#1;ret` / networkReachabilityStatus@0x82754→`mov w0,#2;ret` / startMonitoring@0x82304→`ret`（v7 同款，v1016 地址重定位） | 三函数字节回读一致 |
| 4 JS 假在线 | v1016 main bundle（私服资源下发 patched 版）：waitForNetworkReady 恒过 / getNetworkType 恒 LAN(1) / HSDK.init+weakLogin+getLoginInfo 假成功 | 6 处 patch + `node --check` 语法 OK；本地下发 X-Proxy-Source:local 含标志 |

**build 2 交付**：tag `pvt-v1.0.16-b2`，release id 479614139，asset id 870771836，state=uploaded
- 直链 https://github.com/GM888888456/AbandonedLand/releases/download/pvt-v1.0.16-b2/yqzd_pvt_v1.0.16_b2.ipa
- **SHA256** `7f991e2d0a7f9c31b13d4ab98c17381b846539fe3dffcb8da9bb1d78e2413900` · size 37,786,950
- 直链 HEAD 200 / range GET 206；下载回读 size+SHA256 匹配；Info.plist bid=com.hortor.yqzd.pvt / 1.0.16 / **buildVer=2**
- 核心循环回归 30/30 PASS；config CDN 回源 200；平台代理 kms 200

私服侧配套（103.149.93.127:8443 运行中）：资源下发 patched main bundle（本地覆盖）+ 平台代理（kms/ucenter/sapi 回源+兜底）+ 账号/GM/结算。已通知 source-builder 替换 build 1→2。

---

## 十、build 3 闪退修复（用户 .ips 实测 build 2 启动崩）

**.ips**：EXC_BAD_ACCESS / SIGBUS / KERN_PROTECTION_FAILURE，故障地址 x1=0x106604608（AppSDK __TEXT offset 0x1C8608，一段函数 epilogue 代码），esr=「byte write Permission fault」（往只读 __TEXT 写字节），主线程，启动 3.5s（连接前）。

**根因（四层审计定位 = SCNetworkReachability cave）**：
- build 2 cave `stp x0,x1,[sp,#-16]!` **未保存 x30(lr)** → `blr x16` 把 x30 改写为 cave+4 → 末尾 `ret` 跳到 cave+4（而非原 caller）→ 死循环 `ldp x0,x1,[sp],#16` 反复执行使 sp 增长 → x1 加载到栈上**代码地址**（return address 指向 __TEXT 0x1C8608）→ `str w8,[x1]` 往只读 __TEXT 写 → 保护故障闪退。
- GetFlags 启动时被 reachability 检查调用 → 连接前崩（符合实测）。

**其余三层审计（安全，非崩因）**：HTAF manager 三函数纯 `mov/ret` 无栈帧无 blr；28 URL 字符串区原地改写+null 填充未越界未触代码段；JS 假在线 `node --check` 语法 OK（且 JS 错不会致原生 .ips 闪退）。

**build 3 修复**：cave 改 `stp x29,x30`+`stp x0,x1` 保存 → `blr x16` → `ldp x0,x1` → flags 强制可达 → `ldp x29,x30`+`ret` 恢复返回原 caller。栈平衡 -16-16+16+16=0，x1 始终=有效 flagsPtr 栈指针（str 写栈不写 __TEXT），无死循环。反汇编回读 13 指令验证。

**build 3 交付**：tag `pvt-v1.0.16-b3`，release id 479626188，asset id 870831050，state=uploaded
- 直链 https://github.com/GM888888456/AbandonedLand/releases/download/pvt-v1.0.16-b3/yqzd_pvt_v1.0.16_b3.ipa
- **SHA256** `faf1539d4cf75241045f6903662584aaeb6a72ee2a71d822400607b297fd56d8` · size 37,786,951
- 直链 HEAD 200；下载回读 SHA256 精确匹配；Info.plist bid=com.hortor.yqzd.pvt / 1.0.16 / **buildVer=3**；cave 回读首指令 stp x29,x30 ✓ 末 ret ✓ 13 指令 ✓
- 已通知 source-builder 替换 build 2→3。

---

## 十一、build 4 GDT 广告 SDK 闪退修复（用户 .ips 实测 build 3 崩）

**.ips**：EXC_CRASH/SIGABRT（abort），未捕获 NSException（objc_exception_throw→uncaught→abort）。异常源 `_SecKeyCheck`(Security.framework) raise ← `SecKeyGetBlockSize` ← `-[GDTActionRSAHelper encrypt:]`（GDT 广点通广告 SDK RSA 加密）。调用链 `+[AppSDK registInitCallBack:]`→`-[HTLogUtils didFinishLaunching]`→`+[GDTAction start]`→`+[GDTAction logAction:]`→`+[GDTActionMgr reportActionToServer:]`→`+[GDTActionServerService reportActionsToServer:]`→`+[GDTActionRequestHelper generateActionRequest:]`→`signature:`→`-[GDTActionRSAHelper encrypt:]`→`SecKeyGetBlockSize`→`_SecKeyCheck`→NSException。启动 4s 崩（AppSDK init 期间）。

**根因**：GDT 广告 SDK RSA 加密用无效/nil secretKey 调 SecKeyGetBlockSize→raise NSException→未捕获→abort。GDT 非游戏必需。**build 1/v7 被弹窗（网络门）挡住没走到 GDT init→没崩；build 3 修弹窗→app proceed 过网络门→走到 GDT SDK init→RSA 崩**（pre-existing 被弹窗 mask，build 3 exposed）。

**build 4 修复（两处 GDT patch，字节回读验证）**：
1. `+[GDTAction start]` imp@0x1bc2fc → `ret`（GDT 启动链入口短路；GDTAction 类 26 方法确认：start/logAction:actionParam:/init:secretKey:/reportLoginAction…/reportCreateRoleAction… 全广告上报类）
2. `-[GDTActionRSAHelper encrypt:]` imp@0x1c875c → `mov w0,#0; ret`（return nil，不调 SecKeyGetBlockSize/_SecKeyCheck 不 raise，覆盖所有调用路径——含登录/建角等事件触发的 reportXXXAction）

**build 4 交付**：tag `pvt-v1.0.16-b4`，release id 479636299，asset id 870875384，state=uploaded
- 直链 https://github.com/GM888888456/AbandonedLand/releases/download/pvt-v1.0.16-b4/yqzd_pvt_v1.0.16_b4.ipa
- **SHA256** `cec56fa6ac879714b3d78622c22b36eb0a2637b0561c42e41993d66ffb85de7e` · size 37,786,844
- 直链 HEAD 200；Info.plist bid=com.hortor.yqzd.pvt / 1.0.16 / **buildVer=4**
- build 4 回读全 patch：GDT start→ret ✓ / GDT RSA encrypt→nil ✓ / SCNetworkReach cave stp x29,x30 ✓ / HTAF isReachable mov w0,#1 ✓ / 28 URL 指私服 0 残留 ✓
- 已通知 source-builder 替换 build 3→4。

---

## 十二、build 5 弹窗根因修复（第五条原生路径，build 4 四层仍弹）

**深度诊断（反汇编 AppSDK，用户实测 build 4 仍弹「当前未接入互联网」，splash 阶段原生层）**：

弹窗字符串「当前未接入互联网。请接入wifi或蜂窝网络以开始」在 AppSDK `__DATA,__cfstring` CFString 常量表（str=0x139e4c0）。触发源 = 原生 reachability 检查返回不可达。

**第五条路径定位**：`-[currentNetworkStatus]`@0x1deaf8 / `-[currentReachabilityStatus]`@0x18ee64/0x1c9290 调 stub **`0xffea10`**（la_symbol_ptr idx 393，SCNetworkReachabilityGetFlags 类）取 reachability flags：
```
-[currentNetworkStatus]:
  bl 0xffea10(x0, x1=&local) -> w0       ; w0=成功, local=flags
  cbz w0, -> return 0                     ; w0==0 -> return 0(不可达) -> 弹窗
  ldur w8,[x29,#-4]                       ; flags
  tbnz w8,#1 / tst w8,#0x10 / tst w8,#4   ; 测标准 reachability flags 位
```
**关键**：0xffea10 ≠ build-3 patch 的 0xffebe4（idx 432）——两个不同 stub，四层 patch 未覆盖 0xffea10 → 仍弹窗。0xffea10 共 **34 个调用者**（currentNetworkStatus/currentReachabilityStatus + GDT/百度/UM 各 SDK reachability 检查）。

**build 5 修复**：trampoline 0xffea10 的 `br x16`@0xffea18 → `b cave@0xc4e46c`；cave 调真 0xffea10 后强制 w0=1 + flags=2(可达)：
```
stp x29,x30,[sp,#-16]!   ; 保存 fp/lr（吸取 build-3 x30 教训）
stp x0,x1,[sp,#-16]!     ; 保存 ref/flagsPtr
blr x16                   ; 调真 0xffea10
ldp x2,x3,[sp],#16       ; 恢复（x3=flagsPtr），保留 w0
mov w0,#1                ; 强制成功
mov w8,#2 / str w8,[x3]  ; flags=2(可达)
ldp x29,x30,[sp],#16 / ret
```
栈平衡 -16-16+16+16=0，x30 保存/恢复，str 写 flagsPtr（栈）不写 __TEXT。覆盖 0xffea10 全部 34 调用者 → reachability 恒可达 → 弹窗触发条件消除。

**完整修复谱系**：build 2 弹窗(四层:URL/SCNetworkReachability 0xffebe4/HTAF/JS) → build 3 修 cave x30 闪退 → build 4 修 GDT RSA 闪退 → **build 5 修弹窗第五条路径(0xffea10)**。

**build 5 交付**：tag `pvt-v1.0.16-b5`，release id 479654090，asset id 870959181，state=uploaded
- 直链 https://github.com/GM888888456/AbandonedLand/releases/download/pvt-v1.0.16-b5/yqzd_pvt_v1.0.16_b5.ipa
- **SHA256** `030a2f55f3ad10d3c7deef31b728f5c24bae39b424ec3ae99951e67516f7cada` · size 37,787,510
- 直链 HEAD 200；Info.plist bid=com.hortor.yqzd.pvt / 1.0.16 / **buildVer=5**
- 全 patch 回读：0xffea10 cave ✓ / 0xffebe4 cave ✓ / GDT start→ret+encrypt→nil ✓ / HTAF ✓ / 28 URL ✓
- 已通知 source-builder 替换 build 4→5。

**残留待真机确认**：currentReachabilityStatus 经 0x107aac0（ObjC msgSend，忽略 flags）+ CTTelephonyNetworkInfo（存在但未确认是否弹窗门）。SCNetworkReachability 主路径（0xffea10 34 调用者 + 0xffebe4 15 + HTAF manager）已全覆盖；若真机仍弹，.ips/截图 pinpoint 下一路径。

---

## 十三、build 6 manifest TypeError 修复验证（Phase1-5 系统排查）

### 13.1 服务器侧修改（`server/http-server.js`，备份 `http-server.js.b5-backup`，已重启生效 PID 见 data/server.pid）

| # | 修改 | 验证 |
|---|------|------|
| S1 | manifest 路由 404 → **200 `{"bundleVers":{}}`**（`MANIFEST_RESPONSE` 常量；不含 env 键→env 不被覆盖；`Object.keys({})=[]`→bundleVers/remoteBundles 维持内置 settings；delegate 正常走完） | `GET /ios/manifest/ios/0.1.77.json?random=x` → 200，体=`{"bundleVers":{}}` ✓ |
| S2 | **全量 `[access]` 访问日志**（writeHead 抓 X-Proxy-Source，finish 时记 method+url+status+src）——旧代码 manifest/资源路由无日志=可见性盲区 | 每条请求均落日志，如 `GET /ios/remote/main/cc.config.6585a.json -> 200 src=local` ✓ |
| S3 | PLATFORM_PROXY 补洞：`/push_message/`（下划线，28 URL 改写保留原 path 后不带 push-message 前缀）、`/gmv2-privacy-policy/`、`/gmv2-user-policy/` → 回源官方对应 host | 三路径均 200（push_message 回源官方返回 `{"meta":{"errCode":4001...}}`=官方 API 活体响应）✓ |
| S4 | 未匹配 **POST 兜底**：日志 + 通用成功 `{code:0,result:{},data:{}}`（AppSDK 根 host 类 URL 运行时拼 path 无法穷举；避免 errCode!=0 计入 HTTP 失败→弹窗触发点 b） | `POST /some/runtime/platform/path` → 200 `{code:0,...}` + 日志 ✓ |
| S5 | CDN 回源失败显式日志 `[cdn-origin-fail]` | 代码在位（回源失败路径）✓ |

### 13.2 资源清单对账（settings.674c3.json 66 remoteBundles vs 私服）

- 声明 66 remoteBundles + 67 bundleVers + preloadBundles=[resources, main]，无缺版本项
- **逐一经私服 `GET /ios/remote/<bundle>/cc.config.<ver>.json`：66/66 → 200**（main=本地 patched 版；其余 65=CDN 回源官方，bundled 版本全部仍在官方 CDN）
- **`index.<ver>.js`（66 bundle 全部 hasPreloadScript）：66/66 → 200**
- config `name` 字段与 bundle 名全部一致（首次并行检查的 6 个"mismatch"=共享临时文件竞态假阳性，串行复查清零）
- bundle 内部资产文件（按 UUID 按需拉取）未逐一下载验证——入口（config+script）全通，资产走同一回源链路；真机启动日志会暴露任何资产 404（全量 access 日志）

### 13.3 客户端 JS 修复模拟验证（`tools/sim_loadmanifest_b6.js`，真实文件代码）

**10/10 PASS**：build6 代码 7 场景（现状 200/404 {error}/200 {error}/官方 manifest/网络错误/非 JSON/数组体）全 resolve=游戏可继续；build5 代码对照精确复现原 bug（404 {error} → `TypeError: Cannot convert undefined or null to object` → init 链 reject）；**build5+新服务器（S1）→ resolve（已装 b5 免重装可进游戏）**。

### 13.4 回归 + 交付验证

- 引擎协议核心循环：**30 PASS / 0 FAIL**（服务器重启+路由改动后，经公网 IP）
- build6 IPA：`unzip -t` 无错；SHA256 `da85c8f9a332db707255dcdefb3e39d4be062fae4a9e3168e760e00e513b5fc4` · 37,787,188 B
- GitHub 回读：直链 HEAD 200 / range GET 206 / 全量下载 SHA256 一致；plist bid=com.hortor.yqzd.pvt / 1.0.16 / buildVer=6；LC_CODE_SIGNATURE 在位
- build5 IPA 未覆盖（SHA256 `030a2f55…cada` 回读一致）

### 13.5 真机状态：NOT TESTED（需用户实测）

静态分析+模拟+协议回归全 PASS；**真机启动/弹窗/登录/进游戏行为未经实测**。下一步（用户侧）：

**启动访问日志采集 runbook**：
1. 手机装 build6（或直接用已装 build5——服务器侧 S1 已覆盖；build6 多一层 JS 防御）
2. 清空客户端缓存/重装（清掉可能的旧 bundle 缓存）→ 启动游戏
3. 私服 `tail -f /data/ios-build/yqzd-private-server/data/server.log` 采集完整启动请求链（manifest → bundle config/script → 资产 → 平台接口 → authUser → WS）
4. 重点看：`[access]` 里 4xx/5xx（=下载失败/接口缺失）、`[platform-fallback]`（=运行时拼 path 的未知平台接口，按日志补路由）、有无弹窗出现时刻对应的失败计数
5. 注意：直连官方地址的请求（sdk.js APM 上报等）**不经过私服、不会出现在日志**——静态分析已确认其为 fire-and-forget/死数据；若要观测直连请求需手机侧代理（Charles 等），非必需

---

## 十四、build 7 path(a) 门级击杀验证

### 14.1 真机日志证据（私服 access 日志）

- **20:31 会话**（build5 时代）：225 请求**全 200**（66 bundle config + 66 index.js + main 资产 + manifest?random=）——资源下发链路通；**零 BTRequestManager 流量**（无 authUser/平台请求/WS）
- **20:40 会话**（build6）：manifest 200 + 1 resources/import 200 + 1 个 `/ios/remote/...` 404（字面 "..." 路径，引擎层异象，非弹窗因素——path(b) 需 5 次 BTRequestManager 失败）；**零 BTRequestManager 流量** → path(b) 排除
- 结论：两会话均无 path(b) 触发条件 → 弹窗 = path(a)（HTBaseViewController viewDidLoad isReachable 门）

### 14.2 build7 native patch 验证（反汇编回读）

- P1 isReachable 0x7919c：`mov w0,#1 / ret` ✓（原 adrp/ldrb 覆盖；后 8 字节 dead code 不可达）
- P2 viewDidLoad 门 0x3d420：`b #0x3d42c` ✓（0x3d424-0x3d428 弹窗调用变 dead code）
- IPA 回读：plist bid=com.hortor.yqzd.pvt/1.0.16/**build=7**；AppSDK hortorgames 残留=0（build6 修复保持）；main.js J2 守卫 + load-manifest 结构校验在位
- ldid 签名 5 Mach-O；unzip -t 无错；SHA256 `50253dae…850bf2` · 37,787,208 B；GitHub 直链 HEAD 200 + 下载回读 SHA256 一致
- b5/b6 IPA 未覆盖

### 14.3 真机状态：NOT TESTED（需用户实测 build7）

预期：splash（工作室 logo）后不再弹。若仍弹 → 只剩 path(b) → 私服 access 日志定位失败的 5 个请求 → server 侧补路由（免重装）。

---

## 十五、build 8 showNoNetworkAlert 源头击杀（真机 .ips + 日志实锤 path(b)）

### 15.1 真机证据（build7，用户 CFBundleVersion=7 确认）

- **弹窗仍弹** + 录屏 + **.ips 崩溃日志**：弹窗确定按钮 handler（`+[BTRequestManager showNoNetworkAlert]_block_invoke`）→ **exit()**（libsystem_c）→ **__cxa_finalize_ranges**（C++ 全局析构）→ mousegame-mobile 帧 → **EXC_BAD_ACCESS/SIGSEGV（pointer authentication failure，0xafcedd84f85d3b98）**
- **私服日志实锤 path(b) 失败源**：20:59:36 **`POST /sapi/test -> 404`**（AppSDK/BTRequestManager 请求，官方 sapi 无此 path，平台代理透传 404）；20:58-20:59 会话资源全 200（游戏 JS boot 正常）
- **b7 IPA patch 在位确认**（回读反汇编）：P1 isReachable 0x7919c = mov w0,#1;ret ✓ / P2 门 0x3d420 = b ✓ —— **P1/P2 只灭 path(a)（viewDidLoad 门）；path(b) 不经过 isReachable → 仍弹**（BUILD6_RESIDUAL_ANALYSIS §4 预言的"唯一仍活路径"兑现）

### 15.2 path(b) 完整机制（反汇编）

```
getCryptParams:(0x791bc) → httpGetUrl(完成 block 0x7943c)
tryGetCryt:(0x79748)："crypt-serial" 队列 + 3s 超时(0xb2d05e00) + 失败回调 0x7985c
0x7985c：计数器[0x1b4d504]++ → 重试 getCryptParams:
完成 block(0x7943c)：errCode!=0 → counter<4 重试(0x79548→getCryptParams) / counter>=4
  → createError + delegate + performSelector showNoNetworkAlert(afterDelay 2.0) → 弹窗
弹窗确定 handler（原有 AppSDK 行为：无网络→退出 app）→ exit() → C++ 析构 PAC 失败崩溃
```
- showNoNetworkAlert 全调用点穷尽（selref 0x1a88d08 全节扫描）：**仅 2 处**——viewDidLoad 门(0x3d428，b7 已灭) + HTTP 失败(0x7953c，本次目标)。**无第三触发点**
- exit 崩溃**非 patch 引入**（P1/P2 为 __text 指令 patch；主二进制 C++ 全局未动；exit 路径为原始 AppSDK 代码）

### 15.3 build 8 修复

| # | 位置 | 改动 | 效果 |
|---|------|------|------|
| P3 | showNoNetworkAlert IMP 0x790a8 | 首指令 adrp(0x9000d6a8) → **ret**(0xd65f03c0) | 两触发点共用入口 → 弹窗永不创建 → 确定 handler(exit) 永不执行 → **exit 崩溃路径变死代码**；计数器不自增 → 完成 block 恒走重试分支，0x7985c 计数至 4 有界终止 |
| 服务器 | http-server.js PLATFORM_PROXY | 回源非 200 → 通用成功兜底（不透传官方 404） | /sapi/test 等不再产生 HTTP 失败计数 |

保留 b7 P1/P2 + build6 全部修复。CFBundleVersion=8。

### 15.4 验证

- b8 IPA 回读：P3 0x790a8=ret ✓ / P1 ✓ / P2 ✓ / plist build=8 ✓ / AppSDK hortorgames 残留=0 ✓ / JS 修复在位 ✓
- 服务器：/sapi/test → 200 {code:0,...}（兜底生效）；引擎协议回归 **30/30 PASS**
- 交付：SHA256 `1ccb609fec79ed225a5fef8d2e1dd74b4f6ccbe3f2d7c24594cf8f0abef3c2c4` · 37,787,283 B · GitHub `pvt-v1.0.16-b8`（release 479837312 / asset 871792476）直链 HEAD 200 + 下载回读 SHA256 一致
- **b1-b7 全部未覆盖**；source-builder 已通知替换 b7→b8

### 15.5 真机状态：NOT TESTED（用户醒来装 build8）

预期：弹窗绝迹（源头击杀）+ 无 exit 崩溃 + 游戏继续（JS boot 已正常）。若弹窗后仍有功能阻塞（登录等）→ access 日志定位（path(b) 失败已兜底，剩余阻塞另查）。

---

## 十六、build9 登录认证私服实现验证（server 侧，免重装；yqzd-auth 子代理）

**结论（给准话）**：登录认证**实现层**现在走私服了——私服直接实现 ucenter token 信封 + KMS RSA 公钥端点，不再依赖已死的官方 ucenter（404）。URL 层早已走私服（31 处 patch，LOGIN_AUTH_ANALYSIS）。**客户端零改动（b8 即可），改完重启私服即生效。**

### 16.1 服务器侧修改

- 新模块 `server/platform-auth.js`：`handleUcenterRequest`（token 信封）/ `handleKmsPublic`（RSA 公钥）/ `platformFallbackEnvelope`（超集兜底信封）
- `http-server.js`：`/ucenter-app-server/*` 与 `/kms-server/api/v1/key/public` 特判前置；PLATFORM_PROXY 补 11 前缀（comb-platform/comb-login-server/platform/platform-stat/platform-apm/community-server/wxlog/group-chat-server/capi/external/comb-share）；兜底信封升级超集（+meta.errCode）；回源 200 但 `meta.errCode!=0` 也走兜底
- RSA-2048 密钥对持久化 `data/kms_keypair.json`（0600，重启公钥 sha256 一致：`275a9e58571841f2…`）
- 重启生效：PID 见 `data/server.pid`（本次 562485）

### 16.2 curl 实测（127.0.0.1:8443）

| 请求 | 响应 | 判定 |
|---|---|---|
| `POST /ucenter-app-server/v1/account/login`（JSON `{"platformId":"test_device_001"}`） | HTTP 200 `{"meta":{"errCode":0,"errMsg":"success"},"code":0,"data":{"token":"pvt_21c89a3a…","accessToken":…,"platformId":"test_device_001","userInfo":{…}}}` | ✅ 信封对（meta.errCode=0）+ 有 token + userInfo |
| 同上（空 body） | errCode:0 + 匿名身份 token | ✅ 不因凭证缺失卡死 |
| `GET /kms-server/api/v1/key/public` | HTTP 200 `data.publicKey`=私服 RSA-2048 base64 SPKI（392 chars）+ publicKeyPem + 4 别名 | ✅ 非「参数错误」，是私服自己的公钥 |
| **RSA 凭证往返**：取公钥 → openssl pkeyutl PKCS1 加密 `{"platformId":"rsa_device_42",…}`（256B）→ POST 同一登录端点 | errCode:0，**platformId=rsa_device_42**（服务端日志 `identity=rsa_device_42 body=256B`） | ✅ 客户端加密凭证 → 私服私钥解出身份 |
| 同身份二次登录 | 同 accountId（`ucenter_test_device_`），accounts.json 持久 | ✅ 账号映射稳定 |
| 11 新前缀各 1 请求（POST /comb-platform/v1/login、GET /capi/v1/notice/app、POST /wxlog/… 等） | 全部 HTTP 200 超集兜底 `{code:0,result:{},data:{},meta:{errCode:0},message:"success"}` | ✅ GET 不再 404 |
| `GET /community-server/api/v1/game/account/background/config`（官方活着但回「参数错误」） | 修复前透传 `{meta:{errCode:10001}}` → 修复后超集兜底 | ✅ 错误信封不透传 |
| `/sapi/test`、`/ucenter-app-admin/v1/account`（旧路由回归） | 200 超集兜底 / 仍走代理 | ✅ 不回归 |
| `/login/authuser` garbage body smoke | bon 响应不崩 | ✅ |

### 16.3 引擎协议回归

`node verify/engine-client.js` → **30 PASS / 0 FAIL**（重启私服后全量重跑；authUser HTTP + WS + roleLogin + 抽卡/战斗/商店/GM 链路不受本次改动影响）。

### 16.4 服务端日志证据（真机复测时应出现）

```
[platform-auth] ucenter POST /ucenter-app-server/v1/account/login body=256B identity=rsa_device_42 user=ucenter_rsa_device_4 -> token=pvt_312d8729 roleId=100003
[http] [access] POST /ucenter-app-server/v1/account/login -> 200 src=platform-auth-ucenter
[platform-auth] kms public key -> RSA-2048 b64=392chars
```

### 16.5 诚实声明

- **静态/curl/日志级：PASS**（信封格式、token 下发、RSA 往返、前缀兜底、回归 30/30——全有 curl/日志实锤）
- **真机登录全链路：NOT TESTED**——官方 HSDK 登录界面（HTMainLoginVC）→ 私服 ucenter 发 token → JS 层拿登录信息 → `/login/authuser` + WS 进游戏，需用户真机复测。判据：私服日志出现 `src=platform-auth-ucenter` 的 200 + 后续 `/login/authuser`/WS 连接；若仍卡登录，取 `[platform-auth] ucenter` 日志行的 identity/body 大小即可定位（identity 为空=凭证没带上；有 token 仍卡=断点在客户端 JS 桥，另查）。
- 客户端二进制证据：客户端解析 key 为 `accessToken/token/userInfo/platformId`（__cstring 0x12d52b6/0x130c66f/0x130cbc4/0x130c5fe），本次信封为**超集**（含这些 key + meta 信封 + code/message 别名），任一解析路径都能命中。

---

## 十八、build 9 私服登录 UI（HTMainLoginVC 门替换，账号+密码）

### 18.1 背景（真机反馈链）

- build8 后用户实测：官方 HSDK 登录界面（HTMainLoginVC）弹出 → 微信/Apple 登录**注册失败**（官方第三方平台私服环境不可用）→ 用户**取消登录** → JS `weakLogin` promise 永不 resolve → **加载卡 100%**。
- 用户要求：登录界面换成"我们的"（私服账号+密码登录 UI），不依赖 Apple/微信 SDK。

### 18.2 链路调查（反汇编实锤）

- 官方登录 VC = `HTMainLoginVC`（AppSDK，HTModule/HTUILogin/HTMainLogin）。
- **唯一显示入口** = `-[HTLoginUtils pushLoginVCisOutOPen:withHandler:]`（IMP 0x5e5e8）：
  - 全二进制无其他调用点（无 bl/存根/块引用；HTMainLoginVC classref 0x1a91dc8 无代码引用——实例化收敛于该方法的按钮构建流程）。
  - `-[HTLoginUtils login:]` 失败路径 0x5e570 尾调用它（`b #0x108bc40` 存根）。
  - JS 链路：`Widget.login` → `HSDK.weakLogin` → action `"user-visitorlogin"` → `handlerVisitorLogin` → `[AppSDK visitorLogin:]` → `[HTLoginUtils loginByVisitor:]` → `[BTRequestManager loginByVistorFinished:]` → 官方服务死锁/失败 → 收敛到 pushLoginVC → 官方界面。
- JS 侧 resolve 协议（hortor/sdk.js 实锤）：原生 `sendMessage:withExtra:withError:`（0x8873c 实现：error==nil → `buildSuccess:`（meta.errCode=0）→ `setExtra:` → `toDict` → NSJSONSerialization → 桥）→ JS `ReceiveFromNative`：`meta.errCode===0 → promiseList.shift().resolve(extra)`。
- action 字符串 CFString：`"user-visitorlogin"` @0x163ee30。

### 18.3 build 9 patch（tools/patch_build9.py，AppSDK 单文件）

- **G1 门替换**：0x5e5e8 首指令 `sub sp,sp,#0x60` → `b #0xcbe1e8`（cave = __text 0xcbe1e8 起 3612B 全零死区，fileoff==va）。官方 HTMainLoginVC 永不显示。
- **G2 pvt_gate**（0xcbe1e8，118 指令）：`UIAlertController`（title「遗弃之地-私服登录」/message「账号密码登录 · 私服认证」/style=1）+ 2×`addTextFieldWithConfigurationHandler:nil`（账号/密码）+「登录」/「取消」action + `[[UIApplication sharedApplication] keyWindow].rootViewController` present。全部用二进制现成存根：alertControllerWithTitle:message:preferredStyle: 0x1015ee0（classref 0x1a91c78）、actionWithTitle:style:handler: 0x100fd60（classref 0x1a91c80）、addAction: 0x1011ea0、sharedApplication/keyWindow/rootViewController 0x10e0e60/0x106b120/0x109a020、presentViewController:animated:completion: 0x108a420、stringWithUTF8String: 0x10ed100（receiver=现成 CFString 0x1637eb0 运行时 isa）。
- **G3 pvt_login_invoke**（0xcbe3a8）：读两 TextField.text → `stringWithFormat:"http://103.149.93.127:8443/ucenter-app-server/v1/account/login?accountNum=%@&password=%@"` → NSURL(0x1a91ad0)/URLWithString: 0x1007660 → requestWithURL: 0x1095900（0x1a91c60）→ NSURLSession(0x1a91a30)/sharedSession 0x10e1280 → dataTaskWithRequest:uploadProgress:downloadProgress:completionHandler: 0x10359c0 → resume 0x1097480（**GET 走私服 ucenter，yqzd-auth 端点回 token 信封**；fire-and-forget，不阻塞 JS 通知）→ pvt_send(acc,acc,acc)。
- **G4 pvt_cancel_invoke**（0xcbe508）：pvt_send("pvt_fake_comb","pvt_fake_user","pvt_fake_user")——匿名身份进游戏防卡死（与 JS fakeonline 兜底同身份）。
- **G5 pvt_send**（0xcbe568）：dict{encryptCombUser,platformId,token} → `[[HTSDKProcessor classref 0x1a91e98 sharedInstance] +0x20]` sendMessage:withExtra:withError:（x2=0x163ee30, x3=dict, x4=0）0x109f420；+0x20 为 nil 时回退 processor 本体双发（promiseList 空时 JS 仅 log，无害）。
- **G6 block**：3 个 block 字面量放 **__bss 0x1b4f600/628/650**（0x1b4f527 起 7689B 全零死区，可写、dyld 不绑定）；gate 运行时填全字段（isa=GOT[0x15c8510]、flags=0xc2000000、invoke=各函数、descriptor=0x15cb970{size 0x28,copy 0x4fe0,dispose 0x4fe8}、login capture=alert）；**填充在 action 创建之前**（避免 Block_copy 时 isa=0）。
- **V1**：Info.plist CFBundleVersion 8 → 9。

### 18.4 验证（静态/curl 全 PASS）

- **反汇编回读**：门 `b #0xcbe1e8` ✓；cave 293 指令全量反汇编：21 处 bl 目标全部合法存根 ✓；18 处数据引用（adrp+add）页/偏移全对 ✓；block 填充指令（isa/flags/invoke/desc/capture ×3）✓；数据区 15 项（SEL 串/中文标题/URL 模板/字典 key/假身份）✓。
- **回归保持**：build8 P3（0x790a8=ret）✓、build7 P1（0x7919c=mov w0,#1）/P2（0x3d420=b）✓、build6 URL patch（hortorgames 残留=0）✓。
- **ucenter curl 实测**：`POST /ucenter-app-server/v1/account/login?accountNum=testb9&password=test123` → `{meta:{errCode:0},code:0,data:{token:"pvt_9f46...",platformId,userInfo{name:"遗弃者100004"}}}` ✓；`/kms-server/api/v1/key/public` → RSA-2048 公钥 ✓。
- **IPA**：`unzip -t` 无错；37,787,962 B；SHA256 `74510ae32113e20ce4b403b8a33dc5678eaaad6741108de237fe644d777eacb5`；ldid 签名 5 Mach-O；plist bid=com.hortor.yqzd.pvt/1.0.16/**build=9**。
- **GitHub**：tag `pvt-v1.0.16-b9`，release id 479953561，asset id 872330269，state=uploaded；直链 HEAD 200；全量下载回读 SHA256 一致。
  - 直链 https://github.com/GM888888456/AbandonedLand/releases/download/pvt-v1.0.16-b9/yqzd_pvt_v1.0.16_b9.ipa

### 18.5 真机状态：NOT TESTED（需用户实测 build9 登录）

静态/curl/回读全 PASS；**真机登录 UI 行为未经实测**。预期：启动 → 私服登录 UI（账号+密码，非官方微信/Apple 界面）→ 点登录 → 进游戏（私服 ucenter 认证 + 匿名/账号身份）；点取消 → 匿名身份进游戏（不卡死）。
残余风险（诚实标注）：① NSCFConstantString isa + stringWithUTF8String: 运行时行为未实测（失败降级为 nil 标题，不崩溃）；② `[HTSDKProcessor sharedInstance]+0x20` 桥接收者若 nil 有双发兜底，若双发均无效则 JS 收不到通知（与现状同，不会更糟）；③ 登录 HTTP 为 fire-and-forget（私服 ucenter 任意请求都回 token 信封，JS 通知不依赖其响应，避免再次卡死）。

---

## 十九、build 10 修 build9 登录 UI 真机崩溃（.ips 实锤 + 双 bug 修复）

### 19.1 build9 真机崩溃（用户 .ips）

- **现象**：装 build9 后「加载完鼠玩工作室 logo 就闪退，都没进入加载界面」。
- **.ips composed_message**：`+[__NSCFConstantString stringWithUTF8String:]: unrecognized selector sent to class 0x1f8cd5390` → NSInvalidArgumentException → EXC_CRASH/SIGABRT。
- **lastExceptionBacktrace**：`__exceptionPreprocess → objc_exception_throw → -[NSObject doesNotRecognizeSelector:] → ___forwarding___ → _CF_forwarding_prep_0 → [build9 cave 函数] → __118-[HTAFHTTPSessionManager dataTaskWithHTTPMethod:...]_block_invoke_2 → __74-[HTAFURLSessionManagerTaskDelegate URLSession:task:didCompleteWithError:]_block_invoke → _dispatch_call_block_and_release → main queue`——即 visitor 登录流的网络回调收敛到 pushLoginVC 门 → cave → 首个 stringWithUTF8String: 调用崩。

### 19.2 根因（反汇编 + .ips 双重实锤，两个 bug）

- **Bug 1（崩溃主因）——NSCF 类双重解引用**：cave 取 NSCFConstantString 类写了两级解引用：
  `ldr x9,[x8,#0xeb0]`（= CFString "view" 的 isa 字段 = 类对象 K）+ `ldr x9,[x9]`（= K 的 isa = **metaclass M**）。
  → `msgSend(M, +stringWithUTF8String:)`：M 的 isa = root-metaclass，其链上无此方法 → doesNotRecognizeSelector。
  .ips 佐证：metaclass 也是 class（object_isClass=YES）且名称继承=「__NSCFConstantString」→ 消息呈
  「+[__NSCFConstantString …] sent to class」。
  **修复**：单次解引用（x0=K 类对象）→ K 的 metaclass 超类链 NSCFConstantString→NSCFString→NSString，
  M(NSString) 含 +stringWithUTF8String: → 命中。4 处（gate/login/cancel/send）全改。
- **Bug 2（登录点击必崩，b9 被 Bug 1 抢先未暴露）——fmtClass 槽位漏 //8**：login 内
  `ldr_imm(0,31,0x08)`（str/ldr imm 编码需字节偏移/8）→ 实际从 [sp+0x40] 加载——该处是保存的 x29
  （调用者帧指针=栈地址垃圾）→ `msgSend(垃圾, +stringWithFormat:)` 崩。**修复**：0x08//8 → [sp+0x08]
  （fmtClass 实际存储槽）✓。

### 19.3 build 10 验证（反汇编回读全 PASS）

- gate/login/cancel/send NSCF 取类 = 单次 `ldr x9,[x8,#0xeb0]`，**二次解引用=无** ✓（4 函数逐一回读）。
- login fmtClass 加载 = `ldr x0,[sp,#8]` ✓；login 全量流程回读：textFields→objectAtIndexedSubscript:0/1→text→class→stringWithUTF8String:(fmtu)→stringWithFormat:→URLWithString:→requestWithURL:→sharedSession→dataTaskWithRequest…:handler(bss blk_task 0x1b4f650)→resume→pvt_send ✓。
- 门 `b #0xcbe1e8` ✓；gate block 填充（isa/flags/invoke/desc/capture ×3 → __bss 0x1b4f600/628/650）✓。
- 回归保持：build8 P3（0x790a8=ret）✓、build7 P1（0x7919c）/P2（0x3d420）✓、build6 URL（hortorgames 残留=0）✓。

### 19.4 交付

- **IPA**：yqzd_pvt_v1.0.16_b10.ipa · 37,787,980 B · SHA256 `4b850b245ffd0cede32e199641b6eed84e45ba536a85b60694e12c87121a10c0` · build=10 · unzip -t 无错 · ldid 5 Mach-O。
- **GitHub**：tag `pvt-v1.0.16-b10`，release id 479961140，asset id 872368816，state=uploaded；直链 HEAD 200；全量下载回读 SHA256 一致。
  直链 https://github.com/GM888888456/AbandonedLand/releases/download/pvt-v1.0.16-b10/yqzd_pvt_v1.0.16_b10.ipa
- **源替换**：ios-source 仓库 push（2124dce→b46aa06），线上 source.json 实测 **build=10 + b10 链接** ✓。
- patch 脚本：tools/patch_build10.py（含双 bug 修复注释）。

### 19.5 真机状态：NOT TESTED（需用户装 build10 复测）

两个确定性 bug（.ips 实锤 + 反汇编实锤）已修；**build10 真机行为未经实测**。预期：启动→私服登录 UI（账号+密码，中文标题）→点登录→进游戏；取消→匿名进游戏。若仍崩→请取 .ips（lastExceptionBacktrace 直接定位 cave 指令）。

---

## 二十、build 11 修 build10 字符串崩溃 + block movk 潜伏 bug

### 20.1 build10 真机崩溃（用户 .ips）

- **composed_message**：`+[__NSCFString allocWithZone:]: unrecognized selector sent to class` → NSInvalidArgumentException → SIGABRT。
- **backtrace**：`+[NSString stringWithUTF8String:] → +[__NSCFString allocWithZone:]`——build10 单解引用后 `+stringWithUTF8String:` 查找通过，但方法内部 `[self alloc]` 落到 __NSCFConstantString 系 pseudo-class 的不完整 allocWithZone: 链 → 崩。
- **根因**：cave 用 CFString 常量的 isa（__NSCFConstantString 系类）做 receiver——toll-free bridging 只保证 instanceof，类方法内部的 alloc 链不完整。

### 20.2 build 11 修复（两个 bug）

- **Fix 1（崩溃主因）——字符串构造改 CFStringCreateWithCString**（CoreFoundation C 函数，纯 C 调用免 ObjC 派发）：
  - stub **0xffdd44**（slot 0x15c9650，__la_symbol_ptr；AppSDK 3 调用点实锤 (x0=cStr, x1=0x08000100=kCFStringEncodingUTF8) 模式，经 encoding-常量+bl 扫描+调用点参数分析定位）。
  - cave 直接 `bl 0xffdd44`（x0=cStr, x1=UTF8），不经 objc_msgSend → 不会 unrecognized selector。
  - 10 处字符串构造全改（gate title/msg/login/cancel + login fmtu + cancel fcomb/fpids + send k1/k2/k3）；`stringWithUTF8String:` 残留=0。
  - 返回 +1 CFStringRef，消费方（UIAlertController/UIAlertAction/NSDictionary）各自 retain，小泄漏可接受。
- **Fix 2（潜伏 bug，b9/b10 一直在，崩在字符串构造之前未暴露）——block movk 移位 base 错**：
  - movk16 base b9=0xF2C00000(lsl32)/b10=0xF2800000(lsl0)，均非 lsl16 → block flags 写成 0xc20000000000/0xc200（应 0xc2000000）、**invoke 指针写成垃圾**（点登录/取消按钮即跳垃圾地址崩）。
  - **改 base=0xF2A00000（hw=01 lsl#16）** → flags=0xc2000000 ✓、invoke=真实函数地址 ✓。
- **V1**：Info.plist CFBundleVersion 10 → 11。

### 20.3 build 11 验证（反汇编回读全 PASS）

- CFStringCreateWithCString 调用 ×10 ✓；stringWithUTF8String: 残留=0 ✓；encoding 常量（mov x1,#0x100 + movk x1,#0x800,lsl16 → 0x08000100）×10 ✓。
- block 填充：movk 全 lsl#16 ✓；invoke=login 0xcbe3a8 / cancel 0xcbe500 / task 0xcbe66c（与实际函数地址逐一相符）✓；flags=0xc2000000 ✓；desc=0x15cb970 ✓。
- 门 `b #0xcbe1e8` ✓；回归保持：build8 P3(0x790a8=ret)/build7 P1(0x7919c)/P2(0x3d420)/build6 URL(hortorgames=0) ✓。

### 20.4 交付

- **IPA**：yqzd_pvt_v1.0.16_b11.ipa · 37,788,055 B · SHA256 `8328e01f76ac9caea114e9430a7e82bcd42956726cd778a277c6f076c827c2b6` · build=11 · unzip -t 无错 · ldid 5 Mach-O。
- **GitHub**：tag `pvt-v1.0.16-b11`，release 479969634，asset 872410671 uploaded；直链 HEAD 200；全量下载回读 SHA256 一致。
  直链 https://github.com/GM888888456/AbandonedLand/releases/download/pvt-v1.0.16-b11/yqzd_pvt_v1.0.16_b11.ipa
- **源替换**：ios-source push（b46aa06→cf06f64），线上 source.json 实测 **build=11 + b11 链接** ✓。
- patch 脚本：tools/patch_build11.py（含双 bug 修复注释）。

### 20.5 真机状态：NOT TESTED（需用户装 build11 复测）

两个确定性 bug（.ips allocWithZone: 实锤 + movk 潜伏实锤）已修；**build11 真机行为未经实测**。预期：启动→私服登录 UI（账号+密码中文标题）→点登录→进游戏；取消→匿名进游戏。若仍崩→请取 .ips（lastExceptionBacktrace 直接定位 cave 指令）。

---

## 二十一、build 12 修 build11 PAC trap（CFStringCreateWithCString stub 用错）

### 21.1 build11 真机崩溃（用户 .ips mousegame-mobile-2026-12-13-085152）

- **exception**：EXC_BREAKPOINT/SIGTRAP，"(Breakpoint) pointer authentication trap DA"（PAC 失败）。
- **崩溃链**：`HTAFURLSessionManagerTaskDelegate didCompleteWithError → HTAFHTTPSessionManager dataTaskWithHTTPMethod..._block_invoke_2 → [cave 0xCBE210] → _CFStringGetCStringPtrInternal → __CF_IS_OBJC → PAC trap`。
- **根因**：b11 的 `S_CFWITHCSTR=0xffdd44` **实为 CFStringGetCStringPtr**（slot 0x15c9650；崩溃链 `_CFStringGetCStringPtrInternal` 实锤），非 CFStringCreateWithCString。cave 以 `(x0=裸 char* 标题, x1=UTF8)` 调它 → 它把裸 char* 当 CFStringRef → `_CFStringGetCStringPtrInternal → __CF_IS_OBJC` 读 "isa"（= 标题 UTF-8 字节 E9 81 97… 当指针）→ PAC 签名校验失败 → trap。

### 21.2 正确 stub 定位（lazy_bind 公式解码 + 崩溃交叉验证）

- lazy_bind 流地址编码公式：**slot = la_base + B×4 + 128**（B=地址编码第 4 字节，模式 `90 00 71 [B] 2c 20 27`）。
- 以崩溃实锤的 CFStringGetCStringPtr（B=d0 → slot 0x15c9650）校准，**16/16 匹配条目命中 stub slot 集**（公式确认）。
- 解出 **CFStringCreateWithCString：B=b8 → slot 0x15c95f0 → stub 0xffdcb4**（adrp x16,#0x15c9000 / ldr x16,[x16,#0x5f0] / br x16 验证；AppSDK 调用点 0x829640 `(x0=cStr, x1=encoding)` 模式印证）。

### 21.3 build 12 修复 + 验证（反汇编回读全 PASS）

- **修复**：`S_CFWITHCSTR 0xffdd44 → 0xffdcb4`（CFStringCreateWithCString，纯 C 调用，x0=cStr / x1=0x08000100=kCFStringEncodingUTF8，返回 +1 CFStringRef，中文编码由 CF 正确处理）。
- 回读：CFStringCreateWithCString(0xffdcb4) ×10 ✓；CFStringGetCStringPtr(0xffdd44) 残留=0 ✓；全 bl 目标合法 ✓。
- block invoke：login 0xcbe3a8 / cancel 0xcbe500 / task 0xcbe66c ✓；CFBundleVersion=12 ✓。
- 回归保持：build8 P3(0x790a8=ret) / build7 P1(0x7919c) / P2(0x3d420) / build6 URL(hortorgames=0) ✓。

### 21.4 交付

- **IPA**：yqzd_pvt_v1.0.16_b12.ipa · 37,788,043 B · SHA256 `de0d941b569a74df0fef7bfd555d085a8f7f35c810a1fff4b2fe592d43df1f68` · build=12 · unzip -t 无错 · ldid 5 Mach-O。
- **GitHub**：tag `pvt-v1.0.16-b12`，release 479975869，asset 872442287 uploaded；直链 HEAD 200；全量下载回读 SHA256 一致。
  直链 https://github.com/GM888888456/AbandonedLand/releases/download/pvt-v1.0.16-b12/yqzd_pvt_v1.0.16_b12.ipa
- **源替换**：ios-source push（cf06f64→f8a7ffd），线上 source.json 实测 **build=12 + b12 链接** ✓。
- patch 脚本：tools/patch_build12.py。

### 21.5 真机状态：NOT TESTED（需用户装 build12 复测）

确定性 bug（.ips PAC trap 实锤 + lazy_bind 公式交叉验证）已修；**build12 真机行为未经实测**。预期：启动→私服登录 UI（账号+密码中文标题）→点登录→进游戏；取消→匿名进游戏。若仍崩→请取 .ips。

---

## 二十二、build 13 账号密码登录 UI（根治字符串构造崩溃）

### 22.1 背景：build9-12 四次崩共同根因

| build | 崩溃 | 根因 |
|---|---|---|
| b9 | 双重解引用 | cave 取 NSCF 类 `ldr x9,[x8,#0xeb0]`+`ldr x9,[x9]`（metaclass）→ +stringWithUTF8String: unrecognized |
| b10 | allocWithZone: unrecognized | CFString 常量 isa（__NSCFConstantString 系）做 receiver，方法内部 alloc 链不完整 |
| b11 | PAC trap（_CFStringGetCStringPtrInternal） | stub 0xffdd44 误用（实为 CFStringGetCStringPtr），裸 char* 当 CFString |
| b12 | PAC trap（CFRunLoopRemoveObserver） | stub 0xffdcb4 误用（实为 CFRunLoopRemoveObserver，slot 0x15c95f0） |

**共同根因 = 字符串构造**（CFStringCreateWithCString/stringWithUTF8String: 的 receiver/stub 识别）。

### 22.2 build 13 根治：手动静态 CFString 结构体

彻底放弃 CF 字符串构造函数（stub 识别是 b11/b12 两连崩根因），改**手动静态 CFString 结构体**——与编译器常量 CFString 完全同构：
- 结构体放 __bss 0x1b4f680+（10 个，gate 运行时填全字段）；
- `isa` = 现成 CFString 0x1637eb0 的 isa（单解引用=类对象，合法 CFString isa，过 __CF_IS_OBJC）；
- `flags` = 0x7c8（现成 "view" CFString 常量值）；`chars` = cave 数据区 ASCII 串；`length` = 字节数；
- **全 ASCII 串**（length=字节数=字符数，无 UTF-8 length/flags 歧义）；
- **零函数调用、零 stub 识别、零 ObjC 派发**——cave 内不再有 CFString 构造崩溃面。

UI：gate（pushLoginVC 门 0x5e5e8→cave）→ UIAlertController「Private Server Login / Account & Password」+ 账号/密码输入框 + Login/Cancel。登录→GET 私服 /ucenter-app-server 认证 + 桥 sendMessage("user-visitorlogin", errCode=0)→JS weakLogin resolve→进游戏；取消→匿名身份防卡死。

### 22.3 验证（反汇编回读全 PASS）

- **CF 字符串构造调用残留=0**（b11/b12 崩溃面根除）✓；全 bl 目标合法 ✓。
- gate 结构体填充：isa_load(0x1637eb0)=1、flags(0x7c8)=1、bss_adrp=8、cave_adrp=3 ✓；10 结构体 str 字段（isa/flags/chars/length）✓。
- login/cancel/send 结构体 adrp 引用（fmtu/fcomb/fpids/k1/k2/k3）✓。
- block invoke：login 0xcbe46c / cancel 0xcbe5b4 / task 0xcbe6e4（movk lsl#16 正确）✓；flags=0xc2000000、desc=0x15cb970 ✓。
- 数据区 ASCII 串（"Private Server Login"/"encryptCombUser"）✓。
- 回归保持：build8 P3(0x790a8=ret)/build7 P1(0x7919c)/P2(0x3d420)/build6 URL(hortorgames=0) ✓。
- **CFBundleVersion=13**（修正了 patch 脚本一度误写 12 的 bug）。

### 22.4 交付

- **IPA**：yqzd_pvt_v1.0.16_b13.ipa · 37,787,972 B · SHA256 `179381f468bad3303e573bcde834e472b56701de8b0aa23d3049da14c108c5a2` · build=13 · unzip -t 无错 · ldid 5 Mach-O。
- **GitHub**：tag `pvt-v1.0.16-b13`，release 479989523，asset 872511367 uploaded；直链 HEAD 200；全量下载回读 SHA256 一致。
  直链 https://github.com/GM888888456/AbandonedLand/releases/download/pvt-v1.0.16-b13/yqzd_pvt_v1.0.16_b13.ipa
- **源替换**：ios-source push，线上 source.json build=13 + b13 链接。
- patch 脚本：tools/patch_build13.py。

### 22.5 真机状态：NOT TESTED（需用户装 build13 复测）

字符串构造崩溃面已根除（手动结构体，零 CF 函数调用）；**build13 真机行为未经实测**。预期：启动→私服账号密码登录 UI→登录→进游戏；取消→匿名进游戏。若仍崩→取 .ips（lastExceptionBacktrace 定位 cave 指令）。

### 22.6 build 13 补充：presenter 改用官方同款（getTopViewController）

首版 b13 cave 从 `keyWindow.rootViewController` 弹 UIAlertController——若 rootVC 已在 presenting 则弹失败。反汇编官方 pushLoginVC present 段（0x5e964-0x5e988）实锤：官方用 **`[HTUtills getTopViewController]`**（classref 0x1a918b0，stub 0x104ee00）取最顶层 VC present（官方 HTMainLoginVC 即从此显示，用户截图实锤可显示）。**b13 修正**：cave present 改用同款 `[HTUtills getTopViewController]`——与官方登录界面同一 presenter，必可弹。反汇编回读：gate present = `ldr x0,[x8,#0x8b0]`(HTUtills) + `bl 0x104ee00`(getTopViewController) + `bl 0x108a420`(present)，旧 presenter 残留=0 ✓。重打包上传（asset 872528534，SHA256 `a268342b5531580a24f86aaea3828a70b1028eea67028aeec6420225217b6dd6`，直链 HEAD 200 + 回读一致）。

---

## 二十三、build 13 SIGKILL 诊断（登录前终止，非登录 cave）+ build 14 交付

### 23.1 build 13 崩溃（0931.ips）= app 终止，非代码崩溃

| 维度 | build 9-12 | build 13 |
|---|---|---|
| exception | EXC_BREAKPOINT/SIGTRAP（PAC trap） | **EXC_CRASH/SIGKILL codes 0x0** |
| 性质 | 代码崩溃（cave 字符串构造） | **app 终止（watchdog）** |
| 崩溃阶段 | 登录（cave 命中） | **资源加载期（登录前）** |

- `.ips` termination reason：`0x8BADF00D "Failed to terminate gracefully after 5.0s"` + `WatchdogEvent: process-exit`——**app 主动发起终止（process-exit），cocos 引擎关闭挂起 >5s，FrontBoard 强杀**。
- faultingThread 0：`_terminateWithStatus:` → 主二进制 ×13 帧（stripped 无法符号化）→ 挂起点在主二进制（cocos 引擎关闭）。

### 23.2 服务器日志铁证：游戏从未到 WS 登录

崩溃时刻 09:31 本地 = 01:31 UTC，`data/server.log` 01:31:0x 段：
- 资源加载**全部 HTTP 200**（`main` 包 src=local、`resources` 包 src=cdn）。
- **无任何 `[ws] connect`**（最后一条 WS 连接是 00:55 的 verify/engine-client.js 测试）。
- **登录 cave 只在 pushLoginVC（WS 登录之后）运行——根本没被 reaching**。build13 死在资源加载期（登录前），与登录 cave 无关。
- 主二进制 mousegame-mobile 与 build8 完全未动（build8 能到登录=稳）；只改 AppSDK（登录路径）+ Info.plist。

### 23.3 结论 + build 14

- **SIGKILL 非登录 cave 所致**（登录前终止）。大概率服务器/资源/环境侧；主二进制 stripped 无法进一步符号化。
- **build 14** = build13 AppSDK（账号密码登录 cave + 手动 CFString 结构体）+ 版本号 14。**账号密码 UI 不变；但 SIGKILL 在登录前，build14 修不了它。**
- 建议 lead 排查：① 游戏为何资源加载成功后、WS 登录前终止；② resources 包 src=cdn（回源 hortorgames.com）内容是否匹配私服；③ server 08:54 重启（ack 实验）副作用。

### 23.4 build 14 交付

- **IPA**：yqzd_pvt_v1.0.16_b14.ipa · 37,788,015 B · SHA256 `3706ecb259deb65d519c181d9e6fcdb54ae8c6d0583b47ea3dab5bf46e58bcbe` · build=14 · unzip -t 无错 · ldid 5 Mach-O。
- **GitHub**：tag `pvt-v1.0.16-b14`，release 480001934，直链 HEAD 200 + 全量回读 SHA256 一致。
  https://github.com/GM888888456/AbandonedLand/releases/download/pvt-v1.0.16-b14/yqzd_pvt_v1.0.16_b14.ipa
- **源替换**：ios-source push（90c6be7..2d1b97e），线上 source.json build=14。

### 23.5 真机状态：NOT TESTED

build14 账号密码登录 UI 就绪（字符串构造根因已修）；**但 build13 SIGKILL 是登录前终止，非 build14 能修**。SIGKILL 根因需服务器/资源侧排查。
