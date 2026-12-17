# 阶段一逆向分析报告 — 遗弃之地私服客户端官方认证体系替换

**分析对象**：官方 IPA v1.0.16（`/data/ios-build/yqzd_official/v1016.ipa`，未 patch 基线）
**分析方式**：只读（Python Mach-O ObjC 元数据解析 + capstone 反汇编 + strings/grep + JS bundle 源码阅读），未改任何代码
**分析日期**：2026-12-13
**二进制基线**：
- `AppSDK.framework/AppSDK`：50,280,896 B，Mach-O arm64 dylib，com.hortorgame.appsdk.appsdk，sdkVersion=1.9.5（Info.plist salt/secret 内嵌），3885 个 ObjC 类（__objc_classlist 全解析），__text 0x15c8000
- `mousegame-mobile`（主程序）：22,517,344 B，Mach-O arm64 executable（cocos 引擎 C++ + 少量 ObjC：AppDelegate/SDKMessager/AppDelegateBridge）
- JS：`main.js`（入口）、`hortor/sdk.js`（HSDK JS bridge，63KB）、`resources/main/index.6585a.js`（main bundle，159KB，含 PlatformManager）、`resources/game/index.6f563.js`（game bundle，9.9MB，含 LoginManager/状态机/RPC 注册表）
- 原始类/方法转储：`/tmp/p1_official/appsdk_full.txt`（75,093 行，3885 类全方法+IMP）；HT/BT 精选：`docs/phase1-appsdk-ht-classes.txt`（1,769 行）

---

## 交付物 1：认证依赖清单

### 1.1 AppSDK 功能域划分（3885 类 → 8 个功能域）

AppSDK 是浩虫（hortor）商业游戏 SDK（CHANGELOG v1.0.1→v1.9.5 完整记录：登录/实名/防沉迷/支付/分享/广告/TGA/推送/公告/闪屏/自定义开关）。类分布：

| 功能域 | 代表类（IMP 见转储） | 类数量级 | 替换/处置 |
|---|---|---|---|
| **认证（登录/游客/Token/用户信息）** | HTLoginUtils(78 方法)、HTMainLoginVC(9)、HTMobileViewController(33)、HTSignInInterface(协议)、HTUserCenterViewController、HTRealNameViewController(35)、HTWechatService(30)、HTAppleService(7)、HTQQService(23)、HTDouyinService(6)、HTGameCenterService(16)、HTBindUtils(9)、HTCaidUtils(15)、HTDeviceIdentifier(9)、HTEncodeUtils(7)、HTProtocolView(12) | ~20 | **替换**（自建认证核心面） |
| **认证请求层（与网络层耦合）** | BTRequestManager(32)：loginByVistorFinished:/loginByTokenFinished:/loginByData:withFinished:/loginWithUrl:andReqBody:Finished:/getPublicKey:withHandler:/getCryptParams:/tryGetCryt:/uploadLogin + HTTP 原语 | 1 | **替换登录方法，保留 HTTP 原语**（httpPostUrl/httpGetUrl 被其他域共用） |
| **支付** | HTIAPService(51)、HTPayUtils(4)、HTPurchaseInfo(17)、HTPlatformOrderInfo(19) | 4 | **按依赖剥离**（游戏内购=IAP；私服若去内购可整体禁用，JS 侧 iap-purchase  action 无 handler 即失败，不阻塞） |
| **广告** | HTAdService(47)、HTAdUtils(11) + 静态链接的第三方：GDT*(广点通)、CSJ*/BU*(穿山甲)、BaiduMobAd*、Wind*(Sigmob)、turing_*、TopOn/tobid 系 | ~2000+（SDK 类主体） | **按依赖剥离**（build4 已禁 GDT 启动链+RSA encrypt；广告与登录无关） |
| **统计/打点/崩溃** | HTLogService(28)、HTLogUtils(22)、HTLog(19)、HTTPPingMetricData(23) + UM*(友盟)、WPK*/UMCrash*(Bugly/KSCrash)、MobClick、UTDID* | ~300 | **按依赖剥离**（fire-and-forget；保留不报错，禁用省流量） |
| **推送** | HTPushUtils(14)、HTTPNSPushService(17)（TPNS） | 2 | **按依赖剥离** |
| **防沉迷/实名（合规）** | HTAddictionUtils(28)、HTAddictionViewController(30)、HTAddictionDelegate | 3 | **保留或禁用**（登录成功后钩子；私服可禁，注意 onUserLogin 链路引用） |
| **网络基础（骨架，保留）** | HTAF*(Alamofire fork，17 类)、BTHttpManager(14)、HTAFNetworkReachabilityManager(16)、HTAFSecurityPolicy | ~20 | **保留**（所有 HTTP 都走它；reachability 三函数已被 build2+ patch） |
| **UI 基础（骨架，保留）** | HTBaseViewController(44，登录页基类+logo splash+ICP)、HTNavigationController、HTAlertView、HTConfirmAlertView、HTWebViewController、HTShareViewController、HTSelectBar、HTToolBar、HTTextFeild、HTLandscapeButton、HTVerticalButton、ZYX_MBProgressHUD(98)、LewPopup*、IQ*(IQKeyboardManager) | ~150 | **保留**（HTMainLoginVC 继承 HTBaseViewController；替换登录 VC 时基类必须保留） |
| **JS 桥（骨架，保留）** | **HTSDKProcessor(145 方法)**、HTSDKProcessorDelegate、HTGameHandler(8) | 3 | **保留骨架，只换登录 handler**（见 1.3 关键结论） |
| **配置** | HTAppSDKConfig(69)、AppSDKConfig(49)：gameID/channel/env/weixinAppId/qqAppId/douyinAppId/onekeyAppId/pushAppId/adAppId/umengAppKey/buglyAppId/addictionAge/agreeProtocol/hideProtocolView/isShowSpashVideo… | 2 | **保留**（JS 侧 HSDK.init 读取；值来自 game_config/原生配置） |
| **其他** | HTVoiceService/HTVoiceUtils(语音 RTC)、HTScoreService(任务)、HTUserDefaultsUtils(存储)、HTGTMBase64、HTTPPingMetricData | ~10 | 按依赖剥离 |

### 1.2 AppSDK 除登录外是否承担其他游戏功能？——**给准话**

**不承担游戏玩法功能**（无战斗/角色/背包等业务类；游戏逻辑全在主程序 C++/cocos + JS bundle）。**但承担三类"游戏运行依赖"的 SDK 服务**，替换认证时不能整框架删：

1. **HTSDKProcessor = 全部 JS↔native 桥**（145 方法）。JS 的每一个原生能力都经它：`jsCallNativeWithMessage:`(0x885bc) 解析 `{action,extra}` → `handAction:withExtra:`(0x88650) 按 action 分发。非登录 action 包括：`show_loading/hide_loading`、`sdk-alert`、`sdk-exitApplication`、`sdk-set-vibrate`、亮度/电量/网络/粘贴板/屏幕常亮、`sdk-get-device-info`、`user_account_id`（打点账号绑定）、`real_name_show_auth`、问卷、客服、 TapTap、小程序跳转、全部广告 action、全部推送 action。**删了 HTSDKProcessor，游戏所有原生功能（含 loading/alert/退出）全断。**
2. **网络基础**（HTAF*/BTHttpManager）：登录请求、公告、开关、支付、打点全走它。
3. **UI 基础**（HTBaseViewController 等）：登录页/协议页/HUD/弹窗的基类与组件；HTMainLoginVC/HTMobileViewController/HTRealNameViewController 都继承 HTBaseViewController。

**结论**：认证替换的安全面 = 「认证类（1.1 第 1 行）+ BTRequestManager 的 login* 方法 + HTSDKProcessor 的 login handler（handlerVisitorLogin/handlerTokenLogin/handlerWXLogin/handlerAppleLogin/handlerQQLogin/handlerDouyinLogin/handlerGameCenterLogin/handlerUILogin/handlerMobileLogin/handlerSendSMS/handlerOnekeyLogin/handlerGetUserInfo/handleUserLogout/handleDeleteAccount）」。**骨架（桥/网络/UI/配置）必须保留。**

### 1.3 认证依赖的完整调用面（谁依赖认证）

| 依赖方 | 依赖点 | 证据 |
|---|---|---|
| JS main bundle PlatformBase | `HSDK.user.weakLogin` / `HSDK.getLoginInfo` / `HSDK.init` / `HSDK.onLogout` | index.6585a.js @34800-37200（platform-base.ts） |
| JS game bundle LoginManager | `PlatformManager.getLoginInfo()` / `.encryptUserInfo` / `.initResult.rawInfo.deviceInfo` → `/login/authuser` | index.6f563.js @2596039 |
| 原生 HTSDKProcessor | `handlerGetUserInfo`/`handleGameLoginReport`/`handlerCreateRole`/`handlerSetAccountId`（打点账号）/`handlerCreateRole` 调 HTLogUtils.reportCreateRole | appsdk_full.txt HTSDKProcessor 段 |
| 原生 HTLoginUtils.onUserLogin | 存 `__app_sdk_UserInfo`/`combUser` 到 UserDefaults、上报 `sdk_loginsuccess`/`sdk_login`、触发防沉迷/实名检查、回调 JS | 反汇编 @0x5f390（见交付物 4） |
| 原生 HTAddictionUtils | 登录成功回调链（showAddiction/registerAddtictoinHandler） | HTAddictionUtils 28 方法 |
| 原生 HTTPNSPushService.upsertAccount / HTLogService.setUserAccountId | 登录后账号绑定 | 方法名 |
| build13/16 cave patch | 门 `pushLoginVCisOutOPen:withHandler:` IMP **0x5E5E8** → UIAlertController 账号密码 → `http://103.149.93.127:8443/ucenter-app-server/v1/account/login?accountNum=%@&password=%@` | tools/patch_b16_cave.py GATE=0x5E5E8 |

---

## 交付物 2：启动流程图（Logo → 启动链 → 登录 → 游戏初始化，带 [boot] stage）

`[boot]` 标记 = build15 诊断版实装标记（main.js 13 个：git `fix/build15-persistence-diagnostics:game-resources/Payload/main.js` 实读；game bundle 19 个：tools/patch_boot_diagnostics.py PATCHES 实读；服务端 `GET /debug/boot?stage=` → `[boot] stage=` 日志）。

```
iOS 启动 → mousegame-mobile (AppDelegate, 主二进制)
│  原生闪屏/logo：HTBaseViewController.viewDidLoad(0x3d3b4)（logoImageView+ICP+协议勾选；
│  build7 起 isReachable 门已 patch）；HTSDKProcessor.showLogo(0x88fa8)；
│  AppSDK.bundle/logo.mp4 + logo.png（闪屏视频/图）
│
▼ main.js（IPA 内入口）
├─ require hortor/polyfill.js → env.js（env.APP_SERVER 等，已指私服）→ load-manifest.js   [boot: main-js-enter]
├─ SystemJS warmup(src/import-map.18174.json)                                            [boot: system-import-start]
├─ System.import('./application.4f911.js') → new Application()                           [boot: application-module-ok]
├─ System.import('cc') + jsb-adapter/engine-adapter.js → application.init(cc)            [boot: engine-import-ok / application-init-ok]
├─ require('./hortor/sdk.js')  ← HSDK JS bridge 装载（window.HSDK）
├─ cc.game.onPostBaseInitDelegate:                                                        [boot: post-base-init]
│    loadManifest() → GET {APP_CDN}/manifest/ios/0.1.77.json?random=                      [boot: manifest-start]
│    （build6 补丁：!v.ok throw + 结构校验；无效→null 用本地 settings）
│    → overrideSettings assets.bundleVers/remoteBundles                                   [boot: manifest-ok | manifest-null]
├─ globalThis.HSDK.initPromise = HSDK.init(HSDK.initOpt)                                  [boot: hsdk-init-start]
│    └─ JS→native: jsb.reflection.callStaticMethod("SDKMessager","callNative:withMessage:","sdk",
│         {action:"game-init", payload:{sdkVersion:"1.9.11",hideProtocolView,...}})
│       → 主二进制 SDKMessager.callNative:withMessage: → AppSDK HTSDKProcessor
│         .jsCallNativeWithMessage(0x885bc) → handAction(0x88650) → handlerGameInit(0x86e44)
│         → 原生初始化（设备信息/gameID/channel/env/config；HTAppSDKConfig）
│       → resolve {distinctId, gameId, env, gameVersion, channel, rawInfo:{deviceInfo,...}} [boot: hsdk-init-ok | hsdk-init-fail]
├─ application.start() → cc.game.init({settings:src/settings.674c3.json}) → cc.game.run() [boot: application-start / application-start-ok]
│    （catch → console.error）                                                              [boot: main-catch]
│
▼ Cocos 引擎启动 → 加载 main bundle（resources/main/index.6585a.js，私服下发/本地）
├─ Launcher.onLoad（launcher.ts）：
│    GameStateManager.stateMachine 注册：PlatformInit → PlatformLogin → CheckSwitch → LoadGameScene
│    changeStateNextFrame(PlatformInit)；PlatformManager.ins.closeSplash()（关原生闪屏）
│    GlobalSignal.EnterGameUI.add(onEnterGame)
├─ [PlatformInitState] PlatformManager.init()：await HSDK.initPromise（复用上面）
│    → initResult={rawInfo,channel,...}；HSDK.onLogout(restartGame)；ui.onShow(Wx_OnShow)
├─ [PlatformLoginState] enter()：progress=0.1
│    → waitForNetworkReady()
│    → PlatformManager.login(false)（platform-base.ts）：
│        循环≤5次：HSDK.user.weakLogin(t)
│          .catch(() => ({encryptCombUser:"pvt_fake_comb", platformId:"pvt_fake_user"}))  ← fakeonline 补丁C（现网在位）
│        → encryptUserInfo = {encryptCombUser, platformId}
│        JS→native action "user-visitorlogin"（apiType=Login）
│          → SDKMessager → HTSDKProcessor.handlerVisitorLogin(0x8acd0)
│          → HTLoginUtils.loginByVisitor:(0x5e170) → BTRequestManager.loginByVistorFinished:(0x79cfc)
│          → HTTP → ucenter-app-server / comb-login-server（官方已死 404；私服 platform-auth.js 发 token 信封）
│          → 成功：原生发 "sdk-get-userId"{userId} → JS HSDK emit LIB.EventType.Login
│        失败 5 次 → showModal("登录失败，请稍后重试") → exitGame()
│    ⚠ 官方 UI 门：任何走 dialogLogin/pushLoginVCisOutOPen 的路径会推 HTMainLoginVC
│      （门 IMP 0x5e5e8；build13+ cave 已把此门替换为账号密码 UIAlertController）
├─ [CheckSwitchState] checkSwitches → /comb-custom-switch-server/api/v1/switch/multi/status
├─ [LoadGameSceneState] 加载游戏场景 + game bundle（resources/game/index.6f563.js）
│
▼ game bundle 状态机（game-login-state.ts / game-running-state.ts / login-manager.ts）
├─ [GameManifestState] t.manifest()（LoginManager.manifest：url=env.APP_SERVER，rpc 超时配置）  [boot: game-manifest-start / game-manifest-ok]
├─ [GameLoginState] enter()：progress=1(native)；清 DY_SCAN_LOGIN_RESULT                    [boot: game-login-start]
│    → waitForNetworkReady()                                                                 [boot: network-ready]
│    → 分支：非新用户且 native（IS_NEW!="1"）→ 静默路径：
│        loginAuthUser()（只 authUser，不连 WS）                                              [boot: login-authuser-start]
│        → 成功 → UIManager.open(GameStartUI, user) → 回调里完整 login()                      [boot: login-authuser-ok]
│      否则直接完整 login()                                                                   [boot: game-login-start]
│    → LoginManager.login(relogin)：
│       ① authUser()                                                                         [boot: auth-user-start]
│          platformId = (await PlatformManager.getLoginInfo()).platformId                     [boot: login-info-ok]
│            （HSDK.getLoginInfo → action "sdk-get-uniqueId" → 原生 HTDeviceIdentifier 游客/设备 id）
│          clientInfo = GDClientInfo{system,platform,model,brand,battleVersion,resVersion,
│                     version: APP_VERSION + "." + Md5(encryptCombUser+platformId)}
│          info = JSON.stringify(PlatformManager.encryptUserInfo)   ← {encryptCombUser, platformId}
│          LoginService.authUser({platform:"hortor-mix", info, scene:0,
│                     referrerInfo:"", clientInfo, platformId})
│            → POST {env.APP_SERVER}/login/authuser（bon+"x"加密帧；cmd=login_authuser）      [boot: auth-http-start]
│            → 私服 handleAuthUser：解析 info→platformId/encryptCombUser → token
│              → accountManager.mapPlatformToken → createSession → 返回
│                {user: role.toClientRole(), roleToken:"pvt_...", roleId}                     [boot: auth-http-ok]
│            → 失败(code≠0)：2006→ServerShutdownUI；其他→showModal→exitGame                  [boot: auth-user-fail]
│       ② connectServer()：NetworkManager.ins.connect(url, rawData.roleToken, X)
│            → WS ws://{APP_SERVER}/agent?p={roleToken,version,isRestore,connId}&e=&lang=chinese [boot: ws-connect-start / ws-connect-ok]
│       ③ roleLogin(relogin)：GameService.roleLogin({}) → WS RPC cmd=game_rolelogin
│            → 私服 handlers.js：{role: role.toClientRole(), isNew}                           [boot: role-login-start / role-login-response-ok|error]
│            → USER_ID/ROLE_ID/PLATFORM_ID/USER_IMG/USER_NAME 日志
│            → USER(server-data).setValue(rawData.user)；PlatformManager.role = ROLE
│            → **GlobalSignal.EventLogin.emit(relogin, role)**                                [boot: game-login-ok]
│       （WS 断开 → onWSClosed → tryReLogin → login(true) 重连，≤1/3 次）
├─ […中间状态：GameBeforeEnter/LoadConfig/Preload/LoadFeed 等…]
└─ [GameRunningState] enter()：
     → UIManager.openAwaitLoad(GuideUI)（新手引导）/ 否则：
     → checkUpdate + FRAME_SYNC → **UIManager.openAwaitLoad(MainUI) ← 游戏主界面**
     → PlayMusic("battle_main") → tryReconnectBattleOnStartup → runFirstFace
     → m.ins.enterGame()；isEnterMain=true；preload
     → **GlobalSignal.EnterGameUI.dispatch()** → Launcher.onEnterGame → Launcher.node.destroy()
     → timeEnd("game loading")
```

**[boot] stage 全序列（诊断版实测锚点，共 32 标记/21 逻辑阶段）**：
main.js 侧 13：`main-js-enter → system-import-start → application-module-ok → engine-import-ok → application-init-ok → post-base-init → manifest-start → manifest-ok|manifest-null → hsdk-init-start → hsdk-init-ok|hsdk-init-fail → application-start → application-start-ok → main-catch`
game 侧 19：`game-manifest-start → game-manifest-ok → game-login-start → network-ready → login-authuser-start → login-authuser-ok → auth-user-start → login-info-ok → auth-http-start → auth-http-ok | auth-user-fail → ws-connect-start → ws-connect-ok → role-login-start → role-login-response-ok|role-login-response-error → game-login-ok | game-login-fail`
（BOOT_DIAGNOSTICS.md 的 7+10 表是子集；上表为 patch 工具与 git 分支实装全集。）

---

## 交付物 3：接口清单（网络 API + 请求参数 + 响应结构）

### 3.1 认证 API（AppSDK 原生层；官方 base 31 处 URL 已全部 patch 指私服，残留 0）

**官方 host 全集（v1016 未 patch 二进制实读，31 处）**：
```
www.hortorgames.com/                                    （1）
comb-platform{,-test,-dev}.hortorgames.com               （3，base，path 运行时拼）
platform{,-test,-dev}.hortorgames.com                    （3，base）
platform-stat{,-test}.hortorgames.com                    （2，base）
platform-apm{,-test,-dev}.hortorgames.com                （3，base，http）
ucenter-app-server{,-test,-dev}.hortorgames.com          （3，base，账号登录服务）
ucenter-app-admin{,-test}.hortorgames.com/ucenter-app-admin/v1/account （2，http）
kms-server{,-test,-dev}.hortorgames.com/kms-server/api/v1/key/public   （3，RSA 公钥）
sapi{,-test}.hortorgames.com                             （2，翻译/签名）
community-server-test.hortorgames.com                    （1）
customer-service{,-test}.hortorgames.com                 （2）
push-message{,-test}.hortorgames.com/push_message/v1/push_message/detail （2，带 path）
ios-app.hortorgames.com/gmv2-{privacy,user-policy}{,/test/} （4）
```

**认证 path（二进制内运行时拼到 base 上；LOGIN_AUTH_ANALYSIS §1.3 已核实无漏网 host）**：
```
/comb-login-server/api/v1/login                 主登录（第三方 code→token）
/comb-login-server/api/v1/login/check           登录态检查
/comb-login-server/api/v1/login/crypt/mix       凭证加密混合
/comb-login-server/api/v1/user/sync_wechat_info 微信信息同步
/comb-login-server/api/v1/version/upgrade       版本强制更新
/ucenter-app-server/api/v1/account/bind/try     三方账号绑定尝试（游客保留）
/ucenter-app-server/api/v1/login/verify/code    手机验证码
/ucenter-app-server/api/v3/appLoginSwitch/icp   ICP/登录开关
/ucenter-app-server/api/vcomb/login/scan/ios    微信扫码登录
/kms-server/api/v1/key/public                   RSA 公钥（凭证加密用）
/sapi/v1/translate/sign                         翻译/签名
```

**登录签名格式（反汇编实锤，HTLoginUtils 邻近串）**：
```
gameId=%@&uniqueId=%@&packageName=%@&code=%@&timestamp=%ld&salt=z6HnQBJa0fVpNYK5
```
（salt 硬编码；第三方登录 HTWechatService/HTQQService/HTDouyinService/HTGameCenterService 共用。）

**响应信封（客户端解析实锤）**：
- AppSDK 看 `{meta:{errCode, errMsg}, data:{...}}`（`errCode` selector @0x119457b 等；官方 ucenter 根路径 pong 即此格式）
- BTRequestManager/HTNetworkResponse 模型：`{errCode, errMsg, data}`（HTNetworkResponse 3 属性）
- 登录成功 data 关键字段（cstring 实锤）：`accessToken`(0x11c211a/0x12d52b6)、`token`(0x130c66f)、`userInfo`(0x130cbc4)、`platformId`(0x130c5fe)；onUserLogin 另读：`combSdkInfo`、`isNewUser`、`isRealName`、`channel`、`combUser`、`realName`、`realNameOtherGame`、`birthday`
- RSA：`bu_rsaEncryptWithString:publicKeyBase64:`(0x122d1bf)，公钥 base64 SPKI（kms 下发）
- 本地存储键：`__app_sdk_UserInfo`、`combUser`、`app_trylogin`、`envCombSdkInfo`（UserDefaults，onUserLogin 写）

### 3.2 游戏业务 API（JS 层 → 私服；已在 server/ 实现）

| 端点 | 方法/协议 | 请求 | 响应 | 实现位置 |
|---|---|---|---|---|
| `/login/authuser` | POST，bon+"x"加密帧 | `{platform:"hortor-mix", info:JSON({encryptCombUser,platformId}), scene:0, referrerInfo:"", clientInfo:{system,platform,model,brand,battleVersion,resVersion,version}, platformId}` + frame{cmd,seq} | `{cmd:"login_authuser", code:0, error:"", body:bon({user:role.toClientRole(), roleToken:"pvt_...", roleId})}` | server/http-server.js handleAuthUser（L90-124，C2 修复解析 info 字段） |
| `/login/choiceserver` | POST 同 envelope | 选服参数 | `{cmd:"login_choiceserver",...}` | http-server.js L172 |
| `/login/serverslist` | POST | — | `{cmd:"login_serverslist", data:{serverList:{groups:[{id,name,servers:[{id,name,state}]}],servers:[]}}}` | http-server.js L183 |
| WS `/agent?p={roleToken,version,isRestore,connId}&e=<enc>&lang=chinese` | WebSocket，帧=bon+加密 envelope | RPC `{cmd, seq, body}` | `{cmd, code, error, body, seq, time}` | server/ws-server.js（L6-7 实证注释）+ protocol.js |
| RPC `game_rolelogin` | WS cmd | `{}` | `{role:{id,uId,uKey,userInfo:{img,name},gold,diamond,bag,...}, isNew:bool}` | server/handlers.js L60-67 |
| RPC `game_rolelist` / `game_getserverinfo` / `game_enterworld` / `game_ping` / `game_crossday` / `game_getredotdata` / `system_getsystemconfig` 等 | WS cmd | 各业务参数 | 各 handler | handlers.js（system_getsystemconfig 返回 {}，game_getserverinfo 返回 serverInfo 修复过 TypeError） |
| `/api/account/register` / `/api/account/login` | POST JSON | `{username,password}` | `{ok, username, roleToken, roleId}` | http-server.js L196+（cave 账号密码通道） |
| `/debug/boot?stage=<label>` | GET | — | 204 + `[boot] stage=` 日志 | http-server.js（诊断） |

**客户端 RPC 命名空间全集（game bundle `_gs` 注册表实读，40 个）**：
`Login`(authUser, chooseServer, confirmAccountTransfer, sendAccountTransferTargetCaptcha, serverList, serverListPreview)、`Game`(roleLogin, chooseRole, enterWorld, roleList, getServerInfo, getServerLevel, updateUserInfo(V2), uploadHeadIcon, ping, crossDay, debug, disconnect, changeRoleName, claimInviteReward, claimMergeReward, generateInviteCode, getInviteLogList, getMergeConfig, getRedDotData, getRolePreviewInfo, inviteCode, useRedDot)、`Role`(recruit, useItem, sellItem, roleUpgrade, roleQualityUp, buyEnergy, recoverEnergy, attrLevelUp, chooseAttrCard, drawAttrCard, updateAttrCardShop, getAchievementReward, getBookReward, getChargeReward, getDailyReward, getHangUpReward, getRecruitReward, getServerTaskList, getServerTaskReward, getTaskReward(Batch), sweepHangUp, unlockTheme, updateGuide, activeHeadIcon, useHeadIcon)、`Room`(frameMsg, create, dismiss, allocServer, changeCustom, changeRoleGroup, freeList,...)、`System`(getSystemConfig, chatSendChannelMsg, chatGetChannelMsg, chatSendPrivateMsg, chatGetPrivateChannelMsg, adCallBack, updateRoleStatistics, updateSystemNotify)、`Team`(createTeam, joinTeam, kickTeamMember, leaveTeam, teamApply(Handle/List), teamInvite(Handle/List), teamReady, teamRecommendMember, teamUpdateRatio, transferTeamLeader, getRecommendTeam, getTeamData, getTeamLastRecord, getTeamMemberPet)、`Treasure`(battleStart, battleEnd, battleQuick,...)、`GoodFriend`(friendApply, getApplyList, getGoodFriendInfo, getMemberShow, duelStart, duelEnd, createPrivateChatConv, delPrivateChatConv,...)、以及 `Activity`、`Arena`、`Auction`、`Battle`、`Battlefield`、`CrossArena`、`Desire`、`Equipment`、`FRoom`、`Hero`、`Legion`、`LegionShipping`、`LegionWar`、`Magic`、`Mail`、`Mall`(buy, buyBlackMarket, changeShowPLevel, createOrder,...)、`Mine`、`OIM`、`Pet`、`Platform`、`PrivilegeGift`、`Rank`、`RedEnvelope`、`RoleBase`、`RoyalBattle`、`Season`、`SeasonGrowth`、`Skill`、`StyxTeam`、`Subdue`、`WalkIn`、`WorldBoss`。
（业务方法名 → 私服 cmd 映射：命名空间小写_方法，如 Game.roleLogin → `game_rolelogin`。）

### 3.3 资源 API（保留）

| 端点 | 说明 |
|---|---|
| `GET {APP_CDN}/manifest/ios/0.1.77.json?random=` | manifest（bundleVers/remoteBundles/env 覆盖）；APP_CDN=`http://103.149.93.127:8443/ios` |
| `GET /ios/remote/<bundle>/...` | 远程 bundle 资源（settings.remoteServerAddress 基址，build1 B1 已指私服） |
| `src/settings.674c3.json` | 本地引擎 settings（assets.server/bundleVers/remoteBundles） |

### 3.4 统计/打点 API（⚠ JS 侧运行时拼官方域名，未被 AppSDK patch 覆盖）

| 端点 | 来源 | 状态 |
|---|---|---|
| `https://{reportUrlMap[apmPostArea]}platform-stat{,-test}.hortorgames.com/wxlog/api/v1/apmlog` | hortor/sdk.js APM（reportUrlMap=["","tp-","asia-","us-"]） | **仍指官方**；fire-and-forget 空回调（CLIENT_PATCH §六已评估无害）；apmPostArea=0 时走下行 |
| `https://platform-apm{,-test}.hortorgames.com/apm/api/v1/collect` | 同上（apmPostArea=0 分支） | 同上 |
| `/wxlog/api/v1/log{,/app/multi,/app/promptly,/comb/game/login,/ios/ad}` | AppSDK HTLogService（base=platform-stat，已 patch 指私服） | 走私服兜底 |
| `/capi/v1/notice/app`（公告）、`/comb-ad-server/api/v1/combAd`、`/comb-custom-switch-server/api/v1/switch/multi/status`、`/community-server/api/v1/game/account/background/config`、`/group-chat-server/api/v1/group/qrCode`、`/comb-share/server/v1/scheme`、`/external/api/v1/traffic/ios/{register,login,createRole,tutorial,callback/pay,register/callback}`、`/comb-pay-server/api/v1/{goods,order/pay/app,order/notify/app/ios/verify}` | AppSDK（base 已 patch） | 走私服兜底/回源 |

### 3.5 HSDK JS bridge action 全集（JS↔native 契约；HTSDKProcessor 分发）

认证类：`game-init`、`user-visitorlogin`(=weakLogin)、`wx-getcode`(=wechatLogin/login)、`qq_login`、`douyin-getcode`、`apple_get_login_code`、`apple_is_support_login`、`user-mobile-login`、`send_verify_code`、`start_onekey_auth`、`user-tokenlogin`(tryLogin)、`user_login_show_dialog`(dialogLogin)、`user-bind-platform`、`user-getuserinfo`、`user-logout`、`sdk-get-uniqueId`(getLoginInfo)、`sdk-get-userId`(native→JS Login 事件)、`sdk-sync-wx-userinfo`、`user_account_id`、`real_name_show_auth`、`get_real_name_info`、`apple-user-delete`、`sdk-get-secret`(公钥)、`sdk-upload-login-state`、`sdk-translation`、`user-facebook-login`、`user-google-login`、`yyb-getcode`、`wx-isinstalled`、`qq-isinstalled`
非认证（骨架依赖）：`show_loading/hide_loading`、`sdk-alert`、`sdk-exitApplication`、`exit-dialog`、`sdk-set-vibrate`、`sdk-get/set-brightness`、`sdk-get-battery`、`sdk-get-network`、`sdk-sync-passbord`、`sdk-get-passbord`、`set-keep-screen-on`、`sdk-get-device-info`、`sdk-get-game-info`、`sdk-open-webview`/`sdk_open_webview`、`sdk-custom-service`、`sdk-show-user-center`、`sdk-read-image`、`save-image`、`cp_share_img_sdcard`、`user-share-by-view`、`wx-share-*`、`qq-*-share*`、`*-jump-miniprogram`、`download_file`、`get_rtc_token`、`show_topon_*`/`preload_topon_*`/`hide_topon_banner`、`preload_ad`、`show_ad_233`、`iap-purchase`、`iap-get-order-id`、`iap-register-supplement`、`show-pay-dialog`、`sdk-get-pay-currency`、`create-order-test-only`、`push-*`（12 个）、`report_log_post`、`report_af_log_post`、`sdk-report-game-info`、`game_addiction_quit`、`game_character_created_first_time`、`tutorial_finish`、`sdk-cocos-audio-control`、`sdk-set-referrer-info`、`sdk-get-referrer-info`、`sdk-check-running-process`、`skip-taptap`、`share-to-taptap`、`taptap-*`、`weibo-user-profile-page`、`sdk-qc-open-app-page`、`bind-from-out`、`app-activity-resume/pause`、`sdk-close-video`、`send-url-param`、`get_app_channel`、`get_placement_id`、`get_is_mobile_login`、`user-logout-from-sdk`、`sdk-app-back`、`on-receive-*`/`on-notification-*`（推送事件）
问卷（JS 直连 HTTP，非 bridge）：`GET {Ze}questionnaires/config?gameId=`、`GET {Ze}questionnaires?gameId=&roleLevel=&uniqueId=`、`POST {Ze}questionnaires/{id}/answers`（Ze=问卷 base，运行时拼）

---

## 交付物 4：关键边界（最重要）——官方登录成功 → 游戏主界面的入口 + 自建认证接入点

### 4.1 原生层：登录成功回调函数

**`-[HTLoginUtils onUserLogin:loginType:withSyncDevice:]` IMP 0x5f390**（反汇编实锤）：
1. 读登录响应字典：`combSdkInfo`、`isNewUser`、`isRealName`、`channel`
2. 对比 UserDefaults `envCombSdkInfo`，变化则取新 `isRealName`/`channel`
3. 读 `app_trylogin`（静默登录标记）
4. **写 UserDefaults `__app_sdk_UserInfo`**（setObject:forKey: @0x5f614 调用点）
5. 上报打点 **`sdk_loginsuccess`**（0x5f664）与 **`sdk_login`**（0x5f6bc）（经 0x1094000 = TGA/统计上报）
6. 经 0x104a180 注册/触发**回调 block（0x5f7e4）**：block 内读 `combUser`/`realName`/`realNameOtherGame`/`birthday`，经 block invoke（[x22+0x10]）回传 → **这就是原生→JS 的登录成功通知通道**（JS 侧对应 "sdk-get-userId" → LIB.EventType.Login）

登录成功后的原生钩子链：onUserLogin → 防沉迷检查（HTAddictionUtils.showAddiction/registerAddtictoinHandler）→ 实名（showRealName:Handler:）→ 打点账号绑定（HTLogService.setUserAccountId）→ 推送绑定（HTTPNSPushService.upsertAccount）。

### 4.2 JS/游戏层：真正的关键边界（自建认证接入点）

**游戏业务层从不直接消费原生 SDK token。** 它消费的是三个数据 + 一个信号：

```
┌─────────────────────────────────────────────────────────────────────┐
│ 关键边界 = LoginManager.authUser() 的输入/输出契约                      │
│                                                                     │
│ 输入（游戏业务层需要的身份数据）：                                       │
│   ① PlatformManager.encryptUserInfo = {encryptCombUser, platformId} │
│      ← HSDK.user.weakLogin（native "user-visitorlogin"）             │
│   ② PlatformManager.getLoginInfo() → {platformId, rawInfo}          │
│      ← HSDK.getLoginInfo（native "sdk-get-uniqueId"）                │
│   ③ PlatformManager.initResult.rawInfo.deviceInfo（设备信息，可选）     │
│                                                                     │
│ 边界请求：POST {APP_SERVER}/login/authuser                           │
│   {platform:"hortor-mix", info:JSON.stringify(①), platformId:②,     │
│    clientInfo:GDClientInfo, scene:0, referrerInfo:""}               │
│                                                                     │
│ 输出（游戏业务层需要的会话/角色数据）：                                   │
│   ④ rawData.roleToken ("pvt_...")  → WS /agent 会话凭证               │
│   ⑤ rawData.user (role.toClientRole()) → USER server-data            │
│   ⑥ Game.roleLogin RPC → {role:{id,uId,uKey,userInfo:{img,name}},   │
│      isNew} → PlatformManager.role = ROLE                            │
│                                                                     │
│ 完成信号：**GlobalSignal.EventLogin.emit(relogin, role)**            │
│   → 状态机推进 → GameRunningState → UIManager.open(MainUI)            │
│   → **GlobalSignal.EnterGameUI.dispatch()** → Launcher 销毁           │
└─────────────────────────────────────────────────────────────────────┘
```

代码坐标（game bundle index.6f563.js，字节偏移）：
- `LoginManager.login()` @2595194：`authUser → connectServer → roleLogin` 三步
- `LoginManager.authUser()` @2596039：①②③ → `f.authUser({platform,info,scene,referrerInfo,clientInfo,platformId})`；成功 `c.setValue(rawData.user)` + `accountTransfer()`
- `LoginManager.connectServer()` @2597292：`w.ins.connect(u, e.rawData.roleToken, i.X)`
- `LoginManager.roleLogin()` @2597527：`h.roleLogin({})` → `{role,isNew}` → **`g.EventLogin.emit(e,n)`**（[b6] catch 在成功路径上：`catch(_b6){console.error("[b6]roleLogin-success-path",_b6);return!0}`）
- `GameLoginState.enter()` @1988977：静默登录分支（`loginAuthUser` → GameStartUI @1989687 → `login`）
- `GameRunningState.enter()` @1994411：MainUI + `EnterGameUI.dispatch()`
- main bundle platform-base.ts @34800-37200：`PlatformBase.init/login/getLoginInfo/getPlatformLoginInfo`（fakeonline catch 在位：`pvt_fake_comb`/`pvt_fake_user`）
- main bundle platform-login-state.ts：`PlatformLoginState.enter` → `waitForNetworkReady → PlatformManager.login(false)`，失败 → `exitGame()`

### 4.3 自建认证接入点（阶段二/三/四可用，按侵入深度排序）

| # | 接入点 | 位置 | 现状 | 替换方式 |
|---|---|---|---|---|
| **A** | **原生 UI 门** `-[HTLoginUtils pushLoginVCisOutOPen:withHandler:]` IMP **0x5e5E8** | AppSDK __text | build13/16 cave 已替换：UIAlertController 账号密码 → `GET /ucenter-app-server/v1/account/login?accountNum=%@&password=%@` → 伪造 `{encryptCombUser:"pvt_fake_comb", platformId:"pvt_fake_user", token}` | 自建登录 UI（任意原生/JS）替此门；产出 ① 身份即可 |
| **B** | **JS 平台层** `PlatformBase.login/getLoginInfo/getPlatformLoginInfo`（main bundle） | index.6585a.js @36271-36773 | fakeonline catch 在位（weakLogin/getLoginInfo 失败 → pvt_fake_user） | 自建认证 JS 实现：直接返回自定义 `{encryptCombUser, platformId}`，绕开 HSDK native |
| **C** | **游戏服认证边界** `POST /login/authuser`（handleAuthUser） | server/http-server.js L90 | C2 修复：解析 `info` 字段取 platformId/encryptCombUser → mapPlatformToken → roleToken | 私服账号体系直接映射：自建 token → username → roleToken；**游戏业务层零改动** |
| **D** | **原生登录实现类** HTLoginUtils.loginByVisitor:/loginByToken:/login: + BTRequestManager.loginBy*Finished: | AppSDK 0x5e170/0x5e288/0x5e410 / 0x79cfc/0x7a4d8/0x7ad8c | 官方实现（请求已指私服） | 若要原生层完整替换：改这些 IMP 走自建协议；但 A+B+C 已足够，**不建议动** |
| **E** | **HSDK bridge handler** HTSDKProcessor.handlerVisitorLogin 等 0x8acd0-0x8c10c | AppSDK | 官方实现 | 同上，A+B+C 足够 |

**最小替换面结论**：A（灭官方 UI）+ B（给身份）+ C（服务端映射发 roleToken）三层已构成完整自建认证通道，且全部已在 build13-16/私服侧有实现雏形。游戏业务层（LoginManager/状态机/MainUI）**不需要任何改动**——它只认 ④roleToken + ⑥role + EventLogin/EnterGameUI 信号。

### 4.4 已知断点/风险（阶段二输入）

1. **官方 ucenter 已死**（`/ucenter-app-server/v1/account/login` 404，curl 实锤）→ 官方登录链路本身不可用，自建认证是必需而非可选。
2. **getLoginInfo 真机 platformId 空**（已知 bug #4，handleAuthUser 注释）→ C2 已服务端兜底；B 层 fakeonline 亦兜底。
3. **JS APM 仍指官方域名**（sdk.js 运行时拼 platform-stat/platform-apm）→ fire-and-forget 无害；若私服要全离线可后续 patch sdk.js。
4. **静默登录路径**（IS_NEW!="1" → loginAuthUser → GameStartUI）：首次安装 vs 老用户分支不同，自建认证需保证两条路径都拿到 ①/②。
5. **WS 断开重连**（tryReLogin → login(true)）：roleToken 过期/失效时的重登路径要纳入自建 token 生命周期设计。
6. **防沉迷/实名钩子**挂在 onUserLogin 后：若走 A 门 cave 路径（绕过 HTLoginUtils.login*），这些钩子不会触发（私服场景可接受；若保留需显式调用）。
7. **HTMainLoginVC 的按钮数组**由 pushLoginVCisOutOPen 内 `app-we`/`app-apple`/`app-one-key-mobile` 可用性决定（AppSDK.bundle 含 app-visitor.png/t_guest.png——官方 SDK 本身支持游客登录按钮，可作 UI 参考）。

---

## 附：证据文件索引

| 证据 | 位置 |
|---|---|
| AppSDK 全类/方法转储（3885 类） | `/tmp/p1_official/appsdk_full.txt`（75,093 行） |
| HT/BT 精选类转储 | `docs/phase1-appsdk-ht-classes.txt`（1,769 行） |
| 官方未 patch AppSDK（31 URL 基线） | `/tmp/p1_official/Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK`（50,280,896 B） |
| 主二进制（SDKMessager/AppDelegate） | `/tmp/p1_official/Payload/mousegame-mobile.app/mousegame-mobile`（22,517,344 B） |
| ObjC 解析器 | `/tmp/p1_official/objc_dump.py` + `class_map.json`（3885 类 name→ro→class 全映射） |
| 既有登录链路排查 | `docs/LOGIN_AUTH_ANALYSIS.md`（build8 时期，URL/签名/信封/curl 实锤） |
| 既有客户端 patch 史 | `docs/CLIENT_PATCH.md`（build1-16 全谱系） |
| boot 诊断标记 | `docs/BOOT_DIAGNOSTICS.md` + `tools/patch_boot_diagnostics.py` + git `fix/build15-persistence-diagnostics:game-resources/Payload/main.js`（13 标记实读） |
| cave 门 patch | `tools/patch_b16_cave.py`（GATE=0x5E5E8，账号密码 UIAlertController，ucenter query 凭证格式） |
| 私服认证实现 | `server/http-server.js` handleAuthUser（L90-124）/ `server/platform-auth.js` / `server/handlers.js` game_rolelogin（L60-67）/ `server/ws-server.js`（/agent connParam 实证注释 L6-7） |