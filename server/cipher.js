"use strict";
/**
 * 客户端 o4e-core 加密层精确复刻（Encoding: "x" = xorEncode/xorDecode）
 * 来源: x_v107/src/chunks/bundle.505a4.js (o4e-core.esm.mjs)
 *
 * "x" 线上格式: [4 字节头][密文]
 *   头 = magic('p','x') + 2 字节：低 16 位承载随机种子 t 的高字节 + XOR 密钥 r 的 8 bit（嵌在 bit6/4/2/0）
 *   密文 = 明文逐字节 XOR r（r ∈ [2,249]，随机）
 * 解码：从 e[2]/e[3] 的 bit6/4/2/0 还原 r，再对 index>=4 逐字节 XOR r，返回 subarray(4)。
 *
 * 客户端 connectServer 用 o.X = "x"，故私服收发均走此编解码。
 * 另附 autoDetect（对应客户端默认 encryptor De 的 magic 分流：pl=lx / px=x / pt=xtm），增强健壮性。
 */

function xorEncode(data) {
  const d = data instanceof Uint8Array ? data : new Uint8Array(data);
  const t = ~~(4294967295 * Math.random());
  const n = new Uint8Array(d.length + 4);
  n[0] = 255 & t; n[1] = (t >> 8) & 255; n[2] = (t >> 16) & 255; n[3] = (t >> 24) & 255;
  n.set(d, 4);
  const r = 2 + ~~(248 * Math.random());
  for (let s = n.length; --s >= 0;) n[s] ^= r;
  n[0] = 112; n[1] = 120; // 'p','x'
  n[2] = (170 & n[2]) | ((r >> 7 & 1) << 6) | ((r >> 6 & 1) << 4) | ((r >> 5 & 1) << 2) | ((r >> 4 & 1) << 0);
  n[3] = (170 & n[3]) | ((r >> 3 & 1) << 6) | ((r >> 2 & 1) << 4) | ((r >> 1 & 1) << 2) | ((r >> 0 & 1) << 0);
  return n;
}

function xorDecode(data) {
  const e = data instanceof Uint8Array ? data : new Uint8Array(data);
  const r =
    ((e[2] >> 6 & 1) << 7) | ((e[2] >> 4 & 1) << 6) | ((e[2] >> 2 & 1) << 5) | ((e[2] >> 0 & 1) << 4) |
    ((e[3] >> 6 & 1) << 3) | ((e[3] >> 4 & 1) << 2) | ((e[3] >> 2 & 1) << 1) | ((e[3] >> 0 & 1) << 0);
  for (let n = e.length; --n >= 4;) e[n] ^= r;
  return e.subarray(4);
}

// magic 分流（对应客户端 De.decrypt）：pl=108 lx, px=120 x, pt=116 xtm
function autoDetectDecrypt(data) {
  const e = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (e.length > 4 && e[0] === 112 && e[1] === 120) return xorDecode(e);       // "px"
  if (e.length > 4 && e[0] === 112 && e[1] === 108) return lxDecrypt(e);        // "pl" (lz4+xor，需 lz4)
  if (e.length > 3 && e[0] === 112 && e[1] === 116) return e.subarray(0);       // "pt" (xxtea，占位)
  return e;
}

// "lx" = lz4XorDecode：还原 r、XOR 前 100 字节（index 2..99），还原 lz4 magic，再 lz4 解压
function lxDecrypt(data) {
  const e = data instanceof Uint8Array ? data : new Uint8Array(data);
  const r =
    ((e[2] >> 6 & 1) << 7) | ((e[2] >> 4 & 1) << 6) | ((e[2] >> 2 & 1) << 5) | ((e[2] >> 0 & 1) << 4) |
    ((e[3] >> 6 & 1) << 3) | ((e[3] >> 4 & 1) << 2) | ((e[3] >> 2 & 1) << 1) | ((e[3] >> 0 & 1) << 0);
  const n = Math.min(100, e.length);
  for (let i = n; --i >= 2;) e[i] ^= r;
  e[0] = 4; e[1] = 34; e[2] = 77; e[3] = 24; // 还原 lz4 frame magic 0x184D2204
  try { return require("./lz4").decompressFrame(e); } catch (err) { return e.subarray(4); }
}

// "lx" 编码（私服 HTTP 响应用）：lz4 压缩 -> XOR 前 100 字节 -> magic 'pl' + 嵌 r
function lxEncrypt(data) {
  const lz4 = require("./lz4");
  const comp = lz4.compressFrame(data);
  const r = 2 + ~~(248 * Math.random());
  const n = Math.min(comp.length, 100);
  for (let i = n; --i >= 0;) comp[i] ^= r;
  comp[0] = 112; comp[1] = 108; // 'p','l'
  comp[2] = (170 & comp[2]) | ((r >> 7 & 1) << 6) | ((r >> 6 & 1) << 4) | ((r >> 5 & 1) << 2) | ((r >> 4 & 1) << 0);
  comp[3] = (170 & comp[3]) | ((r >> 3 & 1) << 6) | ((r >> 2 & 1) << 4) | ((r >> 1 & 1) << 2) | ((r >> 0 & 1) << 0);
  return comp;
}

module.exports = { xorEncode, xorDecode, autoDetectDecrypt, lxEncrypt, lxDecrypt };