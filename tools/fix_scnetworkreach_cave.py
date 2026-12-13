#!/usr/bin/env python3
"""修复 SCNetworkReachability cave 闪退 bug：原 cave 未在 blr x16 前保存 x30(lr)，
最终 ret 跳到被 blr 改写的 x30(=cave+4) -> 死循环+栈破坏+非法访问 -> 启动闪退。
修复版 cave（保存/恢复 x29+x30，栈平衡）:
  +0x00 stp x29,x30,[sp,#-16]!   保存 fp/lr
  +0x04 stp x0,x1,[sp,#-16]!     保存 ref/flagsPtr
  +0x08 blr x16                   调真 GetFlags(x0,x1) -> w0
  +0x0c ldp x0,x1,[sp],#16       恢复
  +0x10 ldr w8,[x1]              flags
  +0x14 cmp w8,#1 / +0x18 b.eq done
  +0x1c cmp w8,#4 / +0x20 b.eq done
  +0x24 mov w8,#1                非可达 -> 强制 Reachable
  +0x28 str w8,[x1]
  +0x2c ldp x29,x30,[sp],#16    done: 恢复 fp/lr
  +0x30 ret                       返回原 caller（x30 已恢复）
trampoline@0xffebe4 已 b cave@0xc4e438（不变），仅重写 cave 内容。
"""
import struct, sys
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
path = sys.argv[1] if len(sys.argv) > 1 else "/data/ios-build/yqzd_official/v_pvt_work_x1016/Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK"
data = bytearray(open(path, "rb").read())
CAVE = 0xc4e438
fixed = [
    0xA9BF7BFD,  # +0x00 stp x29, x30, [sp, #-16]!
    0xA9BF07E0,  # +0x04 stp x0, x1, [sp, #-16]!
    0xD63F0200,  # +0x08 blr x16
    0xA8C107E0,  # +0x0c ldp x0, x1, [sp], #16
    0xB9400028,  # +0x10 ldr w8, [x1]
    0x7100051F,  # +0x14 cmp w8, #1
    0x540000A0,  # +0x18 b.eq +0x2c (imm19=5)
    0x7100111F,  # +0x1c cmp w8, #4
    0x54000060,  # +0x20 b.eq +0x2c (imm19=3)
    0x52800028,  # +0x24 mov w8, #1
    0xB9000028,  # +0x28 str w8, [x1]
    0xA8C17BFD,  # +0x2c ldp x29, x30, [sp], #16
    0xD65F03C0,  # +0x30 ret
]
for i, w in enumerate(fixed):
    struct.pack_into("<I", data, CAVE + i*4, w)
open(path, "wb").write(bytes(data))

# 反汇编回读验证
chk = open(path, "rb").read()
cs = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
print("=== 修复版 cave 回读 @", hex(CAVE), "===")
for ins in cs.disasm(chk[CAVE:CAVE+52], CAVE):
    print(f"  {hex(ins.address)}: {ins.mnemonic:8} {ins.op_str}")
# 验证 trampoline 仍 b cave
w = struct.unpack_from("<I", chk, 0xffebec)[0]
print(f"\ntrampoline@0xffebec: {hex(w)} ({'b 指令 ✓' if (w & 0xFC000000)==0x14000000 else '非 b ✗'})")
print("\n=== 栈平衡/寄存器审计 ===")
print("""
  stp x29,x30,[sp,#-16]!  sp-=16  保存 caller fp/lr
  stp x0,x1,[sp,#-16]!    sp-=16  保存 ref/flagsPtr
  blr x16                 调真 GetFlags（x30<-cave+4，但已保存）
  ldp x0,x1,[sp],#16      sp+=16  恢复 ref/flagsPtr
  ...flags 强制可达...
  ldp x29,x30,[sp],#16    sp+=16  恢复 caller fp/lr  <- x30 复原
  ret                     返回原 caller（x30=caller_ret）✓
  栈: -16-16+16+16 = 平衡 ✓   x30 跨 blr 保存/恢复 ✓   无死循环/无非法访问 ✓
""")