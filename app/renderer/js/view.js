// Builds the rail (characters side by side, leaning on one ledge) and repaints it.
// Layers per character, bottom to top: back frame (pose.img), ledge, front frame
// (pose.front + sign text). Config numbers for images, text boxes and the ledge are in image
// pixels; layout multiplies them by rail.scale * character.scale * rail.zoom and sets real
// pixel sizes (no CSS scale), so pictures and text are drawn sharp at every zoom.
window.QP = window.QP || {};

const BUBBLE_SPACE = 64;
const LONG = 4.5;   // a text box this many times as wide as it is high is one line
const SEV_COLOR = { normal: 'var(--ok)', warning: 'var(--warn)', critical: 'var(--crit)' };

// Ledge numbers are stored in image pixels (like textBox) and scaled with the rail.
QP.ledgePx = function (r) {
  const L = r.ledge || {}, k = (r.scale || 1) * ((r.zoom) || 1);
  return { show: !!L.show, img: L.img, color: L.color, edge: L.edge, y: (L.y || 0) * k, height: (L.height || 0) * k, overhang: (L.overhang || 0) * k };
};

// sizes: the canvas of the pose each one shows now, where it has its own ("size" in the pose).
//   Somebody asleep without a sign takes little room and the others move up. The window stays as
//   large as everybody awake needs, so that nothing is cut off while they move.
// room: px from the left edge of the strip to the edge of the screen. A longer row gets smaller.
QP.layout = function (cfg, sizes, room) {
  const r = cfg.rail, zoom = r.zoom || 1, chars = cfg.chars, own = sizes || [];
  const L = QP.ledgePx(r);
  const pad = Math.max(0, L.show ? L.overhang : 0) + 4;
  // Fit today's row, but reserve a fixed viewport for every combination of poses.
  // A shorter row can actually be taller: it recovers the user's preferred zoom.
  let widest = (r.gap || 0) * Math.max(0, chars.length - 1), current = widest, tallest = 1;
  chars.forEach((ch, i) => {
    const k = r.scale * (ch.scale || 1), size = own[i] || ch.size;
    let w = Math.max(size.w, ch.size.w), h = Math.max(size.h, ch.size.h);
    for (const pose of Object.values(ch.poses || {})) if (pose?.size) {
      w = Math.max(w, pose.size.w); h = Math.max(h, pose.size.h);
    }
    widest += w * k;
    current += size.w * k;
    tallest = Math.max(tallest, ((ch.offset.y || 0) + (r.shiftY || 0) + h * k) * zoom);
  });
  const fitZoom = length => room > 0 && chars.length ? Math.min(zoom, Math.max(0.3, (room - 2 * pad) / Math.max(1, length))) : zoom;
  const z = fitZoom(current), width = 2 * pad + widest * fitZoom(widest);
  const gap = (r.gap || 0) * z, shiftY = (r.shiftY || 0) * z;
  const center = r.anchor && r.anchor !== 'free' && r.anchor !== 'top-left';
  let x = center ? (width - current * z) / 2 : pad, bottom = 0;
  const slots = chars.map((ch, i) => {
    const s = r.scale * (ch.scale || 1) * z, size = own[i] || ch.size;
    const w = size.w * s, h = size.h * s;
    const slot = { x, w, h, s, left: x + (ch.offset.x || 0) * z, top: (ch.offset.y || 0) * z + shiftY };
    bottom = Math.max(bottom, slot.top + h);
    x += w + gap;
    return slot;
  });
  if (L.show) {
    const edge = L.y + (r.shiftY || 0) * zoom + L.height;
    tallest = Math.max(tallest, edge);
    bottom = Math.max(bottom, edge * z / zoom);
  }
  return { slots, pad, z, width: Math.ceil(width - 1e-6), height: Math.ceil(tallest) + BUBBLE_SPACE, bubbleTop: Math.ceil(bottom) + 4 };
};

QP.View = class {
  constructor(root) { this.root = root; this.els = []; }

  build(cfg) {
    this.cfg = cfg;
    // Same pictures as before (a save, a menu choice): keep them. New ones stay blank until decoded.
    const key = JSON.stringify([cfg.version, cfg.chars.map(ch => [ch.base, Object.values(ch.poses || {}).map(p => p && [p.img, p.front, p.blink && p.blink.img])])]);
    if (key === this.key) return;  // App.relayout places both reused and new frames
    this.key = key;
    QP.masks = {};
    this.root.innerHTML = '';

    this.ledge = document.createElement('div');
    this.ledge.className = 'ledge hit';
    this.ledge.dataset.part = 'ledge';
    this.root.appendChild(this.ledge);

    this.els = cfg.chars.map((ch, i) => {
      const back = frame('back'), front = frame('front');
      back.dataset.i = front.dataset.i = i;
      const tb = document.createElement('div');
      tb.className = 'tb'; tb.dataset.i = i; tb.dataset.part = 'text';
      const inner = document.createElement('div'); inner.className = 'tb-in';
      tb.appendChild(inner); front.appendChild(tb);
      const bubble = document.createElement('div'); bubble.className = 'bubble';
      this.root.append(back, front, bubble);
      const e = { back, front, tb, inner, bubble, media: {}, html: '' };
      preload(e, ch, cfg.version);
      return e;
    });
  }

  placeLedge() {
    const r = this.cfg.rail, L = QP.ledgePx({ ...r, zoom: this.lay.z });
    const s = this.ledge.style;
    this.ledge.hidden = !L.show;
    s.left = (this.lay.pad - L.overhang) + 'px';
    s.width = (this.lay.width - 2 * this.lay.pad + 2 * L.overhang) + 'px';
    s.top = (L.y + (r.shiftY || 0) * this.lay.z) + 'px';
    s.height = L.height + 'px';
    s.background = L.img ? `url("${L.img}") center/100% 100%` : L.color;
    s.borderColor = L.img ? 'transparent' : L.edge;
  }

  placeAll(glide) {
    // Another picture may finish decoding before the last glide ends. Sample
    // the visible positions together, before writing any new sizes.
    const at = glide && this.root.getBoundingClientRect?.() || { left: 0, top: 0 };   // in a browser the strip may stand anywhere
    const from = glide && this.lay ? this.lay.slots.map((slot, i) => {
      const frame = this.els[i].back;
      if (frame.glide?.playState !== 'running') return slot;
      const { left, top, width } = frame.getBoundingClientRect();
      return { left: left - at.left, top: top - at.top, w: width };
    }) : [];
    this.lay = QP.layout(this.cfg, this.els.map(e => e.size), this.room);
    this.root.style.width = this.lay.width + 'px';
    this.root.style.height = this.lay.height + 'px';
    this.placeLedge();
    this.cfg.chars.forEach((ch, i) => {
      const sl = this.lay.slots[i], e = this.els[i];
      for (const f of [e.back, e.front]) {
        f.glide?.cancel();
        f.style.width = sl.w + 'px'; f.style.height = sl.h + 'px';
        f.style.transform = `translate(${sl.left}px, ${sl.top}px)`;
        f.glide = from[i] && slide(f, from[i], sl);
      }
      if (e.bubble.classList?.contains('show')) this.placeBubble(i);
      e.bubble.style.top = (e.size ? Math.ceil(sl.top + sl.h) + 4 : this.lay.bubbleTop) + 'px';
    });
    this.onGeometry?.();
  }

  // Her new picture is up. When it needs more or less room than the last one, the row closes or opens.
  arrive(i, pose) {
    const e = this.els[i], a = e.size, b = pose.size;
    if (a === b || (!a && !b) || (a && b && a.w === b.w && a.h === b.h)) return;
    e.size = b;
    this.placeAll(true);
    // The neighbours' images did not change, but their scale may have changed.
    // Use the paper already on screen, even if their next pose is still decoding.
    this.els.forEach((other, j) => {
      if (i !== j && other.paper && other.slot.s !== this.lay.slots[j].s)
        this.paintText(j, other.paper.pose, other.paper.ctx);
    });
  }

  // pose: from QP.resolvePose; ctx: from QP.buildContext
  // When the picture changes, the text box waits for the new picture, so the sign never sits on
  // the old pose's paper (or an empty frame) for a frame.
  paint(i, pose, ctx) {
    const ch = this.cfg.chars[i], e = this.els[i];
    const wait = [setMedia(e, 'back', ch.base, pose.img, this.cfg.version), setMedia(e, 'front', ch.base, pose.front, this.cfg.version)].filter(Boolean);
    const seq = e.paintSeq = (e.paintSeq || 0) + 1;
    if (!wait.length && !e.pending) { this.arrive(i, pose); this.paintText(i, pose, ctx); return; }
    if (wait.length) e.pending = Promise.all(wait);
    // only the latest paint call draws the text once the pictures are up
    e.pending.then(() => {
      if (e !== this.els[i] || e.paintSeq !== seq) return;
      e.pending = null;
      this.arrive(i, pose);
      this.paintText(i, pose, ctx);
      this.onGeometry?.();
    });
  }

  paintText(i, pose, ctx) {
    const ch = this.cfg.chars[i], e = this.els[i];
    const t = pose.textBox, slot = this.lay.slots[i], k = slot.s;
    e.paper = { pose, ctx };
    // Every relayout (including edits, config changes and zoom) creates fresh slots.
    // Between layouts only a pose change can move the paper.
    const moved = e.slot !== slot || e.styledFor !== pose.key;
    if (moved) {
      const st = e.tb.style;
      st.left = t.x * k + 'px'; st.top = t.y * k + 'px'; st.width = t.w * k + 'px'; st.height = t.h * k + 'px';
      st.transform = `rotate(${t.rotate || 0}deg)`;
      st.color = t.color || '';
      st.fontFamily = t.font || '';
      e.slot = slot;
      e.styledFor = pose.key;
      this.lid(i, pose.blink, k);
    }

    // Installed characters already have the stock offline message as fixed text. Use it
    // only when there are no saved numbers. A user's own message still takes precedence.
    if (pose.key === 'offline' && ctx.source === 'offline' && pose.showQuota &&
        ctx.worstRow && QP.loc(pose.text) === QP.t('offlineMessage')) {
      pose = { ...pose, text: null };
    }
    const html = pose.text ? `<div class="tb-msg">${esc(QP.loc(pose.text))}</div>` : pose.showQuota ? signHtml(ch, ctx, this.cfg.display, t.w > LONG * t.h) : '';
    const hidden = !html && !QP.editing;
    if (e.tb.hidden !== hidden) e.tb.hidden = hidden;
    if (!moved && html === e.html) return;
    const box = [t.w, t.h, t.fontSize, t.font, k].join();
    if (html === e.html && box === e.box) return;      // another pose, the same sign: the words stand there, already fitted
    e.tb.style.fontSize = (t.fontSize || 20) * k + 'px';
    if (html !== e.html) e.inner.innerHTML = e.html = html;
    e.box = box;
    // A long low sign has its room beside a line, not below it: everything stands on one line.
    // On a sign half as long, two rows stand side by side above the small print.
    const long = t.w > LONG * t.h;
    e.inner.className = long ? 'tb-in line' : t.w > 3 * t.h && html.split('class="row"').length > 2 ? 'tb-in side' : 'tb-in';
    if (long) { e.inner.style.transform = ''; fitLine(e, t.h * k, Math.min(t.fontSize || 20, t.h * 0.86) * k); } else fit(e);
  }

  // The small picture with her eyes shut waits, invisible, at its place on the large one.
  lid(i, b, k) {
    const e = this.els[i];
    if (!b) { if (e.lid) e.lid.hidden = true; return; }
    if (!e.lid) {
      e.lid = document.createElement('img');
      e.lid.className = 'lid'; e.lid.draggable = false;
      e.back.append(e.lid);
    }
    const url = this.cfg.chars[i].base + b.img + '?v=' + this.cfg.version, st = e.lid.style;
    if (e.lidUrl !== url) e.lid.src = e.lidUrl = url;
    st.left = b.x * k + 'px'; st.top = b.y * k + 'px'; st.width = b.w * k + 'px'; st.height = b.h * k + 'px';
    e.lid.hidden = false;
  }

  blink(i) {
    const e = this.els[i], lid = e && e.lid;
    if (!lid || lid.hidden || !lid.complete) return;
    lid.classList.add('shut');
    setTimeout(() => lid.classList.remove('shut'), 130);
  }

  placeBubble(i) {
    const b = this.els[i].bubble, sl = this.lay.slots[i], half = b.offsetWidth / 2 + 2;
    b.style.left = Math.max(half, Math.min(this.lay.width - half, sl.left + sl.w / 2)) + 'px';
  }

  say(i, text, sec) {
    if (!this.els[i]) return;
    const b = this.els[i].bubble;
    b.textContent = text; b.classList.add('show');
    if (this.lay) this.placeBubble(i);
    clearTimeout(b._t);
    const timer = b._t = setTimeout(() => b.classList.remove('show'), (sec || 5) * 1000);
    // Leaving a sleeping pet can dismiss her numbers, never a later message.
    return () => { if (b._t === timer) { clearTimeout(timer); b.classList.remove('show'); } };
  }
};

// From where she stood and how large she was to the new place, a little past it and back.
function slide(f, from, to) {
  if (!f.animate || !to.w || (from.left === to.left && from.top === to.top && from.w === to.w)) return;
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  return f.animate([{ transform: `translate(${from.left}px, ${from.top}px) scale(${from.w / to.w})` }, { transform: `translate(${to.left}px, ${to.top}px)` }],
    { duration: 380, easing: 'cubic-bezier(.3, 1.3, .5, 1)' });
}

function frame(kind) {
  const f = document.createElement('div');
  f.className = 'frame hit ' + kind;
  f.dataset.part = 'img';
  return f;
}

// Pose pictures stay in the frame once created; a pose change only switches which one is shown.
// A new picture is shown only after it has decoded, and the old one stays up until then:
// removing the old <img> first left the frame empty for the 20-50 ms a 2 MB PNG takes to
// decode, which showed as a flicker whenever an agent switched between working and idle.
// Returns a promise while the new picture is still loading or decoding, otherwise null.
function setMedia(e, layer, base, file, ver) {
  if (e.media[layer] === file) return null;
  e.media[layer] = file;
  if (!file) { showMedia(e, layer, null); return null; }
  const m = mediaEl(e, layer, base, file, ver);
  // decode() again on every switch: Chromium may drop the decoded bitmap of a hidden picture,
  // and showing it undecoded paints an empty frame first.
  return m.wait
    .then(() => (m.el.decode ? m.el.decode().catch(() => {}) : null))
    .then(() => { if (e.media[layer] === file) showMedia(e, layer, m); });
}

function mediaEl(e, layer, base, file, ver) {
  const cache = (e.cache = e.cache || { back: {}, front: {} })[layer];
  if (cache[file]) return cache[file];
  const url = base + file + '?v=' + ver;
  const isVideo = /\.(webm|mp4)$/i.test(file);
  const el = isVideo ? Object.assign(document.createElement('video'), { autoplay: true, loop: true, muted: true, playsInline: true }) : document.createElement('img');
  el.className = 'media off'; el.draggable = false;
  const m = { el, url };
  m.wait = (isVideo
    ? new Promise(res => { el.addEventListener('loadeddata', res, { once: true }); el.addEventListener('error', res, { once: true }); })
    : new Promise(res => { el.onload = () => (el.decode ? el.decode().catch(() => {}) : Promise.resolve()).then(res); el.onerror = res; })
  );
  el.src = url;
  e[layer].prepend(el);
  cache[file] = m;
  return m;
}

function showMedia(e, layer, m) {
  const cache = e.cache ? e.cache[layer] : {};
  for (const x of Object.values(cache)) x.el.classList.toggle('off', x !== m);
  (e.urls = e.urls || {})[layer] = m ? m.url : null;
}

// Load and decode every pose picture up front, so later pose changes swap instantly.
function preload(e, ch, ver) {
  for (const p of Object.values(ch.poses || {})) {
    if (p && p.img) mediaEl(e, 'back', ch.base, p.img, ver);
    if (p && p.front) mediaEl(e, 'front', ch.base, p.front, ver);
  }
}

// display "used" (default): number and bar show the used share; "left": the remaining share
function share(r, showLeft) {
  const v = showLeft ? r.left : r.used;
  if (v == null) return { v, label: r.noLimit ? QP.t('noLimit') : '—' };
  const rounded = Math.round(r.used);
  return { v, label: v > 0 && v < 1 ? '<1%' : v > 99 && v < 100 ? '>99%' : (showLeft ? 100 - rounded : rounded) + '%' };
}

// The sign in a few words, for somebody whose sign is away.
QP.numbers = function (ctx, display) {
  if (!ctx.rows.length) return QP.stateLabel(ctx.agentState);
  const w = ctx.worstRow, says = ctx.rows.map(r => `${r.label} ${share(r, display === 'left').label}`);
  if (ctx.source !== 'offline' && w && w.resetsAt) says.push('↻ ' + QP.fmtLeft(w.resetsAt - ctx.now));
  return says.join('　');
};

function signHtml(ch, ctx, display, long) {
  if (!ctx.rows.length) {
    // "2 running｜Qwen4 35B": what stands before the bar is the large line, instead of the bare state
    const said = ctx.agentDoing.split('｜'), large = said.length > 1 ? said.shift() : QP.stateLabel(ctx.agentState);
    const small = said.join('｜').slice(0, 26);
    return `<div class="tb-msg"><b>${esc(large)}</b>${small ? `<small>${esc(small)}</small>` : ''}</div>`;
  }
  const showLeft = display === 'left';
  // The small print of a long sign: when it starts again, or that these are the last numbers. With one row it stands
  // under the bar (beside it, "35 h 38 min" left the bar a stub); two rows need the room for themselves.
  const w = ctx.worstRow, one = long && ctx.rows.length === 1;
  const at = !long ? '' : ctx.source === 'offline' ? QP.t('offlineShort')
    : one && ch.footer === 'reset' && w && w.resetsAt ? '↻ ' + QP.fmtLeft(w.resetsAt - ctx.now) : '';
  const small = at && `<small>${esc(at)}</small>`;
  const rows = ctx.rows.map(r => {
    const { v, label } = share(r, showLeft);
    const bar = `<span class="bar"><i style="width:${v ?? 0}%;background:${SEV_COLOR[r.severity]}"></i></span>`;
    return `<div class="row${one ? ' one' : ''}"><b>${esc(r.label)}</b>${one ? `<span class="mid">${bar}${small}</span>` : bar}<em>${esc(label)}</em></div>`;
  }).join('');
  let foot = '';
  if (ch.footer === 'reset' && ctx.worstRow && ctx.worstRow.resetsAt) {
    foot = `<div class="foot">${esc(QP.t('reset', { label: ctx.worstRow.label, t: QP.fmtLeft(ctx.worstRow.resetsAt - ctx.now) }))}</div>`;
  }
  if (ctx.source === 'offline') foot = `<div class="foot">${esc(QP.t('offlineFoot'))}</div>`;
  if (long) foot = one ? '' : small;
  return rows + foot;
}

// One line: as large as the sign is high, smaller only when it is too long or, with bars under the words, too high.
function fitLine(e, high, px) {
  const st = e.tb.style;
  st.fontSize = px + 'px';
  const over = Math.max(e.inner.scrollWidth / Math.max(1, e.tb.clientWidth), e.inner.offsetHeight / Math.max(1, high));
  if (over > 1) st.fontSize = Math.max(px * 0.4, px / over) + 'px';
}

// Shrink the sign text until it fits its box.
function fit(e) {
  const box = e.tb, inner = e.inner;
  inner.style.transform = '';
  const h = box.clientHeight, w = box.clientWidth;
  const k = Math.min(1, h / Math.max(1, inner.scrollHeight), w / Math.max(1, inner.scrollWidth));
  if (k < 1) inner.style.transform = `scale(${k})`;
}

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
