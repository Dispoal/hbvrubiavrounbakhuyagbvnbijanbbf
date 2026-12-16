/* Minimal ZIP reader (stored + deflate) and writer (stored). */
window.Zip = (function () {
  "use strict";
  const table = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = table[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

  async function open(source) {
    const buf = source instanceof ArrayBuffer ? source : source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
    const view = new DataView(buf), dec = new TextDecoder();
    let end = -1;
    for (let at = view.byteLength - 22; at >= Math.max(0, view.byteLength - 65557); at--) if (view.getUint32(at, true) === 0x06054b50) { end = at; break; }
    if (end < 0) throw new Error("This file is not a valid ZIP/.fnfc archive.");
    const count = view.getUint16(end + 10, true);
    let cur = view.getUint32(end + 16, true);
    const entries = new Map();
    for (let i = 0; i < count; i++) {
      if (view.getUint32(cur, true) !== 0x02014b50) throw new Error("The archive's file index is damaged.");
      const method = view.getUint16(cur + 10, true), csize = view.getUint32(cur + 20, true), size = view.getUint32(cur + 24, true);
      const nl = view.getUint16(cur + 28, true), el = view.getUint16(cur + 30, true), cl = view.getUint16(cur + 32, true), off = view.getUint32(cur + 42, true);
      const name = dec.decode(new Uint8Array(buf, cur + 46, nl));
      if (!name.endsWith("/")) entries.set(name, { name, method, csize, size, off });
      cur += 46 + nl + el + cl;
    }
    async function read(name) {
      const e = entries.get(name); if (!e) throw new Error("Missing file in archive: " + name);
      const at = e.off;
      if (view.getUint32(at, true) !== 0x04034b50) throw new Error("A file in the archive is damaged: " + name);
      const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
      const raw = new Uint8Array(buf, start, e.csize);
      if (e.method === 0) return new Uint8Array(raw);
      if (e.method !== 8) throw new Error("Unsupported compression in archive: " + name);
      if (!window.DecompressionStream) throw new Error("This WebView cannot open compressed archives. Update Android System WebView.");
      const out = await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer();
      return new Uint8Array(out);
    }
    return { names: () => Array.from(entries.keys()), has: (n) => entries.has(n), read };
  }

  // files: Map<string, Uint8Array | Blob>
  async function build(files) {
    const enc = new TextEncoder(), parts = [], central = [];
    let offset = 0;
    const now = new Date();
    const dt = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dd = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    let count = 0;
    for (const [path, data] of files) {
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer());
      const name = enc.encode(path), crc = crc32(bytes);
      const l = new DataView(new ArrayBuffer(30));
      l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x0800, true);
      l.setUint16(10, dt, true); l.setUint16(12, dd, true); l.setUint32(14, crc, true);
      l.setUint32(18, bytes.length, true); l.setUint32(22, bytes.length, true); l.setUint16(26, name.length, true);
      parts.push(new Uint8Array(l.buffer), name, bytes);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint16(12, dt, true); c.setUint16(14, dd, true); c.setUint32(16, crc, true);
      c.setUint32(20, bytes.length, true); c.setUint32(24, bytes.length, true); c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
      central.push(new Uint8Array(c.buffer), name);
      offset += 30 + name.length + bytes.length; count++;
    }
    let cs = 0; central.forEach((p) => { cs += p.length; });
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, count, true); e.setUint16(10, count, true); e.setUint32(12, cs, true); e.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: "application/zip" });
  }
  return { open, build };
})();
