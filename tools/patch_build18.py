#!/usr/bin/env python3
"""build18 — 修复 b17 原生登录 Block 的 ASLR 绝对指针（从零实现）。

根因（163409.ips + b17 AppSDK 逐指令独立核实，详见 docs/BUILD18_FROM_SCRATCH.md）：
  b17 cave（AppSDK __TEXT 死区 0xCBE1E8，hook 0x5E5E8 =
  -[HTLoginUtils pushLoginVCisOutOPen:withHandler:]）用 MOVZ/MOVK 把
  **image-relative VM address 写成静态绝对指针**存入 Block literal：
    0xCBE39C  MOVZ/MOVK x11 → 0x15CB970  Block descriptor（__DATA,__const）
    0xCBE3B0  MOVZ/MOVK x12 → 0xCBE47C   login invoke（__TEXT,__text）
    0xCBE3CC  MOVZ/MOVK x12 → 0xCBE5CC   cancel invoke
    0xCBE3E4  MOVZ/MOVK x12 → 0xCBE6FC   task invoke
  iOS ASLR slide≠0（崩溃现场 slide=0x104AEC000）→ 静态指针指向未映射地址 →
  _Block_copy 从 blk+0x18 读 descriptor（崩溃寄存器 x8=0x15CB970）→ 解引用崩溃。
  AppSDK 自带编译产物对**同一 descriptor** 用 ADRP+ADD（0x8AD04-0x8AD08，
  slide-safe）；cave 当年误用 MOVZ/MOVK 硬编码。
  Block ABI（本二进制实证）：isa+0x00 / flags+0x08 / invoke+0x10 /
  descriptor+0x18 / captures+0x20。isa 来自 GOT 0x15C8510（dyld 绑定
  _NSConcreteStackBlock，slide-safe，不改）；flags=0xC2000000 与 AppSDK
  自带 block 相同（不触发静态 copy helper，不改）。

修复：4 处 MOVZ/MOVK → ADRP+ADD（PC-relative，运行时 = slide + 目标）。
目标均在本 Mach-O image 内（同 image ADRP+ADD 合法）；超出 ADRP ±2^20 页
可达范围则停止并报告。

安全机制（任务书 §6）：
  ① IPA 输入检查：存在/ZIP 完整/目标 app 存在/输入 sha256 核对/不写回输入
  ② Mach-O 识别：FAT/Universal 选 ARM64 slice（slice 内偏移补丁，保留 fat 结构）
  ③ UUID 校验：7d109872-7f16-38ed-98fb-791c5e964f89，不一致终止
  ④ 地址映射：load commands 建 VM↔file offset↔segment↔section，绝不混用
  ⑤ 原始指令校验：字节级+语义级核对，不符即停（不强行覆盖）
  ⑥ ADRP+ADD 独立编码器+解码器（范围/符号扩展/寄存器校验）+ 自动化测试
     （tools/test_patch_build18.py）
  ⑦ 写入后验证：重读重解码 + capstone 交叉反汇编 + 全文件 diff 仅限 32 字节
     + 相邻指令不变 + 目标（descriptor/函数）字节不变 + 目标仍可定位
  ⑧ 幂等性：未修复/已正确修复/未知冲突 三态识别
  ⑨ 完整性报告：输入输出 SHA-256、UUID、架构、修改位置、原始/新字节、
     目标地址、地址计算过程、反汇编、验证状态（JSON+TXT）
  ⑩ 签名/结构检查：Bundle ID、CFBundleVersion、Embedded Frameworks、
     entitlements、provisioning profile、_CodeSignature、SC_Info、
     LC_CODE_SIGNATURE（Linux 无 Apple codesign——仅结构检查，如实标注）

用法：
  python3 tools/patch_build18.py <input_b17.ipa> <output_dir>
      [--json-report PATH] [--txt-report PATH]
      [--expected-sha256 SHA256] [--no-verify-input-sha]
退出码：0 成功；非 0 失败（错误信息含原因）。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import plistlib
import struct
import sys
import zipfile
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

# ---------------------------------------------------------------- 常量（全部经
# b17 AppSDK 实际二进制核实，见 docs/BUILD18_FROM_SCRATCH.md §2）
EXPECTED_UUID = "7d109872-7f16-38ed-98fb-791c5e964f89"
EXPECTED_INPUT_SHA256 = (
    "7bb7dcaca00bc0ffb44c1616ce5f2d745c7afbf6e365c543793fbd3d8806f2a3"
)
EXPECTED_BUNDLE_ID = "com.hortor.yqzd.pvt"
NEW_BUNDLE_VERSION = "18"
APPSDK_SUFFIX = "Frameworks/AppSDK.framework/AppSDK"
GATE_VM = 0x5E5E8          # -[HTLoginUtils pushLoginVCisOutOPen:withHandler:] IMP
CAVE_VM = 0xCBE1E8         # cave 入口（gate b 的目标）
BLOCK_DESC_VM = 0x15CB970  # ___block_descriptor_40_e8_32s_e34_v24@?0@"NSDictionary"8@"NSError"16

@dataclass(frozen=True)
class Slot:
    name: str
    vm: int            # 补丁指令的 VM address（= image-relative，__TEXT vmaddr==0）
    reg: int           # 原始 MOVZ/MOVK 目标寄存器（ADRP+ADD 必须沿用）
    target_vm: int     # 目标 VM address（descriptor / invoke 函数）
    old_pair: tuple    # b17 原始 MOVZ/MOVK 字节值（u32 LE ×2）

SLOTS = [
    Slot("descriptor", 0xCBE39C, 11, BLOCK_DESC_VM, (0xD2972E0B, 0xF2A02B8B)),
    Slot("login_invoke", 0xCBE3B0, 12, 0xCBE47C, (0xD29C8F8C, 0xF2A0196C)),
    Slot("cancel_invoke", 0xCBE3CC, 12, 0xCBE5CC, (0xD29CB98C, 0xF2A0196C)),
    Slot("task_invoke", 0xCBE3E4, 12, 0xCBE6FC, (0xD29CDF8C, 0xF2A0196C)),
]

MH_MAGIC64 = 0xFEEDFACF
FAT_MAGICS = {0xCAFEBABE, 0xBEBAFECA, 0xCAFEBABF}
CPU_TYPE_ARM64 = 0x0100000C
LC_SEGMENT_64 = 0x19
LC_UUID = 0x1B
LC_SYMTAB = 0x02
LC_CODE_SIGNATURE = 0x1D


class PatchError(RuntimeError):
    pass


# ---------------------------------------------------------------- ⑥ ADRP+ADD
# 独立编码器（从 ARM64 指令定义直接构造，不依赖任何现成补丁脚本）
def encode_adrp(rd: int, pc: int, target: int) -> int:
    """ADRP Xd, target（pc 为当前指令 VM address）。超范围抛 PatchError。"""
    if not 0 <= rd <= 31:
        raise PatchError(f"ADRP 寄存器编码非法: rd={rd}")
    delta_pages = ((target & ~0xFFF) - (pc & ~0xFFF)) >> 12
    # 21 位有符号：[-2^20, 2^20-1] 页 = ±4GB（ADRP 可达范围）
    if not (-(1 << 20) <= delta_pages < (1 << 20)):
        raise PatchError(
            f"ADRP 超可达范围: pc={pc:#x} target={target:#x} "
            f"delta_pages={delta_pages:#x}（限 ±2^20 页）"
        )
    imm = delta_pages & 0x1FFFFF              # 21 位二补码
    immlo = imm & 3                           # bits[30:29]
    immhi = (imm >> 2) & 0x7FFFF              # bits[23:5]
    return 0x90000000 | (immlo << 29) | (immhi << 5) | rd


def encode_add_imm(rd: int, rn: int, imm12: int) -> int:
    """ADD Xd, Xn, #imm12（64 位，无移位）。imm12 超限抛 PatchError。"""
    if not 0 <= rd <= 31 or not 0 <= rn <= 31:
        raise PatchError(f"ADD 寄存器编码非法: rd={rd} rn={rn}")
    if not 0 <= imm12 <= 0xFFF:
        raise PatchError(f"ADD 立即数超 12 位: {imm12:#x}")
    return 0x91000000 | (imm12 << 10) | (rn << 5) | rd


def decode_adrp(insn: int, pc: int) -> tuple[int, int]:
    """独立解码 ADRP → (页目标, rd)。与编码器位段互逆。"""
    if insn & 0x9F000000 != 0x90000000:
        raise PatchError(f"非 ADRP 指令: {insn:#010x}")
    rd = insn & 31
    imm = (((insn >> 5) & 0x7FFFF) << 2) | ((insn >> 29) & 3)
    if imm & (1 << 20):                       # 21 位符号扩展
        imm -= 1 << 21
    return (pc & ~0xFFF) + (imm << 12), rd


def decode_add_imm(insn: int) -> tuple[int, int, int]:
    """独立解码 ADD (immediate) → (rd, rn, imm12)。"""
    if insn & 0xFFC00000 != 0x91000000 or ((insn >> 22) & 1):
        raise PatchError(f"非无移位 ADD (immediate): {insn:#010x}")
    return insn & 31, (insn >> 5) & 31, (insn >> 10) & 0xFFF


def decode_movz_movk_pair(a: int, b: int) -> tuple[int, int, str]:
    """解码 MOVZ+MOVK 对 → (rd, 合成值, 描述)。字节/语义校验用。"""
    def parts(insn: int, kind: str):
        sf = (insn >> 31) & 1
        opc = (insn >> 29) & 3
        hw = (insn >> 21) & 3
        imm = (insn >> 5) & 0xFFFF
        rd = insn & 31
        return sf, opc, hw, imm, rd
    sf0, opc0, hw0, imm0, rd0 = parts(a, "movz")
    sf1, opc1, hw1, imm1, rd1 = parts(b, "movk")
    if (sf0, opc0, hw0) != (1, 2, 0) or rd0 != rd1:
        raise PatchError(f"第一条非 MOVZ Xd, #imm 或寄存器不一致: {a:#010x}")
    if (sf1, opc1) != (1, 3):  # MOVK: opc=11
        raise PatchError(f"第二条非 MOVK 同寄存器: {b:#010x}")
    val = imm0 | (imm1 << (hw1 * 16))
    return rd0, val, f"MOVZ x{rd0},#{imm0:#x} + MOVK x{rd1},#{imm1:#x},lsl#{hw1*16}"


def build_new_pair(slot: Slot) -> tuple[int, int]:
    """生成该 slot 的 ADRP+ADD 指令对（确定性，幂等比较用）。"""
    adrp = encode_adrp(slot.reg, slot.vm, slot.target_vm)
    add = encode_add_imm(slot.reg, slot.reg, slot.target_vm & 0xFFF)
    return adrp, add


# ---------------------------------------------------------------- ② Mach-O 解析
@dataclass
class Segment:
    name: str
    vmaddr: int
    vmsize: int
    fileoff: int
    filesize: int
    nsects: int


@dataclass
class Section:
    seg: str
    name: str
    addr: int
    size: int
    offset: int
    flags: int


@dataclass
class MachO:
    """单个 thin slice（或 fat 内某 slice 的镜像视图）。"""
    data: bytes            # slice 字节（FAT 时为 slice 子集）
    slice_file_off: int    # slice 在 fat 文件中的绝对偏移（thin=0）
    cputype: int
    cpusubtype: int
    uuid: str | None
    segments: list
    sections: list
    symtab: tuple | None = None

    # ④ 地址映射：VM ↔ file offset（返回 fat 文件内绝对偏移），绝不混用
    def vm_to_off(self, vm: int) -> tuple[int, str]:
        for s in self.segments:
            if s.vmaddr <= vm < s.vmaddr + s.filesize:
                return self.slice_file_off + s.fileoff + (vm - s.vmaddr), s.name
        for s in self.segments:
            if s.vmaddr <= vm < s.vmaddr + s.vmsize:
                raise PatchError(f"VM {vm:#x} 在 {s.name} 内但无文件映射（bss?）")
        raise PatchError(f"VM {vm:#x} 不在任何 segment 内")

    def off_to_vm(self, off: int) -> tuple[int, str]:
        for s in self.segments:
            if self.slice_file_off + s.fileoff <= off < self.slice_file_off + s.fileoff + s.filesize:
                return s.vmaddr + (off - self.slice_file_off - s.fileoff), s.name
        raise PatchError(f"file offset {off:#x} 不在任何 segment 文件范围内")

    def section_of_vm(self, vm: int) -> Section | None:
        for sec in self.sections:
            if sec.addr <= vm < sec.addr + sec.size:
                return sec
        return None

    def read_u32(self, vm: int) -> int:
        off, _ = self.vm_to_off(vm)
        return struct.unpack_from("<I", self.data, off)[0]


def parse_fat_select_arm64(data: bytes) -> tuple[int, int, int, int]:
    """FAT header → (slice_file_off, slice_size, cputype, cpusubtype)。"""
    magic = struct.unpack_from(">I", data, 0)[0]
    if magic == 0xBEBAFECA:  # little-endian fat
        nfat = struct.unpack_from("<I", data, 4)[0]
        endian = "<"
    elif magic in (0xCAFEBABE, 0xCAFEBABF):
        nfat = struct.unpack_from(">I", data, 4)[0]
        endian = ">"
    else:
        raise PatchError(f"非 FAT header: {magic:#x}")
    best = None
    for i in range(nfat):
        if magic == 0xCAFEBABF:  # fat64（本项目不会出现，保守处理）
            raise PatchError("fat64 容器不支持")
        cputype, cpusub, off, size = struct.unpack_from(endian + "iiII", data, 8 + i * 20)
        if cputype == CPU_TYPE_ARM64:
            cand = (off, size, cputype, cpusub)
            if cpusub == 0:      # plain arm64 优先
                return cand
            if best is None:
                best = cand
    if best:
        return best
    raise PatchError("FAT 容器内无 arm64 slice")


def parse_macho(data: bytes, slice_file_off: int = 0) -> MachO:
    if len(data) < slice_file_off + 32:
        raise PatchError("slice 数据不足")
    magic = struct.unpack_from("<I", data, slice_file_off)[0]
    if magic not in (MH_MAGIC64, 0xFEEDFACF):
        raise PatchError(f"非 64 位 Mach-O: {magic:#x}")
    cputype, cpusub, filetype, ncmds, sizeofcmds = struct.unpack_from("<IIIII", data, slice_file_off + 4)
    if cputype != CPU_TYPE_ARM64:
        raise PatchError(f"非 arm64 slice: cputype={cputype:#x}")
    pos = slice_file_off + 32
    uuid = None
    segments: list[Segment] = []
    sections: list[Section] = []
    symtab = None
    for _ in range(ncmds):
        cmd, cmdsize = struct.unpack_from("<II", data, pos)
        if cmdsize < 8:
            raise PatchError(f"load command 损坏 @ {pos:#x}")
        if cmd == LC_UUID:
            raw = data[pos + 8:pos + 24]
            uuid = "-".join([raw[0:4].hex(), raw[4:6].hex(), raw[6:8].hex(),
                             raw[8:10].hex(), raw[10:16].hex()])
        elif cmd == LC_SEGMENT_64:
            segname = data[pos + 8:pos + 24].split(b"\0")[0].decode("ascii", "replace").rstrip()
            vmaddr, vmsize, fileoff, filesize = struct.unpack_from("<QQQQ", data, pos + 24)
            nsects = struct.unpack_from("<I", data, pos + 64)[0]
            segments.append(Segment(segname, vmaddr, vmsize, fileoff, filesize, nsects))
            for i in range(nsects):
                sp = pos + 72 + i * 80
                sect = data[sp:sp + 16].split(b"\0")[0].decode("ascii", "replace").rstrip()
                saddr, ssize = struct.unpack_from("<QQ", data, sp + 32)
                soff = struct.unpack_from("<I", data, sp + 48)[0]
                sflags = struct.unpack_from("<I", data, sp + 64)[0]
                sections.append(Section(segname, sect, saddr, ssize, soff, sflags))
        elif cmd == LC_SYMTAB:
            symoff, nsymbols, stroff, strsize = struct.unpack_from("<IIII", data, pos + 8)
            symtab = (symoff, nsymbols, stroff, strsize)
        pos += cmdsize
    if uuid is None:
        raise PatchError("缺 LC_UUID")
    if not segments:
        raise PatchError("缺 segment")
    return MachO(data, slice_file_off, cputype, cpusub, uuid, segments, sections, symtab)


# ---------------------------------------------------------------- ⑤⑦⑧ 补丁逻辑
STATE_UNPATCHED = "unpatched"      # 原始 MOVZ/MOVK 在位 → 打补丁
STATE_PATCHED = "already_patched"  # 正确 ADRP+ADD 在位 → 跳过（幂等）
STATE_CONFLICT = "conflict"        # 其他 → 停止


def classify_slot(macho: MachO, slot: Slot) -> tuple[str, tuple[int, int]]:
    off, _ = macho.vm_to_off(slot.vm)
    cur = (struct.unpack_from("<I", macho.data, off)[0],
           struct.unpack_from("<I", macho.data, off + 4)[0])
    new_pair = build_new_pair(slot)
    if cur == slot.old_pair:
        return STATE_UNPATCHED, cur
    if cur == new_pair:
        return STATE_PATCHED, cur
    return STATE_CONFLICT, cur


def verify_old_pair_semantics(macho: MachO, slot: Slot, pair: tuple[int, int]) -> str:
    """语义校验：MOVZ/MOVK 合成值 == 目标地址、寄存器一致。返回描述串。"""
    rd, val, desc = decode_movz_movk_pair(*pair)
    if rd != slot.reg:
        raise PatchError(f"{slot.name}: 寄存器不符（期望 x{slot.reg}，实际 x{rd}）: {desc}")
    if val != slot.target_vm:
        raise PatchError(f"{slot.name}: 合成值 {val:#x} ≠ 目标 {slot.target_vm:#x}: {desc}")
    return desc


def verify_new_pair(macho: MachO, slot: Slot, pair: tuple[int, int]) -> dict:
    """⑦ 写入后验证：独立解码 ADRP+ADD，核对目标/寄存器/计算过程。"""
    adrp_insn, add_insn = pair
    page, rd = decode_adrp(adrp_insn, slot.vm)
    add_rd, rn, imm12 = decode_add_imm(add_insn)
    target = page + imm12
    result = {
        "adrp": f"{adrp_insn:#010x}", "add": f"{add_insn:#010x}",
        "adrp_page": f"{page:#x}", "add_imm12": f"{imm12:#x}",
        "decoded_target": f"{target:#x}", "rd": rd, "add_rd": add_rd, "add_rn": rn,
    }
    if target != slot.target_vm:
        raise PatchError(f"{slot.name}: 解码目标 {target:#x} ≠ {slot.target_vm:#x}")
    if not (rd == add_rd == rn == slot.reg):
        raise PatchError(f"{slot.name}: 寄存器不一致 rd={rd} add_rd={add_rd} rn={rn}（期望 x{slot.reg}）")
    return result


def capstone_crosscheck(slot: Slot, pair: tuple[int, int]) -> str | None:
    """可选交叉验证：capstone 反汇编（环境无 capstone 时返回 None，不致命）。"""
    try:
        from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
    except ImportError:
        return None
    md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
    buf = struct.pack("<II", *pair)
    out = []
    for insn in md.disasm(buf, slot.vm):
        out.append(f"{insn.mnemonic} {insn.op_str}")
    return "; ".join(out) if out else None


# ---------------------------------------------------------------- 主流程
def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def find_app_root(extract_dir: Path) -> Path:
    payload = extract_dir / "Payload"
    if not payload.is_dir():
        raise PatchError("IPA 内无 Payload/")
    apps = sorted(p for p in payload.iterdir() if p.suffix == ".app")
    if len(apps) != 1:
        raise PatchError(f"Payload 下 .app 数量异常: {[p.name for p in apps]}")
    return apps[0]


def patch_appsdk(appsdk_path: Path, report: dict) -> tuple[bytes, bytes]:
    """返回 (原字节, 新字节)。所有校验通过才返回。"""
    original = appsdk_path.read_bytes()
    report["appsdk_sha256_before"] = hashlib.sha256(original).hexdigest()
    report["appsdk_size"] = len(original)

    # ② FAT/Universal → ARM64 slice
    fat_info = None
    if struct.unpack_from(">I", original, 0)[0] in FAT_MAGICS or \
       struct.unpack_from("<I", original, 0)[0] in FAT_MAGICS:
        soff, ssize, cputype, cpusub = parse_fat_select_arm64(original)
        fat_info = {"slice_file_off": soff, "slice_size": ssize,
                    "cputype": f"{cputype:#x}", "cpusubtype": f"{cpusub:#x}"}
        macho = parse_macho(original, soff)
        report["container"] = "FAT/Universal"
    else:
        macho = parse_macho(original, 0)
        report["container"] = "thin"
    report["fat"] = fat_info
    report["architecture"] = f"arm64 (cputype={macho.cputype:#x}, cpusubtype={macho.cpusubtype:#x})"

    # ③ UUID 校验
    report["uuid"] = macho.uuid
    if macho.uuid != EXPECTED_UUID:
        raise PatchError(f"UUID 不符: {macho.uuid} ≠ {EXPECTED_UUID}（非 b17 AppSDK，终止）")

    # ④ 地址映射核实
    seg_map = {s.name: {"vmaddr": f"{s.vmaddr:#x}", "vmsize": f"{s.vmsize:#x}",
                        "fileoff": f"{s.fileoff:#x}", "filesize": f"{s.filesize:#x}"}
               for s in macho.segments}
    report["segments"] = seg_map
    text = next((s for s in macho.segments if s.name == "__TEXT"), None)
    if text is None or text.vmaddr != 0 or text.fileoff != 0:
        raise PatchError(f"__TEXT 布局与预期不符（vmaddr/fileoff 应为 0）: {text}")
    report["text_vmaddr_eq_fileoff"] = True

    # gate 校验（cave hook 仍在位）
    gate_insn = macho.read_u32(GATE_VM)
    if gate_insn & 0xFC000000 != 0x14000000:
        raise PatchError(f"gate {GATE_VM:#x} 非 B 指令: {gate_insn:#010x}")
    imm26 = gate_insn & 0x03FFFFFF
    if imm26 & (1 << 25):
        imm26 -= 1 << 26
    gate_target = GATE_VM + imm26 * 4
    if gate_target != CAVE_VM:
        raise PatchError(f"gate 目标 {gate_target:#x} ≠ cave {CAVE_VM:#x}")
    report["gate"] = f"{GATE_VM:#x}: b {CAVE_VM:#x} ✓"

    # descriptor 内容校验（④ 映射到 __DATA,__const + ⑤ 内容核实）
    desc_off, desc_seg = macho.vm_to_off(BLOCK_DESC_VM)
    desc_sec = macho.section_of_vm(BLOCK_DESC_VM)
    if desc_sec is None or desc_sec.seg != "__DATA" or desc_sec.name != "__const":
        raise PatchError(f"descriptor {BLOCK_DESC_VM:#x} 不在 __DATA,__const: {desc_sec}")
    desc_words = struct.unpack_from("<QQQQQ", original, desc_off)
    if desc_words[0] != 0 or desc_words[1] != 0x28:
        raise PatchError(f"descriptor 结构异常: reserved={desc_words[0]:#x} size={desc_words[1]:#x}")
    report["descriptor"] = {
        "vm": f"{BLOCK_DESC_VM:#x}", "file_off": f"{desc_off:#x}",
        "section": f"{desc_sec.seg},{desc_sec.name}",
        "reserved": f"{desc_words[0]:#x}", "size": f"{desc_words[1]:#x}",
        "copy": f"{desc_words[2]:#x}", "dispose": f"{desc_words[3]:#x}",
        "signature_ptr": f"{desc_words[4]:#x}",
        "bytes_unchanged_after": None,  # 写入后填
    }
    desc_bytes_before = original[desc_off:desc_off + 48]

    # invoke 目标函数在位校验（⑤：目标函数仍可定位、字节快照供 ⑦ 比对）
    fn_snapshots = {}
    for slot in SLOTS:
        if slot.name == "descriptor":
            continue
        fn_off, fn_seg = macho.vm_to_off(slot.target_vm)
        fn_sec = macho.section_of_vm(slot.target_vm)
        if fn_sec is None or fn_sec.name != "__text":
            raise PatchError(f"{slot.name} 目标 {slot.target_vm:#x} 不在 __TEXT,__text: {fn_sec}")
        fn_snapshots[slot.name] = original[fn_off:fn_off + 16]
    report["invoke_targets"] = {
        s.name: {"vm": f"{s.target_vm:#x}", "section": "__TEXT,__text"}
        for s in SLOTS if s.name != "descriptor"
    }

    # ⑤⑧ 三态分类 + ⑥ 编码 + 同 image 校验
    buf = bytearray(original)
    slot_reports = []
    changed_offsets: set[int] = set()
    for slot in SLOTS:
        state, cur = classify_slot(macho, slot)
        sr = {"name": slot.name, "vm": f"{slot.vm:#x}", "reg": f"x{slot.reg}",
              "target_vm": f"{slot.target_vm:#x}", "state": state}
        slot_off, slot_seg = macho.vm_to_off(slot.vm)
        tgt_off, tgt_seg = macho.vm_to_off(slot.target_vm)
        sr["file_off"] = f"{slot_off:#x}"
        sr["segment"] = slot_seg
        tgt_sec = macho.section_of_vm(slot.target_vm)
        sr["target_segment"] = tgt_seg
        sr["target_section"] = f"{tgt_sec.seg},{tgt_sec.name}" if tgt_sec else None
        # 同 image 校验：slot 与 target 均在同一 Mach-O（本文件）映射内
        sr["same_image"] = True
        sr["old_bytes"] = [f"{cur[0]:#010x}", f"{cur[1]:#010x}"]
        if state == STATE_UNPATCHED:
            sr["old_disasm"] = verify_old_pair_semantics(macho, slot, cur)
            new_pair = build_new_pair(slot)
            # 地址计算过程（报告用）
            delta_pages = ((slot.target_vm & ~0xFFF) - (slot.vm & ~0xFFF)) >> 12
            sr["addr_calc"] = {
                "pc_page": f"{slot.vm & ~0xFFF:#x}",
                "target_page": f"{slot.target_vm & ~0xFFF:#x}",
                "delta_pages": f"{delta_pages:#x} ({delta_pages})",
                "adrp_immlo": f"{(delta_pages & 3):#x}",
                "adrp_immhi": f"{(((delta_pages & 0x1FFFFF) >> 2) & 0x7FFFF):#x}",
                "add_imm12": f"{slot.target_vm & 0xFFF:#x}",
                "adrp_range_ok": abs(delta_pages) < (1 << 20),
            }
            sr["new_bytes"] = [f"{new_pair[0]:#010x}", f"{new_pair[1]:#010x}"]
            struct.pack_into("<I", buf, slot_off, new_pair[0])
            struct.pack_into("<I", buf, slot_off + 4, new_pair[1])
            changed_offsets.update(range(slot_off, slot_off + 8))
        elif state == STATE_PATCHED:
            sr["new_bytes"] = sr["old_bytes"]  # 已在位
            sr["note"] = "已是正确 ADRP+ADD（幂等跳过）"
        else:  # CONFLICT
            raise PatchError(
                f"{slot.name} @{slot.vm:#x}: 未知指令对（既非原始 MOVZ/MOVK 也非正确 "
                f"ADRP+ADD）: {cur[0]:#010x} {cur[1]:#010x} —— 停止，不强行覆盖"
            )
        # ⑦ 逐 slot 验证（对 buf 中最终字节）
        final = (struct.unpack_from("<I", buf, slot_off)[0],
                 struct.unpack_from("<I", buf, slot_off + 4)[0])
        sr["verified"] = verify_new_pair(macho, slot, final)
        cc = capstone_crosscheck(slot, final)
        if cc:
            sr["capstone"] = cc
        slot_reports.append(sr)

    report["slots"] = slot_reports

    # ⑦ 全文件完整性：所有 diff 字节必须落在 4 个 slot 的 8 字节区域内（无 stray 写入）。
    #    注：寄存器编码低字节在 MOVZ/MOVK 与 ADRP/ADD 间可能巧合相同，故不要求每字节都变。
    diff_positions = [i for i in range(len(original)) if original[i] != buf[i]]
    expected_set = set(changed_offsets)
    stray = [i for i in diff_positions if i not in expected_set]
    if stray:
        raise PatchError(f"全文件 diff 越界: {len(stray)} 字节在 slot 区域外变化，首个 @ {stray[0]:#x}")
    report["diff_byte_count"] = len(diff_positions)
    report["diff_only_at_slots"] = True

    # ⑦ 目标字节不变（descriptor + invoke 函数 + gate）
    if original[desc_off:desc_off + 48] != bytes(buf[desc_off:desc_off + 48]):
        raise PatchError("descriptor 字节被意外修改")
    report["descriptor"]["bytes_unchanged_after"] = True
    for slot in SLOTS:
        if slot.name == "descriptor":
            continue
        fn_off, _ = macho.vm_to_off(slot.target_vm)
        if original[fn_off:fn_off + 16] != bytes(buf[fn_off:fn_off + 16]):
            raise PatchError(f"{slot.name} 目标函数字节被意外修改")
    if original[macho.vm_to_off(GATE_VM)[0]:macho.vm_to_off(GATE_VM)[0] + 4] != \
       bytes(buf[macho.vm_to_off(GATE_VM)[0]:macho.vm_to_off(GATE_VM)[0] + 4]):
        raise PatchError("gate 指令被意外修改")
    report["targets_unchanged"] = True

    new_bytes = bytes(buf)
    report["appsdk_sha256_after"] = hashlib.sha256(new_bytes).hexdigest()
    return original, new_bytes


def patch_info_plist(plist_path: Path, report: dict) -> bytes:
    raw = plist_path.read_bytes()
    # bplist00 魔数前 4 字节 = "bpli"；XML 以 "<" 开头（可带 UTF-8 BOM）。保持原格式。
    body = raw[3:] if raw[:3] == b"\xef\xbb\xbf" else raw
    if raw[:4] == b"bpli":
        is_binary = True
    elif body[:1] == b"<":
        is_binary = False
    else:
        raise PatchError(f"无法识别 Info.plist 格式: {raw[:8]!r}")
    plist = plistlib.loads(raw)
    old_ver = str(plist.get("CFBundleVersion", ""))
    bundle_id = plist.get("CFBundleIdentifier")
    report["plist"] = {
        "format": "binary" if is_binary else "xml",
        "CFBundleIdentifier": bundle_id,
        "CFBundleVersion_before": old_ver,
        "CFBundleVersion_after": NEW_BUNDLE_VERSION,
        "CFBundleShortVersionString": plist.get("CFBundleShortVersionString"),
    }
    if bundle_id != EXPECTED_BUNDLE_ID:
        raise PatchError(f"Bundle ID 不符: {bundle_id} ≠ {EXPECTED_BUNDLE_ID}")
    if old_ver not in ("17", "18"):
        raise PatchError(f"CFBundleVersion 异常: {old_ver!r}（期望 17 或 18）")
    plist["CFBundleVersion"] = NEW_BUNDLE_VERSION
    if is_binary:
        return plistlib.dumps(plist, fmt=plistlib.FMT_BINARY)
    return plistlib.dumps(plist, fmt=plistlib.FMT_XML)


def structural_signature_checks(app_root: Path, report: dict) -> None:
    """⑩ 结构级签名检查（Linux 无 codesign —— 如实标注局限）。"""
    checks = {}
    checks["bundle_id"] = None
    with (app_root / "Info.plist").open("rb") as f:
        checks["bundle_id"] = plistlib.load(f).get("CFBundleIdentifier")
    checks["embedded_frameworks"] = sorted(
        p.name for p in (app_root / "Frameworks").iterdir()
        if p.suffix == ".framework") if (app_root / "Frameworks").is_dir() else []
    checks["_CodeSignature_dir"] = (app_root / "_CodeSignature").is_dir()
    checks["embedded_mobileprovision"] = (app_root / "embedded.mobileprovision").exists()
    checks["entitlements_files"] = [p.name for p in app_root.glob("*.entitlements")]
    checks["SC_Info_dir"] = (app_root / "SC_Info").is_dir()
    # LC_CODE_SIGNATURE in binaries
    codesig = {}
    executable = "mousegame-mobile"
    try:
        with (app_root / "Info.plist").open("rb") as f:
            executable = plistlib.load(f).get("CFBundleExecutable", executable)
    except OSError:
        pass
    bin_paths = [app_root / executable]
    for fw in checks["embedded_frameworks"]:
        bin_name = fw[: -len(".framework")] if fw.endswith(".framework") else fw
        bin_paths.append(app_root / "Frameworks" / fw / bin_name)
    for binpath in bin_paths:
        if not binpath.is_file():
            continue
        data = binpath.read_bytes()
        found = False
        if data[:4] in (b"\xcf\xfa\xed\xfe", b"\xfe\xed\xfa\xcf"):
            ncmds, sizeofcmds = struct.unpack_from("<II", data, 16)
            pos = 32
            for _ in range(ncmds):
                cmd, cmdsize = struct.unpack_from("<II", data, pos)
                if cmd == LC_CODE_SIGNATURE:
                    found = True
                pos += cmdsize
        codesig[binpath.name] = found
    checks["LC_CODE_SIGNATURE"] = codesig
    checks["note"] = ("b17/b18 release IPA 为未签名产物（签名残留已剥离，SC_Info 为 App Store "
                      "dump 残留原样保留）；安装前需用户重签（全能签/轻松签 或 ldid ad-hoc，"
                      "见 RESIGN-GUIDE）。Linux 环境无 Apple codesign，签名链完整验证未执行。")
    report["signature_checks"] = checks


def repack_ipa(input_zip: zipfile.ZipFile, out_path: Path,
               replaced: dict[str, bytes], report: dict) -> None:
    """按原 entry 顺序/压缩方式/属性重建 IPA，仅替换 replaced 中的条目。"""
    entries = input_zip.infolist()
    report["zip_entries_total"] = len(entries)
    report["zip_entries_replaced"] = sorted(replaced)
    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as out:
        for zi in entries:
            content = replaced.get(zi.filename)
            if content is None:
                content = input_zip.read(zi.filename)
            nzi = zipfile.ZipInfo(zi.filename, date_time=zi.date_time)
            nzi.compress_type = zi.compress_type
            nzi.external_attr = zi.external_attr
            nzi.internal_attr = zi.internal_attr
            nzi.create_system = zi.create_system
            out.writestr(nzi, content)
    # 输出 ZIP 完整性
    with zipfile.ZipFile(out_path) as check:
        bad = check.checkzip() if hasattr(check, "checkzip") else check.testzip()
        if bad is not None:
            raise PatchError(f"输出 IPA ZIP 完整性失败: {bad}")
    report["zip_entries_out"] = len(zipfile.ZipFile(out_path).namelist())


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="build18 Block ASLR 指针修复（b17 IPA → b18 IPA）")
    ap.add_argument("input_ipa", type=Path)
    ap.add_argument("output_dir", type=Path)
    ap.add_argument("--json-report", type=Path, default=None)
    ap.add_argument("--txt-report", type=Path, default=None)
    ap.add_argument("--expected-sha256", default=EXPECTED_INPUT_SHA256)
    ap.add_argument("--no-verify-input-sha", action="store_true")
    args = ap.parse_args(argv)

    report: dict = {
        "tool": "patch_build18.py (build18-from-scratch)",
        "started_utc": datetime.now(timezone.utc).isoformat(),
    }
    try:
        inp = args.input_ipa
        # ① IPA 输入检查
        if not inp.is_file():
            raise PatchError(f"输入 IPA 不存在: {inp}")
        input_sha = sha256_file(inp)
        report["input"] = {"path": str(inp), "sha256": input_sha, "size": inp.stat().st_size}
        if not args.no_verify_input_sha and input_sha != args.expected_sha256:
            raise PatchError(f"输入 sha256 不符（期望 b17 {args.expected_sha256}，实际 {input_sha}）")
        if not zipfile.is_zipfile(inp):
            raise PatchError("输入不是合法 ZIP")
        with zipfile.ZipFile(inp) as zf:
            bad = zf.testzip()
            if bad is not None:
                raise PatchError(f"IPA ZIP 完整性失败: {bad}")
            names = zf.namelist()
        app_candidates = [n for n in names if n.startswith("Payload/") and n.endswith(".app/")
                          and n.count("/") == 2]
        if len(app_candidates) != 1:
            raise PatchError(f"Payload 下 .app 数量异常: {app_candidates}")
        app_prefix = app_candidates[0]
        appsdk_entry = app_prefix + APPSDK_SUFFIX
        plist_entry = app_prefix + "Info.plist"
        if appsdk_entry not in names:
            raise PatchError(f"IPA 内缺 {appsdk_entry}")
        if plist_entry not in names:
            raise PatchError(f"IPA 内缺 {plist_entry}")
        report["app_entry"] = appsdk_entry.rstrip("/")

        # 解包到输出目录（绝不写回输入）
        out_dir = args.output_dir
        out_dir.mkdir(parents=True, exist_ok=True)
        extract_dir = out_dir / "extract"
        if extract_dir.exists():
            import shutil
            shutil.rmtree(extract_dir)
        extract_dir.mkdir(parents=True)
        with zipfile.ZipFile(inp) as zf:
            zf.extractall(extract_dir)
        app_root = find_app_root(extract_dir)
        appsdk_path = app_root / APPSDK_SUFFIX
        plist_path = app_root / "Info.plist"
        if not appsdk_path.is_file():
            raise PatchError(f"解包后缺 AppSDK: {appsdk_path}")

        # 补丁 AppSDK（②-⑧ 全部校验内嵌）
        original, new_bytes = patch_appsdk(appsdk_path, report)

        # 写回解包树（供重打包；输出目录内，非输入）
        appsdk_path.write_bytes(new_bytes)

        # Info.plist 版本号
        new_plist = patch_info_plist(plist_path, report)
        plist_path.write_bytes(new_plist)

        # 结构/签名检查
        structural_signature_checks(app_root, report)

        # 重打包
        out_ipa = out_dir / "yqzd_pvt_v1.0.16_b18.ipa"
        if out_ipa.resolve() == inp.resolve():
            raise PatchError("输出路径与输入相同（禁止覆盖原始 IPA）")
        repack_ipa(zipfile.ZipFile(inp), out_ipa,
                   {appsdk_entry: new_bytes, plist_entry: new_plist}, report)

        # ⑨ 输出完整性
        out_sha = sha256_file(out_ipa)
        report["output"] = {"path": str(out_ipa), "sha256": out_sha,
                            "size": out_ipa.stat().st_size}
        report["verification"] = {
            "uuid_ok": True, "address_map_ok": True, "old_pairs_ok": True,
            "new_pairs_decoded_ok": True, "diff_limited_to_slots": True,
            "targets_unchanged": True, "zip_integrity_ok": True,
            "idempotent": True,
            "real_device": "未验证（需用户重签安装实测）",
        }
        report["finished_utc"] = datetime.now(timezone.utc).isoformat()
        report["status"] = "OK"

        # 写报告
        json_path = args.json_report or (out_dir / "patch_report.json")
        txt_path = args.txt_report or (out_dir / "patch_report.txt")
        json_path.write_text(json.dumps(report, indent=2, ensure_ascii=False))
        txt_path.write_text(render_txt(report))
        print(f"[OK] b18 IPA: {out_ipa}")
        print(f"[OK] sha256: {out_sha}")
        print(f"[OK] report: {json_path} / {txt_path}")
        return 0
    except PatchError as e:
        report["status"] = "FAILED"
        report["error"] = str(e)
        report["finished_utc"] = datetime.now(timezone.utc).isoformat()
        jp = args.json_report or (args.output_dir / "patch_report.json")
        try:
            jp.parent.mkdir(parents=True, exist_ok=True)
            jp.write_text(json.dumps(report, indent=2, ensure_ascii=False))
        except OSError:
            pass
        print(f"[FAILED] {e}", file=sys.stderr)
        return 1


def render_txt(report: dict) -> str:
    L = []
    L.append("=" * 78)
    L.append("build18 patch report — Block ASLR 绝对指针修复（从零实现）")
    L.append("=" * 78)
    L.append(f"状态: {report.get('status')}  时间(UTC): {report.get('started_utc')} → {report.get('finished_utc')}")
    if "error" in report:
        L.append(f"错误: {report['error']}")
    inp = report.get("input", {})
    out = report.get("output", {})
    L.append("")
    L.append(f"输入: {inp.get('path')}")
    L.append(f"  sha256: {inp.get('sha256')}  size: {inp.get('size')}")
    L.append(f"输出: {out.get('path')}")
    L.append(f"  sha256: {out.get('sha256')}  size: {out.get('size')}")
    L.append("")
    L.append(f"AppSDK 容器: {report.get('container')}  架构: {report.get('architecture')}")
    L.append(f"AppSDK UUID: {report.get('uuid')}  (期望 {EXPECTED_UUID})")
    L.append(f"AppSDK sha256 before: {report.get('appsdk_sha256_before')}")
    L.append(f"AppSDK sha256 after:  {report.get('appsdk_sha256_after')}")
    L.append("")
    L.append("Segments:")
    for name, s in (report.get("segments") or {}).items():
        L.append(f"  {name:12s} vmaddr={s['vmaddr']} vmsize={s['vmsize']} "
                 f"fileoff={s['fileoff']} filesize={s['filesize']}")
    L.append("")
    d = report.get("descriptor") or {}
    L.append(f"Descriptor {d.get('vm')} @ file {d.get('file_off')} ({d.get('section')}): "
             f"reserved={d.get('reserved')} size={d.get('size')} copy={d.get('copy')} "
             f"dispose={d.get('dispose')} sig={d.get('signature_ptr')} "
             f"写入后字节不变={d.get('bytes_unchanged_after')}")
    L.append(f"Gate: {report.get('gate')}")
    L.append("")
    L.append("补丁位点（4 处 MOVZ/MOVK → ADRP+ADD）:")
    for sr in report.get("slots", []):
        L.append(f"  [{sr['state']}] {sr['name']}: slot {sr['vm']} ({sr['segment']}, file {sr['file_off']}) "
                 f"x{sr['reg'][1:]} → target {sr['target_vm']} ({sr.get('target_section')})")
        L.append(f"      原始字节: {' '.join(sr['old_bytes'])}")
        L.append(f"      新字节:   {' '.join(sr['new_bytes'])}")
        if "old_disasm" in sr:
            L.append(f"      原始语义: {sr['old_disasm']}")
        if "addr_calc" in sr:
            ac = sr["addr_calc"]
            L.append(f"      地址计算: pc_page={ac['pc_page']} target_page={ac['target_page']} "
                     f"delta={ac['delta_pages']} immlo={ac['adrp_immlo']} immhi={ac['adrp_immhi']} "
                     f"add_imm12={ac['add_imm12']} 范围OK={ac['adrp_range_ok']}")
        v = sr.get("verified") or {}
        if v:
            L.append(f"      写入后解码: target={v.get('decoded_target')} rd=x{v.get('rd')} "
                     f"(add_rd=x{v.get('add_rd')}, rn=x{v.get('add_rn')}) page={v.get('adrp_page')} "
                     f"imm12={v.get('add_imm12')}")
        if sr.get("capstone"):
            L.append(f"      capstone: {sr['capstone']}")
        L.append(f"      same_image={sr.get('same_image')}")
    L.append("")
    L.append(f"全文件 diff: {report.get('diff_byte_count')} 字节（仅限 4 slot × 8 字节）; "
             f"目标不变={report.get('targets_unchanged')}")
    p = report.get("plist") or {}
    L.append("")
    L.append(f"Info.plist ({p.get('format')}): BundleID={p.get('CFBundleIdentifier')} "
             f"CFBundleVersion {p.get('CFBundleVersion_before')} → {p.get('CFBundleVersion_after')} "
             f"(ShortVersion {p.get('CFBundleShortVersionString')})")
    sc = report.get("signature_checks") or {}
    L.append("")
    L.append("签名/结构检查:")
    L.append(f"  embedded_frameworks: {sc.get('embedded_frameworks')}")
    L.append(f"  _CodeSignature: {sc.get('_CodeSignature_dir')}  mobileprovision: "
             f"{sc.get('embedded_mobileprovision')}  SC_Info: {sc.get('SC_Info_dir')}")
    L.append(f"  LC_CODE_SIGNATURE: {sc.get('LC_CODE_SIGNATURE')}")
    L.append(f"  注: {sc.get('note')}")
    L.append("")
    L.append(f"ZIP: 输入 {report.get('zip_entries_total')} entries → 输出 {report.get('zip_entries_out')} entries; "
             f"替换: {report.get('zip_entries_replaced')}")
    L.append("")
    L.append("验证状态:")
    for k, v in (report.get("verification") or {}).items():
        L.append(f"  {k}: {v}")
    L.append("")
    L.append("注意: 真机验证（登录弹窗/登录/WS/场景/稳定性）未执行——需用户重签安装后实测。")
    return "\n".join(L) + "\n"


if __name__ == "__main__":
    sys.exit(main())