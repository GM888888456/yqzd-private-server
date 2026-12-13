#!/usr/bin/env python3
"""Patch the b17 private-server IPA's native login Blocks for arm64 ASLR.

The b17 crash report shows _Block_copy reading FAR=0x15cb978. The previous
patch embedded image-relative VAs (0x15cb970 and 0x0cbe47c/0x0cbe5cc/0x0cbe6fc)
as absolute pointers. This patch replaces those MOVZ/MOVK pairs with ADRP+ADD,
which produces slide-correct runtime addresses without a fixed ASLR base.

Usage: python3 tools/patch_build18.py /path/to/Payload/mousegame-mobile.app
"""
from __future__ import annotations
import plistlib
import struct
import sys
from pathlib import Path

APP = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("Payload/mousegame-mobile.app")
BIN = APP / "Frameworks/AppSDK.framework/AppSDK"
PLIST = APP / "Info.plist"
EXPECTED_UUID = "7d109872-7f16-38ed-98fb-791c5e964f89"

# Verified b17 Mach-O VM addresses. __TEXT vmaddr/fileoff are both zero,
# so ADRP+ADD yields ASLR_slide + target_VM_address at runtime.
GATE = 0x5E5E8
CAVE = 0xCBE1E8
BLOCK_DESC = 0x15CB970
BLOCKS = {
    "login":  {"invoke_slot": 0xCBE3B0, "target": 0xCBE47C, "old": (0xD29C8F8C, 0xF2A0196C)},
    "cancel": {"invoke_slot": 0xCBE3CC, "target": 0xCBE5CC, "old": (0xD29CB98C, 0xF2A0196C)},
    "task":   {"invoke_slot": 0xCBE3E4, "target": 0xCBE6FC, "old": (0xD29CDF8C, 0xF2A0196C)},
}
DESC_SLOT = 0xCBE39C
DESC_OLD = (0xD2972E0B, 0xF2A02B8B)


def u32(data: bytes, off: int) -> int:
    return struct.unpack_from("<I", data, off)[0]


def p32(buf: bytearray, off: int, value: int) -> None:
    struct.pack_into("<I", buf, off, value & 0xFFFFFFFF)


def adrp(rd: int, pc: int, target: int) -> int:
    delta = ((target & ~0xFFF) - (pc & ~0xFFF)) >> 12
    if not -(1 << 20) <= delta < (1 << 20):
        raise ValueError(f"ADRP target out of range: pc={pc:#x} target={target:#x}")
    imm = delta & 0x1FFFFF
    return 0x90000000 | ((imm & 3) << 29) | (((imm >> 2) & 0x7FFFF) << 5) | rd


def add_imm(rd: int, rn: int, imm: int) -> int:
    if not 0 <= imm <= 0xFFF:
        raise ValueError(f"ADD immediate out of range: {imm:#x}")
    return 0x91000000 | (imm << 10) | (rn << 5) | rd


def decode_adrp_target(insn: int, pc: int) -> tuple[int, int]:
    if insn & 0x9F000000 != 0x90000000:
        raise ValueError(f"not ADRP: {insn:#010x}")
    rd = insn & 31
    imm = (((insn >> 5) & 0x7FFFF) << 2) | ((insn >> 29) & 3)
    if imm & (1 << 20):
        imm -= 1 << 21
    return (pc & ~0xFFF) + (imm << 12), rd


def decode_add(insn: int) -> tuple[int, int, int]:
    if insn & 0xFFC00000 != 0x91000000 or ((insn >> 22) & 1):
        raise ValueError(f"not unshifted ADD (immediate): {insn:#010x}")
    return insn & 31, (insn >> 5) & 31, (insn >> 10) & 0xFFF


def parse_macho(data: bytes):
    if len(data) < 32 or u32(data, 0) != 0xFEEDFACF:
        raise ValueError("AppSDK is not a thin little-endian 64-bit Mach-O")
    cputype, _sub, _ft, ncmds, _sizeofcmds, _flags, _reserved = struct.unpack_from("<iiIIIII", data, 4)
    if cputype != 0x0100000C:
        raise ValueError(f"expected arm64 Mach-O, got cputype={cputype:#x}")
    pos, uuid, text_seg, data_const = 32, None, None, None
    for _ in range(ncmds):
        cmd, cmdsize = struct.unpack_from("<II", data, pos)
        if cmd == 0x1B:  # LC_UUID
            raw = data[pos + 8:pos + 24]
            uuid = f"{raw[0:4].hex()}-{raw[4:6].hex()}-{raw[6:8].hex()}-{raw[8:10].hex()}-{raw[10:16].hex()}"
        elif cmd == 0x19:  # LC_SEGMENT_64
            segname = data[pos + 8:pos + 24].split(bytes([0]), 1)[0].decode("ascii")
            vmaddr, vmsize, fileoff, filesize = struct.unpack_from("<QQQQ", data, pos + 24)
            nsects = struct.unpack_from("<I", data, pos + 64)[0]
            if segname == "__TEXT":
                text_seg = (vmaddr, vmsize, fileoff, filesize)
            if segname == "__DATA":
                secpos = pos + 72
                for _j in range(nsects):
                    sect = data[secpos:secpos + 16].split(bytes([0]), 1)[0].decode("ascii")
                    addr, size = struct.unpack_from("<QQ", data, secpos + 32)
                    if sect == "__const":
                        data_const = (addr, size)
                    secpos += 80
        if cmdsize < 8:
            raise ValueError("malformed Mach-O load command")
        pos += cmdsize
    if uuid is None or text_seg is None or data_const is None:
        raise ValueError("missing LC_UUID, __TEXT, or __DATA,__const")
    if text_seg[0] != 0 or text_seg[2] != 0:
        raise ValueError(f"unexpected __TEXT layout: {text_seg}")
    return uuid, text_seg, data_const


def patch_pair(buf: bytearray, slot: int, target: int, expected_old: tuple[int, int], label: str) -> None:
    reg = 11 if label == "descriptor" else 12
    old = (u32(buf, slot), u32(buf, slot + 4))
    new = (adrp(reg, slot, target), add_imm(reg, reg, target & 0xFFF))
    if old == expected_old:
        p32(buf, slot, new[0])
        p32(buf, slot + 4, new[1])
        print(f"[PATCH] {label}: {slot:#x} -> ADRP+ADD target {target:#x}")
    elif old == new:
        print(f"[SKIP]  {label}: already slide-relative")
    else:
        raise ValueError(f"unexpected {label} instruction pair at {slot:#x}: {old[0]:#010x} {old[1]:#010x}")
    page, rd = decode_adrp_target(u32(buf, slot), slot)
    add_rd, rn, lo = decode_add(u32(buf, slot + 4))
    if (rd, add_rd, rn, page + lo) != (reg, reg, reg, target):
        raise AssertionError(f"{label} ADRP+ADD verification failed")


def main() -> None:
    if not BIN.is_file() or not PLIST.is_file():
        raise SystemExit(f"App bundle not found: {APP}")
    raw = bytearray(BIN.read_bytes())
    uuid, text_seg, const_sec = parse_macho(raw)
    if uuid != EXPECTED_UUID:
        raise ValueError(f"wrong AppSDK build UUID: {uuid}; expected b17 {EXPECTED_UUID}")
    if not (const_sec[0] <= BLOCK_DESC and BLOCK_DESC + 48 <= const_sec[0] + const_sec[1]):
        raise ValueError("BLOCK_DESC is not inside AppSDK __DATA,__const")
    desc = struct.unpack_from("<QQQQQQ", raw, BLOCK_DESC)
    if desc[0] != 0 or desc[1] != 0x28 or not desc[2] or not desc[3] or not desc[4]:
        raise ValueError(f"unexpected Block descriptor contents: {desc}")
    branch = u32(raw, GATE)
    if branch & 0xFC000000 != 0x14000000:
        raise ValueError(f"unexpected login gate instruction: {branch:#010x}")
    imm26 = branch & 0x03FFFFFF
    if imm26 & (1 << 25):
        imm26 -= 1 << 26
    if GATE + imm26 * 4 != CAVE:
        raise ValueError(f"login gate does not target cave: {GATE + imm26 * 4:#x}")

    patch_pair(raw, DESC_SLOT, BLOCK_DESC, DESC_OLD, "descriptor")
    for name, spec in BLOCKS.items():
        patch_pair(raw, spec["invoke_slot"], spec["target"], spec["old"], f"{name} invoke")
    BIN.write_bytes(raw)

    with PLIST.open("rb") as f:
        plist = plistlib.load(f)
    if plist.get("CFBundleIdentifier") != "com.hortor.yqzd.pvt":
        raise ValueError("unexpected bundle identifier")
    version = str(plist.get("CFBundleVersion", ""))
    if version not in {"17", "18"}:
        raise ValueError(f"expected b17/b18 bundle version, got {version!r}")
    plist["CFBundleVersion"] = "18"
    with PLIST.open("wb") as f:
        plistlib.dump(plist, f, fmt=plistlib.FMT_BINARY, sort_keys=False)
    print(f"[OK] AppSDK UUID={uuid}; __TEXT vmaddr/fileoff=0; BLOCK_DESC={BLOCK_DESC:#x} in __DATA,__const")
    print("[OK] descriptor + login/cancel/task invoke pointers are ASLR-safe; CFBundleVersion=18")


if __name__ == "__main__":
    main()
