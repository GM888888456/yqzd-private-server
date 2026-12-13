#!/usr/bin/env python3
"""build 8 — showNoNetworkAlert 源头击杀（弹窗+exit 崩溃双灭）。

真机实锤（build7 + .ips）：
  弹窗仍弹 = path (b)（HTTP 失败路径，BUILD6_RESIDUAL_ANALYSIS §4 预言的"唯一仍活路径"）：
    私服日志 20:59:36 `POST /sapi/test -> 404`（AppSDK/BTRequestManager 请求，官方 sapi 无此
    path 回源 404 被代理透传）-> getCryptParams/tryGetCryt（"crypt-serial" 队列，3s 超时
    0xb2d05e00）失败 -> 0x7985c 计数器[0x1b4d504]++ -> 重试 -> ≥4 次后 httpGetUrl 完成
    block(0x7943c) errCode!=0 且 counter>=4 -> performSelector showNoNetworkAlert(2s) -> 弹窗。
    P1/P2 只灭 path (a)（viewDidLoad 门），path (b) 不经过 isReachable -> 仍弹。
  exit 崩溃：弹窗确定按钮 handler（原有 AppSDK 行为：无网络->点确定->exit 退出 app）
    -> exit() -> __cxa_finalize_ranges C++ 全局析构 -> pointer authentication failure -> SIGSEGV。
    非 patch 引入（P1/P2 为 __text 指令 patch，主二进制 C++ 全局未动；exit 路径为原始代码）。

build 8 修复（弹窗源头击杀，两个触发点共用入口）：
  P3 showNoNetworkAlert IMP 0x790a8 首指令 adrp(0x9000d6a8) -> ret(0xd65f03c0)
     - path (a) viewDidLoad 门 bl stub 0x10e2d60 -> msgSend -> 0x790a8 -> ret（无弹窗）
     - path (b) performSelector -> msgSend -> 0x790a8 -> ret（无弹窗）
     - 弹窗永不创建 -> 确定按钮 handler（exit()）永不执行 -> exit 崩溃路径变死代码
     - 计数器不再自增 -> 完成 block 恒走重试分支（counter<4），0x7985c 仍计数至 4 -> 循环有界终止
  保留 build7 P1（isReachable 恒可达：readPlist/upload 门）+ P2（viewDidLoad 门无条件跳过）
  V1 Info.plist CFBundleVersion 7 -> 8
"""
import sys, struct

ROOT = "/data/ios-build/yqzd_official/v_pvt_work_x1016_b8/Payload/mousegame-mobile.app"
APPSDK = f"{ROOT}/Frameworks/AppSDK.framework/AppSDK"

data = bytearray(open(APPSDK, "rb").read())

# P3: showNoNetworkAlert 0x790a8 首指令 -> ret（该区域 fileoff==va，b7 树已验证）
ORIG = bytes.fromhex("a8d60090")           # adrp x8, #0x1b4d000
NEW = struct.pack("<I", 0xd65f03c0)        # ret
# 上下文 = 0x790a8 起 12 字节（adrp + ldr w9,[x8,#0x504] + add w10,w9,#1），从文件实取
# （区分 0x7985c 的同头模式：那边是 add w9,w9,#1）
CTX = bytes(data[0x790a8:0x790b4])
assert CTX[:4] == ORIG, f"0x790a8 首指令非预期: {CTX[:4].hex()}"
cnt_ctx = bytes(data).count(CTX)
if cnt_ctx == 1:
    i = 0x790a8
    data[i:i+4] = NEW
    print(f"[OK]   P3 showNoNetworkAlert@file {hex(i)} (va 0x790a8) 首指令 -> ret（8 字节上下文唯一命中，cnt={cnt_ctx}）")
else:
    # 退化：全文件单命中 adrp 模式
    cnt = bytes(data).count(ORIG)
    if cnt != 1:
        print(f"[FAIL] P3: 上下文命中 {cnt_ctx} / adrp 全文件命中 {cnt}（期望唯一）"); sys.exit(1)
    i = bytes(data).find(ORIG)
    data[i:i+4] = NEW
    print(f"[OK]   P3 showNoNetworkAlert@file {hex(i)} (va 0x790a8) 首指令 -> ret（adrp 单命中）")

open(APPSDK, "wb").write(bytes(data))

# 回读
chk = open(APPSDK, "rb").read()
from capstone import *
md = Cs(CS_ARCH_ARM64, 0)
ins = list(md.disasm(chk[0x790a8:0x790a8+8], 0x790a8))
print(f"       P3 回读: 0x790a8: {ins[0].mnemonic} {ins[0].op_str}")
assert ins[0].mnemonic == "ret", "P3 回读失败"
# P1/P2 仍在位（b7 树继承）
w1, w2 = struct.unpack_from("<II", chk, 0x7919c)
assert (w1, w2) == (0x52800020, 0xd65f03c0), "P1 丢失"
w, = struct.unpack_from("<I", chk, 0x3d420)
assert w == 0x14000003, "P2 丢失"
print("       P1(isReachable mov w0,#1;ret) + P2(门 b) 在位确认")

# V1: CFBundleVersion 7 -> 8
plist = f"{ROOT}/Info.plist"
p = open(plist, "rb").read()
old = b"<key>CFBundleVersion</key>\n\t<string>7</string>"
new = b"<key>CFBundleVersion</key>\n\t<string>8</string>"
if p.count(old) != 1:
    print(f"[FAIL] V1: 命中 {p.count(old)}"); sys.exit(1)
open(plist, "wb").write(p.replace(old, new))
print("[OK]   V1 CFBundleVersion 7->8")

print("\nbuild 8 patch 完成 ✓")