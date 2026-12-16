/* Android / browser bridge: save, share and (on Android) native folder picking. */
window.Host = (function () {
  "use strict";
  const A = window.AndroidHost;
  const pend = new Map();
  const tok = () => "t" + Date.now() + Math.random().toString(16).slice(2);
  const b64ToBytes = (s) => { const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };

  window.onAndroidResult = (t, ok, msg) => { const p = pend.get(t); if (!p) return; pend.delete(t); ok ? p.resolve(msg) : p.reject(new Error(msg || "Cancelled.")); };
  window.onAndroidFolderFile = (t, path, b64) => {
    const p = pend.get(t); if (!p) return;
    let f = p.files.get(path); if (!f) { f = []; p.files.set(path, f); }
    if (b64) f.push(b64ToBytes(b64));
    if (p.onProgress) p.onProgress(p.files.size);
  };
  window.onAndroidFolderDone = (t, ok, msg) => {
    const p = pend.get(t); if (!p) return; pend.delete(t);
    if (!ok) return p.reject(new Error(msg || "Could not read that folder."));
    const out = []; for (const [path, parts] of p.files) out.push({ path, blob: new Blob(parts) });
    p.resolve(out);
  };

  function blobChunks(blob, onChunk) {
    return blob.arrayBuffer().then((buf) => {
      const bytes = new Uint8Array(buf), step = 3 * 256 * 1024;
      for (let i = 0; i < bytes.length; i += step) {
        const s = bytes.subarray(i, Math.min(i + step, bytes.length)); let str = "";
        for (let j = 0; j < s.length; j += 0x6000) str += String.fromCharCode.apply(null, s.subarray(j, j + 0x6000));
        onChunk(btoa(str));
      }
    });
  }
  async function deliver(mode, name, blob, mime) {
    if (A) {
      const t = tok(); const done = new Promise((resolve, reject) => pend.set(t, { resolve, reject }));
      A.begin(t, mode, name, mime || "application/octet-stream");
      await blobChunks(blob, (c) => A.chunk(t, c));
      A.finish(t);
      return done;
    }
    if (mode === "share") {
      const file = new File([blob], name, { type: mime || "application/octet-stream" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return "Shared " + name; }
      throw new Error("Sharing isn't available here. Use SAVE instead.");
    }
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 20000);
    return "your downloads folder as " + name;
  }
  function pickFolder(onProgress) {
    if (!A || !A.pickFolder) return Promise.resolve(null); // caller falls back to <input webkitdirectory>
    const t = tok();
    return new Promise((resolve, reject) => { pend.set(t, { resolve, reject, files: new Map(), onProgress }); A.pickFolder(t); });
  }
  return { isAndroid: !!A, save: (n, b, m) => deliver("save", n, b, m), share: (n, b, m) => deliver("share", n, b, m), pickFolder };
})();
