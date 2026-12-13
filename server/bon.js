"use strict";
/**
 * BON (Binary Object Notation) serializer — 精确复刻客户端 o4e-core/bon.esm.mjs
 * 来源: x_v107/src/chunks/bundle.505a4.js  (BonEncoder / BonDecoder / DataWriter / DataReader)
 *
 * 线上格式（type-tag 字节流，小端）:
 *   tag 0  null
 *   tag 1  int32   (LE)
 *   tag 2  int64   (low32 LE + high32 LE)
 *   tag 3  float32 (LE)
 *   tag 4  float64 (LE)
 *   tag 5  string  = 7bitInt(byteLen) + UTF8 bytes   （首次出现入 strMap）
 *   tag 6  bool    = 1 byte (0/1)
 *   tag 7  binary  = 7bitInt(len) + bytes
 *   tag 8  object/map = 7bitInt(count) + (key,value)*   —— Map 与 plain object 同 tag
 *   tag 9  array   = 7bitInt(len) + item*
 *   tag 10 datetime= int64(getTime())
 *   tag 99 string-ref = 7bitInt(strMap index)
 *
 * 7bitInt = LEB128 风格 varint（每字节低 7 位，最高位为续位标志）。
 */

// ---- 7bit varint ----
function write7BitInt(out, value) {
  let v = value | 0;
  // 与客户端 _write7BitInt 一致: while (v >= 128) emit 128|(v&0x7f), v>>>=7
  if (v < 0) { out.push(v & 0xff); return; } // 负数兜底（正常不出现）
  while (v >= 128) { out.push(128 | (v & 0x7f)); v >>>= 7; }
  out.push(v);
}
function read7BitInt(dec) {
  let result = 0, shift = 0, byte;
  do {
    byte = dec.buf[dec.pos++];
    result |= (byte & 0x7f) << shift;
    shift += 7;
  } while (byte & 0x80);
  return result;
}

// ---- Writer ----
class Writer {
  constructor() { this.b = []; }
  u8(v) { this.b.push(v & 0xff); }
  i16(v) { this.b.push(v & 0xff); this.b.push((v >> 8) & 0xff); }
  i32(v) { this.b.push(v & 0xff); this.b.push((v >> 8) & 0xff); this.b.push((v >> 16) & 0xff); this.b.push((v >> 24) & 0xff); }
  i64(v) {
    // writeInt32(low) + writeInt32(high)，与客户端 writeInt64 一致
    this.i32(v);
    if (v < 0) this.i32(~(-v / 4294967296));
    else this.i32(~~(v / 4294967296));
  }
  f32(v) { const b = Buffer.alloc(4); b.writeFloatLE(v); for (const x of b) this.b.push(x); }
  f64(v) { const b = Buffer.alloc(8); b.writeDoubleLE(v); for (const x of b) this.b.push(x); }
  str(s) {
    if (s.length === 0) { write7BitInt(this.b, 0); return; }
    const utf = Buffer.from(s, "utf8");
    write7BitInt(this.b, utf.length);
    for (const x of utf) this.b.push(x);
  }
  bytes(u8) { for (const x of u8) this.b.push(x); }
  out() { return Uint8Array.from(this.b); }
}

// ---- Encoder ----
class Encoder {
  constructor() { this.w = new Writer(); this.strMap = new Map(); }
  reset() { this.w = new Writer(); this.strMap.clear(); }

  encodeInt(v) { this.w.u8(1); this.w.i32(v); }
  encodeLong(v) { this.w.u8(2); if (typeof v === "number") this.w.i64(v); else { this.w.i32(v.low); this.w.i32(v.high); } }
  encodeFloat(v) { this.w.u8(3); this.w.f32(v); }
  encodeDouble(v) { this.w.u8(4); this.w.f64(v); }
  encodeNumber(v) {
    if (~~v !== v) { if (Math.floor(v) !== v) this.encodeDouble(v); else this.encodeLong(v); }
    else this.encodeInt(v);
  }
  encodeString(v) {
    const idx = this.strMap.get(v);
    if (idx !== undefined) { this.w.u8(99); write7BitInt(this.w.b, idx); }
    else { this.w.u8(5); this.w.str(v); this.strMap.set(v, this.strMap.size); }
  }
  encodeBoolean(v) { this.w.u8(6); this.w.u8(v ? 1 : 0); }
  encodeNull() { this.w.u8(0); }
  encodeDateTime(v) { this.w.u8(10); this.w.i64(v.getTime()); }
  encodeBinary(v) { this.w.u8(7); write7BitInt(this.w.b, v.byteLength); this.w.bytes(v); }
  encodeArray(v) { this.w.u8(9); write7BitInt(this.w.b, v.length); for (let i = 0; i < v.length; i++) this.encode(v[i]); }
  encodeMap(v) {
    this.w.u8(8); write7BitInt(this.w.b, v.size);
    v.forEach((value, key) => { this.encode(key); this.encode(value); });
  }
  encodeObject(v) {
    this.w.u8(8);
    const keys = [];
    for (const k in v) {
      if (k.startsWith("$")) continue;
      const t = typeof v[k];
      if (t === "function" || t === "undefined") continue;
      keys.push(k);
    }
    write7BitInt(this.w.b, keys.length);
    for (const k of keys) { this.encode(k); this.encode(v[k]); }
  }
  encode(v) {
    if (v != null) {
      switch (v.constructor) {
        case Number: return this.encodeNumber(v);
        case Boolean: return this.encodeBoolean(v);
        case String: return this.encodeString(v);
        case Int64: return this.encodeLong(v);
        case Array: return this.encodeArray(v);
        case Map: return this.encodeMap(v);
        case Date: return this.encodeDateTime(v);
        case Uint8Array: return this.encodeBinary(v);
        default:
          if (typeof v !== "object") return this.encodeNull();
          return this.encodeObject(v);
      }
    }
    return this.encodeNull();
  }
}

// Int64 标记类（与客户端 o.Int64 对齐；本服一般不产生）
class Int64 { constructor(high, low) { this.high = high; this.low = low; } }

// ---- Decoder ----
class Decoder {
  constructor() { this.buf = null; this.pos = 0; this.strArr = []; }
  reset(buf) { this.buf = buf; this.pos = 0; this.strArr = []; }
  u8() { return this.buf[this.pos++]; }
  i32() { return this.buf[this.pos++] | this.buf[this.pos++] << 8 | this.buf[this.pos++] << 16 | this.buf[this.pos++] << 24; }
  i64() { let t = this.i32(); if (t < 0) t += 4294967296; return t + 4294967296 * this.i32(); }
  f32() { const v = Buffer.from(this.buf.subarray(this.pos, this.pos + 4)).readFloatLE(0); this.pos += 4; return v; }
  f64() { const v = Buffer.from(this.buf.subarray(this.pos, this.pos + 8)).readDoubleLE(0); this.pos += 8; return v; }
  utf() { const len = read7BitInt(this); const s = Buffer.from(this.buf.subarray(this.pos, this.pos + len)).toString("utf8"); this.pos += len; return s; }
  bin(len) { const a = this.buf.subarray(this.pos, this.pos + len); this.pos += len; return new Uint8Array(a); }

  decode() {
    const tag = this.u8();
    switch (tag) {
      case 1: return this.i32();
      case 2: return this.i64();
      case 3: return this.f32();
      case 4: return this.f64();
      case 5: { const s = this.utf(); this.strArr.push(s); return s; }
      case 6: return this.u8() === 1;
      case 7: { const len = read7BitInt(this); return this.bin(len); }
      case 8: {
        const count = read7BitInt(this);
        const obj = {};
        for (let i = 0; i < count; i++) { const k = this.decode(); const val = this.decode(); obj[k] = val; }
        return obj;
      }
      case 9: {
        const len = read7BitInt(this);
        const arr = new Array(len);
        for (let i = 0; i < len; i++) arr[i] = this.decode();
        return arr;
      }
      case 10: return new Date(this.i64());
      case 99: return this.strArr[read7BitInt(this)];
      default: return null; // tag 0 / 未知
    }
  }
}

const _enc = new Encoder();
const _dec = new Decoder();

function encode(value) { _enc.reset(); _enc.encode(value); return _enc.w.out(); }
function decode(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  _dec.reset(u8); return _dec.decode();
}

module.exports = { encode, decode, Int64 };