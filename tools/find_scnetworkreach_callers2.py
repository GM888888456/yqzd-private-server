#!/usr/bin/env python3
"""SCNetworkReachability* 调用点定位（简化可靠版）：
未定义导入符号(N_UNDF)按 symtab 顺序 <-> __stubs 平行索引（dylib 常规布局）；
扫 __text 的 bl -> stub VA -> caller。再反汇编 caller 附近验证是否可达性检查。"""
import struct, sys
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
path = sys.argv[1] if len(sys.argv) > 1 else "/data/ios-build/yqzd_official/v_pvt_work_x1016/Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK"
data = open(path, "rb").read()
cs = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)

ncmds = struct.unpack_from("<I", data, 16)[0]
off = 32; sections = {}; symtab=symtab_size=strtab_off=nsyms=0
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
    elif cmd == 0x2:
        symtab, symtab_size, strtab_off, _, nsyms = struct.unpack_from("<IIIII", data, off+8)
    off += cmdsize

def sym_name(n):
    e = data.find(b"\0", strtab_off+n); return data[strtab_off+n:e].decode(errors="replace")

# 未定义导入符号（N_UNDF: n_sect==0 且 n_type 低4位为 0/1，非 STAB）按 symtab 顺序
undef = []  # (symtab_index, name)
for i in range(nsyms):
    eo = symtab + i*16
    n_strx, n_type, n_sect, n_desc = struct.unpack_from("<IBBH", data, eo)
    if n_sect == 0 and (n_type & 0x0F) == 0x01 and n_strx != 0:  # N_UNDF, external
        undef.append((i, sym_name(n_strx)))

stub_addr, stub_size, stub_off = sections.get(("__TEXT","__stubs"), (0,0,0))
n_stubs = stub_size // 4
text_addr, text_size, text_off = sections.get(("__TEXT","__text"), (0,0,0))

# stub[i] <-> undef[i]（平行）
stub_to_name = {}
for idx in range(min(n_stubs, len(undef))):
    stub_to_name[stub_addr + idx*4] = undef[idx][1]

targets = ["SCNetworkReachabilityGetFlags","SCNetworkReachabilityCreateWithName","SCNetworkReachabilityWithAddress",
           "SCNetworkReachabilityCreateWithAddress","SCNetworkReachabilityScheduleWithRunLoop","SCNetworkReachabilitySetCallback",
           "SCNetworkReachabilityUnscheduleFromRunLoop"]
stub_for = {}
for va, nm in stub_to_name.items():
    if nm in targets: stub_for.setdefault(nm, va)
print("=== stub 映射（未定义符号顺序） ===")
for nm, va in stub_for.items(): print(f"  {nm}: stub_va={hex(va)}")

# 扫 __text bl -> stub
text = data[text_off:text_off+text_size]
callers = {nm: [] for nm in targets}
for i in range(0, len(text)-4, 4):
    word = struct.unpack_from("<I", text, i)[0]
    if (word & 0xFC000000) != 0x94000000: continue
    imm26 = word & 0x03FFFFFF
    if imm26 & 0x02000000: imm26 -= 0x04000000
    tgt = text_addr + i + imm26*4
    for nm, va in stub_for.items():
        if tgt == va: callers[nm].append(text_addr + i)

print("\n=== 调用点 + 反汇编（caller 起 5 条指令） ===")
for nm in targets:
    if not callers[nm]: continue
    print(f"\n{nm}: {len(callers[nm])} 处")
    for c in callers[nm][:6]:
        fo = c - text_addr + text_off
        ins = list(cs.disasm(data[fo:fo+24], c))
        txt = " ; ".join(f"{x.mnemonic} {x.op_str}" for x in ins)
        print(f"  @{hex(c)}: {txt}")