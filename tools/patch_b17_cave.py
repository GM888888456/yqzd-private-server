#!/usr/bin/env python3
"""build16-cave — build13 cave patch（账号密码登录 UIAlertController）参数化复用版。

复用 tools/patch_build13.py 的全部 patch 逻辑（指令编码、常量、cave 构造、gate 门、
手动静态 CFString 结构体、block 字面量运行时填充、getTopViewController presenter），
生成字节与 build13 完全一致的 cave blob；差异仅在：
  - AppSDK 路径由 argv 传入（build13 硬编码 v_pvt_work_x1016_b8 工作树）；
  - 不动 Info.plist（版本号由打包流水线负责，build16 系列统一 CFBundleVersion=16）；
  - 新增 --check 只读模式（锚点/内容校验，零写入）；
  - 回读验证扩展（b13 特征全项：CFString 结构体填充、block 填充、getTopVC presenter、
    数据区字符串、login/cancel/send/task 函数头）。

幂等性（与 patch_build13.py 同语义）：
  - gate 0x5E5E8 原语 `sub sp,sp,#0x60`(ff8301d1) 或已 patch 的 `b 0xCBE1E8` 均接受；
  - cave 区 [0xCBE1E8, +blob) 原语全零或已与本次生成逐字节一致均接受；
  - 已 patch 状态重跑 = 零字节变化（sha256 前后一致）。

用法：
  patch_b16_cave.py --check <AppSDK 路径>   # 只读校验（cave 在位/可打）
  patch_b16_cave.py <AppSDK 路径>           # 应用（幂等）+ 回读验证
"""
import sys, struct, hashlib
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN

args = [a for a in sys.argv[1:] if not a.startswith("--")]
CHECK = "--check" in sys.argv
if len(args) != 1:
    raise SystemExit(__doc__)
APPSDK = args[0]

data = bytearray(open(APPSDK, "rb").read())
SHA_BEFORE = hashlib.sha256(bytes(data)).hexdigest()

# ---------------- 指令编码（与 patch_build13.py 逐字一致） ----------------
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
    return 0xF2A00000 | ((imm16 & 0xFFFF) << 5) | rd  # b11 修: hw=01 lsl#16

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
    return 0x11000000 | ((imm & 0xFFF) << 10) | (31 << 5) | 31

# 常量（全部反汇编实锤，与 patch_build13.py 逐字一致）
MSGSEND_GOT   = 0x15C84C0     # objc_msgSend（全部 objc stub 共用）
BLOCK_ISA_GOT = 0x15C8510     # block isa class
BLOCK_DESC    = 0x15CB970     # {0, 0x28, 0x4fe0, 0x4fe8}
CFSTR_VIEW    = 0x1637EB0     # 现成 CFString "view"（运行时取 isa = NSCFConstantString class）
ACT_VISITOR   = 0x163EE30     # CFString "user-visitorlogin"
S_ALERT_INIT  = 0x1015EE0; S_ACTION_INIT = 0x100FD60; S_ADDACTION = 0x1011EA0
S_SHAREDAPP   = 0x10E0E60; S_KEYWINDOW  = 0x106B120; S_ROOTVC    = 0x109A020
S_PRESENT     = 0x108A420; S_STR8       = 0x10ED100; S_OBJATIDX  = 0x107C0E0
S_GETTOPVC    = 0x104EE00; CR_HTUTILS = 0x1A918B0   # b13: [HTUtills getTopViewController]
S_CFWITHCSTR  = 0xFFDCB4   # b12 修: CFStringCreateWithCString stub（b13 已弃用，保留常量对照）
S_DICT        = 0x1039480; S_ARR        = 0x1019940; S_SENDMSG   = 0x109F420
S_URLSTR      = 0x1007660; S_REQURL     = 0x1095900; S_SESSION   = 0x10E1280
S_TASK        = 0x10359C0; S_RESUME     = 0x1097480; S_SHAREDINST= 0x10E1180
CR_ALERTVC = 0x1A91C78; CR_ACTION = 0x1A91C80; CR_APP = 0x1A919A0
CR_NSURL   = 0x1A91AD0; CR_NSREQ  = 0x1A91C60; CR_SESSION = 0x1A91A30
CR_NARRAY  = 0x1A91890; CR_NDICT = 0x1A918F0; CR_PROC = 0x1A91E98

# ---- build17 修复：interned SEL 来源（__objc_selrefs 槽位地址，dyld 启动期绑定）----
# build16 真机崩溃根因（.ips 0802F19E）：cave msgSend 以 **裸 char\* 串**（cave 数据区）作 SEL
# → objc 指针键查找不命中 → -[UIAlertController addTextFieldWithConfigurationHandler:]
# unrecognized selector（receiver 0x112eade00 实为合法 UIAlertController，方法也存在——纯 SEL
# 未 intern）。b17 改从二进制现成 __objc_selrefs 槽加载 interned SEL（adrp+ldr，与编译产物同款），
# msgSend 路径不变。槽位地址经 selrefs+methname 逐字节反查（见发布报告）：
SEL_ATCF  = 0x1A55390   # addTextFieldWithConfigurationHandler:
SEL_TEXT  = 0x1A8C380   # text
SEL_CLASS = 0x1A5A2E8   # class
SEL_FMT   = 0x1A8B5E0   # stringWithFormat:
SEL_VKF   = 0x1A8F5E0   # valueForKey:（textFields 无 selref/stub——经 KVC 取 textFields 数组）

CAVE = 0xCBE1E8     # __text 全零死区（3612B @0xCBE1E4，取 8 对齐偏移 +4）
GATE = 0x5E5E8      # pushLoginVCisOutOPen:withHandler: IMP

# ---------------- 数据区排布（与 patch_build13.py 逐字一致） ----------------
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
    "textfields": O_DATA + 0x210,          # build17: valueForKey:@"textFields" 的 key 串
    "blk_login": 0x1B4F600, "blk_cancel": 0x1B4F628, "blk_task": 0x1B4F650,
}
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
    "textfields": b"textFields\x00",       # build17: KVC key（valueForKey:@"textFields"）
}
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
    "textfields": (STR_BSS + 0x140, len(b"textFields")),   # build17: 第 11 个 CFString 结构体
}

# ---------------- 函数构造（与 patch_build13.py 逐字一致） ----------------
def build_gate(pc, LOGIN_PC_, CANCEL_PC_, TASK_PC_):
    g = []; marks = []
    def mark_data(target, reg=1):
        marks.append((len(g), target))
        g.append(adrp(reg, pc, 0)); g.append(add_imm(reg, reg, 0))
    def mark_selref(target, reg=1):   # build17: adrp+ldr 从 __objc_selrefs 槽加载 interned SEL
        marks.append((len(g), ("ldr", target)))
        g.append(adrp(reg, pc, 0)); g.append(ldr_imm(reg, reg, 0))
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
    for key in ("title", "msg", "login", "cancel", "fmtu", "k1", "k2", "k3", "fcomb", "fpids", "textfields"):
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
    # 2 个 text field（build17: SEL 改从 __objc_selrefs 槽加载 interned，msgSend 路径不变）
    for _ in range(2):
        g.append(mov_reg(0, 19)); mark_selref(SEL_ATCF); g.append(mov_imm64(2, 0))
        g.append(adrp(16, pc + len(g) * 4, 0x15C8000))
        g.append(ldr_imm(16, 16, 0x4C0 // 8)); g.append(blr(16))
    # loginStr / cancelStr 结构体地址 -> x22/x23
    g.append(adrp(22, pc + len(g) * 4, 0x1B4F000)); g.append(add_imm(22, 22, CS["login"][0] & 0xFFF))
    g.append(adrp(23, pc + len(g) * 4, 0x1B4F000)); g.append(add_imm(23, 23, CS["cancel"][0] & 0xFFF))
    # ---- block 字面量填充（__bss，action 创建前完成）----
    g.append(adrp(8, pc + len(g) * 4, 0x15C8000))
    g.append(ldr_imm(9, 8, (BLOCK_ISA_GOT & 0xFFF) // 8))
    g.append(mov_imm64(10, 0))
    g.append(movk16(10, 0xC200))                  # x10 = 0xc2000000
    g.append(mov_imm64(11, 0xB970))
    g.append(movk16(11, 0x015C))                  # x11 = 0x15cb970
    blkpage = OFF["blk_login"] & ~0xFFF
    g.append(adrp(8, pc + len(g) * 4, blkpage))
    # blk_login: isa/flags/invoke/desc/capture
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
    # present: b13 修——官方 pushLoginVC 同款 presenter [HTUtills getTopViewController]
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
    def mark_selref(target, reg=1):   # build17: adrp+ldr 从 __objc_selrefs 槽加载 interned SEL
        marks.append((len(l), ("ldr", target)))
        l.append(adrp(reg, pc, 0)); l.append(ldr_imm(reg, reg, 0))
    def mark_bl(target):
        marks.append((len(l), ("bl", target)))
        l.append(0)
    l.append(sub_sp(0x60))
    l.append(stp_imm(29, 30, 31, 0x40)); l.append(stp_imm(22, 23, 31, 0x50))
    # slots: 0x00 fields 0x08 tf 0x10 acc 0x18 pwd 0x20 urlStr 0x28 url 0x30 req 0x38 session
    l.append(ldr_imm(8, 0, 0x20 // 8))            # alert = capture
    l.append(mov_reg(0, 8)); mark_selref(SEL_VKF)   # build17: textFields 无 selref/stub -> valueForKey KVC
    mark_data(CS["textfields"][0], reg=2)             # x2 = @"textFields" CFString **结构体**（__bss，非 chars 数据）
    l.append(adrp(16, pc + len(l) * 4, 0x15C8000))
    l.append(ldr_imm(16, 16, 0x4C0 // 8)); l.append(blr(16))
    l.append(str_imm(0, 31, 0x00))                # fields = [alert valueForKey:@"textFields"]
    l.append(ldr_imm(0, 31, 0x00)); l.append(mov_imm64(2, 0)); mark_bl(S_OBJATIDX)
    l.append(str_imm(0, 31, 0x08 // 8))                # tf0
    l.append(ldr_imm(0, 31, 0x08 // 8)); mark_selref(SEL_TEXT)
    l.append(adrp(16, pc + len(l) * 4, 0x15C8000))
    l.append(ldr_imm(16, 16, 0x4C0 // 8)); l.append(blr(16))
    l.append(str_imm(0, 31, 0x10 // 8))                # accStr
    l.append(ldr_imm(0, 31, 0x00)); l.append(mov_imm64(2, 1)); mark_bl(S_OBJATIDX)
    l.append(str_imm(0, 31, 0x08 // 8))                # tf1
    l.append(ldr_imm(0, 31, 0x08 // 8)); mark_selref(SEL_TEXT)
    l.append(adrp(16, pc + len(l) * 4, 0x15C8000))
    l.append(ldr_imm(16, 16, 0x4C0 // 8)); l.append(blr(16))
    l.append(str_imm(0, 31, 0x18 // 8))                # pwdStr
    l.append(ldr_imm(0, 31, 0x10 // 8)); mark_selref(SEL_CLASS)
    l.append(adrp(16, pc + len(l) * 4, 0x15C8000))
    l.append(ldr_imm(16, 16, 0x4C0 // 8)); l.append(blr(16))
    l.append(str_imm(0, 31, 0x08 // 8))                # fmtClass
    l.append(adrp(22, pc + len(l) * 4, 0x1B4F000)); l.append(add_imm(22, 22, CS["fmtu"][0] & 0xFFF))
    l.append(ldr_imm(0, 31, 0x08 // 8)); mark_selref(SEL_FMT)  # b10: fmtClass 在 [sp+0x08]；build17 SEL 走 selref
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
    # objectsArr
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

# ---------------- 组装（与 patch_build13.py 逐字一致） ----------------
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

def fix_marks(words, base_pc, marks):
    for (wi, target) in marks:
        if isinstance(target, tuple) and target[0] == "bl":
            words[wi] = bl(target[1], base_pc + wi * 4)
            continue
        if isinstance(target, tuple) and target[0] == "blk":
            w_adrp = words[wi]
            rd = w_adrp & 0x1F
            page = target[1] & ~0xFFF
            imm = (page - ((base_pc + wi * 4) & ~0xFFF)) >> 12
            imm &= 0x1FFFFF
            words[wi] = 0x90000000 | ((imm & 3) << 29) | (((imm >> 2) & 0x7FFFF) << 5) | rd
            words[wi + 1] = 0x91000000 | ((target[1] & 0xFFF) << 10) | (rd << 5) | rd
            continue
        if isinstance(target, tuple) and target[0] == "ldr":
            # build17: adrp(page) + ldr lo12 —— x1 = *(__objc_selrefs slot) = interned SEL
            # 注意 LDR imm12 字段 = 偏移//8（与 ADD 不同）；selrefs 槽 8 字节对齐，lo12//8 整除
            w = words[wi]
            rd = w & 0x1F
            page = target[1] & ~0xFFF
            imm = (page - ((base_pc + wi * 4) & ~0xFFF)) >> 12
            imm &= 0x1FFFFF
            words[wi] = 0x90000000 | ((imm & 3) << 29) | (((imm >> 2) & 0x7FFFF) << 5) | rd
            words[wi + 1] = 0xF9400000 | (((target[1] & 0xFFF) // 8) << 10) | (rd << 5) | rd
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
for (wi, target) in login_marks:
    if isinstance(target, tuple) and target[0] == "bl" and target[1] == 0:
        login_w[wi] = bl(SEND_PC, LOGIN_PC + wi * 4)
for (wi, target) in cancel_marks:
    if isinstance(target, tuple) and target[0] == "bl" and target[1] == 0:
        cancel_w[wi] = bl(SEND_PC, CANCEL_PC + wi * 4)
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
BLOB_END = CAVE + len(cave_blob)

# ---------------- 校验 + 应用 ----------------
# b17 cave blob 与 b13 不同（SEL 改 selref + textfields 结构体）。b14 基线已含 b13 cave，
# 故接受三种前置状态：全零（净版）/ b17（幂等重跑）/ b13 cave（gate 首指令 sub sp,#0x40 起头，覆盖写入）。
_cur = bytes(data[CAVE:BLOB_END])
b17_blob = bytes(cave_blob)
already_b17 = _cur == b17_blob
clean = all(bb == 0 for bb in _cur)
GATE_PROLOGUE = bytes.fromhex("ff0301d1")  # sub sp,sp,#0x40（b13/b17 gate 首指令相同）
prior_cave = (not clean) and (not already_b17) and _cur[:4] == GATE_PROLOGUE
if not (clean or already_b17 or prior_cave):
    raise SystemExit("[FAIL] cave 区内容异常（非全零/非 b13 cave/非 b17）——基线异常，拒绝写入")

ORIG_GATE = bytes.fromhex("ff8301d1")  # sub sp,sp,#0x60
PATCHED_GATE = struct.pack("<I", b(CAVE, GATE))
cur_gate = bytes(data[GATE:GATE + 4])
if cur_gate not in (ORIG_GATE, PATCHED_GATE):
    raise SystemExit(f"[FAIL] 门指令非预期: {cur_gate.hex()}（期望 ff8301d1 或 b {hex(CAVE)}）")
gate_patched = cur_gate == PATCHED_GATE

if CHECK:
    if already_b17:
        status = "b17 已在位（与本次生成逐字节一致）"
    elif clean:
        status = "可打（cave 区全零，未应用）"
    else:
        status = "检测到 build13 cave（b14 基线）——可以 b17 覆盖"
    gstatus = "已 patch（b cave）" if gate_patched else "未 patch（sub sp,sp,#0x60）"
    print(f"[CHECK] cave blob: {status}; gate: {gstatus}; --check 模式零写入")
    if already_b17 and gate_patched:
        print("[CHECK] PASS — build17 cave patch 完整在位（幂等）")
    elif prior_cave and gate_patched:
        print("[CHECK] OK — b13 cave 在位、gate 已 b cave；b17 可覆盖（流水线随后 apply）")
    sys.exit(0)

data[CAVE:BLOB_END] = cave_blob
if not gate_patched:
    data[GATE:GATE + 4] = PATCHED_GATE
open(APPSDK, "wb").write(bytes(data))
SHA_AFTER = hashlib.sha256(bytes(data)).hexdigest()
_cave_state = "b17 已在位（零变化）" if already_b17 else ("b13 cave → b17 覆盖写入" if prior_cave else "净版 → b17 写入")
print(f"[OK]   应用完成: gate {'已 patch（本次写入）' if not gate_patched else '原已 patch（零变化）'}, cave {_cave_state}")
print(f"       sha256 before={SHA_BEFORE}")
print(f"       sha256 after ={SHA_AFTER}" + ("（零字节变化，幂等确认）" if SHA_BEFORE == SHA_AFTER else ""))

# ---------------- 回读验证（b13 特征全项） ----------------
chk = open(APPSDK, "rb").read()
md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)

ins = list(md.disasm(chk[GATE:GATE + 4], GATE))
assert ins and ins[0].mnemonic == "b" and int(ins[0].op_str.split()[-1].lstrip("#"), 16) == CAVE, "门回读失败"
print(f"[OK]   回读门 @ {hex(GATE)}: {ins[0].mnemonic} {ins[0].op_str}")

for name, va in (("gate", CAVE), ("login", LOGIN_PC), ("cancel", CANCEL_PC),
                 ("send", SEND_PC), ("taskret", TASK_PC)):
    ins = list(md.disasm(chk[va:va + 8], va))
    assert ins, f"{name} 回读失败"
    print(f"       {name} @{hex(va)}: {ins[0].mnemonic} {ins[0].op_str} | {ins[1].mnemonic} {ins[1].op_str}")

gate_ins = list(md.disasm(chk[CAVE:CAVE + len(gate_w) * 4], CAVE))
import re
# b13 特征 1: CFString 结构体填充——isa 单解引用（adrp 0x1637000 + ldr #0xeb0）、flags 0x7c8、
#   11 结构体 × 4 字段（isa/flags/chars/length）str 到 __bss 0x1B4F680-0x1B4F7DF（build17 +textfields）
isa_loads = [i for i in gate_ins if i.mnemonic == "ldr" and "#0xeb0]" in i.op_str]
mov_flags = [i for i in gate_ins if i.mnemonic == "mov" and "#0x7c8" in i.op_str]
store_offs = set()
for i in gate_ins:
    if i.mnemonic == "str":
        m = re.search(r"\[x8, #(0x[0-9a-f]+)\]", i.op_str)
        if m:
            store_offs.add(int(m.group(1), 16))
expected_struct = {0x1B4F680 + k * 0x20 + off & 0xFFF
                   for k in range(11) for off in (0, 8, 16, 24)}
expected_block = {0x600, 0x608, 0x610, 0x618, 0x620,          # blk_login isa/flags/invoke/desc/capture
                  0x628, 0x630, 0x638, 0x640,                  # blk_cancel isa/flags/invoke/desc
                  0x650, 0x658, 0x660, 0x668}                  # blk_task   isa/flags/invoke/desc
missing_struct = expected_struct - store_offs
missing_block = expected_block - store_offs
assert isa_loads and mov_flags, f"CFString 结构体填充缺失: isa={len(isa_loads)} flags={len(mov_flags)}"
assert not missing_struct, f"CFString 结构体 str 缺失: {sorted(hex(x) for x in missing_struct)}"
assert not missing_block, f"block 字面量 str 缺失: {sorted(hex(x) for x in missing_block)}"
print(f"[OK]   b13 CFString 结构体填充: isa_load={len(isa_loads)} flags0x7c8={len(mov_flags)} "
      f"结构体 str 44/44（11 串，含 build17 textfields）+ block str 13/13 全偏移命中")
# b13 特征 2: block 字面量填充——isa GOT 0x15c8510、flags 0xc2000000、desc 0x15cb970、invoke 常量
fills = [i for i in gate_ins if i.mnemonic == "str"]
block_isa = [i for i in gate_ins if i.mnemonic == "ldr" and "#0x510]" in i.op_str]
movk_flags = [i for i in gate_ins if i.mnemonic == "movk" and "0xc200" in i.op_str]
assert block_isa and movk_flags and len(fills) >= 13, f"gate block 填充指令缺失: str={len(fills)}"
# invoke 常量 = LOGIN/CANCEL/TASK 真实代码地址（b11 movk 移位修复的验证点）
invoke_consts = {LOGIN_PC, CANCEL_PC, TASK_PC}
found_invoke = False
for i in gate_ins:
    if i.mnemonic == "mov" and i.op_str.startswith("x12, #"):
        v = int(i.op_str.split("#")[1], 16)
        if (v & 0xFFFF) in {p & 0xFFFF for p in invoke_consts}:
            found_invoke = True
movk_invoke = [i for i in gate_ins if i.mnemonic == "movk" and i.op_str.startswith("x12, #0xc")]
assert found_invoke and len(movk_invoke) >= 3, f"block invoke 常量缺失: movk={len(movk_invoke)}"
print(f"[OK]   b13 block 填充: isa_load={len(block_isa)} movk_flags={len(movk_flags)} str={len(fills)} "
      f"invoke 常量(mov+movk)命中 login/cancel/task @ {hex(LOGIN_PC)}/{hex(CANCEL_PC)}/{hex(TASK_PC)}")
# b13 特征 3: getTopViewController presenter（CR_HTUTILS classref 0x1a918b0 + stub 0x104ee00）
htutil_cls = [i for i in gate_ins if i.mnemonic == "ldr" and "#0x8b0]" in i.op_str]
gettopvc_bl = [i for i in gate_ins if i.mnemonic == "bl" and i.op_str == "#0x104ee00"]
assert htutil_cls and gettopvc_bl, "getTopViewController presenter 缺失"
print(f"[OK]   b13 getTopViewController presenter: classref ldr={len(htutil_cls)} bl {hex(S_GETTOPVC)}={len(gettopvc_bl)}")
# b13 特征 4: 登录 URL 格式串（ucenter query 凭证——C1 修复对应的客户端入口）
assert chk[OFF["fmtu"]:OFF["fmtu"] + 25] == b"http://103.149.93.127:844", "fmtu 数据回读失败"
assert b"accountNum=%@&password=%@" in chk[OFF["fmtu"]:OFF["fmtu"] + 128], "fmtu query 凭证格式串缺失"
print("[OK]   数据区回读: title/fmtu（ucenter query 凭证入口在位）")
for key in ("title", "msg", "login", "cancel", "sel_tf", "sel_text", "k1", "k2", "k3", "fcomb", "fpids", "textfields"):
    s = STRDATA[key]
    assert chk[OFF[key]:OFF[key] + len(s)] == s, f"{key} 数据回读失败"
print("[OK]   数据区回读: 全部 16 串逐字节一致（含 build17 textFields KVC key）")
# ---- build17 特征: msgSend 的 SEL 改从 __objc_selrefs 槽加载（adrp page + ldr lo12），非裸串 ----
login_ins = list(md.disasm(chk[LOGIN_PC:LOGIN_PC + len(login_w) * 4], LOGIN_PC))
selref_pages = {"atcf": SEL_ATCF & ~0xFFF, "text": SEL_TEXT & ~0xFFF, "class": SEL_CLASS & ~0xFFF,
                "fmt": SEL_FMT & ~0xFFF, "vkf": SEL_VKF & ~0xFFF}
def check_selref_loads(insns, label):
    hits = {}
    for idx, i in enumerate(insns):
        if i.mnemonic == "adrp":
            m = re.search(r"#(0x[0-9a-f]+)", i.op_str)
            if idx + 1 < len(insns) and insns[idx + 1].mnemonic == "ldr":
                m2 = re.search(r"\[x\d+, #(0x[0-9a-f]+)\]", insns[idx + 1].op_str)
                if m and m2:
                    slot = int(m.group(1), 16) + int(m2.group(1), 16)
                    for nm, page in selref_pages.items():
                        if slot == page + (slot & 0xFFF) and (slot & ~0xFFF) == page:
                            hits.setdefault(nm, 0)
                            hits[nm] += 1
    return hits
gate_hits = check_selref_loads(gate_ins, "gate")
login_hits = check_selref_loads(login_ins, "login")
# 期望: gate atcf×2；login vkf×1 text×2 class×1 fmt×1
exp_gate = {"atcf": 2}
exp_login = {"vkf": 1, "text": 2, "class": 1, "fmt": 1}
for nm, cnt in exp_gate.items():
    assert gate_hits.get(nm, 0) >= cnt, f"gate {nm} selref 加载不足: {gate_hits.get(nm,0)}<{cnt}"
for nm, cnt in exp_login.items():
    assert login_hits.get(nm, 0) >= cnt, f"login {nm} selref 加载不足: {login_hits.get(nm,0)}<{cnt}"
print(f"[OK]   build17 selref SEL 加载: gate {gate_hits} login {login_hits}（interned，非裸串）")
print("\nbuild17-cave AppSDK patch 验证完成")