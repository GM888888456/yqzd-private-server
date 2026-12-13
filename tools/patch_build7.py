#!/usr/bin/env python3
"""build 7 — path (a) 弹窗门源头击杀（HTBaseViewController viewDidLoad isReachable 门）。

实锤链（build6 真机仍弹 + 反汇编）：
  工作室 logo splash = HTBaseViewController（method list 0x1716350 → 类名 'HTBaseViewController'，
  属性 logoImageView/icpTextView/accpetTextView，方法 viewDidLoad/showPopView）
  viewDidLoad(0x3d3b4) @0x3d41c: bl stub 0x1066f80 → selref "isReachable" → msgSend
  → [BTRequestManager isReachable] IMP 0x7919c:
      adrp x8,#0x1b4d000; ldrb w8,[x8,#0x500]; mov w9,#1; bic w0,w9,w8; ret   ; w0 = 1 & ~byte
  @0x3d420: tbnz w0,#0,+0xc (0x37000060)  ; 可达跳过
  @0x3d428: bl stub 0x10e2d60 → showNoNetworkAlert（弹窗）
  byte[0x1b4d500] ∈ __bss（初值 0），唯一写者 0x79088（HTAF block setter 0x79010），
  HTAF startMonitoring=ret（build5 起）——但真机仍弹 → 运行时有未静态穷尽的写触发
  （或 msgSend 运行时解析差异）。门级 patch 使写者无关紧要。

  path (b)（HTTP 失败×5）已排除：build6 真机会话（20:40）私服日志零 BTRequestManager 流量
  （无 authUser/平台请求），失败计数器不可能到 5；20:31 会话 225 请求全 200。

本脚本 2 处 native patch（字节回读 + 反汇编验证）：
  P1 isReachable IMP 0x7919c 前 8 字节 → mov w0,#1; ret（0x52800020 0xd65f03c0）
     覆盖全部 3 调用者：viewDidLoad 门(0x3d41c) / readPlist 门(0x3a744) / upload 门(0x1c123c)
  P2 viewDidLoad 门 0x3d420: tbnz(0x37000060) → b #+0xc(0x14000003)
     无条件跳过弹窗调用——即使 IMP 映射有出入也灭门（双保险）
  V1 Info.plist CFBundleVersion 6 -> 7
"""
import sys, struct, subprocess

ROOT = "/data/ios-build/yqzd_official/v_pvt_work_x1016_b7/Payload/mousegame-mobile.app"
APPSDK = f"{ROOT}/Frameworks/AppSDK.framework/AppSDK"

data = bytearray(open(APPSDK, "rb").read())

# AppSDK __TEXT fileoff==vmaddr 映射（fileoff 0x1000? 用段表核实）——直接按已知 fileoff==va-0 校验：
# 0x7919c 原字节 a8d60090 08015439 29008052 2001280a（adrp/ldrb/mov w9/bic...）
ORIG_7919C = bytes.fromhex("a8d6009008015439290080522001280a")
ORIG_3D420 = struct.pack("<I", 0x37000060)  # tbnz w0,#0,+0xc

# 段映射（fileoff）：AppSDK __TEXT fileoff=0? 实测 0x7919c fileoff——用文件搜索定位原字节
i1 = bytes(data).find(ORIG_7919C)
if i1 == -1:
    print("[FAIL] P1: 0x7919c 原字节未找到"); sys.exit(1)
if bytes(data).count(ORIG_7919C) != 1:
    print(f"[FAIL] P1: 原字节不唯一 ({bytes(data).count(ORIG_7919C)})"); sys.exit(1)

# P1: mov w0,#1 (52800020 LE) + ret (d65f03c0 LE)
NEW_P1 = bytes.fromhex("20008052c0035f d6".replace(" ", ""))
assert len(NEW_P1) == 8
data[i1:i1+8] = NEW_P1
print(f"[OK]   P1 isReachable@file {hex(i1)} (va 0x7919c) -> mov w0,#1; ret")

# P2: 0x3d420 tbnz -> b #+0xc。tbnz 原编码 0x37000060；b #+0xc = 0x14000003
i2 = bytes(data).find(ORIG_3D420)
# tbnz w0,#0 编码可能不唯一——限定在 P1 附近区域？0x3d420 与 0x7919c 距离远，全文件搜
cnt = bytes(data).count(ORIG_3D420)
print(f"       P2: tbnz w0,#0,+0xc 全文件 {cnt} 处（需限定）")
if cnt == 1:
    data[i2:i2+4] = struct.pack("<I", 0x14000003)
    print(f"[OK]   P2 viewDidLoad 门@file {hex(i2)} (va 0x3d420) tbnz -> b #+0xc")
else:
    # 多命中：用上下文限定——0x3d41c bl stub 0x1066f80 + 0x3d424 ldr x0,[x20,#0x9f0]
    # 0x3d41c: bl 0x1066f80 -> E8 FF FF EA? 计算: (0x1066f80-0x3d41c)/4 = 0x1029B64/4... bl imm26
    bl_target = 0x1066f80
    bl_from = 0x3d41c
    imm = (bl_target - bl_from) // 4 - 1  # bl: imm = (target - pc)/4 - 1? 实际 encoding: imm26 = (target-pc)/4
    # 直接搜字节模式: 3d418 ldr x0,[x20,#0x9f0] = F4 57 05 B9? 用结构: ldr x0,[x20,#0x9f0]
    ldr_pat = struct.pack("<I", 0xF9457E90 | (0x20 << 5))  # 近似——改用已知: ldr x0, [x20, #0x9f0]
    # 简单方案：0x3d420 前后文 = bl 0x1066f80 (0x3d41c) + tbnz (0x3d420) + ldr x0,[x20,#0x9f0] (0x3d424)
    # bl 0x1066f80 from 0x3d41c: imm26 = (0x1066f80 - 0x3d41c) >> 2 = 0x102 9B 64 >>2 = 0x40A6D9
    bl_word = (0x94000000 | ((bl_target - bl_from) >> 2)) & 0xFFFFFFFF
    ldr_word = (0xF9400000 | (0x20 << 5) | (0x9F0 >> 3)) & 0xFFFFFFFF  # ldr x0,[x20,#0x9f0]
    # 搜索 bl_word 后随 tbnz 的位置
    cand = []
    bw = struct.pack("<I", bl_word)
    j = bytes(data).find(bw)
    while j != -1:
        tw, = struct.unpack_from("<I", data, j+4)
        if tw == 0x37000060:
            cand.append(j+4)
        j = bytes(data).find(bw, j+1)
    if len(cand) == 1:
        data[cand[0]:cand[0]+4] = struct.pack("<I", 0x14000003)
        print(f"[OK]   P2 (上下文限定 bl+tbnz) @file {hex(cand[0])}")
    else:
        print(f"[FAIL] P2: 上下文限定后命中 {len(cand)}（期望 1）"); sys.exit(1)

open(APPSDK, "wb").write(bytes(data))

# 回读验证
chk = open(APPSDK, "rb").read()
assert NEW_P1 in chk and ORIG_7919C not in chk, "P1 回读失败"
print("[OK]   P1 回读: mov w0,#1; ret 在位，原 adrp/ldrb 已覆盖")

# V1: CFBundleVersion 6 -> 7
plist = f"{ROOT}/Info.plist"
p = open(plist, "rb").read()
old = b"<key>CFBundleVersion</key>\n\t<string>6</string>"
new = b"<key>CFBundleVersion</key>\n\t<string>7</string>"
if p.count(old) != 1:
    print(f"[FAIL] V1: CFBundleVersion 命中 {p.count(old)}"); sys.exit(1)
open(plist, "wb").write(p.replace(old, new))
print("[OK]   V1 CFBundleVersion 6->7")

print("\nbuild 7 native patch 完成 ✓（反汇编回读见验证脚本）")