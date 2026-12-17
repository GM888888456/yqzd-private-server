# 阶段二/三准备 — 认证适配层设计 + 服务端认证模块验证 + 官方依赖剥离清单

**子代理**：yqzd-auth-phase23b · 2026-12-13 · 仓库 GM888888456/yqzd-private-server（origin/main 8fb2486 + release/b17-cave 5b62022 工作副本）
**方式**：只读验证（代码实读 + 二进制反汇编 + scratch 实例冒烟，未改任何代码/未碰生产数据）
**验证实例**：scratch `:18443`（YQZD_DATA_DIR=/tmp/yqzd-p23-live，兄弟代理已起的测试实例）；生产 `:8443`（pid 703712）仅只读 /health。

---

## 0. 准话（三问三答）

| 问 | 答 |
|---|---|
| **适配层设计？** | ✅ **设计完成**（§1）。A(0x5E5E8 cave)+B(JS平台层)+C(authUser) 三接入点对官方登录回调（weakLogin/getLoginInfo）的接管方式全部落实到代码坐标；端到端数据流 + 身份一致性保证 + 8 条已知断点已列明。游戏业务层零改动成立（阶段一 §4.2 契约 ①②③④ 全有供给方）。 |
| **服务端认证模块完整？** | ✅ **实质完整，2 个缺口**（§2）。注册/登录/Token签发/验证/会话/角色绑定/RSA 七项全部实测通过（单元 19/19、E2E 30/30、冒烟全过）；缺口：**① logout 未实现**（且被通用 POST 兜底 200 掩盖）**② extractUcenterIdentity JSON 包密文短路缺陷**（实测复现）。另：roleToken 无过期/吊销（设计取舍，非 bug）。 |
| **剥离清单？** | ✅ **完成**（§3）。URL 层 31 处已剥完（残留 0）；服务端 ucenter/kms 已接管、19 个前缀仍回源+兜底（可渐进清理）；原生 login 实现类**绕过不剥**（A 门收敛）；HTSDKProcessor **17 个登录 handler 二进制实锤**（无需逐个改，桥骨架保留）；JS 侧唯一官方残留 = sdk.js APM（fire-and-forget，无害）。 |

---

## 1. 认证适配层设计（私服认证结果 → 游戏初始化）

### 1.1 游戏初始化的消费契约（阶段一 §4.2，适配层的"输出规格"）

游戏业务层（LoginManager/状态机/MainUI）只认四件：

| # | 数据 | 消费点 | 供给方 |
|---|---|---|---|
| ① | `encryptUserInfo{encryptCombUser, platformId}` | weakLogin resolve → `PlatformManager.encryptUserInfo` | A 桥接伪造 / B fakeonline / 官方 ucenter |
| ② | `getLoginInfo().platformId` | LoginManager.authUser 输入 | 原生 "sdk-get-uniqueId"（真机空=bug#4）|
| ③ | `roleToken("pvt_…")` | WS `/agent?p={roleToken}` 会话凭证 | C authUser 响应 `rawData.roleToken` |
| ④ | `role{id,uId,uKey,userInfo}+isNew` | roleLogin → `EventLogin.emit` → MainUI | C WS `game_rolelogin` 响应 |

**适配层 = 把私服认证结果整形成 ①②③④ 的映射层**。三个接入点各负责一段：

### 1.2 官方回调链（原始，供对照）

```
PlatformLoginState.enter → PlatformManager.login(≤5 重试)
  → HSDK.user.weakLogin → sdk.js action "user-visitorlogin"(apiType=Login)
  → HTSDKProcessor.handlerVisitorLogin(0x8acd0) → HTLoginUtils.loginByVisitor:(0x5e170)
  → BTRequestManager.loginByVistorFinished:(0x79cfc) → 官方 ucenter（已死 404）
  → 收敛到 pushLoginVCisOutOPen:withHandler:（IMP 0x5E5E8，全二进制唯一 HTMainLoginVC 显示入口）
  → 官方 HSDK 登录界面（微信/Apple 全失败）→ 用户取消
  → weakLogin promise 永不 resolve → 卡加载 100%
```

### 1.3 A 接入点（原生 UI 门 0x5E5E8 → cave）：接管"认证成谁"

- **门替换**：`0x5E5E8` 首指令 `sub sp,sp,#0x60`(0xd10183ff，基线二进制实读未 patch) → `b cave`（build9+ 实装；cave=__text 全零死区 0xcbe1e4 起）。官方 HTMainLoginVC 永不显示；所有 dialogLogin/pushLoginVC 路径（含第三方登录失败收敛）都汇于此门。
- **cave 行为**（release/b17-cave `tools/patch_b17_cave.py` 实读）：
  - **Login 按钮**：① 读两 TextField（b17 经 KVC `valueForKey:@"textFields"`，修 b16 SEL 未 intern 崩溃）→ ② fire-and-forget `GET /ucenter-app-server/v1/account/login?accountNum=%@&password=%@`（私服 platform-auth C1 修复从 query 提身份，账号映射预建立）→ ③ `pvt_send(acc, acc, acc)`——**三参全=账号串**（build_login 尾部 `ldr_imm(0/1/2, 31, 0x10//8)` 同槽 accStr 实读）。
  - **Cancel 按钮**：`pvt_send("pvt_fake_comb", "pvt_fake_user", "pvt_fake_user")` 匿名防卡死。
  - **pvt_send**：`dict{encryptCombUser, platformId, token}`（keys k1/k2/k3 @数据区）→ action CFString `0x163ee30`("user-visitorlogin") → `[[HTSDKProcessor sharedInstance]+0x20] sendMessage:withExtra:withError:`（0x109f420；+0x20 nil 时 processor 本体双发兜底）。
- **对官方回调的接管**：native `sendMessage`（0x8873c：error==nil → buildSuccess → meta.errCode=0 → NSJSONSerialization → 桥）→ JS sdk.js `ReceiveFromNative`：`meta.errCode===0 → promiseList.shift().resolve(extra)` → **weakLogin promise 以 cave 伪造的 ① 值 resolve**。官方登录回调被"伪造成功回调"接管，JS 链路无感。
- **身份语义**：cave 路径下 ① = `{encryptCombUser:ACC, platformId:ACC, token:ACC}`（token 字段是账号串而非 pvt_ roleToken——客户端不用它连 WS，用 ③，故无害；但语义不一致，见 §1.5-2）。

### 1.4 B 接入点（JS 平台层）：接管"身份从哪来"

- **位置**：main bundle `index.6585a.js` PlatformBase（platform-base.ts @34800-37200）：
  - `login(e,t)`：≤5 次 `o.user.weakLogin(t)` → `this.encryptUserInfo`（① 的宿主）；
  - `getLoginInfo()/getPlatformLoginInfo()` → `o.getLoginInfo()`（② 的宿主）→ sdk.js `_({action:"sdk-get-uniqueId"})` → 原生 `handleGetUniqueID:`(0x86fbc)。
- **两种在档模式**（阶段二需定终态）：
  - **fakeonline 模式**（repo main 8fb2486 在位，pvt_fake=4）：weakLogin/getLoginInfo `.catch` → 假身份 `pvt_fake_comb/pvt_fake_user`——完全绕开原生。**现网已回退**（revert 分支 9f20e5b + 部署 pid 703712 下发版 pvt_fake=0，强制走 cave）。
  - **真实调用模式**（现网现行）：weakLogin 真实调用 → 原生桥 → **A 的 cave pvt_send 供 ①**；getLoginInfo 真实调用 → 真机返回空 platformId（bug#4）→ ② 缺位 → **由 C 的 info 字段兜底**（§1.5）。
- **结论**：B 层代码在两种模式下都**无需改动**即可工作（契约 ① 由 A 供、② 由 C 兜底）。若阶段三想纯 JS 认证彻底绕开原生，B 就是注入点（weakLogin/getLoginInfo 直接返回自定义 ①②）——当前无必要。

### 1.5 C 接入点（游戏服 authUser）：接管"身份 → 会话/角色"

- **位置**：`server/http-server.js handleAuthUser`(L90-123) + `POST /login/authuser`(L172)。
- **输入契约**（game bundle LoginManager.authUser @2596039 实读）：
  ```js
  const i = await e.getLoginInfo(), o = i?.platformId || "";   // ②（真机=""）
  const u = JSON.stringify(e.encryptUserInfo);                  // ① {encryptCombUser, platformId}
  t = await f.authUser({platform:env.GAME_SERVER_PLATFORM, info:u, scene:0,
                        referrerInfo:"", clientInfo:s, platformId:o});
  ```
  RPC 注册：`_gs("Login",{authUser:[yd,1,,,]})` → cmd `("Login_authUser").toLowerCase()="login_authuser"`，`useHttp=1` → HTTP 发送（bon+"x" 加密帧）。
- **私服接管**：`platformId` 空 → **C2 修复**解析 `info`（JSON 字符串或对象）取 `info.platformId/encryptCombUser`（http-server.js L100-112）→ `token = platformId || encUser || "anon_"+Date.now()` → `accountManager.mapPlatformToken(token)` → `createSession(username)` → 返回 `{user: role.toClientRole(), roleToken, roleId}` = **③④ 的供给**。
- **WS 侧**：`index.js onConnect`(L56-83) `getSessionByToken(roleToken)` → 未知 token 自动建账号+会话（宽松）→ `game_rolelogin`(handlers.js L60-66) → `{role: toClientRole(), isNew}` = ④。
- **客户端落地**：`c.setValue(rawData.user)` → `connectServer`(WS roleToken) → `roleLogin` → `GlobalSignal.EventLogin.emit` → MainUI。**到此游戏业务层零改动闭环。**

### 1.6 端到端数据流（cave 账号密码，现行 b17 + 现网服务端）

```
cave 输入 ACC/PWD
 ├─(a) GET /ucenter-app-server/v1/account/login?accountNum=ACC&password=PWD   [fire-and-forget]
 │     platform-auth: query 提身份(C1) → identity=ACC → mapPlatformToken(ACC,"ucenter")
 │     → username=ucenter_ACC → createSession → roleToken（响应被 cave 丢弃，仅预建账号映射）
 └─(b) pvt_send(ACC,ACC,ACC) → 桥 "user-visitorlogin" → meta.errCode=0
       → JS promiseList resolve → weakLogin resolve → ①={encryptCombUser:ACC,platformId:ACC}
       → PlatformLoginState.login=true → GameStateManager 推进
       → LoginManager.authUser: ②=getLoginInfo().platformId||""（真机空）
         + info=JSON(①) → POST /login/authuser
       → handleAuthUser: ②空 → C2 解析 info → token=ACC
         → mapPlatformToken(ACC) → ucenter_ACC（与(a)同账号）→ createSession
         → ③{user, roleToken:"pvt_…", roleId}
       → setValue(user) → WS /agent?p={roleToken} → game_rolelogin → ④{role,isNew}
       → EventLogin.emit → MainUI
```

**一致性保证（实测）**：(a)(b) 两路同 identity(ACC) → 同 username → `getOrCreateRole` 复用同角色 → 无角色漂移/账号膨胀。证据：`p23b_smoke` 两次 ucenter 登录 uid 恒 100008；C2 info 路径两次 authUser roleId 恒 100011。

### 1.7 已知断点/风险（阶段二/三输入，按严重度）

1. **[P1] logout 未实现且被掩盖**：无 /logout 端点、无 `sessions.delete`、无 token 过期/吊销；`POST /api/account/logout` 落通用 POST 兜底回 200（`X-Proxy-Source: platform-fallback`，实测）——客户端以为退出成功，roleToken 实际永久有效（sessions.json 实测 24 会话无删除）。原生 `user-logout` 桥 action（handleUserLogout 0x8c050）存在但私服侧无对应失效。
2. **[P1] extractUcenterIdentity JSON 包密文短路缺陷（实测复现）**：body=`{"data":"<base64 RSA 密文>"}` 时，第 1 级 `tryIdentityFromText` 直接 JSON.parse 成功即 return 外层对象（platform-auth.js L123-124），`pickIdentityString` 在 {data:…} 上取不到 ID_KEYS → 落匿名；第 2 级字段解密永不执行。**对照**：整体密文变体正常（实测 `rsa_whole_p23b` 解出 ✅）。影响面：仅官方 HSDK UI 加密凭证路径（cave 走 query 明文，不受影响）；后果=身份不稳定（匿名随机），流程不崩。修法：第 1 级命中后先 pickIdentityString，为空则继续第 2 级字段解密，外层对象仅作最后兜底。
3. **[P2] ② 真机 platformId 空（bug#4）**：现网 fakeonline 已回退，完全依赖 C2 info 兜底。若未来客户端版本改读顶层 platformId 而不读 info，将复现 anon 膨胀。根治选项：B 层恢复 fakeonline / 原生 handleGetUniqueID 回传 platformId / ucenter 信封已含 platformId 但原生不回写 JS。
4. **[P2] ucenter 信封 encryptCombUser 常量 "pvt_fake_comb"**（platform-auth.js L227）与 cave pvt_send 的 encryptCombUser=ACC 不一致；客户端实际用后者（cave GET 响应被丢弃），无实害，语义应统一。
5. **[P2] repo/现网 fakeonline 状态分叉**：repo main(8fb2486) main bundle 仍含 fakeonline（pvt_fake=4）；现网/revert 分支已回退（pvt_fake=0，强制 cave）。阶段二需定终态并对齐（恢复命令在档：`git checkout 8fb2486 -- resources/main/index.6585a.js` 或 revert 分支 9f20e5b）。
6. **[P2] WS 认证宽松**：任意 roleToken 自动建账号+会话（index.js L70-79），无认证强度；roleToken 无 TTL。私服场景可接受，公网暴露前需收紧。
7. **[P3] 静默登录双分支**（IS_NEW!="1" → loginAuthUser → GameStartUI → login）：自建认证需保证两分支都拿到 ①②（阶段一 §4.4-4）。
8. **[P3] tryReLogin 重连**（WS 断开 → login(true)）：roleToken 生命周期设计需覆盖重连路径（阶段一 §4.4-5）。

---

## 2. 服务端自主认证模块验证（platform-auth.js + state.js 及全链）

### 2.1 完整性矩阵（代码实读 + 实测）

| 功能 | 实现（文件:行） | 验证方式与结果 |
|---|---|---|
| 注册 | state.js `AccountManager.register` L124-137（sha256+salt，accounts.json 持久化）+ http-server.js `/api/account/register` L196 | ✅ 实测 ok:true；重复注册 400「账号已存在」 |
| 登录（账号+密码） | state.js `verify` L138-143 + `/api/account/login` L200-204 | ✅ 实测正确密码 200+roleToken；错密码 401 |
| 登录（手机/邮箱） | state.js `loginByIdentifier` L174-180 | ✅ 实测 bind 后手机号+密码登录 ok |
| 平台 token→账号映射 | state.js `mapPlatformToken` L145-164（已有 token 命中/自动建平台账号） | ✅ 实测 ucenter query 与 authUser info 两路均稳定映射 |
| Token 签发 | state.js `createSession` L292-299（`pvt_`+24hex）；platform-auth.js ucenter 信封 `data.{token,accessToken,platformToken,roleToken}` L218-232 | ✅ 实测 token=pvt_… |
| Token 验证 | state.js `getSessionByToken` L301 + index.js WS onConnect L68 | ✅ E2E WS connect+roleLogin 通过；**无过期/吊销**（缺口） |
| 会话 | state.js sessions Map + `persistSessions` L227-231（sessions.json 原子写） | ✅ 实测 24 会话持久化；**无删除路径**（logout 缺口） |
| 角色绑定 | state.js `getOrCreateRole` L276-290（一账号一角色复用，userRoles/roleIds）+ roles.json + role_seq.json | ✅ 实测同账号重登 uid/roleId 恒定（100008×2、100011×2） |
| RSA/KMS | platform-auth.js `loadOrCreateKeyPair` L43-74（RSA-2048，kms_keypair.json 0600 持久化）+ `handleKmsPublic` L256-281（7 别名公钥）+ `rsaDecryptSafe` L77-86（PKCS#1 v1.5，best-effort 不抛） | ✅ 实测公钥 392 字符 b64；整体密文往返解出 `rsa_whole_p23b`；**JSON 包密文 ❌（§1.7-2 缺陷）** |
| 身份提取 | platform-auth.js `extractUcenterIdentity` L120-148 + query 优先 C1 L180-188 + 设备头/匿名兜底 | ✅ 实测 query 身份稳定；空身份 anon 兜底 code=0 不崩 |
| authUser（C 接入点） | http-server.js `handleAuthUser` L90-123（C2 info 解析 L100-112） | ✅ 实测 C2 路径角色复用 / 直接 platformId / 空身份兜底 |
| 兜底信封 | platform-auth.js `platformFallbackEnvelope` L95-97（code/result/data + meta.errCode 超集） | ✅ 实测通用 POST 200 超集信封 |
| **退出（logout）** | **✗ 未实现**（全 server/ 无 logout/sessions.delete/revoke） | ❌ 实测 /logout 200=兜底掩盖；会话不失效（§1.7-1） |
| 单元测试 | server/{authuser-info,ucenter-query,state.persistence,ws-recvqueue}.test.js | ✅ **19 pass / 0 fail**（node --test，origin/main worktree） |
| E2E | verify/engine-client.js（复刻 o4e 网络栈：bon+lx 加密+WS 握手+frame 关联） | ✅ **30 pass / 0 fail**（scratch :18443：T0 authUser→T1 WS→T2 roleLogin→抽卡/战斗/商店/GM） |

### 2.2 冒烟明细（scratch :18443，全部真实执行）

- ucenter cave 流：`?accountNum=p23b_smoke` → `meta.errCode:0, platformId:p23b_smoke, token:pvt_…, encryptUserInfo:{encryptCombUser:'pvt_fake_comb', platformId:'p23b_smoke'}, uid:100008`；同账号二次 → uid 恒 100008；`p23b_other` → 隔离 uid 100009。
- KMS：`keyId:pvt-kms-1, publicKey 392 字符 b64`，别名 publicKey/publicKeyPem/rsaPublicKey/pubKey/key 全在。
- RSA 往返：openssl pkcs1 加密 `{"platformId":"rsa_whole_p23b"}` → 整体密文 POST → 服务端解出 ✅；`{"data":b64}` → anon 兜底 ❌（缺陷复现）。
- 账号 API：register ok / 重复 400 / login 200+token / 错密码 401 / bind phone ok / 手机号登录 ok。
- C2：`platformId:""` + `info:JSON({encryptCombUser,platformId})` → roleId 100011 两次恒定 ✅；空身份 → anon code=0 ✅。
- logout：`/api/account/logout|/logout|/api/logout` 均 200 但 `X-Proxy-Source:platform-fallback`（92B 通用信封）；sessions.json 24 条无删除。
- 生产 :8443：/health 200；下发 main bundle pvt_fake=0（回退版在位）。

### 2.3 准话

**服务端自主认证模块实质完整**：注册/登录/Token 签发/验证/会话/角色绑定/RSA 全链路实测通过，E2E 30/30。两个必须修的缺口：**logout（P1，含兜底掩盖问题）**、**JSON 包密文提取短路（P1，影响官方 UI 加密凭证路径的身份稳定性）**。token 无过期为私服场景设计取舍，公网化前需补。

---

## 3. 官方认证依赖剥离清单

### 3.1 URL 层（✅ 已完成，无剩余）

- AppSDK 31 处 `*.hortorgames.com` → 私服（build2 https 28 处 + build6 http 3 处），**残留 0**（LOGIN_AUTH_ANALYSIS §1.1 字节级枚举）；运行时拼 path 的 host 全在已 patch base 上（§1.3 核实无漏网）。
- reachability 门（build2-8 谱系）与登录无直接关系，保留现状。

### 3.2 服务端代理层（部分完成）

| 类别 | 路径 | 现状 | 剥离动作 |
|---|---|---|---|
| **已接管（私服实现，不回源）** | `/ucenter-app-server/*`（全部子路径） | platform-auth.js handleUcenterRequest（token 信封） | 无需动作；PLATFORM_PROXY 中 `/ucenter-app-server/` 条目为**死条目**（被专用路由先截），可删 |
| | `/kms-server/api/v1/key/public`（精确路径） | platform-auth.js handleKmsPublic（私服 RSA 公钥） | 同上；`/kms-server/` 前缀其余子路径仍回源 |
| **仍回源+兜底（19 前缀）** | /sapi/ /ucenter-app-admin/ /push-message/ /push_message/ /customer-service/ /ios-app/ /gmv2-privacy-policy/ /gmv2-user-policy/ /comb-platform/ /comb-login-server/ /platform/ /platform-stat/ /platform-apm/ /community-server/ /wxlog/ /group-chat-server/ /capi/ /external/ /comb-share/ | 回源官方（多已死）→ 非 200/meta.errCode!=0/异常 → 超集兜底信封 | 非认证或低认证价值；可渐进改纯兜底（省回源跳），**非必需** |
| **通用兜底** | 未匹配 POST | 200 超集信封 | ⚠ 掩盖未实现端点（含假 /logout 200）——logout 实现后应让真实 404/501 透出或显式实现 |

### 3.3 原生登录实现类（绕过，不剥）

| 对象 | 位置 | 处置 |
|---|---|---|
| HTMainLoginVC（官方登录 UI） | AppSDK | A 门 0x5E5E8→cave 后永不显示；类保留（基类依赖） |
| HTLoginUtils.loginByVisitor:/loginByToken:/login: | 0x5e170/0x5e288/0x5e410 | 官方实现保留（请求已指私服）；D 接入点（改 IMP）**不建议动**（阶段一结论：A+B+C 足够） |
| BTRequestManager.loginBy*Finished: | 0x79cfc/0x7a4d8/0x7ad8c | 同上；HTTP 原语（httpPostUrl/httpGetUrl）被其他域共用，必须保留 |
| 第三方登录服务 HTWechatService/HTQQService/HTDouyinService/HTAppleService/HTGameCenterService | — | 全部收敛于同一死路（官方服务死/cave 门），无需逐个剥；签名 salt=z6HnQBJa0fVpNYK5 硬编码串保留无害 |
| HTLoginUtils.onUserLogin:loginType:withSyncDevice: | 0x5f390 | cave 路径绕过（不触发防沉迷/实名/打点账号绑定钩子）——私服场景可接受（阶段一 §4.4-6） |

### 3.4 AppSDK 登录函数接管（A 桥接）

| 函数/action | 接管方式 | 状态 |
|---|---|---|
| weakLogin（`user-visitorlogin`） | cave pvt_send 伪造成功回调 → promiseList resolve ① | ✅ b9-b17 实装 |
| getLoginInfo（`sdk-get-uniqueId`） | **未接管**：真机返回空 platformId → C2 服务端兜底（或 B fakeonline，已回退） | ⚠ §1.7-3 |
| HTMainLoginVC 显示入口（pushLoginVC） | 门替换 | ✅ |
| user-logout（handleUserLogout 0x8c050） | 原生 action 在，私服无会话失效 | ❌ §1.7-1 |
| 其余登录 action（token/sms/onekey/wx/qq/douyin/apple/gamecenter/dialog/bind） | 全收敛 cave 门 / 官方死路；无需单独处理 | ✅ |

### 3.5 HTSDKProcessor 登录 handler（二进制实锤：17 个）

桥注册函数 **0x85af0**（AppSDK __text，capstone 实读）：构建 ~97 组 `(action CFString, handler selector CFString)` 对（栈上双平行数组，195 个 CFString 引用解析）。**表首连续认证块 = 恰好 17 个 handler**：

| # | action | handler（selector） |
|---|---|---|
| 1 | game-init | handlerGameInit: |
| 2 | user-visitorlogin | handlerVisitorLogin:（0x8acd0） |
| 3 | user_login_show_dialog | handlerUILogin: |
| 4 | user-tokenlogin | handlerTokenLogin: |
| 5 | wx-getcode | handlerWXLogin: |
| 6 | qq_login | handlerQQLogin: |
| 7 | douyin-getcode | handlerDouyinLogin: |
| 8 | user-mobile-login | handlerMobileLogin: |
| 9 | send_verify_code | handlerSendSMS: |
| 10 | start_onekey_auth | handlerOnekeyLogin: |
| 11 | apple_get_login_code | handlerAppleLogin: |
| 12 | get_real_name_info | handlerIsRealName: |
| 13 | user-bind-platform | handlerBindPlatform: |
| 14 | user-logout | handleUserLogout（0x8c050） |
| 15 | sdk-get-uniqueId | handleGetUniqueID:（0x86fbc） |
| 16 | sdk-upload-login-state | handleGameLoginReport:（0x8b8e4） |
| 17 | user_account_id | handlerSetAccountId:（0xb1ebc） |

表内另有认证相邻 handler（非首块）：handlerGameCenterLogin(0x8ba50)、handlerGetUserInfo(0x8c10c)、handleDeleteAccount(0x8c094)、handlerCreateRole(0xb20d0)、sendVerifyCode、isInstalledWX/QQApp、isSuportAppleLogin 等。handler 实现簇 0x8ad64-0x8c180（提参转发：accountNum/verifyCodeTp/mobile/smsCode/realName/userId…）。

**接管方式 = 无需逐个改 handler**：它们分发的 action 要么被 cave pvt_send 伪造（user-visitorlogin），要么私服 ucenter 信封已回 token（第三方登录路径），要么走兜底信封（gamecenter/实名等）。**桥骨架必须保留**（jsCallNativeWithMessage 0x885bc → handAction 0x88650 还承载 loading/alert/退出等全部非登录 action——阶段一 §1.2 结论）。

### 3.6 JS 侧残留（唯一）

- `hortor/sdk.js` APM：运行时拼 `https://platform-stat{,-test}.hortorgames.com/wxlog/api/v1/apmlog` / `https://platform-apm{,-test}.hortorgames.com/apm/api/v1/collect`（reportUrlMap 分支）——**仍指官方**，fire-and-forget 空回调（CLIENT_PATCH §六评估无害）。全离线需求时 patch sdk.js 即可；非认证链路。
- 其余 JS（env/settings/main bundle/game bundle）无官方域名残留。

### 3.7 私服自有（非官方依赖，保留）

`/api/account/{register,login,bind}`、`/api/gm`、`/debug/boot`、`/health`、manifest/资源下发——私服账号体系与运维通道。

---

## 4. 证据索引

| 证据 | 位置 |
|---|---|
| 服务端实现（origin/main worktree） | /tmp/yqzd-main-wt/server/{platform-auth,state,http-server,index,handlers,ws-server}.js |
| 阶段一报告（上游输入） | /root/yqzd-private-server/docs/PHASE1_AUTH_REVERSE_REPORT.md（untracked，release/b17-cave） |
| cave patch（A 接入点现行实现） | /root/yqzd-private-server/tools/patch_b17_cave.py（GATE=0x5E5E8；login/cancel/send 构造实读） |
| AppSDK 二进制（桥注册表/handler 簇/门） | /tmp/yqzd-baseline/game-resources/Payload/Frameworks/AppSDK.framework/AppSDK（0x85af0 注册表、0x8ad64-0x8c180 handler 簇、0x5e5e8 门） |
| 客户端 JS 契约 | game-resources/Payload/hortor/sdk.js（weakLogin/getLoginInfo/promiseList）；resources/main/index.6585a.js（PlatformBase/PlatformLoginState）；resources/game/index.6f563.js（LoginManager @2595194/2596039/2597292/2597527） |
| 单元/冒烟脚本 | server/*.test.js（19 pass）；verify/engine-client.js（30 pass，TEST_PORT=18443）；/tmp/c2_test.js（C2 路径）；本文 §2.2 冒烟命令 |
| fakeonline 回退在档 | /root/yqzd-fakeonline-rollback-report.md；分支 revert/fakeonline-cave-popup（9f20e5b）；备份 /tmp/index.6585a.js.bak-fakeonline-1797136007 |

**诚实声明**：本文所有"实测"均为本次会话真实执行（单元 19/19、E2E 30/30、冒烟全过、缺陷复现）；**真机登录全链路仍 NOT TESTED**（需用户装 b17-cave 重签实测）；scratch 冒烟写入 /tmp/yqzd-p23-live（一次性数据目录），生产 data/ 未触碰。