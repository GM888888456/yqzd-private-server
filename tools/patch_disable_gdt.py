#!/usr/bin/env python3
"""禁用 GDT 广点通广告 SDK 启动（build 4 闪退修复）。
.ips 崩溃链: +[AppSDK registInitCallBack:] -> -[HTLogUtils didFinishLaunching] -> +[GDTAction start]
  -> +[GDTAction logAction:] -> +[GDTActionMgr reportActionToServer:] -> ... -> -[GDTActionRSAHelper encrypt:]
  -> SecKeyGetBlockSize -> _SecKeyCheck raise NSException(无效 secretKey) -> 未捕获 -> abort。
GDT 是广告/统计 SDK 非游戏必需；build 1/v7 被弹窗挡住没走到 GDT init，build 3 修弹窗后 exposed。
最简禁用: patch +[GDTAction start] imp 首指令 -> ret（整条链入口短路，不再调 RSA encrypt）。
定位: GDTAction 类 struct(name@+56) -> meths@+64 -> method list(24B 绝对条目) -> "start" imp。
"""
import struct, sys
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
path = sys.argv[1] if len(sys.argv) > 1 else "/data/ios-build/yqzd_official/v_pvt_work_x1016/Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK"
data = bytearray(open(path, "rb").read())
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
def va2off(va):
    for (sg,sn),(addr,size,soff) in sections.items():
        if addr and addr <= va < addr+size: return soff + (va-addr)
    return None
def off2va(o):
    for (sg,sn),(addr,size,soff) in sections.items():
        if soff is not None and soff <= o < soff+size: return addr + (o-soff)
    return None

# 找 GDTAction 类 -> 方法列表 -> start imp（校验方法列表含多个 GDTAction 方法，排除误匹配）
i = data.find(b"GDTAction\x00"); cls_va = off2va(i)
best = None
for j in range(0, len(data)-8, 8):
    if struct.unpack_from("<Q", data, j)[0] != cls_va: continue
    base = j - 56
    bva = off2va(base)
    if bva is None: continue
    mp = va2off(bva + 64)
    if mp is None: continue
    meths_va = struct.unpack_from("<Q", data, mp)[0]
    mlo = va2off(meths_va)
    if mlo is None: continue
    entsize, count = struct.unpack_from("<II", data, mlo)
    if entsize != 24 or count < 1 or count > 200: continue
    eo = mlo + 8; methods = {}
    for _ in range(count):
        nva, tva, iva = struct.unpack_from("<QQQ", data, eo); eo += 24
        no = va2off(nva)
        if no is None: continue
        nm = data[no:no+40].split(b"\0")[0].decode(errors="replace")
        methods[nm] = iva
    # 选含 start 且方法数合理（GDTAction 应有多个方法）的
    if "start" in methods and (best is None or count > best[1]):
        best = (methods, count, base)
if not best:
    print("[FAIL] 未定位 GDTAction.start"); sys.exit(1)
methods, count, base = best
print(f"GDTAction 类 base={hex(base)} 方法数={count}")
print(f"  方法列表: {sorted(methods.keys())}")
start_imp = methods["start"]
start_off = va2off(start_imp)
print(f"  +[GDTAction start] imp VA={hex(start_imp)} off={hex(start_off)}")
cur = bytes(data[start_off:start_off+12])
print(f"  当前字节: {cur.hex(' ')}")
print(f"  当前反汇编: " + "; ".join(f"{x.mnemonic} {x.op_str}" for x in cs.disasm(cur, start_imp)))

# patch 首指令 -> ret (0xD65F03C0)
RET = 0xD65F03C0
struct.pack_into("<I", data, start_off, RET)
open(path, "wb").write(bytes(data))

# 回读验证
chk = open(path, "rb").read()
w = struct.unpack_from("<I", chk, start_off)[0]
ins = list(cs.disasm(chk[start_off:start_off+8], start_imp))
print(f"\n=== patch 回读 @ {hex(start_off)} ===")
print(f"  word={hex(w)} ({'ret ✓' if w==RET else 'FAIL'})")
print(f"  反汇编: {ins[0].mnemonic} {ins[0].op_str}")
assert w == RET, "patch 失败"
print("\n+[GDTAction start] -> ret：GDT 启动链入口短路，不再触达 GDTActionRSAHelper encrypt: / SecKeyGetBlockSize / _SecKeyCheck -> 闪退消除")