#!/usr/bin/env python3
"""build 13 — 修 build12 PAC trap + 彻底消除 stub 识别风险（手动静态 CFString 结构体）。

build12 真机崩溃（.ips 0907）：EXC_BREAKPOINT，cave(0xCBE210)→CFRunLoopRemoveObserver→
__CFCheckCFInfoPACSignature→PAC trap。根因：b12 的 stub 0xffdcb4 实为 **CFRunLoopRemoveObserver**
（slot 0x15c95f0，byte f0），非 CFStringCreateWithCString——cave 以 (x0=裸 char*,x1=UTF8) 调它
→ CFRunLoopRemoveObserver 把裸 char* 当 observer→__CFCheckCFInfoPACSignature 校验垃圾指针 PAC→trap。
（lazy_bind 公式 slot=la_base+1584-3B 以两崩溃点 d0→0x15c9650/f0→0x15c95f0 校准，32/32 命中；
b8→0x15c9698→stub 0xffddb0，但其调用点参数形态 (obj,ptr,0) 与 CreateWithCString(cStr,enc) 不符，
stub 识别仍存疑。）

**build13 根治**：彻底放弃 CFStringCreateWithCString（stub 识别是 b11/b12 两连崩根因），
改 **手动静态 CFString 结构体**——与编译器常量 CFString 完全同构 {isa,flags,chars,length}：
  - 结构体放 __bss 0x1b4f680+（gate 运行时填全字段）；
  - isa = 现成 CFString 0x1637eb0 的 isa（单解引用=类对象，合法 CFString isa，过 __CF_IS_OBJC）；
  - flags = 0x7c8（现成 "view" CFString 常量值）；chars = cave 数据区 ASCII 串；length = 字节数；
  - **全 ASCII 串**（length=字节数=字符数，无 UTF-8 length/flags 歧义；0x7c8 对 ASCII 确定正确）。
  - **零函数调用、零 stub 识别、零 ObjC 派发**——cave 内不再有 CFString 构造崩溃面。
  代价：登录 UI 标题/按钮改英文（ASCII）；账号+密码功能不变。

build 12 — 修 build11 真机崩溃（PAC trap，.ips 实锤）：CFStringCreateWithCString stub 用错。

build11 真机崩溃（.ips mousegame-mobile-2026-12-13-085152）：
  EXC_BREAKPOINT/SIGTRAP，"(Breakpoint) pointer authentication trap DA"（PAC 失败）。
  崩溃链：cave(0xCBE210) → _CFStringGetCStringPtrInternal → __CF_IS_OBJC → PAC trap。
  **根因**：b11 把 S_CFWITHCSTR 设为 0xffdd44——但该 stub 实为 **CFStringGetCStringPtr**
  （slot 0x15c9650；崩溃链 _CFStringGetCStringPtrInternal 实锤）。cave 以 (x0=裸 char* 标题,
  x1=UTF8) 调它 → 它把裸 char* 当 CFStringRef → _CFStringGetCStringPtrInternal → __CF_IS_OBJC
  读 "isa"（= 标题 UTF-8 字节 E9 81 97…当指针）→ PAC 签名校验失败 → trap。
  **定位过程**：lazy_bind 流地址编码公式 slot=la_base+B*4+128（B=地址编码第 4 字节），
  以崩溃实锤的 CFStringGetCStringPtr(d0→0x15c9650) 校准，16/16 条目命中 stub slot 集；
  解出 CFStringCreateWithCString slot=0x15c95f0 → stub **0xffdcb4**（adrp/ldr/br 验证 +
  AppSDK 调用点 0x829640 (x0=cStr,x1=encoding) 模式印证）。
  **修复**：S_CFWITHCSTR 0xffdd44 → **0xffdcb4**（纯 C 调用 CFStringCreateWithCString，
  x0=cStr, x1=0x08000100，返回 +1 CFStringRef，中文编码由 CF 正确处理）。

build 11 — 修 build10 真机崩溃（.ips 实锤）+ block movk 移位潜伏 bug。

build10 真机崩溃（.ips composed_message）：
  +[__NSCFString allocWithZone:]: unrecognized selector sent to class
  → +[NSString stringWithUTF8String:] 内部 [self alloc] → __NSCFConstantString 系
  pseudo-class 不认 allocWithZone: → NSInvalidArgumentException → SIGABRT。
  **根因**：cave 用 CFString 常量的 isa（__NSCFConstantString 系类）做 +stringWithUTF8String:
  的 receiver——该类系经 toll-free bridging 能"找到"类方法（b10 单解引用后查找通过），
  但方法内部 [self alloc] 落到不完整的 allocWithZone: 链 → 崩。
  **修复（b11）**：彻底放弃 ObjC 字符串构造——改 **CFStringCreateWithCString**（CoreFoundation
  C 函数，纯 C 调用免方法查找）：stub 0xffdd44（slot 0x15c9650，AppSDK 3 调用点实锤
  (x0=cStr, x1=0x08000100=kCFStringEncodingUTF8) 模式）。cave 直接 bl stub，不经 objc_msgSend。

**b11 同时修 block movk 移位潜伏 bug（b9/b10 一直在，崩在字符串构造之前未暴露）**：
  movk16 base b9=0xF2C00000(lsl32)/b10=0xF2800000(lsl0)，均非 lsl16 →
  block flags 写成 0xc20000000000/0xc200（应 0xc2000000）、invoke 指针写成垃圾
  （点登录/取消按钮即跳垃圾地址崩）。**改 base=0xF2A00000(hw=01 lsl#16)** →
  flags=0xc2000000 ✓、invoke=真实函数地址 ✓。

build 10 — 修 build9 真机崩溃（.ips 实锤）+ 私服登录 UI。

build9 真机崩溃（.ips composed_message）：
  +[__NSCFConstantString stringWithUTF8String:]: unrecognized selector sent to class
  → EXC_CRASH/SIGABRT。根因（反汇编+ips 双重实锤）：cave 取 NSCF 类做了**双重解引用**
  （ldr x9,[x8,#0xeb0] 取 CFString isa=类对象 K，再 ldr x9,[x9] 取 K 的 isa=metaclass M）
  → msgSend(M, +stringWithUTF8String:)：M 的 isa=root-metaclass，链上无此方法
  → doesNotRecognizeSelector（.ips "sent to class"=metaclass 也是 class，名称继承=
  __NSCFConstantString）。**修复：单次解引用**（x0=K 类对象 → M_K 超类链达 M(NSString)
  → +stringWithUTF8String: 命中）。4 处（gate/login/cancel/send）。
  另修：login 内 fmtClass 加载 ldr_imm(0,31,0x08) 漏 //8 → 实际从 [sp+0x40]（保存的 x29
  栈地址垃圾）加载 → 登录点击时 msgSend 垃圾 receiver 崩。改 0x08//8 → [sp+0x08] ✓。

build 9 — 私服登录 UI（HTMainLoginVC 门替换为 UIAlertController 账号+密码登录）。

真机链路（反汇编实锤）：
  游戏 JS PlatformLoginState -> Widget.login -> HSDK.weakLogin -> 原生 action
  "user-visitorlogin" -> handlerVisitorLogin -> [AppSDK visitorLogin:] ->
  [HTLoginUtils loginByVisitor:] -> [BTRequestManager loginByVistorFinished:] ->
  （官方服务死锁/失败）-> 收敛到 -[HTLoginUtils pushLoginVCisOutOPen:withHandler:]
  （IMP 0x5e5e8，全二进制唯一显示 HTMainLoginVC 的入口；login: 失败路径 0x5e570
  尾调用它，全二进制无其他调用点）-> 官方 HSDK 登录界面（微信/Apple 按钮，私服
  环境全失败）-> 用户取消 -> JS promise 永不 resolve -> 卡加载 100%。

build 9 修复（原生层，AppSDK 单文件）：
  G1 门替换：pushLoginVCisOutOPen:withHandler: 0x5e5e8 首指令 sub sp,sp,#0x60
     -> b pvt_gate（cave @ 0xcbe1e4，__text 内 3612 字节全零死区，fileoff==va）。
     官方 HTMainLoginVC 永不显示。
  G2 pvt_gate： UIAlertController(title:"遗弃之地-私服登录",
     message:"账号密码登录 · 私服认证", style:1)
     + 2×addTextFieldWithConfigurationHandler:nil（账号/密码输入框）
     + 登录 action(handler=pvt_login_invoke) + 取消 action(handler=pvt_cancel_invoke)
     + [[UIApplication sharedApplication] keyWindow].rootViewController present。
     全部用二进制现成 stub（反汇编实锤签名）：
       alertControllerWithTitle:message:preferredStyle: 0x1015ee0（classref 0x1a91c78）
       actionWithTitle:style:handler: 0x100fd60（classref 0x1a91c80）
       addAction: 0x1011ea0 / sharedApplication 0x10e0e60 / keyWindow 0x106b120 /
       rootViewController 0x109a020 / presentViewController:animated:completion: 0x108a420
       stringWithUTF8String: 0x10ed100（receiver=现成 CFString 0x1637eb0 的运行时 isa）
  G3 pvt_login_invoke（登录按钮）：读两 TextField.text ->
     [NSString stringWithFormat:"http://103.149.93.127:8443/ucenter-app-server/v1/account/login?accountNum=%@&password=%@"]
     -> NSURL(classref 0x1a91ad0) URLWithString: 0x1007660 ->
     requestWithURL: 0x1095900（classref 0x1a91c60）->
     NSURLSession(classref 0x1a91a30) sharedSession 0x10e1280 ->
     dataTaskWithRequest:uploadProgress:downloadProgress:completionHandler: 0x10359c0 ->
     resume 0x1097480（GET 走私服 ucenter，yqzd-auth 端点回 token 信封）->
     pvt_send(acc,acc,acc) 通知 JS。
  G4 pvt_cancel_invoke（取消）：pvt_send("pvt_fake_comb","pvt_fake_user","pvt_fake_user")
     —— 匿名身份进游戏，防卡死（与 JS fakeonline 兜底同身份）。
  G5 pvt_send（JS 桥通知，反汇编实锤协议）：
     dict{encryptCombUser,platformId,token} ->
     [[HTSDKProcessor classref 0x1a91e98 sharedInstance] +0x20 ivar]
       sendMessage:withExtra:withError:（x2=CFString 0x163ee30 "user-visitorlogin",
       x3=dict, x4=0）stub 0x109f420。
     实现（0x8873c）：error==nil -> buildSuccess:（meta.errCode=0）-> setExtra: ->
     toDict -> NSJSONSerialization -> 桥 -> JS。
     JS sdk.js 派发：meta.errCode===0 -> promiseList.shift().resolve(extra)
     -> Widget.login 的 encryptUserInfo 得值 -> 进游戏。
     +0x20 ivar 为 nil 时回退 processor 本体双发（promiseList 空时 JS 仅 log，无害）。
  G6 block：静态 block 字面量（isa=GOT[0x15c8510] 运行时填，flags=0xc2000000，
     descriptor=0x15cb970{size 0x28,copy 0x4fe0,dispose 0x4fe8}，capture=alert@+0x20）。
  V1 Info.plist CFBundleVersion 8 -> 9。
"""
import sys, struct
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN

ROOT = "/data/ios-build/yqzd_official/v_pvt_work_x1016_b8/Payload/mousegame-mobile.app"
APPSDK = f"{ROOT}/Frameworks/AppSDK.framework/AppSDK"
PLIST = f"{ROOT}/Info.plist"

data = bytearray(open(APPSDK, "rb").read())

# ---------------- 指令编码 ----------------
def adrp(rd, pc, target_page):
    imm = (target_page - (pc & ~0xFFF)) >> 12
    imm &= 0x1FFFFF
    return 0x90000000 | ((imm & 3) << 29) | (((imm >> 2) & 0x7FFFF) << 5) | rd

def add_imm(rd, rn, imm):
    return 0x91000000 | ((imm & 0xFFF) << 10) | (rn << 5) | rd

def ldr_imm(rt, rn, imm):
    return 0xF9400000 | ((imm & 0xFFF) << 10) | (rn << 5) | rt

def str_imm(rt, rn, imm):
    return 0xF9000000 | ((imm & 0xFFF) << 10) | (rn << 5) | rt

def stp_pre(rt1, rt2, rn, imm):
    return 0xA9800000 | (((imm // 8) & 0x7F) << 15) | (rt2 << 10) | (rn << 5) | rt1

def stp_imm(rt1, rt2, rn, imm):
    return 0xA9000000 | (((imm // 8) & 0x7F) << 15) | (rt2 << 10) | (rn << 5) | rt1

def ldp_imm(rt1, rt2, rn, imm):
    return 0xA9400000 | (((imm // 8) & 0x7F) << 15) | (rt2 << 10) | (rn << 5) | rt1

def mov_reg(rd, rm):
    return 0xAA0003E0 | (rm << 16) | rd

def mov_imm64(rd, imm):
    return 0xD2800000 | ((imm & 0xFFFF) << 5) | rd

def movk16(rd, imm16):
    return 0xF2A00000 | ((imm16 & 0xFFFF) << 5) | rd  # b11 修: hw=01 lsl#16（b9/b10 base 错→flags/invoke 全坏）

def bl(target, pc):
    return 0x94000000 | (((target - pc) // 4) & 0x3FFFFFF)

def b(target, pc):
    return 0x14000000 | (((target - pc) // 4) & 0x3FFFFFF)

def blr(rn):
    return 0xD63F0000 | (rn << 5)

def ret():
    return 0xD65F03C0

def cbz(rt, target, pc):
    return 0xB4000000 | ((((target - pc) // 4) & 0x7FFFF) << 5) | rt

def sub_sp(imm):
    return 0xD1000000 | ((imm & 0xFFF) << 10) | (31 << 5) | 31

def add_sp(imm):
    # build20 修（根因溯源）：base 0x11000000 是 **32 位** ADD——写 WSP 会把 SP 高 32 位
    # 零扩展（build13-19 真机闪退根因，190156.ips：sp 0x16d1fa310->0x6d1fa310，尾声 ldp
    # Translation fault）。64 位 ADD 基址应为 0x91000000（与 sub_sp 的 0xD1000000 对称）。
    # 注：build13-19 二进制里的 cave 尾声仍是 32 位坏编码，由 patch_build20.py 逐字修复
    # （0xCBE474/0xCBE5C4/0xCBE608/0xCBE6F4 各置 sf 位）；若从头重跑 b13->b19 链，本修复
    # 使新 cave 直接生成 64 位正确编码（patch_build20.py 三态会识别 already-patched）。
    return 0x91000000 | ((imm & 0xFFF) << 10) | (31 << 5) | 31

# 常量（全部反汇编实锤）
MSGSEND_GOT   = 0x15C84C0     # objc_msgSend（全部 objc stub 共用）
BLOCK_ISA_GOT = 0x15C8510     # block isa class
BLOCK_DESC    = 0x15CB970     # {0, 0x28, 0x4fe0, 0x4fe8}
CFSTR_VIEW    = 0x1637EB0     # 现成 CFString "view"（运行时取 isa = NSCFConstantString class）
ACT_VISITOR   = 0x163EE30     # CFString "user-visitorlogin"
S_ALERT_INIT  = 0x1015EE0; S_ACTION_INIT = 0x100FD60; S_ADDACTION = 0x1011EA0
S_SHAREDAPP   = 0x10E0E60; S_KEYWINDOW  = 0x106B120; S_ROOTVC    = 0x109A020
S_PRESENT     = 0x108A420; S_STR8       = 0x10ED100; S_OBJATIDX  = 0x107C0E0
S_GETTOPVC    = 0x104EE00; CR_HTUTILS = 0x1A918B0   # b13: [HTUtills getTopViewController]（官方 pushLoginVC 同款 presenter）
S_CFWITHCSTR  = 0xFFDCB4   # b12 修: CFStringCreateWithCString stub（slot 0x15c95f0；b11 误用 0xffdd44=CFStringGetCStringPtr slot 0x15c9650→把裸 char* 当 CFString→__CF_IS_OBJC isa PAC trap。lazy_bind 公式 B*4+128 解码 16/16 命中 stub slot + 崩溃实锤交叉验证）
S_DICT        = 0x1039480; S_ARR        = 0x1019940; S_SENDMSG   = 0x109F420
S_URLSTR      = 0x1007660; S_REQURL     = 0x1095900; S_SESSION   = 0x10E1280
S_TASK        = 0x10359C0; S_RESUME     = 0x1097480; S_SHAREDINST= 0x10E1180
CR_ALERTVC = 0x1A91C78; CR_ACTION = 0x1A91C80; CR_APP = 0x1A919A0
CR_NSURL   = 0x1A91AD0; CR_NSREQ  = 0x1A91C60; CR_SESSION = 0x1A91A30
CR_NARRAY  = 0x1A91890; CR_NDICT = 0x1A918F0; CR_PROC = 0x1A91E98

CAVE = 0xCBE1E8     # __text 全零死区（3612B @0xCBE1E4，取 8 对齐偏移 +4）
GATE = 0x5E5E8      # pushLoginVCisOutOPen:withHandler: IMP

# ---------------- 数据区排布 ----------------
O_DATA = CAVE + 0x600
OFF = {
    "sel_tf":    O_DATA + 0x000, "sel_tfs":  O_DATA + 0x030,
    "sel_text":  O_DATA + 0x040, "sel_class": O_DATA + 0x050,
    "sel_fmt":   O_DATA + 0x060,
    "title":     O_DATA + 0x080, "msg":      O_DATA + 0x0C0,
    "login":     O_DATA + 0x100, "cancel":   O_DATA + 0x110,
    "fmtu":      O_DATA + 0x120,
    "k1":        O_DATA + 0x180, "k2":       O_DATA + 0x1A0, "k3": O_DATA + 0x1C0,
    "fcomb":     O_DATA + 0x1E0, "fpids":    O_DATA + 0x200,
    "blk_login": 0x1B4F600, "blk_cancel": 0x1B4F628, "blk_task": 0x1B4F650,
}
# block 字面量放 __bss（0x1b4f527 起 7689B 全零死区，可写、dyld 不绑定）；
# gate 运行时填全字段（isa/flags/invoke/desc/capture），action 创建前完成。
STRDATA = {
    "sel_tf":   b"addTextFieldWithConfigurationHandler:\x00",
    "sel_tfs":  b"textFields\x00",
    "sel_text": b"text\x00",
    "sel_class":b"class\x00",
    "sel_fmt":  b"stringWithFormat:\x00",
    "title":    b"Private Server Login\x00",
    "msg":      b"Account & Password\x00",
    "login":    b"Login\x00",
    "cancel":   b"Cancel\x00",
    "fmtu":     b"http://103.149.93.127:8443/ucenter-app-server/v1/account/login?accountNum=%@&password=%@\x00",
    "k1":       b"encryptCombUser\x00",
    "k2":       b"platformId\x00",
    "k3":       b"token\x00",
    "fcomb":    b"pvt_fake_comb\x00",
    "fpids":    b"pvt_fake_user\x00",
}
# b13: 手动 CFString 结构体（__bss，gate 运行时填全字段）。length=ASCII 字节数。
STR_BSS = 0x1B4F680   # blocks 占 0x1b4f600-0x1b4f677，结构体紧随
CS = {  # key -> (struct_off, length)
    "title": (STR_BSS + 0x00, len(b"Private Server Login")),
    "msg":   (STR_BSS + 0x20, len(b"Account & Password")),
    "login": (STR_BSS + 0x40, len(b"Login")),
    "cancel":(STR_BSS + 0x60, len(b"Cancel")),
    "fmtu":  (STR_BSS + 0x80, len(b"http://103.149.93.127:8443/ucenter-app-server/v1/account/login?accountNum=%@&password=%@")),
    "k1":    (STR_BSS + 0xa0, len(b"encryptCombUser")),
    "k2":    (STR_BSS + 0xc0, len(b"platformId")),
    "k3":    (STR_BSS + 0xe0, len(b"token")),
    "fcomb": (STR_BSS + 0x100, len(b"pvt_fake_comb")),
    "fpids": (STR_BSS + 0x120, len(b"pvt_fake_user")),
}

# ---------------- 函数构造 ----------------
def build_gate(pc, LOGIN_PC_, CANCEL_PC_, TASK_PC_):
    g = []; marks = []
    def mark_data(target, reg=1):
        marks.append((len(g), target))
        g.append(adrp(reg, pc, 0)); g.append(add_imm(reg, reg, 0))
    def mark_bl(target):
        marks.append((len(g), ("bl", target)))
        g.append(0)
    g.append(sub_sp(0x40))
    g.append(stp_imm(19, 20, 31, 0x00)); g.append(stp_imm(21, 22, 31, 0x10))
    g.append(stp_imm(23, 24, 31, 0x20)); g.append(stp_imm(29, 30, 31, 0x30))
    # b13: 手动填 10 个 CFString 结构体（__bss），零函数调用。x9=isa(类对象) x10=flags(0x7c8) x11=cave页 x8=bss页
    g.append(adrp(8, pc + len(g) * 4, 0x1637000))
    g.append(ldr_imm(9, 8, 0xEB0 // 8))            # x9 = CFString "view" 的 isa = 类对象（单解引用）
    g.append(mov_imm64(10, 0x7C8))                  # x10 = flags
    g.append(adrp(11, pc + len(g) * 4, 0xCBE000))   # x11 = cave 数据页（chars 指向）
    g.append(adrp(8, pc + len(g) * 4, 0x1B4F000))   # x8 = __bss 页（结构体）
    for key in ("title", "msg", "login", "cancel", "fmtu", "k1", "k2", "k3", "fcomb", "fpids"):
        soff, slen = CS[key]
        g.append(add_imm(12, 11, OFF[key] & 0xFFF))            # x12 = chars VA（cave 数据）
        g.append(str_imm(12, 8, (soff & 0xFFF) // 8 + 2))     # [struct+16] chars
        g.append(str_imm(9, 8, (soff & 0xFFF) // 8 + 0))      # [struct+0]  isa
        g.append(str_imm(10, 8, (soff & 0xFFF) // 8 + 1))     # [struct+8]  flags
        g.append(mov_imm64(12, slen))
        g.append(str_imm(12, 8, (soff & 0xFFF) // 8 + 3))     # [struct+24] length
    # title/msg 结构体地址 -> x20/x21
    g.append(adrp(20, pc + len(g) * 4, 0x1B4F000)); g.append(add_imm(20, 20, CS["title"][0] & 0xFFF))
    g.append(adrp(21, pc + len(g) * 4, 0x1B4F000)); g.append(add_imm(21, 21, CS["msg"][0] & 0xFFF))
    # alert
    g.append(adrp(8, pc + len(g) * 4, 0x1A91000))
    g.append(ldr_imm(0, 8, (CR_ALERTVC & 0xFFF) // 8))
    g.append(mov_reg(2, 20)); g.append(mov_reg(3, 21)); g.append(mov_imm64(4, 1))
    mark_bl(S_ALERT_INIT); g.append(mov_reg(19, 0))
    # 2 个 text field
    for _ in range(2):
        g.append(mov_reg(0, 19)); mark_data(OFF["sel_tf"]); g.append(mov_imm64(2, 0))
        g.append(adrp(16, pc + len(g) * 4, 0x15C8000))
        g.append(ldr_imm(16, 16, 0x4C0 // 8)); g.append(blr(16))
    # loginStr / cancelStr 结构体地址 -> x22/x23
    g.append(adrp(22, pc + len(g) * 4, 0x1B4F000)); g.append(add_imm(22, 22, CS["login"][0] & 0xFFF))
    g.append(adrp(23, pc + len(g) * 4, 0x1B4F000)); g.append(add_imm(23, 23, CS["cancel"][0] & 0xFFF))
    # ---- block 字面量填充（__bss，action 创建前完成）----
    # x9 = block isa class；x10 = flags 0xc2000000；x11 = desc 0x15cb970
    g.append(adrp(8, pc + len(g) * 4, 0x15C8000))
    g.append(ldr_imm(9, 8, (BLOCK_ISA_GOT & 0xFFF) // 8))
    g.append(mov_imm64(10, 0))
    g.append(movk16(10, 0xC200))                  # x10 = 0xc2000000
    g.append(mov_imm64(11, 0xB970))
    g.append(movk16(11, 0x015C))                  # x11 = 0x15cb970
    blkpage = OFF["blk_login"] & ~0xFFF
    g.append(adrp(8, pc + len(g) * 4, blkpage))
    # blk_login: isa/flags/invoke(0xcbe35c 运行时值由代码段地址常量)/desc/capture
    g.append(str_imm(9, 8, (OFF["blk_login"] & 0xFFF) // 8))
    g.append(str_imm(10, 8, ((OFF["blk_login"] + 8) & 0xFFF) // 8))
    g.append(mov_imm64(12, LOGIN_PC_ & 0xFFFF))
    g.append(movk16(12, (LOGIN_PC_ >> 16) & 0xFFFF))
    g.append(str_imm(12, 8, ((OFF["blk_login"] + 16) & 0xFFF) // 8))
    g.append(str_imm(11, 8, ((OFF["blk_login"] + 24) & 0xFFF) // 8))
    g.append(str_imm(19, 8, ((OFF["blk_login"] + 32) & 0xFFF) // 8))   # capture = alert
    # blk_cancel
    g.append(str_imm(9, 8, (OFF["blk_cancel"] & 0xFFF) // 8))
    g.append(str_imm(10, 8, ((OFF["blk_cancel"] + 8) & 0xFFF) // 8))
    g.append(mov_imm64(12, CANCEL_PC_ & 0xFFFF))
    g.append(movk16(12, (CANCEL_PC_ >> 16) & 0xFFFF))
    g.append(str_imm(12, 8, ((OFF["blk_cancel"] + 16) & 0xFFF) // 8))
    g.append(str_imm(11, 8, ((OFF["blk_cancel"] + 24) & 0xFFF) // 8))
    # blk_task
    g.append(str_imm(9, 8, (OFF["blk_task"] & 0xFFF) // 8))
    g.append(str_imm(10, 8, ((OFF["blk_task"] + 8) & 0xFFF) // 8))
    g.append(mov_imm64(12, TASK_PC_ & 0xFFFF))
    g.append(movk16(12, (TASK_PC_ >> 16) & 0xFFFF))
    g.append(str_imm(12, 8, ((OFF["blk_task"] + 16) & 0xFFF) // 8))
    g.append(str_imm(11, 8, ((OFF["blk_task"] + 24) & 0xFFF) // 8))
    # ---- login action + addAction ----
    g.append(adrp(8, pc + len(g) * 4, 0x1A91000))
    g.append(ldr_imm(0, 8, (CR_ACTION & 0xFFF) // 8))
    g.append(mov_reg(2, 22)); g.append(mov_imm64(3, 0)); mark_data(OFF["blk_login"], 4)
    mark_bl(S_ACTION_INIT); g.append(mov_reg(24, 0))
    g.append(mov_reg(0, 19)); g.append(mov_reg(2, 24)); mark_bl(S_ADDACTION)
    # ---- cancel action + addAction ----
    g.append(ldr_imm(0, 8, (CR_ACTION & 0xFFF) // 8))
    g.append(mov_reg(2, 23)); g.append(mov_imm64(3, 1)); mark_data(OFF["blk_cancel"], 4)
    mark_bl(S_ACTION_INIT); g.append(mov_reg(24, 0))
    g.append(mov_reg(0, 19)); g.append(mov_reg(2, 24)); mark_bl(S_ADDACTION)
    # present: b13 修——用官方 pushLoginVC 同款 presenter [HTUtills getTopViewController]（classref 0x1a918b0, stub 0x104ee00）。
    # 官方 HTMainLoginVC 即从此 presenter 显示（用户截图实锤官方登录界面可显示）——比 keyWindow.rootViewController 可靠
    # （rootVC 若已在 presenting 则 keyWindow.rootViewController present 失败；getTopViewController 取最顶层 VC 必可弹）
    g.append(adrp(8, pc + len(g) * 4, 0x1A91000))
    g.append(ldr_imm(0, 8, (CR_HTUTILS & 0xFFF) // 8))
    mark_bl(S_GETTOPVC)
    g.append(mov_reg(2, 19)); g.append(mov_imm64(3, 1)); g.append(mov_imm64(4, 0))
    mark_bl(S_PRESENT)
    # epilogue
    g.append(ldp_imm(29, 30, 31, 0x30))
    g.append(ldp_imm(23, 24, 31, 0x20)); g.append(ldp_imm(21, 22, 31, 0x10))
    g.append(ldp_imm(19, 20, 31, 0x00))
    g.append(add_sp(0x40))
    g.append(ret())
    return g, marks

def build_login(pc, send_va):
    l = []; marks = []
    def mark_data(target, reg=1):
        marks.append((len(l), target))
        l.append(adrp(reg, pc, 0)); l.append(add_imm(reg, reg, 0))
    def mark_bl(target):
        marks.append((len(l), ("bl", target)))
        l.append(0)
    l.append(sub_sp(0x60))
    l.append(stp_imm(29, 30, 31, 0x40)); l.append(stp_imm(22, 23, 31, 0x50))
    # slots: 0x00 fields 0x08 tf 0x10 acc 0x18 pwd 0x20 urlStr 0x28 url 0x30 req 0x38 session
    l.append(ldr_imm(8, 0, 0x20 // 8))            # alert = capture
    l.append(mov_reg(0, 8)); mark_data(OFF["sel_tfs"])
    l.append(adrp(16, pc + len(l) * 4, 0x15C8000))
    l.append(ldr_imm(16, 16, 0x4C0 // 8)); l.append(blr(16))
    l.append(str_imm(0, 31, 0x00))                # fields
    l.append(ldr_imm(0, 31, 0x00)); l.append(mov_imm64(2, 0)); mark_bl(S_OBJATIDX)
    l.append(str_imm(0, 31, 0x08 // 8))                # tf0
    l.append(ldr_imm(0, 31, 0x08 // 8)); mark_data(OFF["sel_text"])
    l.append(adrp(16, pc + len(l) * 4, 0x15C8000))
    l.append(ldr_imm(16, 16, 0x4C0 // 8)); l.append(blr(16))
    l.append(str_imm(0, 31, 0x10 // 8))                # accStr
    l.append(ldr_imm(0, 31, 0x00)); l.append(mov_imm64(2, 1)); mark_bl(S_OBJATIDX)
    l.append(str_imm(0, 31, 0x08 // 8))                # tf1
    l.append(ldr_imm(0, 31, 0x08 // 8)); mark_data(OFF["sel_text"])
    l.append(adrp(16, pc + len(l) * 4, 0x15C8000))
    l.append(ldr_imm(16, 16, 0x4C0 // 8)); l.append(blr(16))
    l.append(str_imm(0, 31, 0x18 // 8))                # pwdStr
    l.append(ldr_imm(0, 31, 0x10 // 8)); mark_data(OFF["sel_class"])
    l.append(adrp(16, pc + len(l) * 4, 0x15C8000))
    l.append(ldr_imm(16, 16, 0x4C0 // 8)); l.append(blr(16))
    l.append(str_imm(0, 31, 0x08 // 8))                # fmtClass
    l.append(adrp(22, pc + len(l) * 4, 0x1B4F000)); l.append(add_imm(22, 22, CS["fmtu"][0] & 0xFFF))  # b13: fmtu 结构体
    l.append(ldr_imm(0, 31, 0x08 // 8)); mark_data(OFF["sel_fmt"])  # b10: fmtClass 在 [sp+0x08]（b9 误从 [sp+0x40] 加载）
    l.append(mov_reg(2, 22)); l.append(ldr_imm(3, 31, 0x10 // 8)); l.append(ldr_imm(4, 31, 0x18 // 8))
    l.append(adrp(16, pc + len(l) * 4, 0x15C8000))
    l.append(ldr_imm(16, 16, 0x4C0 // 8)); l.append(blr(16))
    l.append(str_imm(0, 31, 0x20 // 8))                # urlStr
    l.append(adrp(8, pc + len(l) * 4, 0x1A91000))
    l.append(ldr_imm(0, 8, (CR_NSURL & 0xFFF) // 8))
    l.append(ldr_imm(2, 31, 0x20 // 8)); mark_bl(S_URLSTR); l.append(str_imm(0, 31, 0x28 // 8))
    l.append(adrp(8, pc + len(l) * 4, 0x1A91000))
    l.append(ldr_imm(0, 8, (CR_NSREQ & 0xFFF) // 8))
    l.append(ldr_imm(2, 31, 0x28 // 8)); mark_bl(S_REQURL); l.append(str_imm(0, 31, 0x30 // 8))
    l.append(adrp(8, pc + len(l) * 4, 0x1A91000))
    l.append(ldr_imm(0, 8, (CR_SESSION & 0xFFF) // 8))
    mark_bl(S_SESSION); l.append(str_imm(0, 31, 0x38 // 8))
    l.append(ldr_imm(0, 31, 0x38 // 8)); l.append(ldr_imm(2, 31, 0x30 // 8))
    l.append(mov_imm64(3, 0)); l.append(mov_imm64(4, 0))
    marks.append((len(l), ("blk", OFF["blk_task"])))
    l.append(adrp(5, pc + len(l) * 4, 0)); l.append(add_imm(5, 5, 0))
    mark_bl(S_TASK); mark_bl(S_RESUME)
    l.append(ldr_imm(0, 31, 0x10 // 8)); l.append(ldr_imm(1, 31, 0x10 // 8)); l.append(ldr_imm(2, 31, 0x10 // 8))
    marks.append((len(l), ("bl", send_va)))
    l.append(0)
    l.append(ldp_imm(22, 23, 31, 0x50)); l.append(ldp_imm(29, 30, 31, 0x40))
    l.append(add_sp(0x60)); l.append(ret())
    return l, marks

def build_cancel(pc, send_va):
    c = []; marks = []
    def mark_data(target, reg=1):
        marks.append((len(c), target))
        c.append(adrp(reg, pc, 0)); c.append(add_imm(reg, reg, 0))
    def mark_bl(target):
        marks.append((len(c), ("bl", target)))
        c.append(0)
    c.append(sub_sp(0x30))
    c.append(stp_imm(29, 30, 31, 0x20))
    c.append(adrp(0, pc + len(c) * 4, 0x1B4F000)); c.append(add_imm(0, 0, CS["fcomb"][0] & 0xFFF)); c.append(str_imm(0, 31, 0x00))
    c.append(adrp(0, pc + len(c) * 4, 0x1B4F000)); c.append(add_imm(0, 0, CS["fpids"][0] & 0xFFF)); c.append(str_imm(0, 31, 0x08 // 8))
    c.append(ldr_imm(0, 31, 0x08 // 8)); c.append(str_imm(0, 31, 0x10 // 8))
    c.append(ldr_imm(0, 31, 0x00 // 8)); c.append(ldr_imm(1, 31, 0x08 // 8)); c.append(ldr_imm(2, 31, 0x10 // 8))
    marks.append((len(c), ("bl", send_va)))
    c.append(0)
    c.append(ldp_imm(29, 30, 31, 0x20))
    c.append(add_sp(0x30)); c.append(ret())
    return c, marks

def build_send(pc):
    s = []; marks = []
    def mark_data(target, reg=1):
        marks.append((len(s), target))
        s.append(adrp(reg, pc, 0)); s.append(add_imm(reg, reg, 0))
    def mark_bl(target):
        marks.append((len(s), ("bl", target)))
        s.append(0)
    s.append(sub_sp(0x60))
    s.append(stp_imm(29, 30, 31, 0x40)); s.append(stp_imm(20, 21, 31, 0x50))
    # slots: 0x00 comb 0x08 pid 0x10 token 0x18 k1 0x20 k2 0x28 k3
    s.append(str_imm(0, 31, 0x00)); s.append(str_imm(1, 31, 0x08 // 8)); s.append(str_imm(2, 31, 0x10 // 8))
    s.append(adrp(0, pc + len(s) * 4, 0x1B4F000)); s.append(add_imm(0, 0, CS["k1"][0] & 0xFFF)); s.append(str_imm(0, 31, 0x18 // 8))
    s.append(adrp(0, pc + len(s) * 4, 0x1B4F000)); s.append(add_imm(0, 0, CS["k2"][0] & 0xFFF)); s.append(str_imm(0, 31, 0x20 // 8))
    s.append(adrp(0, pc + len(s) * 4, 0x1B4F000)); s.append(add_imm(0, 0, CS["k3"][0] & 0xFFF)); s.append(str_imm(0, 31, 0x28 // 8))
    # keysArr
    s.append(adrp(8, pc + len(s) * 4, 0x1A91000))
    s.append(ldr_imm(0, 8, (CR_NARRAY & 0xFFF) // 8))
    s.append(add_imm(2, 31, 0x18)); s.append(mov_imm64(3, 3)); mark_bl(S_ARR)
    s.append(str_imm(0, 31, 0x18 // 8))
    # objectsArr（comb/pid/token 已在 [sp+0x00..0x10]）
    s.append(adrp(8, pc + len(s) * 4, 0x1A91000))
    s.append(ldr_imm(0, 8, (CR_NARRAY & 0xFFF) // 8))
    s.append(add_imm(2, 31, 0)); s.append(mov_imm64(3, 3)); mark_bl(S_ARR)
    # dict
    s.append(adrp(8, pc + len(s) * 4, 0x1A91000))
    s.append(ldr_imm(0, 8, (CR_NDICT & 0xFFF) // 8))
    s.append(mov_reg(2, 0)); s.append(ldr_imm(3, 31, 0x18 // 8)); s.append(mov_imm64(4, 3))
    mark_bl(S_DICT); s.append(str_imm(0, 31, 0x00))
    # proc = [HTSDKProcessor sharedInstance]
    s.append(adrp(8, pc + len(s) * 4, 0x1A91000))
    s.append(ldr_imm(0, 8, (CR_PROC & 0xFFF) // 8))
    mark_bl(S_SHAREDINST); s.append(str_imm(0, 31, 0x08 // 8))
    # recv = [proc+0x20] ?: proc
    s.append(ldr_imm(0, 31, 0x08 // 8)); s.append(ldr_imm(0, 0, 0x20 // 8))
    s.append(mov_reg(20, 0))
    i_cbz = len(s); s.append(cbz(20, 0, pc))
    s.append(b(0, pc))
    i_l1 = len(s); s.append(ldr_imm(20, 31, 0x08 // 8))
    i_l2 = len(s)
    # send #1（recv）
    s.append(mov_reg(0, 20))
    s.append(adrp(2, pc + len(s) * 4, 0x163E000)); s.append(add_imm(2, 2, ACT_VISITOR & 0xFFF))
    s.append(ldr_imm(3, 31, 0x00 // 8)); s.append(mov_imm64(4, 0)); mark_bl(S_SENDMSG)
    # send #2（proc 本体，belt & suspenders）
    s.append(ldr_imm(0, 31, 0x08 // 8))
    s.append(adrp(2, pc + len(s) * 4, 0x163E000)); s.append(add_imm(2, 2, ACT_VISITOR & 0xFFF))
    s.append(ldr_imm(3, 31, 0x00 // 8)); s.append(mov_imm64(4, 0)); mark_bl(S_SENDMSG)
    s.append(ldp_imm(20, 21, 31, 0x50)); s.append(ldp_imm(29, 30, 31, 0x40))
    s.append(add_sp(0x60)); s.append(ret())
    return s, marks, (i_cbz, i_l1, i_l2)

# ---------------- 组装 ----------------
# 两遍构建：第一遍量长度定各函数地址，第二遍填 gate 内 block invoke 常量
gate_w0, _ = build_gate(CAVE, 0, 0, 0)
LOGIN_PC = CAVE + len(gate_w0) * 4
login_w, login_marks = build_login(LOGIN_PC, 0)
CANCEL_PC = LOGIN_PC + len(login_w) * 4
cancel_w, cancel_marks = build_cancel(CANCEL_PC, 0)
SEND_PC = CANCEL_PC + len(cancel_w) * 4
send_w, send_marks, (i_cbz, i_l1, i_l2) = build_send(SEND_PC)
TASK_PC = SEND_PC + len(send_w) * 4
gate_w, gate_marks = build_gate(CAVE, LOGIN_PC, CANCEL_PC, TASK_PC)
assert len(gate_w) == len(gate_w0)

# 回填 mark_data（adrp page + add lo12）
def fix_marks(words, base_pc, marks):
    for (wi, target) in marks:
        if isinstance(target, tuple) and target[0] == "bl":
            words[wi] = bl(target[1], base_pc + wi * 4)
            continue
        if isinstance(target, tuple) and target[0] == "blk":
            # adrp(5) page + add lo12
            w_adrp = words[wi]
            rd = w_adrp & 0x1F
            page = target[1] & ~0xFFF
            imm = (page - ((base_pc + wi * 4) & ~0xFFF)) >> 12
            imm &= 0x1FFFFF
            words[wi] = 0x90000000 | ((imm & 3) << 29) | (((imm >> 2) & 0x7FFFF) << 5) | rd
            words[wi + 1] = 0x91000000 | ((target[1] & 0xFFF) << 10) | (rd << 5) | rd
            continue
        w = words[wi]
        rd = w & 0x1F
        page = target & ~0xFFF
        imm = (page - ((base_pc + wi * 4) & ~0xFFF)) >> 12
        imm &= 0x1FFFFF
        words[wi] = 0x90000000 | ((imm & 3) << 29) | (((imm >> 2) & 0x7FFFF) << 5) | rd
        words[wi + 1] = 0x91000000 | ((target & 0xFFF) << 10) | (rd << 5) | rd

fix_marks(gate_w, CAVE, gate_marks)
fix_marks(login_w, LOGIN_PC, login_marks)
fix_marks(cancel_w, CANCEL_PC, cancel_marks)
fix_marks(send_w, SEND_PC, send_marks)
# login/cancel 里 bl pvt_send 已在 marks（("bl", send_va)）——send_va 现在已知
login_w2 = login_w
for (wi, target) in login_marks:
    if isinstance(target, tuple) and target[0] == "bl" and target[1] == 0:
        login_w[wi] = bl(SEND_PC, LOGIN_PC + wi * 4)
for (wi, target) in cancel_marks:
    if isinstance(target, tuple) and target[0] == "bl" and target[1] == 0:
        cancel_w[wi] = bl(SEND_PC, CANCEL_PC + wi * 4)
# send 内 cbz/b
send_w[i_cbz] = cbz(20, SEND_PC + i_l1 * 4, SEND_PC + i_cbz * 4)
send_w[i_cbz + 1] = b(SEND_PC + i_l2 * 4, SEND_PC + (i_cbz + 1) * 4)

cave_words = gate_w + login_w + cancel_w + send_w + [ret()]
code_bytes = len(cave_words) * 4
assert code_bytes <= O_DATA - CAVE, f"code overflow {code_bytes} > {O_DATA-CAVE}"
print(f"[OK]   cave 代码 {len(cave_words)} 指令 ({code_bytes}B) <= {O_DATA-CAVE}B; "
      f"gate/login/cancel/send/task @ {hex(CAVE)}/{hex(LOGIN_PC)}/{hex(CANCEL_PC)}/{hex(SEND_PC)}/{hex(TASK_PC)}")

# blob 组装
cave_blob = bytearray(b"\x00" * (O_DATA + 0x300 - CAVE))
for i, w in enumerate(cave_words):
    struct.pack_into("<I", cave_blob, i * 4, w)
for k, s in STRDATA.items():
    o = OFF[k] - CAVE
    cave_blob[o:o + len(s)] = s
# block 字面量在 __bss，由 gate 运行时填充（见 build_gate），blob 不预写

# 校验 cave 区原为全零（fileoff==va）；重跑时允许已写入（幂等）
_cur = bytes(data[CAVE:CAVE + len(cave_blob)])
assert all(bb == 0 for bb in _cur) or _cur == bytes(cave_blob), "cave 区非全零且与本次生成不符！"
data[CAVE:CAVE + len(cave_blob)] = cave_blob

# ---------------- G1 门 patch ----------------
ORIG_GATE = bytes.fromhex("ff8301d1")  # sub sp,sp,#0x60
PATCHED_GATE = struct.pack("<I", b(CAVE, GATE))
cur = bytes(data[GATE:GATE + 4])
assert cur in (ORIG_GATE, PATCHED_GATE), f"门指令非预期: {cur.hex()}"
if cur != PATCHED_GATE:
    data[GATE:GATE + 4] = PATCHED_GATE
print(f"[OK]   G1 门 pushLoginVCisOutOPen @{hex(GATE)}: sub sp,sp,#0x60 -> b {hex(CAVE)}")

open(APPSDK, "wb").write(bytes(data))

# ---------------- 回读验证 ----------------
chk = open(APPSDK, "rb").read()
md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
ins = list(md.disasm(chk[GATE:GATE + 4], GATE))
assert ins[0].mnemonic == "b" and int(ins[0].op_str.split()[-1].lstrip("#"), 16) == CAVE, "门回读失败"
print(f"[OK]   回读门: {ins[0].mnemonic} {ins[0].op_str}")
for name, va in (("gate", CAVE), ("login", LOGIN_PC), ("cancel", CANCEL_PC),
                 ("send", SEND_PC), ("taskret", TASK_PC)):
    ins = list(md.disasm(chk[va:va + 8], va))
    print(f"       {name} @{hex(va)}: {ins[0].mnemonic} {ins[0].op_str} | {ins[1].mnemonic} {ins[1].op_str}")
# block 在 __bss（运行时由 gate 填充）——校验 gate 内填充指令序列
gate_ins = list(md.disasm(chk[CAVE:CAVE + len(gate_w) * 4], CAVE))
fills = [i for i in gate_ins if i.mnemonic == "str"]
isa_loads = [i for i in gate_ins if i.mnemonic == "ldr" and "#0x510]" in i.op_str]
movk_flags = [i for i in gate_ins if i.mnemonic == "movk" and "0xc200" in i.op_str]
assert isa_loads and movk_flags and len(fills) >= 13, f"gate block 填充指令缺失: str={len(fills)}"
print(f"       gate block 填充: isa_load={len(isa_loads)} movk_flags={len(movk_flags)} str={len(fills)} (blk_login/cancel/task @ {hex(OFF['blk_login'])}/{hex(OFF['blk_cancel'])}/{hex(OFF['blk_task'])} __bss)")
# 数据抽查
assert chk[OFF["title"]:OFF["title"]+20] == b"Private Server Login", "title 数据回读失败"
assert chk[OFF["fmtu"]:OFF["fmtu"]+25] == b"http://103.149.93.127:844", "fmtu 数据回读失败"
print("[OK]   数据区回读（title/fmtu）")

# ---------------- V1 Info.plist ----------------
pl = open(PLIST, "rb").read()
new = b"<key>CFBundleVersion</key>\n\t<string>13</string>"
import re as _re
pl2, n = _re.subn(rb"(<key>CFBundleVersion</key>\n\t<string>)(8|9|10|11|12)(</string>)", rb"\g<1>13\g<3>", pl, count=1)
if n != 1:
    raise SystemExit("CFBundleVersion 8-12 均未找到")
pl = pl2
open(PLIST, "wb").write(pl)
print("[OK]   V1 CFBundleVersion ->13")
print("\nbuild13 AppSDK + Info.plist patch 完成")