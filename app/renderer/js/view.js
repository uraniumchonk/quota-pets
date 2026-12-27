// Builds the rail (characters side by side, leaning on one ledge) and repaints it.
// Layers per character, bottom to top: back frame (pose.img), ledge, front frame
// (pose.front + sign text). Config numbers for images, text boxes and the ledge are in image
// pixels; layout multiplies them by rail.scale * character.scale * rail.zoom and sets real
// pixel sizes (no CSS scale), so pictures and text are drawn sharp at every zoom.
window.QP = window.QP || {};

const BUBBLE_SPACE = 64;
const SEV_COLOR = { normal: 'var(--ok)', warning: 'var(--warn)', critical: 'var(--crit)' };

// Ledge numbers are stored in image pixels (like textBox) and scaled with the rail.
QP.ledgePx = function (r) {
  const L = r.ledge || {}, k = (r.scale || 1) * ((r.zoom) || 1);
  return { show: !!L.show, img: L.img, color: L.color, edge: L.edge, y: (L.y || 0) * k, height: (L.height || 0) * k, overhang: (L.overhang || 0) * k };
};

QP.layout = function (cfg) {
  const r = cfg.rail, z = r.zoom || 1;
  const L = QP.ledgePx(r);
  const pad = Math.max(0, L.show ? L.overhang : 0) + 4;
  const gap = (r.gap || 0) * z, shiftY = (r.shiftY || 0) * z;
  let x = pad, bottom = 0;
  const slots = cfg.chars.map(ch => {
    const s = r.scale * (ch.scale || 1) * z;
    const w = ch.size.w * s, h = ch.size.h * s;
    const slot = { x, w, h, s, left: x + (ch.offset.x || 0) * z, top: (ch.offset.y || 0) * z + shiftY };
    bottom = Math.max(bottom, slot.top + h);
    x += w + gap;
    return slot;
  });
  const contentW = x - gap + pad;
  if (L.show) bottom = Math.max(bottom, L.y + shiftY + L.height);
  return { slots, pad, width: Math.ceil(contentW), height: Math.ceil(Math.max(bottom, 1) + BUBBLE_SPACE), bubbleTop: Math.ceil(bottom) + 4 };
};

QP.View = class {
  constructor(root) { this.root = root; this.els = []; }

  build(cfg) {
    this.cfg = cfg;
    // Same pictures as before (a save, a menu choice): keep them. New ones stay blank until decoded.
    const key = JSON.stringify([cfg.version, cfg.chars.map(ch => [ch.base, Object.values(ch.poses || {}).map(p => p && [p.img, p.front])])]);
    if (key === this.key) return;  // App.relayout places both reused and new frames
    this.key = key;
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
    const r = this.cfg.rail, L = QP.ledgePx(r);
    const s = this.ledge.style;
    this.ledge.hidden = !L.show;
    s.left = (this.lay.pad - L.overhang) + 'px';
    s.width = (this.lay.width - 2 * this.lay.pad + 2 * L.overhang) + 'px';
    s.top = (L.y + (r.shiftY || 0) * (r.zoom || 1)) + 'px';
    s.height = L.height + 'px';
    s.background = L.img ? `url("${L.img}") center/100% 100%` : L.color;
    s.borderColor = L.img ? 'transparent' : L.edge;
  }

  placeAll() {
    this.lay = QP.layout(this.cfg);
    this.root.style.width = this.lay.width + 'px';
    this.root.style.height = this.lay.height + 'px';
    this.placeLedge();
    this.cfg.chars.forEach((ch, i) => {
      const sl = this.lay.slots[i], e = this.els[i];
      for (const f of [e.back, e.front]) {
        f.style.width = sl.w + 'px'; f.style.height = sl.h + 'px';
        f.style.transform = `translate(${sl.left}px, ${sl.top}px)`;
      }
      e.bubble.style.left = (sl.x + sl.w / 2) + 'px';
      e.bubble.style.top = this.lay.bubbleTop + 'px';
    });
  }

  // pose: from QP.resolvePose; ctx: from QP.buildContext
  // When the picture changes, the text box waits for the new picture, so the sign never sits on
  // the old pose's paper (or an empty frame) for a frame.
  paint(i, pose, ctx) {
    const ch = this.cfg.chars[i], e = this.els[i];
    const wait = [setMedia(e, 'back', ch.base, pose.img, this.cfg.version), setMedia(e, 'front', ch.base, pose.front, this.cfg.version)].filter(Boolean);
    const seq = e.paintSeq = (e.paintSeq || 0) + 1;
    if (!wait.length && !e.pending) { this.paintText(i, pose, ctx); return; }
    if (wait.length) e.pending = Promise.all(wait);
    // only the latest paint call draws the text once the pictures are up
    e.pending.then(() => {
      if (e !== this.els[i] || e.paintSeq !== seq) return;
      e.pending = null;
      this.paintText(i, pose, ctx);
    });
  }

  paintText(i, pose, ctx) {
    const ch = this.cfg.chars[i], e = this.els[i];
    const t = pose.textBox, slot = this.lay.slots[i], k = slot.s;
    // Every relayout (including edits, config changes and zoom) creates fresh slots.
    // Between layouts only a pose change can move the paper.
    const moved = e.slot !== slot || e.styledFor !== pose.key;
    if (moved) {
      const st = e.tb.style;
      st.left = t.x * k + 'px'; st.top = t.y * k + 'px'; st.width = t.w * k + 'px'; st.height = t.h * k + 'px';
      st.transform = `rotate(${t.rotate || 0}deg)`;
      st.color = t.color || '';
      st.fontSize = (t.fontSize || 20) * k + 'px';
      st.fontFamily = t.font || '';
      e.slot = slot;
      e.styledFor = pose.key;
    }

    // Installed characters already have the stock offline message as fixed text. Use it
    // only when there are no saved numbers. A user's own message still takes precedence.
    if (pose.key === 'offline' && ctx.source === 'offline' && pose.showQuota &&
        ctx.worstRow && QP.loc(pose.text) === QP.t('offlineMessage')) {
      pose = { ...pose, text: null };
    }
    const html = pose.text ? `<div class="tb-msg">${esc(QP.loc(pose.text))}</div>` : pose.showQuota ? signHtml(ch, ctx, this.cfg.display) : '';
    const hidden = !html && !QP.editing;
    if (e.tb.hidden !== hidden) e.tb.hidden = hidden;
    if (!moved && html === e.html) return;
    const box = [t.w, t.h, t.fontSize, t.font, k].join();
    if (html === e.html && box === e.box) return;
    if (html !== e.html) e.inner.innerHTML = e.html = html;
    e.box = box;
    fit(e);
  }

  say(i, text, sec) {
    const b = this.els[i].bubble;
    b.textContent = text; b.classList.add('show');
    clearTimeout(b._t); b._t = setTimeout(() => b.classList.remove('show'), (sec || 5) * 1000);
  }
};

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
function signHtml(ch, ctx, display) {
  if (!ctx.rows.length) {
    const st = QP.stateLabel(ctx.agentState);
    return `<div class="tb-msg"><b>${esc(st)}</b>${ctx.agentDoing ? `<small>${esc(ctx.agentDoing.slice(0, 22))}</small>` : ''}</div>`;
  }
  const showLeft = display === 'left';
  const rows = ctx.rows.map(r => {
    const v = showLeft ? r.left : r.used;
    let label = r.noLimit ? QP.t('noLimit') : '—';
    if (v != null) {
      const rounded = Math.round(r.used);
      label = v > 0 && v < 1 ? '<1%' : v > 99 && v < 100 ? '>99%' : (showLeft ? 100 - rounded : rounded) + '%';
    }
    return `<div class="row"><b>${esc(r.label)}</b><span class="bar"><i style="width:${v ?? 0}%;background:${SEV_COLOR[r.severity]}"></i></span><em>${esc(label)}</em></div>`;
  }).join('');
  let foot = '';
  if (ch.footer === 'reset' && ctx.worstRow && ctx.worstRow.resetsAt) {
    foot = `<div class="foot">${esc(QP.t('reset', { label: ctx.worstRow.label, t: QP.fmtLeft(ctx.worstRow.resetsAt - ctx.now) }))}</div>`;
  }
  if (ctx.source === 'offline') foot = `<div class="foot">${esc(QP.t('offlineFoot'))}</div>`;
  return rows + foot;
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
