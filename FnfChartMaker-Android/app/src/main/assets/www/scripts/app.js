/* Chart Maker: builds V-Slice .fnfc charts. */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const slug = (v, max = 40) => String(v || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/g, "");
  const round3 = (n) => Math.round(n * 1000) / 1000;
  const EPS = 1e-4;
  const LANE_COL = ["#c24b99", "#22d3ee", "#34d65a", "#f4453f"];
  const BUILTIN = {
    player: ["bf", "pico"],
    opp: ["dad", "spooky", "monster", "pico", "mom", "mom-car", "parents-christmas", "senpai", "senpai-angry", "spirit", "darnell", "tankman", "nene"],
    gf: ["gf", "gf-christmas", "gf-car", "gf-pixel", "gf-tankmen", "nene"],
    stage: ["mainStage", "spookyMansion", "phillyTrain", "limoRide", "mallXmas", "mallEvil", "school", "schoolEvil", "tankmanBattlefield"]
  };

  function fresh() {
    return {
      meta: { title: "", songId: "", artist: "", charter: "", album: "", stage: "mainStage", noteStyle: "funkin", player: "bf", gf: "gf", opp: "dad", prevStart: 0, prevEnd: 15000, num: 4, den: 4 },
      changes: [{ beat: 0, bpm: 120 }],
      diffs: { easy: { on: false, rating: 1, speed: 1 }, normal: { on: true, rating: 3, speed: 1.5 }, hard: { on: false, rating: 5, speed: 2 } },
      order: ["easy", "normal", "hard"],
      notes: { easy: [], normal: [], hard: [] },
      events: [],
      cur: "normal",
      variations: []
    };
  }
  let S = fresh();
  const R = {
    pos: 0, zoom: 64, snap: 4, mode: "edit", playing: false, rate: 1, dirty: true,
    ac: null, startMs: 0, startCtx: 0, srcs: [], lastBeat: 0,
    audio: { inst: null, pv: null, ov: null },
    undo: [], redo: [], clip: null, drag: null, idEdited: false,
    assets: new Map(), chars: [], stages: [], icons: {}, extra: new Map(), ff: null, cssW: 300, cssH: 300
  };

  /* ---------- small UI helpers ---------- */
  let toastTimer = 0;
  function toast(msg, kind) {
    const t = $("toast"); t.textContent = msg; t.className = "toast " + (kind || ""); t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, kind === "err" ? 7000 : 3500);
  }
  function busy(on, title, detail, pct) {
    $("busy").hidden = !on; if (!on) return;
    $("busyTitle").textContent = title || "Working…"; $("busyDetail").textContent = detail || "";
    $("busyFill").style.width = Math.max(2, Math.min(100, pct == null ? 8 : pct)) + "%";
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));

  /* ---------- tempo map ---------- */
  let TC = [];
  function rebuildTC() {
    const c = S.changes.slice().sort((a, b) => a.beat - b.beat);
    if (!c.length || c[0].beat !== 0) c.unshift({ beat: 0, bpm: c[0] ? c[0].bpm : 120 });
    let ms = 0;
    TC = c.map((x, i) => { if (i > 0) ms += (x.beat - c[i - 1].beat) * 60000 / c[i - 1].bpm; return { beat: x.beat, bpm: x.bpm, ms }; });
  }
  function beatToMs(b) { let i = TC.length - 1; while (i > 0 && TC[i].beat > b) i--; return TC[i].ms + (b - TC[i].beat) * 60000 / TC[i].bpm; }
  function msToBeat(ms) { let i = TC.length - 1; while (i > 0 && TC[i].ms > ms) i--; return TC[i].beat + (ms - TC[i].ms) * TC[i].bpm / 60000; }
  const beatsPerMeasure = () => Math.max(1, S.meta.num * 4 / S.meta.den);
  function audioDurMs() { let d = 0; for (const k of ["inst", "pv", "ov"]) if (R.audio[k] && R.audio[k].buffer) d = Math.max(d, R.audio[k].buffer.duration * 1000); return d; }
  function lastNoteBeat() { let m = 0; for (const d of S.order) for (const n of S.notes[d] || []) m = Math.max(m, n.b + n.len); return m; }
  function totalBeats() { return Math.max(msToBeat(audioDurMs()), lastNoteBeat() + 16, 32); }

  /* ---------- undo ---------- */
  const snap = () => JSON.stringify({ notes: S.notes, events: S.events });
  function pushUndo() { R.undo.push(snap()); if (R.undo.length > 60) R.undo.shift(); R.redo.length = 0; updateUndoBtns(); }
  function restore(json) { const o = JSON.parse(json); S.notes = o.notes; S.events = o.events; R.dirty = true; renderDiffRows(); saveDraftSoon(); }
  function undo() { if (!R.undo.length) return; R.redo.push(snap()); restore(R.undo.pop()); updateUndoBtns(); }
  function redo() { if (!R.redo.length) return; R.undo.push(snap()); restore(R.redo.pop()); updateUndoBtns(); }
  function updateUndoBtns() { $("undoBtn").disabled = !R.undo.length; $("redoBtn").disabled = !R.redo.length; }

  /* ---------- draft autosave ---------- */
  let draftTimer = 0;
  function saveDraftSoon() { clearTimeout(draftTimer); draftTimer = setTimeout(saveDraft, 1200); }
  function saveDraft() {
    try {
      const has = S.order.some((d) => (S.notes[d] || []).length) || S.meta.title;
      if (!has) return;
      localStorage.setItem("chartmaker.draft", JSON.stringify({ v: 1, S, idEdited: R.idEdited }));
    } catch (e) { /* storage full or unavailable */ }
  }

  /* ---------- forms ---------- */
  function fillForm() {
    document.querySelectorAll("[data-m]").forEach((el) => { el.value = S.meta[el.dataset.m] ?? ""; });
    $("bpm0").value = S.changes[0] ? S.changes[0].bpm : 120;
    renderChanges(); renderDiffRows(); renderDiffSel(); renderAudioSlots(); renderAssets(); renderSideHeads(); rebuildTC(); R.dirty = true;
  }
  function bindForms() {
    document.querySelectorAll("[data-m]").forEach((el) => {
      el.addEventListener("input", () => {
        const k = el.dataset.m;
        if (el.type === "number") { const n = parseFloat(el.value); S.meta[k] = Number.isFinite(n) ? n : 0; } else S.meta[k] = el.value;
        if (k === "title" && !R.idEdited) { S.meta.songId = slug(el.value); document.querySelector('[data-m="songId"]').value = S.meta.songId; }
        if (k === "songId") { R.idEdited = true; S.meta.songId = slug(el.value); }
        if (k === "num" || k === "den") { S.meta.num = Math.max(1, Math.round(S.meta.num || 4)); S.meta.den = Number($("tab-song").querySelector('[data-m="den"]').value) || 4; }
        if (k === "player" || k === "opp") { renderSideHeads(); renderAudioSlots(); }
        R.dirty = true; saveDraftSoon();
      });
    });
    $("bpm0").addEventListener("input", () => { const n = parseFloat($("bpm0").value); if (n > 0) { S.changes[0].bpm = n; rebuildTC(); R.dirty = true; saveDraftSoon(); } });
    $("chAdd").addEventListener("click", () => {
      const beat = parseFloat($("chBeat").value), bpm = parseFloat($("chBpm").value);
      if (!(beat > 0) || !(bpm > 0)) return toast("Enter a beat above 0 and a BPM above 0.", "err");
      S.changes = S.changes.filter((c) => Math.abs(c.beat - beat) > EPS); S.changes.push({ beat, bpm });
      rebuildTC(); renderChanges(); R.dirty = true; saveDraftSoon();
    });
    $("diffAdd").addEventListener("click", () => {
      const n = slug($("diffNew").value, 20); if (!n) return;
      if (!S.order.includes(n)) { S.order.push(n); S.diffs[n] = { on: true, rating: 1, speed: 1.5 }; S.notes[n] = []; }
      $("diffNew").value = ""; renderDiffRows(); renderDiffSel(); saveDraftSoon();
    });
    $("prevFromPos1").addEventListener("click", () => { S.meta.prevStart = Math.max(0, Math.round(beatToMs(R.pos))); fillMetaOnly(); });
    $("prevFromPos2").addEventListener("click", () => { S.meta.prevEnd = Math.max(0, Math.round(beatToMs(R.pos))); fillMetaOnly(); });
  }
  function fillMetaOnly() { document.querySelectorAll("[data-m]").forEach((el) => { el.value = S.meta[el.dataset.m] ?? ""; }); saveDraftSoon(); }
  function renderChanges() {
    const box = $("changeList"); box.innerHTML = "";
    const list = S.changes.slice().sort((a, b) => a.beat - b.beat).filter((c) => c.beat > 0);
    if (!list.length) { box.innerHTML = '<div class="hint">No tempo changes.</div>'; return; }
    for (const c of list) {
      const d = document.createElement("div"); d.className = "item";
      d.innerHTML = "<span>Beat " + c.beat + " → " + c.bpm + " BPM</span>";
      const b = document.createElement("button"); b.className = "btn sm"; b.textContent = "Remove";
      b.onclick = () => { S.changes = S.changes.filter((x) => x !== c); rebuildTC(); renderChanges(); R.dirty = true; saveDraftSoon(); };
      d.appendChild(b); box.appendChild(d);
    }
  }
  const BASE_DIFFS = ["easy", "normal", "hard"];
  function renderDiffRows() {
    const box = $("diffRows"); box.innerHTML = '<div class="dhead"><span></span><span>Difficulty</span><span>Rating</span><span>Speed</span><span></span></div>';
    for (const d of S.order) {
      const row = document.createElement("div"); row.className = "drow";
      const cnt = (S.notes[d] || []).length;
      row.innerHTML = '<input type="checkbox" ' + (S.diffs[d].on ? "checked" : "") + '><div class="nm">' + d + "<small>" + cnt + " notes</small></div>" +
        '<input type="number" min="0" step="1" value="' + S.diffs[d].rating + '"><input type="number" min="0.1" step="0.1" value="' + S.diffs[d].speed + '">';
      const [cb, , rt, sp] = row.children;
      cb.onchange = () => { S.diffs[d].on = cb.checked; if (!S.notes[d]) S.notes[d] = []; renderDiffSel(); saveDraftSoon(); };
      rt.oninput = () => { S.diffs[d].rating = parseInt(rt.value) || 0; saveDraftSoon(); };
      sp.oninput = () => { S.diffs[d].speed = parseFloat(sp.value) || 1; saveDraftSoon(); };
      const del = document.createElement("button"); del.className = "btn sm"; del.textContent = "✕"; del.style.visibility = BASE_DIFFS.includes(d) ? "hidden" : "visible";
      del.onclick = () => { S.order = S.order.filter((x) => x !== d); delete S.diffs[d]; delete S.notes[d]; renderDiffRows(); renderDiffSel(); saveDraftSoon(); };
      row.appendChild(del); box.appendChild(row);
    }
  }
  const enabledDiffs = () => S.order.filter((d) => S.diffs[d] && S.diffs[d].on);
  function renderDiffSel() {
    const en = enabledDiffs(), sel = $("diffSel"), cf = $("copyFromSel");
    sel.innerHTML = ""; cf.innerHTML = "";
    if (!en.length) { sel.innerHTML = "<option>(none)</option>"; return; }
    if (!en.includes(S.cur)) S.cur = en[0];
    for (const d of en) { const o = document.createElement("option"); o.value = o.textContent = d; sel.appendChild(o); }
    for (const d of S.order) { if (d === S.cur) continue; const o = document.createElement("option"); o.value = d; o.textContent = d + " (" + (S.notes[d] || []).length + ")"; cf.appendChild(o); }
    sel.value = S.cur; R.dirty = true;
  }

  /* ---------- audio ---------- */
  function ensureAC() {
    if (!R.ac) {
      R.ac = new (window.AudioContext || window.webkitAudioContext)();
      R.gInst = R.ac.createGain(); R.gVoc = R.ac.createGain(); R.gInst.connect(R.ac.destination); R.gVoc.connect(R.ac.destination); applyVols();
    }
    if (R.ac.state === "suspended") R.ac.resume();
    return R.ac;
  }
  function applyVols() { if (!R.ac) return; R.gInst.gain.value = parseFloat($("volInst").value); R.gVoc.gain.value = parseFloat($("volVoc").value); }
  const isOgg = (u) => u.length > 4 && u[0] === 0x4F && u[1] === 0x67 && u[2] === 0x67 && u[3] === 0x53;
  function isVorbis(u) { const s = String.fromCharCode.apply(null, u.subarray(0, Math.min(u.length, 160))); return s.includes("vorbis"); }
  const absUrl = (p) => new URL(p, location.href).href;
  function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("Could not load " + src)); document.head.appendChild(s); }); }
  async function ffmpeg() {
    if (R.ff) return R.ff;
    try { if (!window.FFmpegWASM) await loadScript("vendor/ffmpeg.js"); } catch (e) { throw new Error("The audio converter is missing from this build. Use .ogg audio files instead."); }
    const wasmParts = await Promise.all(["vendor/ffmpeg-core.part1.bin", "vendor/ffmpeg-core.part2.bin"].map(async (u) => {
      const r = await fetch(u); if (!r.ok) throw new Error("The audio converter is missing from this build. Use .ogg audio files instead."); return r.arrayBuffer();
    }));
    const wasmUrl = URL.createObjectURL(new Blob(wasmParts, { type: "application/wasm" }));
    const ff = new window.FFmpegWASM.FFmpeg();
    ff.on("progress", (e) => { if (Number.isFinite(e && e.progress)) busy(true, "Converting audio to .ogg", "Encoding…", 20 + Math.min(1, Math.max(0, e.progress)) * 70); });
    await ff.load({ coreURL: absUrl("vendor/ffmpeg-core.js"), wasmURL: wasmUrl });
    R.ff = ff; return ff;
  }
  async function toOgg(raw, name) {
    const ff = await ffmpeg();
    const ext = (String(name).split(".").pop() || "bin").replace(/[^a-z0-9]/gi, "") || "bin";
    const inp = "in." + ext, out = "out.ogg";
    await ff.writeFile(inp, raw);
    const code = await ff.exec(["-hide_banner", "-loglevel", "error", "-i", inp, "-map", "0:a:0", "-vn", "-c:a", "libvorbis", "-q:a", "5", "-ar", "44100", "-ac", "2", "-y", out]);
    if (code !== 0) throw new Error("That audio file could not be converted. Try a different file.");
    const data = await ff.readFile(out);
    try { await ff.deleteFile(inp); await ff.deleteFile(out); } catch (e) { /* ignore */ }
    return new Uint8Array(data);
  }
  async function decode(bytes) { return ensureAC().decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)); }
  async function setAudio(slot, file) {
    busy(true, "Reading audio", file.name, 8);
    try {
      const raw = new Uint8Array(await file.arrayBuffer());
      let ogg, buffer = null;
      if (isOgg(raw) && isVorbis(raw)) { ogg = raw; buffer = await decode(raw); }
      else {
        try { buffer = await decode(raw.slice()); } catch (e) { buffer = null; }
        busy(true, "Converting audio to .ogg", "Loading the converter (first time only)…", 15);
        ogg = await toOgg(raw, file.name);
        if (!buffer) buffer = await decode(ogg);
      }
      R.audio[slot] = { name: file.name, ogg, buffer };
      renderAudioSlots(); R.dirty = true; updateSeek(); saveDraftSoon();
      toast("Loaded " + file.name, "ok");
    } catch (e) { toast(e.message || "That audio file could not be loaded.", "err"); }
    finally { busy(false); }
  }
  function renderAudioSlots() {
    const box = $("audioSlots"); box.innerHTML = "";
    const defs = [["inst", "Instrumental (required)", "Inst.ogg"], ["pv", "Player voices (optional)", "Voices-" + (S.meta.player || "player") + ".ogg"], ["ov", "Opponent voices (optional)", "Voices-" + (S.meta.opp || "opponent") + ".ogg"]];
    for (const [k, label, out] of defs) {
      const a = R.audio[k], d = document.createElement("div"); d.className = "slot";
      d.innerHTML = "<b>" + label + '</b><div class="st ' + (a ? "ok" : "") + '">' + (a ? a.name + " · " + (a.buffer.duration).toFixed(1) + "s → " + out : "Not set · exports as " + out) + "</div>";
      const row = document.createElement("div"); row.className = "row wrap"; row.style.marginTop = "0";
      const lab = document.createElement("label"); lab.className = "btn sm file"; lab.innerHTML = (a ? "Replace" : "Choose audio") + '<input type="file" accept="audio/*,.ogg,.mp3,.wav,.flac,.m4a,.aac">';
      lab.querySelector("input").onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) setAudio(k, f); };
      row.appendChild(lab);
      if (a) { const b = document.createElement("button"); b.className = "btn sm"; b.textContent = "Remove"; b.onclick = () => { if (R.playing) stopPlay(); R.audio[k] = null; renderAudioSlots(); updateSeek(); R.dirty = true; }; row.appendChild(b); }
      d.appendChild(row); box.appendChild(d);
    }
  }

  /* ---------- character assets (folder / zip) ---------- */
  function normRoot(list) {
    let items = list.map((x) => ({ path: x.path.replace(/\\/g, "/").replace(/^\.?\/+/, ""), blob: x.blob }));
    const markers = [/(^|\/)data\/characters\//, /(^|\/)data\/stages\//, /(^|\/)data\/players\//, /(^|\/)images\/characters\//, /(^|\/)_polymod_meta\.json$/];
    let best = null;
    for (const it of items) for (const m of markers) { const mm = m.exec(it.path); if (mm) { const prefix = it.path.slice(0, mm.index + (mm[1] ? 1 : 0)); if (best === null || prefix.length < best.length) best = prefix; break; } }
    if (best === null) return null;
    return items.filter((it) => it.path.startsWith(best)).map((it) => ({ path: it.path.slice(best.length), blob: it.blob }));
  }
  async function iconUrl(blob) {
    try {
      const bmp = await createImageBitmap(blob), sh = Math.min(bmp.width, bmp.height);
      const c = document.createElement("canvas"); c.width = c.height = 52; c.getContext("2d").drawImage(bmp, 0, 0, sh, sh, 0, 0, 52, 52);
      return c.toDataURL("image/png");
    } catch (e) { return ""; }
  }
  async function ingestAssets(list) {
    busy(true, "Reading assets", "Looking for characters and stages…", 10);
    try {
      const items = normRoot(list);
      if (!items) throw new Error("No characters or stages found. Pick the mod folder that contains the data and images folders.");
      R.assets = new Map(items.map((i) => [i.path, i.blob])); R.chars = []; R.stages = []; R.icons = {};
      const players = new Set();
      for (const p of R.assets.keys()) { const m = /^data\/players\/([^/]+)\.json$/.exec(p); if (m) players.add(m[1]); }
      for (const [p, blob] of R.assets) {
        let m = /^data\/characters\/([^/]+)\.json$/.exec(p);
        if (m) {
          let name = m[1], iconId = m[1];
          try { const j = JSON.parse(await blob.text()); if (j.name) name = j.name; if (j.healthIcon && j.healthIcon.id) iconId = j.healthIcon.id; } catch (e) { /* keep defaults */ }
          R.chars.push({ id: m[1], name, playable: players.has(m[1]), iconId });
        }
        m = /^data\/stages\/([^/]+)\.json$/.exec(p); if (m) R.stages.push(m[1]);
      }
      for (const c of R.chars) { const b = R.assets.get("images/icons/icon-" + c.iconId + ".png") || R.assets.get("images/icons/icon-" + c.id + ".png"); if (b) R.icons[c.id] = await iconUrl(b); }
      renderAssets(); renderSideHeads();
      toast("Found " + R.chars.length + " characters and " + R.stages.length + " stages.", "ok");
    } catch (e) { toast(e.message, "err"); }
    finally { busy(false); }
  }
  function renderAssets() {
    const dl = (id, det, base) => { const el = $(id); el.innerHTML = ""; for (const v of [...new Set([...det, ...base])]) { const o = document.createElement("option"); o.value = v; el.appendChild(o); } };
    const det = R.chars;
    dl("dl-player", det.filter((c) => c.playable).map((c) => c.id), BUILTIN.player);
    dl("dl-opp", det.filter((c) => !c.playable).map((c) => c.id), BUILTIN.opp);
    dl("dl-gf", det.map((c) => c.id), BUILTIN.gf);
    dl("dl-stage", R.stages, BUILTIN.stage);
    const has = R.assets.size > 0;
    $("clearAssets").hidden = !has;
    $("assetInfo").textContent = has ? ("Loaded " + R.assets.size + " files · " + R.chars.length + " characters (" + R.chars.filter((c) => c.playable).length + " playable) · " + R.stages.length + " stages") : "No assets loaded yet.";
    const box = $("assetChips"); box.innerHTML = "";
    for (const c of R.chars) {
      const d = document.createElement("div"); d.className = "chip";
      d.innerHTML = '<i class="icon" style="width:22px;height:22px' + (R.icons[c.id] ? ";background-image:url(" + R.icons[c.id] + ")" : "") + '"></i><span>' + c.name + "</span>";
      for (const [label, key] of [["P", "player"], ["O", "opp"]]) {
        const b = document.createElement("button"); b.className = "btn sm"; b.style.padding = "4px 8px"; b.textContent = label; b.title = "Use as " + (key === "opp" ? "opponent" : key);
        b.onclick = () => { S.meta[key] = c.id; fillMetaOnly(); renderSideHeads(); renderAudioSlots(); R.dirty = true; };
        d.appendChild(b);
      }
      box.appendChild(d);
    }
    for (const s of R.stages) {
      const d = document.createElement("div"); d.className = "chip"; d.style.paddingLeft = "10px";
      d.innerHTML = "<span>Stage: " + s + "</span>";
      const b = document.createElement("button"); b.className = "btn sm"; b.style.padding = "4px 8px"; b.textContent = "Use";
      b.onclick = () => { S.meta.stage = s; fillMetaOnly(); };
      d.appendChild(b); box.appendChild(d);
    }
  }
  function renderSideHeads() {
    const set = (iconEl, nameEl, id, label) => {
      nameEl.textContent = label + ": " + (id || "?");
      iconEl.style.backgroundImage = R.icons[id] ? "url(" + R.icons[id] + ")" : "";
    };
    set($("oppIcon"), $("oppName"), S.meta.opp, "Opponent"); set($("plIcon"), $("plName"), S.meta.player, "Player");
  }

  /* ---------- notes & events ---------- */
  const curNotes = () => S.notes[S.cur] || (S.notes[S.cur] = []);
  const sortNotes = () => curNotes().sort((a, b) => a.b - b.b || a.lane - b.lane);
  function afterEdit() { R.dirty = true; saveDraftSoon(); }
  function toggleNote(lane, b) {
    if (b < -EPS || !enabledDiffs().length) return;
    pushUndo(); const arr = curNotes(); const i = arr.findIndex((n) => n.lane === lane && Math.abs(n.b - b) < EPS);
    if (i >= 0) arr.splice(i, 1); else { arr.push({ b: Math.max(0, b), lane, len: 0 }); sortNotes(); }
    afterEdit();
  }
  function setHold(lane, b, len) {
    if (b < -EPS || !enabledDiffs().length) return;
    pushUndo(); const arr = curNotes(); let n = arr.find((x) => x.lane === lane && Math.abs(x.b - b) < EPS);
    if (!n) { n = { b: Math.max(0, b), lane, len: 0 }; arr.push(n); }
    n.len = len >= 1 / R.snap - EPS ? len : 0; sortNotes(); afterEdit();
  }
  function cycleCamera(b) {
    if (b < -EPS) return; pushUndo();
    const i = S.events.findIndex((e) => e.e === "FocusCamera" && Math.abs(e.b - b) < EPS);
    if (i < 0) S.events.push({ b: Math.max(0, b), e: "FocusCamera", v: { char: 1 } });
    else { const c = S.events[i].v && S.events[i].v.char; if (c === 1) S.events[i].v = { char: 0 }; else if (c === 0) S.events[i].v = { char: 2 }; else S.events.splice(i, 1); }
    S.events.sort((a, b2) => a.b - b2.b); afterEdit();
  }
  function measureRange() { const m = beatsPerMeasure(), i = Math.floor(R.pos / m + EPS); return [i * m, (i + 1) * m - EPS, i]; }
  function inRange(n, a, b) { return n.b >= a - EPS && n.b <= b; }

  /* ---------- drawing ---------- */
  const cv = $("cv"), g = cv.getContext("2d"), GUT = 26;
  function resize() {
    const r = $("stage").getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    if (r.width < 10) return;
    R.cssW = r.width; R.cssH = r.height; cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0); R.dirty = true;
  }
  new ResizeObserver(resize).observe($("stage"));
  const lineYof = () => Math.round(R.cssH * 0.2);
  function arrowPath(s) {
    g.beginPath(); g.moveTo(0, -s); g.lineTo(s, -s * 0.05); g.lineTo(s * 0.42, -s * 0.05); g.lineTo(s * 0.42, s); g.lineTo(-s * 0.42, s); g.lineTo(-s * 0.42, -s * 0.05); g.lineTo(-s, -s * 0.05); g.closePath();
  }
  function drawArrow(cx, cy, size, lane, alpha, outline) {
    g.save(); g.translate(cx, cy); g.rotate([-Math.PI / 2, Math.PI, 0, Math.PI / 2][lane % 4]); g.globalAlpha = alpha; arrowPath(size / 2);
    if (outline) { g.lineWidth = 2; g.strokeStyle = "rgba(255,255,255,.5)"; g.stroke(); }
    else { g.fillStyle = LANE_COL[lane % 4]; g.fill(); g.lineWidth = 2; g.strokeStyle = "rgba(0,0,0,.6)"; g.stroke(); }
    g.restore();
  }
  function drawTail(cx, y1, y2, size, lane, alpha) {
    const w = size * 0.32; if (y2 <= y1) return;
    g.save(); g.globalAlpha = alpha; g.fillStyle = LANE_COL[lane % 4]; g.fillRect(cx - w / 2, y1, w, y2 - y1);
    g.beginPath(); g.arc(cx, y2, w / 2, 0, Math.PI * 2); g.fill(); g.restore();
  }
  function draw() {
    const W = R.cssW, H = R.cssH, ppb = R.zoom, lineY = lineYof(), laneW = (W - GUT) / 8, div = R.snap, bpmM = beatsPerMeasure();
    g.clearRect(0, 0, W, H); g.fillStyle = "#0b0d0f"; g.fillRect(0, 0, W, H);
    g.fillStyle = "rgba(255,255,255,.028)"; g.fillRect(GUT + laneW * 4, 0, laneW * 4, H);
    const top = R.pos - lineY / ppb, bot = R.pos + (H - lineY) / ppb;
    g.font = "10px system-ui"; g.textBaseline = "top";
    for (let k = Math.floor(top * div); k <= Math.ceil(bot * div); k++) {
      const onBeat = k % div === 0; if (!onBeat && ppb / div < 9) continue;
      const b = k / div, y = lineY + (b - R.pos) * ppb, meas = onBeat && Math.abs(b / bpmM - Math.round(b / bpmM)) < 1e-6;
      g.strokeStyle = meas ? "rgba(255,255,255,.55)" : onBeat ? "rgba(255,255,255,.2)" : "rgba(255,255,255,.07)"; g.lineWidth = meas ? 1.5 : 1;
      g.beginPath(); g.moveTo(GUT, y + .5); g.lineTo(W, y + .5); g.stroke();
      if (meas && b >= -EPS) { g.fillStyle = "rgba(255,255,255,.6)"; g.fillText("M" + (Math.round(b / bpmM) + 1), GUT + 3, y + 2); }
    }
    g.strokeStyle = "rgba(255,255,255,.08)"; g.lineWidth = 1;
    for (let i = 0; i <= 8; i++) { g.strokeStyle = i === 4 ? "rgba(255,255,255,.4)" : "rgba(255,255,255,.07)"; g.beginPath(); g.moveTo(GUT + laneW * i + .5, 0); g.lineTo(GUT + laneW * i + .5, H); g.stroke(); }
    for (let i = 1; i < TC.length; i++) { const y = lineY + (TC[i].beat - R.pos) * ppb; if (y < -20 || y > H + 20) continue; g.strokeStyle = "#f0a040"; g.beginPath(); g.moveTo(GUT, y); g.lineTo(W, y); g.stroke(); g.fillStyle = "#f0a040"; g.fillText(TC[i].bpm + " BPM", W - 62, y + 3); }
    // beat < 0 shade
    const zeroY = lineY - R.pos * ppb; if (zeroY > 0) { g.fillStyle = "rgba(0,0,0,.45)"; g.fillRect(GUT, 0, W - GUT, Math.min(H, zeroY)); }
    // gutter + events
    g.fillStyle = "#12161a"; g.fillRect(0, 0, GUT, H);
    for (const e of S.events) {
      const y = lineY + (e.b - R.pos) * ppb; if (y < -12 || y > H + 12) continue;
      const c = e.e === "FocusCamera" && e.v ? e.v.char : -1, col = c === 0 ? "#3b82f6" : c === 1 ? "#a855f7" : c === 2 ? "#ec4899" : "#6b7280";
      g.fillStyle = col; g.fillRect(2, y - 8, GUT - 4, 16); g.fillStyle = "#fff"; g.textBaseline = "middle"; g.textAlign = "center"; g.fillText(c === 0 ? "P" : c === 1 ? "O" : c === 2 ? "G" : "•", GUT / 2, y); g.textAlign = "left"; g.textBaseline = "top";
    }
    const size = Math.min(laneW * 0.86, 46);
    for (const n of curNotes()) {
      const y = lineY + (n.b - R.pos) * ppb, y2 = n.len > 0 ? lineY + (n.b + n.len - R.pos) * ppb : y;
      if (y2 < -size || y > H + size) continue;
      const cx = GUT + laneW * (n.lane + .5);
      if (n.len > 0) drawTail(cx, y, y2, size, n.lane, .7);
      drawArrow(cx, y, size, n.lane, 1, false);
    }
    if (R.drag) { const d = R.drag, cx = GUT + laneW * (d.lane + .5), y = lineY + (d.b0 - R.pos) * ppb, y2 = lineY + (d.b1 - R.pos) * ppb; drawTail(cx, y, y2, size, d.lane, .5); drawArrow(cx, y, size, d.lane, .6, false); }
    g.strokeStyle = "#f0a040"; g.lineWidth = 2; g.beginPath(); g.moveTo(GUT, lineY); g.lineTo(W, lineY); g.stroke();
    for (let l = 0; l < 8; l++) drawArrow(GUT + laneW * (l + .5), lineY, size, l, .45, true);
  }

  /* ---------- pointer interaction ---------- */
  const yToBeat = (y) => R.pos + (y - lineYof()) / R.zoom;
  const snapB = (b) => Math.round(b * R.snap) / R.snap;
  let P = null;
  function setPos(b, restart) {
    R.pos = Math.max(-2, Math.min(totalBeats(), b)); R.dirty = true; updateTimeUI(); updateSeek();
    if (restart && R.playing) { startPlay(); }
  }
  cv.addEventListener("pointerdown", (e) => {
    e.preventDefault(); cv.setPointerCapture(e.pointerId);
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, laneW = (R.cssW - GUT) / 8;
    P = { x0: x, y0: y, pos0: R.pos, moved: false, b: snapB(yToBeat(y)) };
    if (x < GUT) P.kind = "gutter"; else { P.lane = Math.max(0, Math.min(7, Math.floor((x - GUT) / laneW))); P.kind = R.mode === "pan" ? "pan" : "edit"; }
  });
  cv.addEventListener("pointermove", (e) => {
    if (!P) return; const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (Math.abs(y - P.y0) > 8 || Math.abs(x - P.x0) > 8) P.moved = true;
    if (P.kind === "pan" || P.kind === "gutter") { if (P.moved) setPos(P.pos0 - (y - P.y0) / R.zoom, true); }
    else if (P.moved) { R.drag = { lane: P.lane, b0: P.b, b1: Math.max(P.b, snapB(yToBeat(y))) }; R.dirty = true; }
  });
  function endPointer(e, cancel) {
    if (!P) return; const p = P; P = null; const d = R.drag; R.drag = null; R.dirty = true;
    if (cancel) return;
    if (p.kind === "edit") { if (!p.moved) toggleNote(p.lane, p.b); else if (d) setHold(d.lane, d.b0, d.b1 - d.b0); }
    else if (p.kind === "gutter" && !p.moved) cycleCamera(p.b);
  }
  cv.addEventListener("pointerup", (e) => endPointer(e, false));
  cv.addEventListener("pointercancel", (e) => endPointer(e, true));
  cv.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (e.ctrlKey) { R.zoom = Math.max(24, Math.min(160, R.zoom * (e.deltaY < 0 ? 1.1 : 0.9))); $("zoom").value = R.zoom; R.dirty = true; }
    else setPos(R.pos + e.deltaY / R.zoom, true);
  }, { passive: false });
  document.addEventListener("keydown", (e) => {
    if (!$("tab-chart").classList.contains("active") || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
    if (e.code === "Space") { e.preventDefault(); togglePlay(); }
    else if (/^[1-8]$/.test(e.key)) toggleNote(Number(e.key) - 1, snapB(R.pos));
    else if (e.key === "ArrowDown") setPos(R.pos + 1 / R.snap, true); else if (e.key === "ArrowUp") setPos(R.pos - 1 / R.snap, true);
    else if ((e.ctrlKey || e.metaKey) && e.key === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  });

  /* ---------- playback ---------- */
  function stopSources() { for (const s of R.srcs) { try { s.stop(); } catch (e) { /* already stopped */ } } R.srcs = []; }
  function startPlay() {
    const ac = ensureAC(); stopSources();
    const ms = beatToMs(R.pos); R.startMs = ms; R.startCtx = ac.currentTime + 0.06; R.lastBeat = R.pos; R.playing = true;
    for (const [k, gain] of [["inst", R.gInst], ["pv", R.gVoc], ["ov", R.gVoc]]) {
      const a = R.audio[k]; if (!a) continue;
      const s = ac.createBufferSource(); s.buffer = a.buffer; s.playbackRate.value = R.rate; s.connect(gain);
      const when = R.startCtx + (ms < 0 ? (-ms / 1000) / R.rate : 0), off = Math.max(0, ms) / 1000;
      if (off < a.buffer.duration) s.start(when, off);
      R.srcs.push(s);
    }
    $("playBtn").textContent = "⏸";
  }
  function stopPlay() {
    if (R.playing && R.ac) R.pos = Math.max(-2, msToBeat(R.startMs + (R.ac.currentTime - R.startCtx) * 1000 * R.rate));
    R.playing = false; stopSources(); $("playBtn").textContent = "▶"; R.dirty = true; updateTimeUI(); updateSeek();
  }
  function togglePlay() { R.playing ? stopPlay() : startPlay(); }
  function blip(freq) {
    const ac = R.ac, o = ac.createOscillator(), gn = ac.createGain(); o.type = "square"; o.frequency.value = freq;
    gn.gain.setValueAtTime(0.07, ac.currentTime); gn.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.05);
    o.connect(gn); gn.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.06);
  }
  function fmtTime(ms) { const neg = ms < 0; ms = Math.abs(ms); const m = Math.floor(ms / 60000), s = Math.floor(ms % 60000 / 1000), t = Math.floor(ms % 1000); return (neg ? "-" : "") + m + ":" + String(s).padStart(2, "0") + "." + String(t).padStart(3, "0"); }
  function updateTimeUI() { $("timeLbl").textContent = fmtTime(beatToMs(R.pos)) + " · beat " + R.pos.toFixed(2) + " · M" + (Math.floor(R.pos / beatsPerMeasure() + EPS) + 1); }
  function updateSeek() { const t = totalBeats(); $("seek").max = Math.round(t * 100); $("seek").value = Math.round(Math.max(0, R.pos) * 100); }
  function frame() {
    requestAnimationFrame(frame);
    if (R.playing) {
      const ms = R.startMs + (R.ac.currentTime - R.startCtx) * 1000 * R.rate, nb = msToBeat(ms);
      if ($("tickOn").checked && nb > R.lastBeat && nb - R.lastBeat < 1) { let c = 0; for (const n of curNotes()) if (n.b > R.lastBeat && n.b <= nb) { blip(n.lane >= 4 ? 1500 : 1000); if (++c >= 3) break; } }
      R.lastBeat = nb; R.pos = Math.min(nb, totalBeats()); R.dirty = true; updateTimeUI(); $("seek").value = Math.round(Math.max(0, R.pos) * 100);
      const dur = audioDurMs(); if ((dur && ms > dur + 400) || (!dur && nb > totalBeats())) stopPlay();
    }
    if (R.dirty) { R.dirty = false; draw(); }
  }

  /* ---------- export ---------- */
  const utf8 = (s) => new TextEncoder().encode(s);
  const swap = () => $("swapSides").checked;
  function dOf(lane) { const isPlayer = lane >= 4, l = lane % 4; return (isPlayer !== swap()) ? l : 4 + l; }
  function laneOf(d) { const l = d % 4, playerSide = d < 4; return (playerSide !== swap()) ? 4 + l : l; }
  function metaObj() {
    const en = enabledDiffs(), ratings = {};
    for (const d of en) ratings[d] = S.diffs[d].rating;
    return {
      version: "2.2.2", songName: S.meta.title || S.meta.songId, artist: S.meta.artist || "Unknown", charter: S.meta.charter || "", timeFormat: "ms",
      timeChanges: TC.map((c) => ({ t: round3(c.ms), bpm: c.bpm, n: S.meta.num, d: S.meta.den })),
      playData: {
        album: S.meta.album || "", previewStart: S.meta.prevStart || 0, previewEnd: S.meta.prevEnd || 15000, ratings, songVariations: S.variations || [], difficulties: en,
        characters: { player: S.meta.player, girlfriend: S.meta.gf, opponent: S.meta.opp, instrumental: "" }, stage: S.meta.stage, noteStyle: S.meta.noteStyle
      },
      generatedBy: "Sprite Song Studio Chart Maker"
    };
  }
  function chartObj() {
    const en = enabledDiffs(), notes = {}, scroll = {};
    for (const d of en) {
      scroll[d] = S.diffs[d].speed;
      notes[d] = (S.notes[d] || []).slice().sort((a, b) => a.b - b.b || a.lane - b.lane).map((n) => {
        const t = beatToMs(n.b), o = { t: round3(t), d: dOf(n.lane), l: n.len > 0 ? round3(beatToMs(n.b + n.len) - t) : 0 };
        if (n.k) o.k = n.k; return o;
      });
    }
    scroll.default = en.includes("normal") ? S.diffs.normal.speed : (en[0] ? S.diffs[en[0]].speed : 1);
    const events = S.events.slice().sort((a, b) => a.b - b.b).map((e) => ({ t: round3(beatToMs(e.b)), e: e.e, v: e.v }));
    return { version: "2.0.0", scrollSpeed: scroll, events, notes, generatedBy: "Sprite Song Studio Chart Maker" };
  }
  function songFiles() {
    const id = S.meta.songId, f = new Map();
    f.set(id + "-metadata.json", utf8(JSON.stringify(metaObj(), null, 2)));
    f.set(id + "-chart.json", utf8(JSON.stringify(chartObj())));
    f.set("Inst.ogg", R.audio.inst.ogg);
    if (R.audio.pv) f.set("Voices-" + S.meta.player + ".ogg", R.audio.pv.ogg);
    if (R.audio.ov && !f.has("Voices-" + S.meta.opp + ".ogg")) f.set("Voices-" + S.meta.opp + ".ogg", R.audio.ov.ogg);
    for (const [n, b] of R.extra) if (!f.has(n)) f.set(n, b);
    return f;
  }
  function buildFnfc() { const f = new Map(); f.set("manifest.json", utf8(JSON.stringify({ version: "1.0.0", songId: S.meta.songId }, null, 2))); for (const [n, b] of songFiles()) f.set(n, b); return Zip.build(f); }
  function buildMod() {
    const id = S.meta.songId, f = new Map();
    if ($("inclAssets").checked) for (const [p, b] of R.assets) f.set(p, b);
    for (const [n, b] of songFiles()) f.set((n.endsWith(".json") ? "data/songs/" + id + "/" : "songs/" + id + "/") + n, b);
    if (!f.has("_polymod_meta.json")) {
      f.set("_polymod_meta.json", utf8(JSON.stringify({ id: slug(id + "-song", 36), title: S.meta.title || id, description: "Song chart made with Sprite Song Studio Chart Maker.", contributors: [{ name: S.meta.charter || S.meta.artist || "Unknown" }], dependencies: {}, optionalDependencies: {}, api_version: $("apiVer").value, mod_version: "1.0.0" }, null, 2)));
    }
    return Zip.build(f);
  }
  function validate() {
    const out = [], en = enabledDiffs(), id = S.meta.songId;
    out.push(id ? { level: "ok", text: "Song ID: " + id } : { level: "bad", text: "Give the song a name or ID (Song tab)." });
    out.push(R.audio.inst ? { level: "ok", text: "Instrumental: " + R.audio.inst.name } : { level: "bad", text: "Add an instrumental (Song tab). A chart without Inst.ogg is invalid." });
    if (!en.length) out.push({ level: "bad", text: "Enable at least one difficulty." });
    for (const d of en) { const n = (S.notes[d] || []).length; out.push(n ? { level: "ok", text: d + ": " + n + " notes" } : { level: "warn", text: d + " has no notes yet." }); }
    if (!(S.changes[0] && S.changes[0].bpm > 0)) out.push({ level: "bad", text: "BPM must be above 0." });
    if (!S.meta.player || !S.meta.opp) out.push({ level: "bad", text: "Set a player and an opponent character." });
    if (!R.audio.pv && !R.audio.ov) out.push({ level: "warn", text: "No vocal tracks (optional)." });
    if (R.chars.length) for (const [label, cid] of [["Player", S.meta.player], ["Opponent", S.meta.opp]]) {
      if (cid && !R.chars.some((c) => c.id === cid) && !BUILTIN.player.concat(BUILTIN.opp, BUILTIN.gf).includes(cid)) out.push({ level: "warn", text: label + " “" + cid + "” isn't in your loaded assets or the base game list." });
    }
    return out;
  }
  function renderChecks() {
    const ul = $("checks"); ul.innerHTML = ""; for (const c of validate()) { const li = document.createElement("li"); li.className = c.level; li.textContent = c.text; ul.appendChild(li); }
    const bad = validate().some((c) => c.level === "bad"); for (const id of ["saveFnfc", "shareFnfc", "saveMod", "shareMod"]) $(id).disabled = bad;
    $("exportInfo").textContent = "";
  }
  async function doExport(kind, how) {
    const bad = validate().find((c) => c.level === "bad"); if (bad) return toast(bad.text, "err");
    if (R.playing) stopPlay();
    busy(true, "Building " + (kind === "fnfc" ? ".fnfc chart" : "mod ZIP"), "Packing files…", 40);
    try {
      await tick(); const blob = kind === "fnfc" ? await buildFnfc() : await buildMod();
      const name = S.meta.songId + (kind === "fnfc" ? ".fnfc" : "-mod.zip"), mime = kind === "fnfc" ? "application/octet-stream" : "application/zip";
      busy(true, "Saving", name, 80);
      const msg = await (how === "save" ? Host.save : Host.share)(name, blob, mime);
      toast(how === "save" ? "Saved to " + msg + "." : (msg || "Shared."), "ok");
      $("exportInfo").textContent = name + " · " + (blob.size / 1048576).toFixed(1) + " MB";
    } catch (e) { toast(e.message || "Export failed.", "err"); }
    finally { busy(false); }
  }

  /* ---------- import ---------- */
  async function setAudioBytes(slot, name, bytes) {
    try { const buffer = await decode(bytes.slice()); R.audio[slot] = { name, ogg: bytes, buffer }; } catch (e) { toast("Could not decode " + name + ".", "err"); }
  }
  async function importFnfc(file) {
    busy(true, "Opening chart", file.name, 10);
    try {
      const z = await Zip.open(await file.arrayBuffer());
      if (!z.has("manifest.json")) throw new Error("This file has no manifest.json, so it isn't a .fnfc chart.");
      const td = new TextDecoder(), rj = async (n) => JSON.parse(td.decode(await z.read(n)));
      const id = (await rj("manifest.json")).songId; if (!id) throw new Error("The manifest has no songId.");
      const md = await rj(id + "-metadata.json"), ch = await rj(id + "-chart.json");
      const old = S; S = fresh(); R.audio = { inst: null, pv: null, ov: null }; R.extra = new Map(); R.undo = []; R.redo = []; $("swapSides").checked = false;
      const m = S.meta, pd = md.playData || {}, cc = pd.characters || {};
      m.title = md.songName || id; m.songId = id; R.idEdited = true; m.artist = md.artist || ""; m.charter = md.charter || "";
      m.album = pd.album || ""; m.stage = pd.stage || "mainStage"; m.noteStyle = pd.noteStyle || "funkin"; m.player = cc.player || "bf"; m.gf = cc.girlfriend || "gf"; m.opp = cc.opponent || "dad";
      m.prevStart = pd.previewStart ?? 0; m.prevEnd = pd.previewEnd ?? 15000; S.variations = pd.songVariations || [];
      const tcs = (md.timeChanges && md.timeChanges.length ? md.timeChanges : [{ t: 0, bpm: 120 }]).slice().sort((a, b) => a.t - b.t);
      S.changes = []; let beat = 0;
      tcs.forEach((c, i) => { if (i > 0) beat += (c.t - tcs[i - 1].t) * tcs[i - 1].bpm / 60000; S.changes.push({ beat: i === 0 ? 0 : Math.round(beat * 1e6) / 1e6, bpm: c.bpm }); });
      m.num = tcs[0].n || 4; m.den = tcs[0].d || 4; rebuildTC();
      const listed = pd.difficulties || Object.keys(ch.notes || {});
      S.order = [...new Set([...BASE_DIFFS, ...listed, ...Object.keys(ch.notes || {})])]; S.diffs = {}; S.notes = {};
      const sp = ch.scrollSpeed || {};
      for (const d of S.order) {
        S.diffs[d] = { on: listed.includes(d), rating: (pd.ratings && pd.ratings[d]) ?? 1, speed: sp[d] ?? sp.default ?? 1 };
        S.notes[d] = ((ch.notes && ch.notes[d]) || []).map((n) => {
          const b = Math.round(msToBeat(n.t) * 1e5) / 1e5, o = { b, lane: laneOf(n.d), len: n.l > 0 ? Math.round((msToBeat(n.t + n.l) - msToBeat(n.t)) * 1e5) / 1e5 : 0 };
          if (n.k) o.k = n.k; return o;
        });
      }
      S.events = (ch.events || []).map((e) => ({ b: Math.round(msToBeat(e.t) * 1e5) / 1e5, e: e.e, v: e.v }));
      S.cur = S.order.find((d) => S.diffs[d].on) || "normal";
      const used = new Set(["manifest.json", id + "-metadata.json", id + "-chart.json"]);
      busy(true, "Opening chart", "Loading audio…", 55);
      const instName = cc.instrumental ? "Inst-" + cc.instrumental + ".ogg" : "Inst.ogg";
      for (const [slot, name] of [["inst", z.has(instName) ? instName : "Inst.ogg"], ["pv", "Voices-" + m.player + ".ogg"], ["ov", "Voices-" + m.opp + ".ogg"]]) {
        if (z.has(name)) { used.add(name); await setAudioBytes(slot, name, await z.read(name)); }
      }
      for (const n of z.names()) if (!used.has(n)) R.extra.set(n, await z.read(n));
      R.pos = 0; fillForm(); updateSeek(); updateTimeUI(); updateUndoBtns();
      toast("Opened " + (m.title || id) + (S.variations.length ? " (other variations are kept as-is)" : "") + ".", "ok");
    } catch (e) { toast(e.message || "Could not open that chart.", "err"); }
    finally { busy(false); }
  }
  function newChart() {
    if (R.playing) stopPlay();
    S = fresh(); R.audio = { inst: null, pv: null, ov: null }; R.extra = new Map(); R.undo = []; R.redo = []; R.idEdited = false; R.pos = 0; $("swapSides").checked = false;
    fillForm(); updateSeek(); updateTimeUI(); updateUndoBtns(); try { localStorage.removeItem("chartmaker.draft"); } catch (e) { /* ignore */ }
  }

  /* ---------- wiring ---------- */
  function showTab(name) {
    if (R.playing && name !== "chart") stopPlay();
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + name));
    document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    if (name === "chart") { renderDiffSel(); renderSideHeads(); requestAnimationFrame(() => { resize(); updateSeek(); updateTimeUI(); }); }
    if (name === "export") renderChecks();
    if (name === "song") renderDiffRows();
  }
  function wire() {
    document.querySelectorAll(".tabs button").forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });
    $("openFnfc").onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) importFnfc(f); };
    $("newChart").onclick = newChart;
    $("pickFolder").onclick = async () => {
      if (Host.isAndroid) {
        try { busy(true, "Reading folder", "Starting…", 10); const list = await Host.pickFolder((n) => busy(true, "Reading folder", n + " files…", 30)); busy(false); if (list) await ingestAssets(list); }
        catch (e) { busy(false); if (!/cancel/i.test(e.message)) toast(e.message, "err"); }
      } else $("folderInput").click();
    };
    $("folderInput").onchange = (e) => { const fs = Array.from(e.target.files); e.target.value = ""; if (fs.length) ingestAssets(fs.map((f) => ({ path: f.webkitRelativePath || f.name, blob: f }))); };
    $("pickZip").onchange = async (e) => {
      const f = e.target.files[0]; e.target.value = ""; if (!f) return;
      busy(true, "Reading ZIP", f.name, 15);
      try { const z = await Zip.open(await f.arrayBuffer()); const list = []; for (const n of z.names()) { if (/\.(json|png|xml|txt|jpe?g)$/i.test(n)) list.push({ path: n, blob: new Blob([await z.read(n)]) }); } busy(false); await ingestAssets(list); }
      catch (err) { busy(false); toast(err.message, "err"); }
    };
    $("clearAssets").onclick = () => { R.assets = new Map(); R.chars = []; R.stages = []; R.icons = {}; renderAssets(); renderSideHeads(); };
    $("diffSel").onchange = () => { S.cur = $("diffSel").value; renderDiffSel(); R.dirty = true; };
    $("snapSel").onchange = () => { R.snap = parseInt($("snapSel").value); R.dirty = true; };
    $("modeBtn").onclick = () => { R.mode = R.mode === "edit" ? "pan" : "edit"; $("modeBtn").textContent = R.mode === "edit" ? "✏ Edit" : "✋ Pan"; $("modeBtn").classList.toggle("active", R.mode === "edit"); };
    $("undoBtn").onclick = undo; $("redoBtn").onclick = redo;
    $("moreBtn").onclick = () => { const p = $("morePanel"); p.hidden = !p.hidden; $("moreBtn").setAttribute("aria-expanded", String(!p.hidden)); $("moreBtn").textContent = p.hidden ? "More ▾" : "More ▴"; setTimeout(resize, 30); };
    $("copyMeasure").onclick = () => { const [a, b, i] = measureRange(); R.clip = curNotes().filter((n) => inRange(n, a, b)).map((n) => ({ ...n, b: n.b - a })); toast("Copied " + R.clip.length + " notes from measure " + (i + 1) + ".", "ok"); };
    $("pasteMeasure").onclick = () => {
      if (!R.clip) return toast("Copy a measure first.", "err");
      const [a, b] = measureRange(); pushUndo(); S.notes[S.cur] = curNotes().filter((n) => !inRange(n, a, b)).concat(R.clip.map((n) => ({ ...n, b: n.b + a }))); sortNotes(); afterEdit();
    };
    $("delMeasure").onclick = () => { const [a, b] = measureRange(); pushUndo(); S.notes[S.cur] = curNotes().filter((n) => !inRange(n, a, b)); afterEdit(); };
    $("clearDiff").onclick = () => { pushUndo(); S.notes[S.cur] = []; afterEdit(); };
    $("copyFromBtn").onclick = () => { const from = $("copyFromSel").value; if (!from) return; pushUndo(); S.notes[S.cur] = (S.notes[from] || []).map((n) => ({ ...n })); afterEdit(); toast("Copied notes from " + from + ".", "ok"); };
    $("autoCam").onclick = () => {
      pushUndo(); const m = beatsPerMeasure(), notes = curNotes(), last = Math.ceil(lastNoteBeat() / m);
      S.events = S.events.filter((e) => e.e !== "FocusCamera"); let prev = -1;
      for (let i = 0; i <= last; i++) {
        const a = i * m, b = a + m - EPS; let o = 0, p = 0; for (const n of notes) if (n.b >= a - EPS && n.b <= b) (n.lane < 4 ? o++ : p++);
        const want = o === 0 && p === 0 ? prev : (p >= o ? 0 : 1); const c = want === -1 ? 1 : want;
        if (c !== prev) { S.events.push({ b: a, e: "FocusCamera", v: { char: c } }); prev = c; }
      }
      S.events.sort((x, y) => x.b - y.b); afterEdit(); toast("Camera focus set for every measure.", "ok");
    };
    $("volInst").oninput = applyVols; $("volVoc").oninput = applyVols;
    $("zoom").oninput = () => { R.zoom = parseInt($("zoom").value); R.dirty = true; };
    $("rateSel").onchange = () => { R.rate = parseFloat($("rateSel").value); if (R.playing) startPlay(); };
    $("playBtn").onclick = togglePlay;
    const step = (dir) => { const m = beatsPerMeasure(), i = Math.floor(R.pos / m + EPS); setPos((dir > 0 ? i + 1 : (Math.abs(R.pos - i * m) < 0.01 ? i - 1 : i)) * m, true); };
    $("prevM").onclick = () => step(-1); $("nextM").onclick = () => step(1);
    $("seek").oninput = () => setPos($("seek").value / 100, true);
    $("saveFnfc").onclick = () => doExport("fnfc", "save"); $("shareFnfc").onclick = () => doExport("fnfc", "share");
    $("saveMod").onclick = () => doExport("mod", "save"); $("shareMod").onclick = () => doExport("mod", "share");
    $("draftRestore").onclick = () => {
      try { const o = JSON.parse(localStorage.getItem("chartmaker.draft")); if (o && o.S) { S = Object.assign(fresh(), o.S); R.idEdited = !!o.idEdited; fillForm(); toast("Draft restored. Re-add your audio files.", "ok"); } } catch (e) { toast("Could not restore the draft.", "err"); }
      $("draftBar").hidden = true;
    };
    $("draftDismiss").onclick = () => { $("draftBar").hidden = true; try { localStorage.removeItem("chartmaker.draft"); } catch (e) { /* ignore */ } };
  }

  bindForms(); wire(); fillForm(); updateUndoBtns(); updateTimeUI(); updateSeek();
  try { if (localStorage.getItem("chartmaker.draft")) $("draftBar").hidden = false; } catch (e) { /* ignore */ }
  window.__chart = { get S() { return S; }, R, beatToMs, msToBeat, setPos, toggleNote };
  requestAnimationFrame(frame);
})();
