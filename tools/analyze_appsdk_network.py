#!/usr/bin/env python3
"""分析 AppSDK 的网络可达性门：
1) SCNetworkReachability* 导入符号（symtab）
2) 调用 SCNetworkReachabilityGetFlags / CreateWithName 的 AppSDK 函数（bl -> stub -> symbol）
3) 网络/可达性相关 ObjC 类 + 方法
4) 弹窗文本引用点
"""
import struct, sys
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN

path = sys.argv[1] if len(sys.argv) > 1 else "/data/ios-build/yqzd_official/v_pvt_work_x1016/Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK"
data = open(path, "rb").read()
cs = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)

# ---- sections ----
ncmds = struct.unpack_from("<I", data, 16)[0]
off = 32; sections = {}; symtab=None; symtab_size=0; dysymtab=None
for _ in range(ncmds):
    cmd, cmdsize = struct.unpack_from("<II", data, off)
    if cmd == 0x19:
        sname = data[off+8:off+24].split(b"\0")[0].decode()
        vmaddr, vmsize, fileoff, filesize = struct.unpack_from("<QQQQ", data, off+24)
        nsect = struct.unpack_from("<I", data, off+64)[0]
        so = off + 72
        for _ in range(nsect):
            sn = data[so:so+16].split(b"\0")[0].decode()
            addr, size = struct.unpack_from("<QQ", data, so+32)
            soff = struct.unpack_from("<I", data, so+48)[0]
            sections[(sname, sn)] = (addr, size, soff)
            so += 80
    elif cmd == 0x2:  # SYMTAB
        symtab, symtab_size, strx, strsize, nsyms = struct.unpack_from("<IIIII", data, off+8)
    elif cmd == 0xB:  # SYMTAB64
        symtab, symtab_size, strx, strsize, nsyms = struct.unpack_from("<IIIII", data, off+8)
    off += cmdsize

strtab_off = sections.get(("__LINKEDIT","symtab"), None)
# strtab section
linkedit_str = None
for (sg,sn),(addr,size,soff) in sections.items():
    if sn == "symtab" or (sg=="__LINKEDIT"):
        pass
# find strtab via symtab command string table offset
# re-parse to get strtab offset from symtab command
off=32
for _ in range(ncmds):
    cmd, cmdsize = struct.unpack_from("<II", data, off)
    if cmd in (0x2,0xB):
        symtab, symtab_size, strx, strsize, nsyms = struct.unpack_from("<IIIII", data, off+8)
        # strtab is in __LINKEDIT; find its file offset via segment
        break
    off += cmdsize
# locate strtab section
strtab = None
for (sg,sn),(addr,size,soff) in sections.items():
    if sn == "__strtab" or (sg=="__LINKEDIT" and sn==""):
        pass
# simpler: strtab offset = strx is index into... actually for symtab, strtab follows symtab in __LINKEDIT
# We'll read symbol names via the string table whose offset we get from the LC_SYMTAB (strx is offset within strtab? no)
# Use: strtab file offset = symtab_file_off + symtab_size (typically adjacent)
strtab_off = symtab + symtab_size
def sym_name(n):
    end = data.find(b"\0", strtab_off + n)
    return data[strtab_off+n:end].decode(errors="replace")

# ---- 1) SCNetworkReachability imported symbols ----
print("=== SCNetworkReachability / network 相关导入符号 ===")
syms = {}
for i in range(nsyms):
    eo = symtab + i*24  # nlist_64: n_strx(4) n_type(1) n_sect(1) n_desc(2) n_value(8) = 16? actually 16 bytes
    # nlist_64 is 16 bytes: n_strx,u8 n_type,u8 n_sect,u8 n_desc,u16 n_value,u64
    eo = symtab + i*16
    n_strx, n_type, n_sect, n_desc = struct.unpack_from("<IBBH", data, eo)
    n_value = struct.unpack_from("<Q", data, eo+8)[0]
    nm = sym_name(n_strx)
    if nm and ("SCNetworkReachability" in nm or "CTTelephonyNetworkInfo" in nm or "currentRadioAccess" in nm):
        syms[nm] = (i, n_value, n_type, n_sect)
        print(f"  [{i}] {nm}  value={hex(n_value)} type={hex(n_type)} sect={n_sect}")

# ---- 2) find symbol stubs for these + bl callers ----
# __stubs section: each stub = 4-byte bl to a __puts_section-like lazy pointer; map via order
stub_addr, stub_size, stub_off = sections.get(("__TEXT","__stubs"), (0,0,0))
n_stubs = stub_size // 4
# lazy symbol pointer table
lsp = sections.get(("__DATA","__lazy_symbol_pointer"))
lsp = sections.get(("__DATA","__lazy_symbol_pointer"))
# build stub_index -> symbol via lazy_symbol_pointer order (approx: stubs correspond to lazy pointers in order)
print("\n=== __stubs 数量:", n_stubs, " lazy_symbol_pointer:", (lsp[1]//8 if lsp else 0))

# map: for each stub i, the lazy pointer i references symtab index
stub_to_sym = {}
if lsp:
    lsp_addr_, lsp_size_, lsp_off_ = lsp
    for k in range(lsp_size_//8):
        ptr_va = struct.unpack_from("<Q", data, lsp_off_ + k*8)[0]
        # ptr_va points into __DATA,__la_symbol_ptr; the symbol index is encoded in the pointer's high bits? 
        # For our purpose, match stub order: stub k <-> lazy pointer k
        if k < n_stubs:
            stub_to_sym[k] = k  # placeholder
# Resolve stub -> symbol name by reading the lazy pointer target's associated symbol is complex;
# instead disassemble each stub's bl target and cross-ref symtab via nlist value won't match (imported).
# Simpler: find bl callers of GetFlags stub by locating GetFlags in symtab and its stub via __stubs order is unreliable.
# Fallback: scan __text for bl, resolve target stub, map stub->lazy symbol->symtab index via got.

# ---- 3) ObjC 网络/可达性类 + 方法 ----
print("\n=== 网络/可达性相关 ObjC 类名 ===")
cls_names = set()
for (sg,sn),(addr,size,soff) in sections.items():
    if sn in ("__objc_classname","__cstring","__ustring") or "name" in sn:
        blob = data[soff:soff+size]
        for m in __import__("re").finditer(rb"[A-Za-z_][A-Za-z0-9_]{3,60}\x00", blob):
            s = m.group()[:-1].decode(errors="replace")
            if any(x in s for x in ["Reachab","NetworkReach","AFNetwork","HSDK","NetworkStatus","Connectivity","NetWork","Reachabl"]):
                cls_names.add(s)
for c in sorted(cls_names): print("  ", c)

# ---- 4) 弹窗文本 ----
print("\n=== 弹窗/网络文本引用 ===")
for pat in [b"\xe6\x9c\xaa\xe6\x8e\xa5\xe5\x85\xa5\xe4\xba\x92\xe8\x81\x94\xe7\xbd\x91",  # 未接入互联网
            b"wifi", b"\xe8\x8f\x9c\xe7\xaa\x9d"]:  # 蜂窝
    i = data.find(pat)
    if i>=0:
        # find VA
        va=None
        for (sg,sn),(addr,size,soff) in sections.items():
            if soff and soff<=i<soff+size: va=addr+(i-soff); break
        print(f"  text @{hex(i)} va={hex(va) if va else '?'}: {data[i:i+40]}")