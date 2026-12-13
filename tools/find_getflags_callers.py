#!/usr/bin/env python3
"""SCNetworkReachabilityGetFlags 调用点 + flag 位值定位（chained fixups，stripped symtab 适配）。
1) 在二进制里找符号名串 "SCNetworkReachabilityGetFlags\0"（imports 区）
2) 数它之前有多少个符号名串 -> la_symbol_ptr 序号（symbol bind 顺序）
3) stub_va = stub_addr + 序号*4（并扫邻近 ±4 容错 stub/la 计数差）
4) 扫 __text bl -> stub_va -> caller；反汇编 caller 读 reachable flag 测试立即数
"""
import struct, sys, re
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
path = sys.argv[1] if len(sys.argv) > 1 else "/data/ios-build/yqzd_official/v_pvt_work_x1016/Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK"
data = open(path, "rb").read()
cs = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)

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

stub_addr, stub_size, stub_off = sections.get(("__TEXT","__stubs"), (0,0,0))
text_addr, text_size, text_off = sections.get(("__TEXT","__text"), (0,0,0))
la = sections.get(("__DATA","__la_symbol_ptr"))

# 1) 找符号名串位置
name = b"SCNetworkReachabilityGetFlags\x00"
positions = []
i = data.find(name)
while i >= 0:
    positions.append(i); i = data.find(name, i+1)
print("SCNetworkReachabilityGetFlags 串位置:", [hex(p) for p in positions])

# 2) 数它之前的符号名串（imports 区：从某起点到该位置，匹配 [A-Za-z_][A-Za-z0-9_]*\0 且含常见前缀/驼峰）
#    用整个二进制中该位置之前的"符号样式串"计数会偏大；改为：在包含该串的连续 imports 区域内数
#    简化：取该串所在的可打印符号密集区，数其前的符号名个数
target_off = positions[0]
# imports 区大致范围：找该串附近（前后 200KB）的符号名串密度
win = data[max(0,target_off-300000):target_off]
sym_pat = re.compile(rb"[A-Za-z_][A-Za-z0-9_]{2,60}\x00")
# 只统计"像导入符号"的（含常见库前缀或驼峰且非纯变量）——粗略：数量级即可
names_before = len(sym_pat.findall(win))
print(f"该串前 300KB 内符号样式串数（近似 la 序号）: {names_before}")

# 3) stub_va 候选（序号*4，±6 容错）
la_idx_guess = names_before
cand_stubs = []
for d in range(-6, 7):
    idx = la_idx_guess + d
    if 0 <= idx*4 < stub_size:
        cand_stubs.append((idx, stub_addr + idx*4))

# 4) 扫 __text bl -> 候选 stub
text = data[text_off:text_off+text_size]
bl_targets = {}
for i in range(0, len(text)-4, 4):
    word = struct.unpack_from("<I", text, i)[0]
    if (word & 0xFC000000) != 0x94000000: continue
    imm26 = word & 0x03FFFFFF
    if imm26 & 0x02000000: imm26 -= 0x04000000
    tgt = text_addr + i + imm26*4
    bl_targets.setdefault(tgt, []).append(text_addr + i)

print("\n=== 候选 stub 的 caller ===")
for (idx, va) in cand_stubs:
    callers = bl_targets.get(va, [])
    if callers:
        print(f"stub_idx={idx} stub_va={hex(va)}: {len(callers)} caller -> {[hex(c) for c in callers[:6]]}")
        for c in callers[:3]:
            fo = c - text_addr + text_off
            ins = list(cs.disasm(data[fo:fo+32], c))
            print(f"   @{hex(c)}: " + " ; ".join(f"{x.mnemonic} {x.op_str}" for x in ins))