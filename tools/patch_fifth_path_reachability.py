#!/usr/bin/env python3
"""build 5 弹窗根因修复：第五条原生路径 = currentNetworkStatus/currentReachabilityStatus 调 stub 0xffea10
（SCNetworkReachabilityGetFlags 类，la_symbol_ptr idx 393）取 reachability flags；w0==0 -> return 0(不可达) -> 弹窗。
此 stub ≠ build-3 patch 的 0xffebe4(idx 432)，故四层 patch 未覆盖 -> 仍弹窗。

patch: trampoline 0xffea10 的 `br x16`@0xffea18 -> `b cave`；cave 调真 0xffea10 后强制 w0=1 + flags=2(可达)。
cave（保存 x29/x30，吸取 build-3 x30 教训，栈平衡）:
  +0x00 stp x29,x30,[sp,#-16]!   保存 fp/lr
  +0x04 stp x0,x1,[sp,#-16]!     保存 ref/flagsPtr
  +0x08 blr x16                   调真 0xffea10(x0,x1) -> w0, 写 [x1]
  +0x0c ldp x2,x3,[sp],#16       恢复 x0->x2,x1->x3(x3=flagsPtr)，保留 w0
  +0x10 mov w0,#1                 强制成功
  +0x14 mov w8,#2                 flags = 2 (Reachable/WiFi)
  +0x18 str w8,[x3]               写 flags
  +0x1c ldp x29,x30,[sp],#16     恢复 fp/lr
  +0x20 ret                       返回原 caller
"""
import struct, sys
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
path = sys.argv[1] if len(sys.argv) > 1 else "/data/ios-build/yqzd_official/v_pvt_work_x1016/Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK"
data = bytearray(open(path, "rb").read())
cs = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)

TRAMP_BR = 0xffea18   # 0xffea10 trampoline 的 br x16（第 3 条指令）

# 找 code cave：__text 内零字节游程 >=40，且 != build-3 GetFlags cave(0xc4e438)
ncmds = struct.unpack_from("<I", data, 16)[0]; off = 32; sections = {}
for _ in range(ncmds):
    cmd, cmdsize = struct.unpack_from("<II", data, off)
    if cmd == 0x19:
        sname = data[off+8:off+24].split(b"\0")[0].decode()
        vmaddr, vmsize, fileoff, filesize = struct.unpack_from("<QQQQ", data, off+24)
        nsect = struct.unpack_from("<I", data, off+64)[0]; so = off + 72
        for _ in range(nsect):
            sn = data[so:so+16].split(b"\0")[0].decode()
            addr, size = struct.unpack_from("<QQ", data, so+32)
            soff = struct.unpack_from("<I", data, so+48)[0]
            sections[(sname, sn)] = (addr, size, soff); so += 80
    off += cmdsize
text_addr, text_size, text_off = sections[("__TEXT", "__text")]
text = bytes(data[text_off:text_off+text_size])
CAVE = None
run = 0; start = 0
for i, b in enumerate(text):
    if b == 0:
        if run == 0: start = i
        run += 1
        if run >= 40:
            va = text_addr + start
            if va != 0xc4e438:  # 避开 GetFlags cave
                CAVE = va; break
    else:
        run = 0
assert CAVE, "未找到 code cave"
print(f"code cave @ {hex(CAVE)}")

cave_ins = [
    0xA9BF7BFD,  # stp x29, x30, [sp, #-16]!
    0xA9BF07E0,  # stp x0, x1, [sp, #-16]!
    0xD63F0200,  # blr x16
    0xA8C10FE2,  # ldp x2, x3, [sp], #16
    0x52800020,  # mov w0, #1
    0x52800048,  # mov w8, #2
    0xB9000068,  # str w8, [x3]
    0xA8C17BFD,  # ldp x29, x30, [sp], #16
    0xD65F03C0,  # ret
]
co = text_off + (CAVE - text_addr)
for i, w in enumerate(cave_ins):
    struct.pack_into("<I", data, co + i*4, w)

# patch trampoline br x16 -> b cave
pc = TRAMP_BR
imm26 = (CAVE - pc) // 4
struct.pack_into("<I", data, pc, 0x14000000 | (imm26 & 0x03FFFFFF))
open(path, "wb").write(bytes(data))

# 回读验证
chk = open(path, "rb").read()
print(f"\n=== cave 回读 @ {hex(CAVE)} ===")
for ins in cs.disasm(chk[co:co+36], CAVE):
    print(f"  {hex(ins.address)}: {ins.mnemonic:8} {ins.op_str}")
w = struct.unpack_from("<I", chk, pc)[0]
print(f"\n=== trampoline br@{hex(pc)} 回读 ===")
print(f"  word={hex(w)} ({'b 指令 ✓' if (w & 0xFC000000)==0x14000000 else '✗'})")
ins = list(cs.disasm(chk[0xffea10:0xffea10+12], 0xffea10))
print(f"  trampoline: " + " ; ".join(f"{x.mnemonic} {x.op_str}" for x in ins))
print("\n+[currentNetworkStatus/currentReachabilityStatus] -> 0xffea10 cave -> 强制 w0=1+flags=2(可达) -> 不再 return 0(不可达) -> 弹窗消除")