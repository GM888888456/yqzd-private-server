#!/usr/bin/env python3
"""Mach-O ObjC 元数据解析 + 反汇编辅助（capstone）。
用法:
  objc_xref.py methods <bin> <Class>          # 列某类方法 IMP 地址
  objc_xref.py disasm <bin> <addr> <nbytes>   # 反汇编一段
  objc_xref.py findclass <bin> <name>         # 找类地址
"""
import struct, sys, subprocess

def load(path):
    d = open(path, "rb").read()
    return d

def macho_sections(d):
    magic, = struct.unpack_from("<I", d, 0)
    le = "<"
    if magic in (0xfeedfacf,):
        ncmds, = struct.unpack_from("<I", d, 16)
        off = 32
        segs = []
        for _ in range(ncmds):
            cmd, cmdsize = struct.unpack_from("<II", d, off)
            if cmd == 0x19:  # LC_SEGMENT_64
                segname = d[off+8:off+24].rstrip(b"\0").decode()
                vmaddr, vmsize, fileoff, filesize = struct.unpack_from("<QQQQ", d, off+24)
                nsects, = struct.unpack_from("<I", d, off+64)
                soff = off + 72
                for i in range(nsects):
                    s = soff + i*80
                    sname = d[s:s+16].rstrip(b"\0").decode()
                    sectaddr, sectsize = struct.unpack_from("<QQ", d, s+32)
                    soff2, = struct.unpack_from("<I", d, s+48)
                    segs.append((segname, sname, sectaddr, sectsize, soff2))
            off += cmdsize
        return segs
    raise ValueError("not 64bit macho")

def va_to_off(segs, va):
    for segname, sname, sectaddr, sectsize, soff in segs:
        if sectaddr <= va < sectaddr + sectsize:
            return soff + (va - sectaddr)
    return None

def off_to_va(segs, off):
    for segname, sname, sectaddr, sectsize, soff in segs:
        if soff <= off < soff + sectsize:
            return sectaddr + (off - soff)
    return None

def cstrings_at(d, segs, va, maxlen=120):
    o = va_to_off(segs, va)
    if o is None: return None
    end = d.find(b"\0", o)
    if end < 0: return None
    s = d[o:end]
    try: return s.decode("utf-8")
    except: return repr(s[:maxlen])

def find_class_ro(d, segs, name):
    """在 __objc_classlist / classrefs 里找类名地址；返回 (classaddr,)"""
    # 简化：在 __TEXT __cstring / __objc 段里直接搜 name 的引用不现实；
    # 用 __objc_classrefs: 每个条目指向 class（chained fixups 时是 0）。
    # 更通用：解析 class list，读每个 class 的 name 指针比对。
    for segname, sname, sectaddr, sectsize, soff in segs:
        if sname == "__objc_classlist":
            n = sectsize // 8
            for i in range(n):
                p, = struct.unpack_from("<Q", d, soff + i*8)
                if p == 0: continue
                # class_t: isa(8) + name ptr(8) at class+8? Actually: isa, superclass, cache, ... name at offset 16? 64-bit: isa 0, superclass 8, cache 16, ... name at 24?
                co = va_to_off(segs, p)
                if co is None: continue
                # objc class: isa(8) superclass(8) cache(16) bits... name is at offset 24? Let's scan first 40 bytes for a pointer to a cstring equal to name
                for k in range(0, 48, 8):
                    np, = struct.unpack_from("<Q", d, co + k)
                    s = cstrings_at(d, segs, np)
                    if s == name:
                        return p
    return None

def class_methods(d, segs, cls_va):
    co = va_to_off(segs, cls_va)
    if co is None: return []
    # read pointers from class struct; method list pointer somewhere in first 64 bytes
    out = []
    for k in range(0, 72, 8):
        p, = struct.unpack_from("<Q", d, co + k)
        if not p: continue
        # method list? try parse
        mo = va_to_off(segs, p)
        if mo is None: continue
        try:
            cnt, = struct.unpack_from("<I", d, mo + 4)
            if cnt == 0 or cnt > 500: continue
            lists = []
            for i in range(cnt):
                eoff = mo + 8 + i*24
                namep, typesp, impp = struct.unpack_from("<QQQ", d, eoff)
                nm = cstrings_at(d, segs, namep)
                lists.append((nm, impp))
            out.append((k, lists))
        except Exception:
            pass
    return out

def disasm(d, segs, va, nbytes):
    o = va_to_off(segs, va)
    if o is None:
        return [f"?? {va:#x} not mapped"]
    from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
    md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
    res = []
    for ins in md.disasm(d[o:o+nbytes], va):
        res.append(f"{ins.address:#x}: {ins.mnemonic} {ins.op_str}")
    return res

if __name__ == "__main__":
    bin_path = sys.argv[2]
    d = load(bin_path)
    segs = macho_sections(d)
    cmd = sys.argv[1]
    if cmd == "methods":
        cls = find_class_ro(d, segs, sys.argv[3])
        print(f"class {sys.argv[3]} @ {cls:#x}" if cls else "not found")
        if cls:
            for k, ms in class_methods(d, segs, cls):
                for nm, imp in ms:
                    print(f"  {nm}  imp={imp:#x}")
    elif cmd == "disasm":
        va = int(sys.argv[3], 16)
        n = int(sys.argv[4]) if len(sys.argv) > 4 else 0x200
        for line in disasm(d, segs, va, n):
            print(line)
    elif cmd == "findclass":
        cls = find_class_ro(d, segs, sys.argv[3])
        print(f"{cls:#x}" if cls else "not found")