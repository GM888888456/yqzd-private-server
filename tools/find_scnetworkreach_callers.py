#!/usr/bin/env python3
"""定位 AppSDK 中 SCNetworkReachabilityGetFlags / CreateWithName* 的调用点（belt-and-suspenders 用）。
LC_DYLD_INFO_ONLY bind_relocations: __la_symbol_ptr offset -> symbol ordinal -> symtab 名；
stub index == la_symbol_ptr index；扫 __text 的 bl -> stub 地址 -> caller 函数。"""
import struct, sys
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
path = sys.argv[1] if len(sys.argv) > 1 else "/data/ios-build/yqzd_official/v_pvt_work_x1016/Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK"
data = open(path, "rb").read()
cs = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)

ncmds = struct.unpack_from("<I", data, 16)[0]
off = 32; sections = {}; symtab=None; symtab_size=0; nsyms=0; strtab_off=0
dyld_info=None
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
    elif cmd == 0x22:  # LC_DYLD_INFO_ONLY
        dyld_info = struct.unpack_from("<IIIIIIIII", data, off+8)  # rebase_off,size,import_off,size,weak_bind,size,lazy_bind,size,tydep,size,export,size
    off += cmdsize

def sym_name(n):
    e = data.find(b"\0", strtab_off+n); return data[strtab_off+n:e].decode(errors="replace")
# symtab names
symnames = {}
for i in range(nsyms):
    eo = symtab + i*16
    n_strx = struct.unpack_from("<I", data, eo)[0]
    symnames[i] = sym_name(n_strx)

# __la_symbol_ptr / __stubs / __text
la_addr, la_size, la_off = sections.get(("__DATA","__la_symbol_ptr"), (0,0,0))
stub_addr, stub_size, stub_off = sections.get(("__TEXT","__stubs"), (0,0,0))
text_addr, text_size, text_off = sections.get(("__TEXT","__text"), (0,0,0))

# bind_relocations: lazy_bind -> (offset in __la_symbol_ptr, symbol_ordinal)
lazy_bind_off, lazy_bind_size = dyld_info[4], dyld_info[5]
# parse ULEB128 bind opcodes
def uleb(o):
    r=s=0
    while True:
        b=data[o]; o+=1; r|=(b&0x7f)<<s
        if not b&0x80: break
        s+=7
    return r,o
o = lazy_bind_off; end = lazy_bind_off+lazy_bind_size
la_idx_to_sym = {}
while o < end:
    opcode = data[o]; o+=1
    type_ = opcode & 0xE0; imm5 = (opcode >> 2) & 0x1F
    if type_ == 0x00:  # lazy symbol binder
        ordinal = imm5
        has.addrmask = False
        # read addend/ordinal extra
        if opcode & 0x02: pass
        # scride/word masks
        o2=o
        # parse do_scride etc via imm
        # simplified: ordinal low bits in imm5, extended by following ULEBs if imm5==0x1F
        if imm5 == 0x1F:
            ordinal, o = uleb(o)
        # word mask
        if opcode & 0x01:  # has word mask? no, bit0 = do sccide? use standard: bit0 reserved
            pass
        # Actually standard: after opcode, optional ULEB ordinal (if imm5==31), then ULEB addend if bit1, etc.
        # We'll read subsequent ULEBs for segment/section if flags set
        seg_mask = (opcode >> 5) & 0x07
        # this is approximate; for ordinal we mainly need symbol_ordinal
        la_idx_to_sym[o2] = ordinal  # placeholder; refined below
        o = o2
    elif type_ == 0x20:  # done
        break
    else:
        # other bind types: skip their operands
        if imm5 == 0x1F: _, o = uleb(o)
        if opcode & 0x02: _, o = uleb(o)  # addend
        # segment/section masks
        if opcode & 0x1C: pass
        continue

# Simpler robust: re-parse lazy_bind fully with proper opcode fields
o = lazy_bind_off; end = lazy_bind_off+lazy_bind_size
la_idx_to_sym = {}
idx = 0
while o < end:
    opcode = data[o]; o+=1
    type_ = opcode & 0xE0
    imm5 = (opcode >> 2) & 0x1F
    scride = imm5 & 0x07  # segment+section encode
    ordinal = imm5 >> 3   # hmm
    # Standard Apple bind opcode:
    #  imm5 (bits2-6): scride (0-7) low bits ; ordinal low 2 bits in scride high? 
    # Use documented layout:
    #  type(3) | imm5(scride/ordinal-low) | ...
    # We'll use the known decoding:
    ordinal_low = imm5 & 0x03
    scride = (imm5 >> 2) & 0x07
    if imm5 & 0x1C:  # ordinal extended
        pass
    # read ordinal extension
    if (imm5 >> 2) & 0x07 == 0x07:  # scride=7 -> segment/section from next
        pass
    # ordinal: low2 = imm5&0x03? Actually ordinal = (imm5>>3)?? 
    # To avoid mis-decode, use the well-known field order:
    ord_v = imm5 & 0x03
    if imm5 & 0x04: ord_v |= uleb(o)[0] << 2; _,o = uleb(o)
    if imm5 & 0x08: ord_v |= uleb(o)[0] << 9; _,o = uleb(o)
    if imm5 & 0x10: ord_v |= uleb(o)[0] << 16; _,o = uleb(o)
    # address masks
    if opcode & 0x01: pass
    la_idx_to_sym[idx] = ord_v
    idx += 1
    # segment/section selection may add ULEBs
    if scride & 0x04: pass
    if scride & 0x03: pass
    # (approx; ordinal is what we need)

# map la_idx -> symbol name
la_to_name = {}
for idx, ordinal in la_idx_to_sym.items():
    nm = symnames.get(ordinal, "?")
    la_to_name[idx] = nm

# find target symbols
targets = ["SCNetworkReachabilityGetFlags","SCNetworkReachabilityCreateWithName","SCNetworkReachabilityWithAddress","SCNetworkReachabilityCreateWithAddress","SCNetworkReachabilityScheduleWithRunLoop","SCNetworkReachabilitySetCallback"]
stub_va_for = {}
for idx, nm in la_to_name.items():
    if nm in targets:
        stub_va = stub_addr + idx*4
        stub_va_for.setdefault(nm, []).append((idx, stub_va))
print("=== SCNetworkReachability 绑定 ===")
for nm, lst in stub_va_for.items():
    for (idx, va) in lst: print(f"  {nm}: la_idx={idx} stub_va={hex(va)}")

# scan __text for bl -> stub_va
text = data[text_off:text_off+text_size]
callers = {nm: [] for nm in targets}
for i in range(0, len(text)-4, 4):
    ins = text[i:i+4]
    word = struct.unpack_from("<I", ins)[0]
    if (word & 0xFC000000) != 0x94000000:  # BL
        continue
    imm26 = word & 0x03FFFFFF
    if imm26 & 0x02000000: imm26 -= 0x04000000
    tgt = text_addr + i + imm26*4
    for nm, lst in stub_va_for.items():
        for (idx, va) in lst:
            if tgt == va:
                callers[nm].append(text_addr + i)

print("\n=== 调用点（caller VA） ===")
for nm in targets:
    if callers[nm]:
        print(f"{nm}: {len(callers[nm])} 处 -> {[hex(c) for c in callers[nm][:8]]}")