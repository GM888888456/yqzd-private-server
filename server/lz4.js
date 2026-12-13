"use strict";
/**
 * LZ4 frame 编解码 — 精确对齐客户端 lz4.js（o4e HTTP "lx" 编码用）
 * 实证常量: magic d=0x184D2204(407708164), p=0x80000000(未压缩块标志),
 *           块大小表 l={4:64K,5:256K,6:1M,7:4M}
 *
 * frame 布局（compressFrame 实证）:
 *   magic(4)=0x184D2204 | FLG(1)=0x40 | BD(1)=0x70(块max=l[7]=4M) | 校验字节(1,解码端跳过不校验)
 *   | 块* | endmark(4)=0
 *   块: u32 size；高位置 1 => 未压缩(后跟 size&0x7FFFFFFF 原始字节)；高 0 => 压缩(LZ4 block)
 *
 * 私服响应方向用「未压缩块」（简单且合法，客户端 decompressFrame 支持）；
 * 请求方向（客户端真实压缩）用 decompressBlock 标准 LZ4 块解压。
 */
const MAGIC = 0x184d2204;
const UNCOMPRESSED_FLAG = 0x80000000;
const BLOCK_MAX = { 4: 65536, 5: 262144, 6: 1048576, 7: 4194304 };

function readU32(buf, pos) {
  return (buf[pos] | buf[pos + 1] << 8 | buf[pos + 2] << 16 | buf[pos + 3] << 24) >>> 0;
}
function writeU32(out, val) {
  out.push(val & 0xff, (val >>> 8) & 0xff, (val >>> 16) & 0xff, (val >>> 24) & 0xff);
}

// 标准 LZ4 块解压（严格对齐客户端 decompressBlock 字面量/匹配扩展逻辑）
function decompressBlockExact(src, srcPos, srcLen, dst) {
  let dstPos = 0;
  const end = srcPos + srcLen;
  while (srcPos < end) {
    const token = src[srcPos++];
    let litLen = token >> 4;
    if (litLen > 0) {
      if (litLen === 15) {
        let b;
        do { b = src[srcPos++]; litLen += b; } while (b === 255);
      }
      const litEnd = srcPos + litLen;
      while (srcPos < litEnd) dst[dstPos++] = src[srcPos++];
    }
    if (srcPos >= end) break;
    const offset = src[srcPos] | src[srcPos + 1] << 8; srcPos += 2;
    let matchLen = token & 0x0f;
    if (matchLen === 15) {
      let b;
      do { b = src[srcPos++]; matchLen += b; } while (b === 255);
    }
    matchLen += 4;
    let mpos = dstPos - offset;
    const mEnd = mpos + matchLen;
    while (mpos < mEnd) dst[dstPos++] = dst[mpos++];
  }
  return dstPos;
}

/** 解压一个 LZ4 frame，返回明文 Uint8Array */
function decompressFrame(src) {
  const srcU8 = src instanceof Uint8Array ? src : new Uint8Array(src);
  let a = 0;
  if (readU32(srcU8, a) !== MAGIC) throw new Error("lz4: invalid magic");
  a += 4;
  const flg = srcU8[a++];
  if ((192 & flg) !== 64) throw new Error("lz4: incompatible descriptor " + (192 & flg));
  const hasBlockChecksum = (16 & flg) !== 0;
  const hasContentChecksum = (4 & flg) !== 0;
  const hasContentSize = (8 & flg) !== 0;
  const bd = srcU8[a++];
  const blockIdx = (bd >> 4) & 7;
  const blockMax = BLOCK_MAX[blockIdx];
  if (blockMax === undefined) throw new Error("lz4: invalid block size " + blockIdx);
  if (hasContentSize) a += 8;
  a++; // 跳过头校验字节（解码端不校验）

  const out = [];
  for (;;) {
    const size = readU32(srcU8, a); a += 4;
    if (size === 0) break; // end mark
    if (hasBlockChecksum) a += 4;
    if ((size & UNCOMPRESSED_FLAG) !== 0) {
      const n = size & 0x7fffffff;
      for (let i = 0; i < n; i++) out.push(srcU8[a++]);
    } else {
      const dst = new Uint8Array(blockMax);
      const written = decompressBlockExact(srcU8, a, size, dst);
      for (let i = 0; i < written; i++) out.push(dst[i]);
      a += size;
    }
  }
  if (hasContentChecksum) a += 4;
  return Uint8Array.from(out);
}

/** 压缩为 LZ4 frame（未压缩块，简单合法），用于私服 HTTP 响应 */
function compressFrame(src) {
  const data = src instanceof Uint8Array ? src : new Uint8Array(src);
  const out = [];
  writeU32(out, MAGIC);
  out.push(0x40); // FLG
  out.push(0x70); // BD -> block max 4M
  out.push(0x00); // 头校验字节（解码端跳过）
  // 单块未压缩（bon frame 远小于 4M）
  const n = data.length;
  writeU32(out, (UNCOMPRESSED_FLAG | n) >>> 0);
  for (let i = 0; i < n; i++) out.push(data[i]);
  writeU32(out, 0); // end mark
  return Uint8Array.from(out);
}

module.exports = { compressFrame, decompressFrame, decompressBlock: decompressBlockExact, MAGIC };