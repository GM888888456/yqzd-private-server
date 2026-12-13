# 登录认证链路排查报告（yqzd-login 子代理）

**排查对象**：build8（yqzd_pvt_v1.0.16_b8.ipa）+ 私服 103.149.93.127:8443（server/http-server.js PLATFORM_PROXY）
**用户反馈**：「登录方式没有换成我们的」——登录认证疑似没走私服
**用户选定方案 (B)**：保留官方 HSDK 登录界面，认证走私服平台代理（kms/ucenter/sapi 回源+兜底）

---

## 结论（给准话）

| 层面 | 走私服了吗 | 证据 |
|---|---|---|
| **URL 层面** | **✅ 走私服了** | 31 处 URL 全 patch（AppSDK 残留 `*.hortorgames.com` = **0**）；服务器日志实锤 kms/ucenter/sapi 请求到达私服 |
| **认证实现层面** | **❌ 没走私服** | 私服平台代理只「回源官方 + 兜底 {code:0} 空数据」，**没有实现真正的 HSDK 认证**（不发 token/用户信息）；且官方 ucenter 已死（404），回源也拿不到有效响应 |

**一句话**：登录认证的 URL 确实指到私服了、请求也确实打到私服了，但私服代理对登录请求只给 `{code:0,result:{},data:{}}` 空兜底——客户端拿不到 token/用户信息，登录无法完成。**补的是私服代理的认证实现（server 侧，免重装），不是补 URL（不需要 build9）。**

---

## 1. 登录认证 URL 在不在 28 处 patch 里 —— ✅ 在，没漏

### 1.1 build8 AppSDK URL 枚举（字节级）

对 `Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK` 全量扫描：

- **私服 URL（http://103.149.93.127:8443…）= 31 处**
- **残留 `*.hortorgames.com` = 0 处**

31 处明细（原始 v1016 31 处 https/http URL 原地改写，path 保留）：

| 服务 | 处数 | patch 后 |
|---|---|---|
| www.hortorgames.com | 1 | `http://103.149.93.127:8443/` |
| comb-platform（+test/dev） | 3 | base（path 运行时拼） |
| platform-stat（+test） | 2 | base |
| platform-apm（+test/dev） | 3 | base |
| **ucenter-app-server（+test/dev）** | 3 | base（**账号登录服务**） |
| **sapi（+test）** | 2 | base（翻译/签名） |
| community-server-test | 1 | base |
| push-message（+test，`/push_message/v1/push_message/detail`） | 2 | 带 path |
| platform（+test/dev） | 3 | base |
| **ucenter-app-admin（+test，`/ucenter-app-admin/v1/account`）** | 2 | 带 path |
| **kms-server（+test/dev，`/kms-server/api/v1/key/public`）** | 3 | 带 path（**RSA 公钥**） |
| customer-service（+test） | 2 | base |
| gmv2-user-policy / gmv2-privacy-policy（+test） | 4 | 带 path |

### 1.2 反汇编：host-getter 簇（认证 URL 的选择逻辑）

AppSDK `__text` 0x99b24–0x9a054 是一簇 host-getter 函数（按 env 索引返回 URL CFString）：

```
getLoginHost  @0x99b24:  cmp x19,#2; b.hi default; ldr x0,[table+env*8]
                         default = CFString@0x1641230 = comb-platform（已 patch → 私服）
getSapiHost   @0x99e30 → CFString@0x1641390 = sapi（已 patch）
getKmsKeyHost @0x99f90 → env 表 0x15cd0e8：env0/1/2 全部 = kms-server/api/v1/key/public（已 patch）
getUcenterHost@0x99ee0 → CFString@0x1641330 = ucenter-app-server（已 patch）
getPlatformHost@0x99fd0: csel 链 env0=platform / env1=platform-test / env2=platform-dev（全已 patch）
```

每个 getter 都 `bl #0x104ce00`（取配置）+ `bl #0x1041200`（取 env）后按 env 选 URL。**所有分支返回的都是已 patch 的私服 URL。**

### 1.3 运行时拼 path 的平台路径（无漏网 host）

AppSDK 里还有一批「服务名前缀 path」字符串（运行时拼到 base 上）：

```
/comb-login-server/api/v1/version/upgrade
/wxlog/api/v1/comb/game/login
/community-server/api/v1/game/account/background/config
/group-chat-server/api/v1/group/qrCode
/capi/v1/notice/app
/external/api/v1/traffic/ios/{register,login,createRole,tutorial,callback/pay}
/comb-share/server/v1/scheme
ucenter-app-server/api/v{1,3}/...  ucenter-app-admin/v1/account
sapi/v1/translate/sign
```

**关键核实**：`comb-login-server.hortorgames` / `wxlog.hortorgames` / `group-chat-server.hortorgames` / `community-server.hortorgames` / `capi.hortorgames` / `external.hortorgames` 作为 URL host 串——**全部 absent**（二进制里不存在）。即这些 path 都是拼到已 patch 的 base（comb-platform 网关类）上，**没有漏网的官方 host**。

### 1.4 登录签名格式（反汇编实锤）

```
gameId=%@&uniqueId=%@&packageName=%@&code=%@&timestamp=%ld&salt=z6HnQBJa0fVpNYK5
```
邻近串：`/comb-share/server/v1/scheme`、HTWechatService、HTQQService、HTDouyinService、HTGameCenter… —— HSDK 第三方登录（微信/QQ/抖音/GameCenter）的签名格式，salt 硬编码。

**结论 1：登录认证 URL 没漏，全在 31 处 patch 里。不需要 build9 补 URL。**

---

## 2. 私服平台代理认证实现 —— ❌ 不完整（只回源+兜底，没真认证）

### 2.1 http-server.js PLATFORM_PROXY 现状

```js
const PLATFORM_PROXY = {
  "/kms-server/":          "https://kms-server.hortorgames.com",
  "/ucenter-app-admin/":   "https://ucenter-app-admin.hortorgames.com",
  "/ucenter-app-server/":  "https://ucenter-app-server.hortorgames.com",
  "/sapi/":                "https://sapi.hortorgames.com",
  "/push-message/":        "https://push-message.hortorgames.com",
  "/customer-service/":    "https://customer-service.hortorgames.com",
  "/ios-app/":             "https://ios-app.hortorgames.com",
  "/push_message/":        "https://push-message.hortorgames.com",
  "/gmv2-privacy-policy/": "https://ios-app.hortorgames.com",
  "/gmv2-user-policy/":    "https://ios-app.hortorgames.com",
};
// 命中前缀 -> fetch 回源官方；非 200 -> 兜底 {code:0,result:{},data:{}}（build8）
// 未命中 POST -> 通用兜底 {code:0,...}
```

### 2.2 实测各端点行为（curl 私服 127.0.0.1:8443）

| 请求 | 私服行为 | 响应 | 问题 |
|---|---|---|---|
| `POST /ucenter-app-server/v1/account/login` | 回源官方 → **404** → 兜底 | `{"code":0,"result":{},"data":{}}` | **空数据，无 token/用户信息** |
| `GET /kms-server/api/v1/key/public` | 回源官方 → 200 | `{"meta":{"errCode":10001,"errMsg":"参数错误"}}` | **透传官方的参数错误，不是有效公钥** |
| `POST /comb-platform/v1/login` | 不在 PLATFORM_PROXY → 通用兜底 | `{"code":0,"result":{},"data":{}}` | 空数据 |
| `POST /platform/v1/xxx` | 不在 PLATFORM_PROXY → 通用兜底 | `{"code":0,"result":{},"data":{}}` | 空数据 |

### 2.3 客户端期望的响应格式（反汇编实锤）

- AppSDK 有 `errCode` ObjC selector（`__objc_methname` 0x119457b/0x11e5c70/0x11ecce8）——客户端解析 `{meta:{errCode,…}, data:{…}}` 格式。
- 官方 ucenter 根路径返回 `{"meta":{"errCode":0,"errMsg":"success"},"data":{"message":"pong"}}` —— 这就是客户端期望的信封格式。
- 登录成功应返 `data:{token/encryptUserInfo, platformId, userInfo…}`。

**私服现在回的是 `{code:0,result:{},data:{}}`——信封格式都不对（客户端找 `meta.errCode`，私服给 `code`），且 data 全空。客户端拿不到 token，登录链路断在这。**

### 2.4 缺失的 PLATFORM_PROXY 前缀

以下平台 path 前缀**不在** PLATFORM_PROXY，落到通用 POST 兜底（GET 则落 serveResource→404）：

```
/comb-platform/  /comb-login-server/  /platform/  /platform-stat/  /platform-apm/
/community-server/  /wxlog/  /group-chat-server/  /capi/  /external/  /comb-share/
```

**结论 2：私服平台代理没有实现 HSDK 认证——只回源（官方已死）+ 兜底空数据。认证实现不完整。**

---

## 3. 私服日志看登录认证请求 —— ✅ 请求到达私服，❌ 无成功登录

### 3.1 20:59 真机会话（server.log 实锤）

```
20:59:31-34  资源加载（manifest/main bundle/resources）全 200   ← 游戏 JS boot 正常
20:59:35.539 POST /                                    -> 200
20:59:35.552 [platform] GET /kms-server/api/v1/key/public -> 回源官方
20:59:35.865 [access]   GET /kms-server/api/v1/key/public -> 200 src=platform-cdn   ← KMS 公钥请求到达私服
20:59:35.878 [platform] POST /ucenter-app-server/v1/account/login -> 回源官方
20:59:36.886 [access]   POST /ucenter-app-server/v1/account/login -> 404 src=platform-cdn  ← 账号登录请求到达私服，官方 404
20:59:36.897 [platform] POST /sapi/test -> 回源官方
20:59:37.194 [access]   POST /sapi/test -> 404 src=platform-cdn
（会话在此后结束，无 /login/authuser、无 WS 连接、无成功登录）
```

**实锤**：kms/ucenter/sapi 认证请求**确实打到私服**（URL patch 生效）。但 ucenter 登录 404 后会话终止——**没有成功登录**。

### 3.2 21:06 会话（非真机）

```
21:06:05 authUser user=private-test_test_platfor -> roleToken=pvt_... roleId=100001
21:06:05 [ws] connect ... cmd=game_rolelogin code=0
```
这是 **verify/engine-client.js 验证脚本**（user=private-test），**不是真机用户登录**，不能作为「真机登录成功」证据。

### 3.3 日志盲区

- 平台代理**不记请求体**（`[platform]` 日志只有 method+path），看不到客户端发的凭证/加密参数。
- 21:05 私服重启（build8 服务器侧兜底上线）后**无任何 2026-12-13 请求记录**——用户自重启后未再真机测试。

**结论 3：登录认证请求确实到达私服（日志实锤），但无一次成功登录；官方 ucenter 404 是断点。**

---

## 4. 官方端点状态（curl 实锤，2026-12-13）

| 端点 | 结果 |
|---|---|
| `ucenter-app-server.hortorgames.com/` | 200 `{"meta":{"errCode":0},"data":{"message":"pong"}}`（服务活体） |
| `ucenter-app-server.hortorgames.com/ucenter-app-server/v1/account/login` | **404 page not found**（端点死） |
| `ucenter-app-server.hortorgames.com/v1/account/login` | 404 |
| `ucenter-app-server.hortorgames.com/api/v1/account/login` | 404 |
| `kms-server.hortorgames.com/kms-server/api/v1/key/public` | 200 `{"meta":{"errCode":10001,"errMsg":"参数错误"}}`（需参数，非死） |
| `sapi.hortorgames.com/sapi/test` | 404 |

**官方 ucenter 账号登录端点已死（404）——即使客户端没 patch、直连官方，账号登录也通不过。这是 HSDK 平台登录的官方侧故障。**

---

## 5. JS 侧 fakeonline（核实：在位，但管不到原生登录 UI）

私服下发的 `resources/main/index.6585a.js` 5 处 fakeonline patch **全在位**：

| patch | 状态 |
|---|---|
| A waitForNetworkReady 恒过 `(a=!0,!a)` | ✅ PRESENT |
| B getNetworkType 恒 LAN `Promise.resolve(1)` | ✅ PRESENT |
| C weakLogin 假成功 `pvt_fake_comb/pvt_fake_user` | ✅ PRESENT |
| D HSDK.init 假成功（提前返回假 initResult） | ✅ PRESENT |
| E getLoginInfo/getPlatformLoginInfo 假成功 `pvt_fake_user` | ✅ PRESENT（3 处） |

**但**：用户截图的官方 HSDK 登录界面（登录/注册即表示同意《用户协议》《隐私条款》）是**原生 AppSDK 的 HTMainLoginVC**（原生层独立流程），JS fakeonline patch 影响不到它。原生登录 UI 该显示还是显示——这是原生行为，不是 patch 失效。

---

## 6. 补法（给准话：补哪）

### URL 没漏 → 不需要 build9 补 URL

31 处全 patch、残留 0、运行时拼 path 的 host 也全在已 patch base 上。**登录认证 URL 层面是完整的。**

### 要补的是私服代理认证实现（server/http-server.js，免重装，改完重启即可）

**① 实现 ucenter 认证端点（核心）**——让 `POST /ucenter-app-server/*` 返回客户端认的信封+token：

```js
// /ucenter-app-server/v1/account/login（及 register/token/verify/code 等）
// 回 {meta:{errCode:0,errMsg:"success"}, data:{token, encryptUserInfo/platformId, userInfo}}
// token 可复用现有 accountManager.mapPlatformToken + createSession 那套（/login/authuser 同款映射）
```

**② 实现 kms 公钥端点**——`GET /kms-server/api/v1/key/public` 返回**私服自己的 RSA 公钥**（别透传官方的「参数错误」）：
- 客户端用公钥 RSA 加密登录凭证 → 私服用对应私钥解密（或干脆不校验凭证、直接发 token）
- 最简：生成一对 RSA key，公钥从该端点下发，私钥留私服解密/忽略

**③ 补 PLATFORM_PROXY 前缀**（目前落通用兜底，登录链路若走这些 path 会拿空数据）：
```
/comb-platform/  /comb-login-server/  /platform/  /platform-stat/  /platform-apm/
/community-server/  /wxlog/  /group-chat-server/  /capi/  /external/  /comb-share/
```

**④ 备选/并行**：JS fakeonline 路径已在（weakLogin/HSDK.init/getLoginInfo 假成功 → `pvt_fake_user` → 私服 `/login/authuser` 映射账号）。若原生登录 UI 不阻塞游戏，这条兜底链路能让玩家进游戏——但原生 HSDK 登录界面仍显示（原生层），用户「看到官方界面」的困惑不会消。要彻底「登录方式换成我们的」需原生层 patch（HTMainLoginVC 门）或接受 UI 官方+认证私服的 (B) 方案并把 ①②③ 补齐。

---

## 7. 诚实声明

- **静态分析 + 服务器日志 + curl 实锤：PASS**（URL patch 完整、请求到达私服、官方 ucenter 404、代理无真认证、fakeonline 在位——全部有字节级/日志级/curl 级证据）
- **真机登录完整流程：NOT TESTED**——20:59 真机会话在 ucenter 404 后终止（无成功登录）；21:06 是验证脚本非真机；私服 05:05 重启后无新真机请求。补完 ①②③ 后需真机复测登录全链路。

---

## 附：关键证据文件/位置

- build8 AppSDK：`/tmp/b8_extract/Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK`（31 私服 URL @ 0x130c0bb–0x130f643；host-getter 簇 @ 0x99b24–0x9a054；CFString 表 @ 0x1641230–0x16415e0）
- 私服代理：`server/http-server.js` PLATFORM_PROXY（L180–217）+ 通用 POST 兜底（L244–249）
- 服务器日志：`data/server.log`（20:59 会话 L343–378；21:06 验证脚本 L393–397）
- fakeonline：`resources/main/index.6585a.js`（5 处 patch）+ `tools/patch_main_bundle_fakeonline.py`
- 官方端点 curl：ucenter 404 / kms 参数错误 / sapi 404（2026-12-13 实测）