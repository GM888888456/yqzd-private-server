#!/usr/bin/env python3
"""定位 AppSDK.framework 里 HTAFNetworkReachabilityManager 的 gating 方法 imp 偏移。
方法（v7_report.md 实证）: isReachable / networkReachabilityStatus / startMonitoring。
原理: ObjC method list 为 24 字节绝对条目 (name8/types8/imp8)；name 指向 __objc_methname 字符串。
搜索指向方法名字符串 VA 的 8 字节条目 -> 取第三字段 imp VA -> 转文件偏移。"""
import struct, sys

path = sys.argv[1] if len(sys.argv) > 1 else "/data/ios-build/yqzd_official/v_pvt_work_x1016/Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK"
data = open(path, "rb").read()

# --- 解析 mach_header_64 + load commands，收集 (seg,sect) name/vmaddr/size/offset ---
magic = struct.unpack_from("<I", data, 0)[0]
assert magic == 0xFEEDFACF, hex(magic)
ncmds = struct.unpack_from("<I", data, 16)[0]
off = 32
sections = []  # (segname, sectname, vmaddr, size, offset)
for _ in range(ncmds):
    cmd, cmdsize = struct.unpack_from("<II", data, off)
    if cmd == 0x19:  # SEGMENT_COMMAND64
        segname = data[off+8:off+24].split(b"\0")[0].decode()
        vmaddr, vmsize, fileoff, filesize = struct.unpack_from("<QQQQ", data, off+24)
        nsect = struct.unpack_from("<I", data, off+64)[0]
        so = off + 72
        for _ in range(nsect):
            sname = data[so:so+16].split(b"\0")[0].decode()
            seg = data[so+16:so+32].split(b"\0")[0].decode()
            addr, size = struct.unpack_from("<QQ", data, so+32)
            soff = struct.unpack_from("<I", data, so+48)[0]
            sections.append((seg, sname, addr, size, soff))
            so += 80
    off += cmdsize

def va_to_off(va):
    for seg, sname, addr, size, soff in sections:
        if addr and addr <= va < addr + size:
            return soff + (va - addr)
    return None

def off_to_va(o):
    for seg, sname, addr, size, soff in sections:
        if soff <= o < soff + size:
            return addr + (o - soff)
    return None

# --- 找方法名字符串 VA ---
targets = ["isReachable", "networkReachabilityStatus", "startMonitoring"]
name_va = {}
for t in targets:
    tb = t.encode() + b"\0"
    i = data.find(tb)
    while i >= 0:
        va = off_to_va(i)
        if va: name_va[t] = va; break
        i = data.find(tb, i + 1)
print("方法名字符串 VA:", {k: hex(v) for k, v in name_va.items()})

# --- 扫描绝对 method list 条目 (name8, types8, imp8)，name==字符串VA ---
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
cs = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
results = {}
for seg, sname, addr, size, soff in sections:
    if not addr: continue
    blob = data[soff:soff+size]
    for j in range(0, len(blob) - 24 + 1, 8):
        name, types, imp = struct.unpack_from("<QQQ", blob, j)
        for t, nva in name_va.items():
            if name == nva and imp:
                io = va_to_off(imp)
                if io is not None:
                    results.setdefault(t, []).append((imp, io))
print()
for t in targets:
    print(f"=== {t} ===")
    seen = set()
    for imp, io in results.get(t, []):
        if io in seen: continue
        seen.add(io)
        cur = data[io:io+16]
        disasm = "; ".join(f"{i.mnemonic} {i.op_str}" for i in cs.disasm(cur, imp))
        print(f"  imp VA={hex(imp)} file_off={hex(io)} bytes={cur.hex(' ')}")
        print(f"    disasm: {disasm}")