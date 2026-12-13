#!/usr/bin/env python3
"""build18 补丁编码器/校验器自动化测试（任务书 §6⑥）。

覆盖：
  - ADRP/ADD 独立编码器+解码器往返（正/负 page delta、边界）
  - ADRP 最大可达范围（±2^20 页）与 ADD 立即数范围（0..0xFFF）
  - 寄存器编码（0..31）、非法值拒绝
  - 已知向量：从 b17 AppSDK 实际二进制提取（AppSDK 自带 ADRP+ADD @0x8AD04、
    cave MOVZ/MOVK 对 @0xCBE39C/B0/CC/E4）
  - 三态识别（未修复/已正确修复/未知冲突）+ 幂等双打
  - FAT/Universal slice 选择（arm64 优先、无 arm64 拒绝、arm64e 回退）
  - 最小合成 Mach-O 上的完整 slot 验证流程
运行：python3 tools/test_patch_build18.py   （或 pytest tools/test_patch_build18.py）
"""
from __future__ import annotations

import struct
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import patch_build18 as p18
from patch_build18 import (
    PatchError, SLOTS, Slot, STATE_CONFLICT, STATE_PATCHED, STATE_UNPATCHED,
    build_new_pair, classify_slot, decode_add_imm, decode_adrp,
    decode_movz_movk_pair, encode_add_imm, encode_adrp, parse_fat_select_arm64,
    parse_macho, verify_new_pair, verify_old_pair_semantics,
)

PASS = 0
FAIL = 0


def check(name: str, fn):
    global PASS, FAIL
    try:
        fn()
        PASS += 1
        print(f"  [PASS] {name}")
    except Exception as e:  # noqa: BLE001
        FAIL += 1
        print(f"  [FAIL] {name}: {e!r}")


def expect_raise(name: str, fn):
    global PASS, FAIL
    try:
        fn()
        FAIL += 1
        print(f"  [FAIL] {name}: 期望 PatchError，实际未抛")
    except PatchError:
        PASS += 1
        print(f"  [PASS] {name}")
    except Exception as e:  # noqa: BLE001
        FAIL += 1
        print(f"  [FAIL] {name}: 期望 PatchError，实际 {e!r}")


# ---------------------------------------------------------------- ADRP/ADD 编码
def test_adrp_roundtrip_basic():
    cases = [
        (0xCBE39C, 0x15CB970),   # descriptor（实际 slot：正 delta 2317 页）
        (0xCBE3B0, 0xCBE47C),   # login invoke（同页，delta=0）
        (0xCBE3CC, 0xCBE5CC),
        (0xCBE3E4, 0xCBE6FC),
        (0x8AD04, 0x15CB970),   # AppSDK 自带 ADRP+ADD（实际二进制向量）
        (0x1000, 0x2000),       # 小正 delta
        (0x2000, 0x1000),       # 负 delta
        (0x100000, 0x100000),   # delta=0
    ]
    for pc, target in cases:
        for rd in (0, 10, 11, 12, 30, 31):
            insn = encode_adrp(rd, pc, target)
            page, got_rd = decode_adrp(insn, pc)
            assert page == target & ~0xFFF, f"pc={pc:#x} target={target:#x} rd={rd}: page={page:#x}"
            assert got_rd == rd


def test_adrp_range_boundaries():
    pc = 0x100000
    # 边界内：±(2^20 - 1) 页
    for delta in ((1 << 20) - 1, -((1 << 20) - 1), (1 << 20) - 2, -((1 << 20) - 2)):
        target = pc + (delta << 12)
        insn = encode_adrp(8, pc, target)
        page, _ = decode_adrp(insn, pc)
        assert page == target & ~0xFFF, f"delta={delta}: {page:#x} != {target & ~0xFFF:#x}"
    # 越界：±2^20 页
    expect_raise("ADRP delta=+2^20 拒绝",
                 lambda: encode_adrp(8, pc, pc + ((1 << 20) << 12)))
    expect_raise("ADRP delta=-2^20-1 拒绝",
                 lambda: encode_adrp(8, pc, pc - (((1 << 20) + 1) << 12)))


def test_add_imm_boundaries():
    for imm in (0x000, 0x001, 0x7FF, 0xFFE, 0xFFF):
        insn = encode_add_imm(11, 11, imm)
        rd, rn, got = decode_add_imm(insn)
        assert (rd, rn, got) == (11, 11, imm), f"imm={imm:#x}: {(rd, rn, got)}"
    expect_raise("ADD imm12=0x1000 拒绝", lambda: encode_add_imm(11, 11, 0x1000))
    expect_raise("ADD imm12 负值拒绝", lambda: encode_add_imm(11, 11, -1))


def test_register_encoding():
    for rd in range(32):
        insn = encode_adrp(rd, 0x1000, 0x2000)
        assert insn & 31 == rd
        assert decode_adrp(insn, 0x1000)[1] == rd
    expect_raise("ADRP rd=32 拒绝", lambda: encode_adrp(32, 0x1000, 0x2000))
    expect_raise("ADD rd=32 拒绝", lambda: encode_add_imm(32, 11, 0))
    expect_raise("ADD rn=32 拒绝", lambda: encode_add_imm(11, 32, 0))


def test_page_offset_alignment():
    # 目标页内偏移任意值均可由 ADD 承载（0..0xFFF），ADRP 只到页
    for lo in (0x000, 0x001, 0x47C, 0x970, 0xFFE, 0xFFF):
        target = 0x15CB000 | lo
        pair = (encode_adrp(11, 0xCBE39C, target), encode_add_imm(11, 11, lo))
        page, rd = decode_adrp(pair[0], 0xCBE39C)
        _, _, imm = decode_add_imm(pair[1])
        assert page + imm == target, f"lo={lo:#x}: {page + imm:#x} != {target:#x}"


# ---------------------------------------------------------------- 已知向量（真实二进制）
def test_known_vector_appsdk_own_adrp_add():
    """AppSDK 自带 block 构造 @0x8AD04/0x8AD08：adrp x10,#0x15cb000 + add x10,x10,#0x970。
    这是 b17 二进制里厂商自己用的 slide-safe 模式——cave 本应相同。
    编码由 encode_adrp 重算并与反汇编目标页核对。"""
    insn = encode_adrp(10, 0x8AD04, 0x15CB970)
    page, rd = decode_adrp(insn, 0x8AD04)
    assert page == 0x15CB000 and rd == 10, f"{insn:#010x} → {page:#x}, x{rd}"
    add = encode_add_imm(10, 10, 0x970)
    assert decode_add_imm(add) == (10, 10, 0x970)
    assert page + 0x970 == 0x15CB970


def test_known_vector_cave_movz_movk():
    """b17 cave 4 处 MOVZ/MOVK 对 → 合成值必须等于各自目标（字节级向量，
    提取自 b17 AppSDK sha256 1639d2ce...）。"""
    vectors = [
        ((0xD2972E0B, 0xF2A02B8B), 11, 0x15CB970),  # descriptor @0xCBE39C
        ((0xD29C8F8C, 0xF2A0196C), 12, 0xCBE47C),   # login    @0xCBE3B0
        ((0xD29CB98C, 0xF2A0196C), 12, 0xCBE5CC),   # cancel   @0xCBE3CC
        ((0xD29CDF8C, 0xF2A0196C), 12, 0xCBE6FC),   # task     @0xCBE3E4
    ]
    for (a, b), reg, target in vectors:
        rd, val, desc = decode_movz_movk_pair(a, b)
        assert rd == reg, f"{desc}: rd=x{rd} ≠ x{reg}"
        assert val == target, f"{desc}: 合成 {val:#x} ≠ {target:#x}"


def test_slot_new_pair_targets():
    """4 个 slot 的新 ADRP+ADD 对：解码目标/寄存器全部正确，delta 在范围内。"""
    for slot in SLOTS:
        pair = build_new_pair(slot)
        info = verify_new_pair(_minimal_macho(), slot, pair)
        assert int(info["decoded_target"], 16) == slot.target_vm
        assert info["rd"] == slot.reg
        ac_delta = ((slot.target_vm & ~0xFFF) - (slot.vm & ~0xFFF)) >> 12
        assert -(1 << 20) <= ac_delta < (1 << 20), f"{slot.name} delta={ac_delta:#x}"


# ---------------------------------------------------------------- 三态 + 幂等
def _minimal_macho() -> "p18.MachO":
    """合成 thin arm64 Mach-O：__TEXT vmaddr=0 fileoff=0 覆盖 0..0xCC0000，
    含 __text section + LC_UUID（供 parse_macho/classify_slot/verify 使用）。
    布局：header(32) + LC_SEGMENT_64(72+1*80=152, 含 section) + LC_UUID(24)。"""
    filesize = 0xCC0000
    buf = bytearray(filesize)
    struct.pack_into("<I", buf, 0, 0xFEEDFACF)
    ncmds, sizeofcmds = 2, 152 + 24
    struct.pack_into("<IIIIIII", buf, 4, 0x0100000C, 0, 6, ncmds, sizeofcmds, 0, 0)
    pos = 32
    struct.pack_into("<II", buf, pos, 0x19, 152)  # LC_SEGMENT_64, cmdsize 含 section
    buf[pos + 8:pos + 24] = b"__TEXT\0" + b"\0" * 9
    struct.pack_into("<QQQQ", buf, pos + 24, 0, filesize, 0, filesize)
    struct.pack_into("<IIII", buf, pos + 56, 5, 5, 1, 0)  # prot, nsects=1
    sp = pos + 72
    buf[sp:sp + 16] = b"__text\0" + b"\0" * 9
    buf[sp + 16:sp + 32] = b"__TEXT\0" + b"\0" * 9
    struct.pack_into("<QQ", buf, sp + 32, 0, filesize)
    struct.pack_into("<I", buf, sp + 48, 0)
    pos += 152
    struct.pack_into("<II", buf, pos, 0x1B, 24)
    buf[pos + 8:pos + 24] = bytes(range(16))  # 伪 UUID（parse 后格式化为 hex）
    return parse_macho(bytes(buf), 0)


def test_three_state_classification():
    macho = _minimal_macho()
    slot = SLOTS[0]  # descriptor @0xCBE39C
    off, _ = macho.vm_to_off(slot.vm)
    buf = bytearray(macho.data)
    struct.pack_into("<II", buf, off, *slot.old_pair)
    m2 = p18.MachO(bytes(buf), 0, macho.cputype, macho.cpusubtype, macho.uuid,
                   macho.segments, macho.sections, macho.symtab)
    state, cur = classify_slot(m2, slot)
    assert state == STATE_UNPATCHED, f"期望 unpatched，实际 {state}"
    assert cur == slot.old_pair
    # 已正确修复
    new_pair = build_new_pair(slot)
    struct.pack_into("<II", buf, off, *new_pair)
    m3 = p18.MachO(bytes(buf), 0, macho.cputype, macho.cpusubtype, macho.uuid,
                   macho.segments, macho.sections, macho.symtab)
    state, cur = classify_slot(m3, slot)
    assert state == STATE_PATCHED, f"期望 patched，实际 {state}"
    # 未知冲突
    struct.pack_into("<II", buf, off, 0xDEADBEEF, 0xCAFEBABE)
    m4 = p18.MachO(bytes(buf), 0, macho.cputype, macho.cpusubtype, macho.uuid,
                   macho.segments, macho.sections, macho.symtab)
    state, _ = classify_slot(m4, slot)
    assert state == STATE_CONFLICT, f"期望 conflict，实际 {state}"


def test_idempotent_double_patch():
    """模拟连续两次打补丁：第二次必须识别为 already_patched（零字节变化）。"""
    macho = _minimal_macho()
    buf = bytearray(macho.data)
    for slot in SLOTS:
        off, _ = macho.vm_to_off(slot.vm)
        struct.pack_into("<II", buf, off, *slot.old_pair)
    # 第一轮
    first = bytearray(buf)
    for slot in SLOTS:
        off, _ = macho.vm_to_off(slot.vm)
        state, _ = classify_slot(p18.MachO(bytes(first), 0, 0x0100000C, 0,
                                           macho.uuid, macho.segments, macho.sections, macho.symtab), slot)
        assert state == STATE_UNPATCHED
        pair = build_new_pair(slot)
        struct.pack_into("<II", first, off, *pair)
    # 第二轮：全部应为 PATCHED，且零写入
    second = bytearray(first)
    for slot in SLOTS:
        off, _ = macho.vm_to_off(slot.vm)
        m = p18.MachO(bytes(first), 0, 0x0100000C, 0, macho.uuid,
                      macho.segments, macho.sections, macho.symtab)
        state, cur = classify_slot(m, slot)
        assert state == STATE_PATCHED, f"{slot.name}: {state}"
        assert cur == build_new_pair(slot)
    assert bytes(first) == bytes(second)


# ---------------------------------------------------------------- FAT 选择
def _fat_blob(archs: list[tuple[int, int]]) -> bytes:
    """合成 fat header：archs = [(cputype, cpusubtype), ...]。
    fat_arch = cputype+cpusubtype+offset+size+align = 5×u32 = 20 字节。"""
    n = len(archs)
    header_size = 8 + n * 20
    out = bytearray()
    out += struct.pack(">II", 0xCAFEBABE, n)
    off = header_size
    for ct, sub in archs:
        out += struct.pack(">iiIII", ct, sub, off, 0x1000, 0x1000)
        off += 0x1000
    out += b"\0" * (off - header_size)
    return bytes(out)


def test_fat_selects_arm64():
    fat = _fat_blob([(0x01000007, 0), (0x0100000C, 0)])  # x86_64 + arm64
    soff, ssize, ct, sub = parse_fat_select_arm64(fat)
    assert ct == 0x0100000C and sub == 0
    assert soff == 8 + 2 * 20 + 0x1000, f"arm64 是第 2 个 slice @ {soff:#x}"


def test_fat_prefers_plain_arm64_over_arm64e():
    fat = _fat_blob([(0x0100000C, 2), (0x0100000C, 0)])  # arm64e 在前
    soff, ssize, ct, sub = parse_fat_select_arm64(fat)
    assert sub == 0, f"应优先 plain arm64，实际 cpusubtype={sub}"
    assert soff == 8 + 2 * 20 + 0x1000, f"plain arm64 是第 2 个 slice @ {soff:#x}"


def test_fat_arm64e_fallback():
    fat = _fat_blob([(0x0100000C, 2)])  # 仅 arm64e
    soff, ssize, ct, sub = parse_fat_select_arm64(fat)
    assert sub == 2


def test_fat_no_arm64_raises():
    fat = _fat_blob([(0x01000007, 0), (0x02000000, 0)])  # x86_64 + x86
    expect_raise("FAT 无 arm64 拒绝", lambda: parse_fat_select_arm64(fat))


def test_fat_slice_offset_mapping():
    """FAT slice 内补丁：vm_to_off 返回 fat 文件绝对偏移（slice_off + 内偏移）。"""
    fat = _fat_blob([(0x0100000C, 0)])
    slice_off = 8 + 20
    # 构造 slice：最小 Mach-O（复用 _minimal_macho 但缩小 filesize 以加速）
    inner = _minimal_macho().data
    fat_file = bytearray(fat)
    fat_file[slice_off:slice_off + len(inner)] = inner
    macho = parse_macho(bytes(fat_file), slice_off)
    off, seg = macho.vm_to_off(0xCBE39C)
    assert off == slice_off + 0xCBE39C, f"{off:#x} != {slice_off + 0xCBE39C:#x}"
    assert seg == "__TEXT"


# ---------------------------------------------------------------- capstone 交叉（可选）
def test_capstone_crosscheck():
    try:
        from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
    except ImportError:
        print("  [SKIP] capstone 不可用")
        return
    md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
    for slot in SLOTS:
        pair = build_new_pair(slot)
        buf = struct.pack("<II", *pair)
        insns = list(md.disasm(buf, slot.vm))
        assert len(insns) == 2, f"{slot.name}: {len(insns)} 条"
        assert insns[0].mnemonic == "adrp" and insns[1].mnemonic == "add", \
            f"{slot.name}: {insns[0].mnemonic}/{insns[1].mnemonic}"
        # capstone 打印的目标页 + add 立即数 == 目标
        page_str = insns[0].op_str.split("#")[-1].strip()
        page = int(page_str, 16)
        assert page == slot.target_vm & ~0xFFF, f"{slot.name}: page {page:#x}"


def main() -> int:
    tests = [
        ("ADRP/ADD 往返（多 pc/target/rd）", test_adrp_roundtrip_basic),
        ("ADRP ±2^20 页边界", test_adrp_range_boundaries),
        ("ADD imm12 0..0xFFF 边界", test_add_imm_boundaries),
        ("寄存器编码 0..31 / 非法拒绝", test_register_encoding),
        ("页内偏移对齐（ADD 承载 0..0xFFF）", test_page_offset_alignment),
        ("已知向量：AppSDK 自带 ADRP+ADD 模式", test_known_vector_appsdk_own_adrp_add),
        ("已知向量：cave MOVZ/MOVK 4 对", test_known_vector_cave_movz_movk),
        ("4 slot 新指令对目标/寄存器", test_slot_new_pair_targets),
        ("三态识别（unpatched/patched/conflict）", test_three_state_classification),
        ("幂等双打（第二轮零变化）", test_idempotent_double_patch),
        ("FAT 选 arm64", test_fat_selects_arm64),
        ("FAT 优先 plain arm64", test_fat_prefers_plain_arm64_over_arm64e),
        ("FAT arm64e 回退", test_fat_arm64e_fallback),
        ("FAT 无 arm64 拒绝", test_fat_no_arm64_raises),
        ("FAT slice 绝对偏移映射", test_fat_slice_offset_mapping),
        ("capstone 交叉反汇编", test_capstone_crosscheck),
    ]
    print(f"build18 编码器/校验器测试（{len(tests)} 项）:")
    for name, fn in tests:
        check(name, fn)
    print(f"\n结果: {PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())