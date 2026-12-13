#!/usr/bin/env python3
"""定位 HTAFNetworkReachabilityManager 类 struct -> 方法列表 -> 三个 gating 方法 imp。
class64 布局（v7_report 实证）: name@+56(0x38), meths@+64(0x40)。
步骤: 找类名字符串 VA -> 找指向它的 8 字节指针 P(偏移 X) -> class base=X-56 ->
      methods VA = *(base+64) -> 解析 method list(绝对 24 字节条目) -> imp。"""
import struct, sys
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN

path = sys.argv[1] if len(sys.argv) > 1 else "/data/ios-build/yqzd_official/v_pvt_work_x1016/Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK"
data = open(path, "rb").read()
cs = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)

magic = struct.unpack_from("<I", data, 0)[0]
ncmds = struct.unpack_from("<I", data, 16)[0]
off = 32; sections = []
for _ in range(ncmds):
    cmd, cmdsize = struct.unpack_from("<II", data, off)
    if cmd == 0x19:
        vmaddr, vmsize, fileoff, filesize = struct.unpack_from("<QQQQ", data, off+24)
        nsect = struct.unpack_from("<I", data, off+64)[0]
        so = off + 72
        for _ in range(nsect):
            sname = data[so:so+16].split(b"\0")[0].decode()
            addr, size = struct.unpack_from("<QQ", data, so+32)
            soff = struct.unpack_from("<I", data, so+48)[0]
            sections.append((sname, addr, size, soff)); so += 80
    off += cmdsize

def va_to_off(va):
    for sname, addr, size, soff in sections:
        if addr and addr <= va < addr+size: return soff + (va-addr)
    return None
def off_to_va(o):
    for sname, addr, size, soff in sections:
        if soff is not None and soff <= o < soff+size: return addr + (o-soff)
    return None

# 1) 类名字符串 VA
cls_name = b"HTAFNetworkReachabilityManager\x00"
i = data.find(cls_name); cls_va = off_to_va(i) if i >= 0 else None
print("类名字符串 VA:", hex(cls_va) if cls_va else None, "@off", hex(i))

# 2) 找指向类名 VA 的指针（class struct 的 name 字段）
cls_bases = []
for j in range(0, len(data)-8, 8):
    v = struct.unpack_from("<Q", data, j)[0]
    if v == cls_va:
        base = j - 56  # name@+56
        if base >= 0:
            bva = off_to_va(base)
            cls_bases.append((j, base, bva))
print("指向类名的指针（class name 字段候选）:", [(hex(x), hex(b) if b else None) for x,b,_ in cls_bases][:6])

# 3) 对每个候选 class base，读 meths@+64，解析 method list
targets = {b"isReachable":None, b"networkReachabilityStatus":None, b"startMonitoring":None,
           b"isReachableViaWWAN":None, b"isReachableViaWiFi":None}
found = {}
for ptr_off, base_off, base_va in cls_bases:
    if base_va is None: continue
    meths_ptr_off = va_to_off(base_va + 64)
    if meths_ptr_off is None: continue
    meths_va = struct.unpack_from("<Q", data, meths_ptr_off)[0]
    ml_off = va_to_off(meths_va)
    if ml_off is None: continue
    # method_list: uint32 entsize (通常24=绝对), uint32 count
    entsize, count = struct.unpack_from("<II", data, ml_off)
    if entsize not in (24,): continue
    eo = ml_off + 8
    for _ in range(count):
        name_va, types_va, imp_va = struct.unpack_from("<QQQ", data, eo); eo += 24
        no = va_to_off(name_va)
        if no is None: continue
        nm = data[no:no+32].split(b"\0")[0]
        if nm in targets:
            io = va_to_off(imp_va)
            if io is not None:
                found[nm.decode()] = (imp_va, io)

print("\n=== HTAFNetworkReachabilityManager 方法 imp ===")
for nm in ["isReachable","isReachableViaWWAN","isReachableViaWiFi","networkReachabilityStatus","startMonitoring"]:
    if nm in found:
        imp_va, io = found[nm]
        cur = data[io:io+24]
        dis = "; ".join(f"{x.mnemonic} {x.op_str}" for x in cs.disasm(cur, imp_va))
        print(f"{nm}: imp VA={hex(imp_va)} off={hex(io)}")
        print(f"   bytes: {cur.hex(' ')}")
        print(f"   disasm: {dis[:200]}")
    else:
        print(f"{nm}: NOT FOUND in this class's method list")