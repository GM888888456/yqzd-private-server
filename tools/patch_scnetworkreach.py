#!/usr/bin/env python3
"""SCNetworkReachabilityGetFlags 可达性恒真 patch（code-cave trampoline）。
trampoline @0xffebe4: adrp x16,#0x15ca000; ldr x16,[x16,#0x10]; br x16
  -> patch `br x16`@0xffebec 为 `b cave`
cave @0xc4e438（__text 零游程）:
  stp x0,x1,[sp,#-16]!   ; 保存 ref/flagsPtr
  blr x16                ; 调真 GetFlags(x0,x1) -> w0（x16=真函数，trampoline 已载入）
  ldp x0,x1,[sp],#16     ; 恢复
  ldr w8,[x1]            ; flags
  cmp w8,#1 ; b.eq ret   ; 已是可达值(1) -> 保留
  cmp w8,#4 ; b.eq ret   ; 已是可达值(4) -> 保留
  mov w8,#1              ; 非可达 -> 强制 Reachable(bit0=1)
  str w8,[x1]
ret: ret
覆盖全部 15 个 GetFlags 调用点（flags 恒可达），绕开 HTAFNetworkReachabilityManager 直接调 SCNetworkReachability 的路径。
"""
import struct, sys
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
path = sys.argv[1] if len(sys.argv) > 1 else "/data/ios-build/yqzd_official/v_pvt_work_x1016/Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK"
data = bytearray(open(path, "rb").read())
cs = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)

TRAMPOLINE_BR = 0xffebec   # br x16
CAVE = 0xc4e438

# ---- cave 指令（手工编码，随后反汇编回读验证） ----
cave_ins = [
    0xA9BF07E0,  # stp x0, x1, [sp, #-16]!
    0xD63F0200,  # blr x16
    0xA8C107E0,  # ldp x0, x1, [sp], #16
    0xB9400028,  # ldr w8, [x1]
    0x7100051F,  # cmp w8, #1
    0x540000A0,  # b.eq +5  -> ret(+0x28)
    0x7100111F,  # cmp w8, #4
    0x54000060,  # b.eq +3  -> ret(+0x28)
    0x52800028,  # mov w8, #1
    0xB9000028,  # str w8, [x1]
    0xD65F03C0,  # ret
]
# 写 cave
for i, w in enumerate(cave_ins):
    struct.pack_into("<I", data, CAVE + i*4, w)

# ---- patch trampoline br x16 -> b cave ----
# b (unconditional): 0x14000000 | (imm26 & 0x3FFFFFF), imm26 = (target-pc)/4 signed
pc = TRAMPOLINE_BR
imm26 = (CAVE - pc) // 4
b_word = 0x14000000 | (imm26 & 0x03FFFFFF)
struct.pack_into("<I", data, pc, b_word)

open(path, "wb").write(bytes(data))

# ---- 反汇编回读验证 ----
chk = open(path, "rb").read()
# cave VA->off: __text 内 VA==off 映射需经 section；这里直接按已知映射读（前面分析 text VA/off 一致区）
# 用 section 表转换
ncmds = struct.unpack_from("<I", chk, 16)[0]; off = 32; sections = {}
for _ in range(ncmds):
    cmd, cmdsize = struct.unpack_from("<II", chk, off)
    if cmd == 0x19:
        sname = chk[off+8:off+24].split(b"\0")[0].decode()
        vmaddr, vmsize, fileoff, filesize = struct.unpack_from("<QQQQ", chk, off+24)
        nsect = struct.unpack_from("<I", chk, off+64)[0]; so = off + 72
        for _ in range(nsect):
            sn = chk[so:so+16].split(b"\0")[0].decode()
            addr, size = struct.unpack_from("<QQ", chk, so+32)
            soff = struct.unpack_from("<I", chk, so+48)[0]
            sections[(sname, sn)] = (addr, size, soff); so += 80
        off += cmdsize
    else:
        off += cmdsize
def va2off(va):
    for (sg, sn), (addr, size, soff) in sections.items():
        if addr and addr <= va < addr+size: return soff + (va-addr)
    return None
print("=== cave 回读反汇编 @", hex(CAVE), "===")
co = va2off(CAVE)
for ins in cs.disasm(chk[co:co+48], CAVE):
    print(f"  {hex(ins.address)}: {ins.mnemonic} {ins.op_str}")
print("\n=== trampoline 回读 @", hex(0xffebe4), "===")
to = va2off(0xffebe4)
for ins in cs.disasm(chk[to:to+16], 0xffebe4):
    print(f"  {hex(ins.address)}: {ins.mnemonic} {ins.op_str}")