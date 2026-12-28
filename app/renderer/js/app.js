// Boot, repaint loop, click / drag / right-click, speech bubbles.
window.QP = window.QP || {};

const PANEL_H = 150, PANEL_MIN_W = 520;

class App {
  constructor() {
    this.view = new QP.View(document.getElementById('rail'));
    this.editor = new QP.Editor(this);
    this.forcePose = {};      // index -> pose name (adjust-mode preview, click reactions)
    this.pats = new Map();
    this.data = {};
  }

  async boot() {
    const { cfg, data, editing, shown, room } = await host.init();
    this.data = data || {};
    this.view.room = room;
    this.hidden = shown === false;
    this.setConfig(cfg);
    this.setShown(!this.hidden);
    host.on('shown', on => this.setShown(on));
    host.on('config', c => this.setConfig(c));
    host.on('data', d => { this.data = d; this.tick(); });
    host.on('toast', text => { const i = this.cfg.chars.length ? 0 : -1; if (i >= 0) this.view.say(i, text, 3); });
    host.on('editing', on => {
      this.cancelPress?.(); this.peek(null); this.clearPats();
      on ? this.editor.start() : this.editor.stop();
      this.over = false;
      this.relayout();
    });
    if (editing) { this.editor.start(); this.relayout(); }
    this.bindPointer();
    host.on('cursor', this.setCursor);
    this.bindWheel();
    host.on('zoom', z => this.setZoom(z));
    host.on('room', px => { this.view.room = px; this.relayout(); });
  }

  setConfig(cfg) {
    // Presses, previews and hover timers refer to slots. A new occupant
    // must not inherit a previous occupant's ten seconds awake.
    const old = this.cfg?.chars, next = cfg.chars || [];
    if (old && (old.length !== next.length || old.some((ch, i) => ch.id !== next[i].id))) {
      this.cancelPress?.();
      this.peek(null);
      this.clearPats();
      this.clickedAt = {};
      this.forcePose = {};
      const sel = this.editor.sel;
      if (sel) {
        const i = next.findIndex(ch => ch.id === old[sel.i]?.id);
        this.editor.sel = i < 0 ? { i: 0, part: 'img' } : { ...sel, i };
      }
    }
    this.cfg = cfg;
    QP.strings = cfg.strings || QP.strings;
    QP.lang = cfg.langResolved || QP.lang;
    document.documentElement.lang = QP.lang;
    if (cfg.rail) cfg.rail.scale = cfg.rail.scale || 1;
    for (const ch of cfg.chars || []) {
      ch.offset = Object.assign({ x: 0, y: 0 }, ch.offset);
      ch.size = Object.assign({ w: 0, h: 0 }, ch.size);
    }
    this.view.build(cfg);
    this.relayout();
    if (QP.editing) this.editor.render();
  }

  relayout() {
    this.view.placeAll();
    this.tick();
    const lay = this.view.lay;
    const w = Math.max(lay.width, QP.editing ? PANEL_MIN_W : 0);
    const h = lay.height + (QP.editing ? PANEL_H : 0);
    document.getElementById('panel').style.top = lay.height + 'px';
    host.size(w, h);
  }

  poseOf(i) {
    if (this.forcePose[i]) return this.forcePose[i];
    return QP.pickPose(this.cfg.chars[i], this.ctxOf(i), this.cfg);
  }

  ctxOf(i) {
    const ctx = QP.buildContext(this.cfg.chars[i], this.data, this.cfg, Date.now());
    ctx.clickedAgo = this.clickedAt && this.clickedAt[i] ? (Date.now() - this.clickedAt[i]) / 1000 : null;
    return ctx;
  }

  tick() {
    if (!this.cfg || this.hidden) return;
    this.cfg.chars.forEach((ch, i) => {
      try {
        const ctx = this.ctxOf(i);
        const name = this.forcePose[i] || QP.pickPose(ch, ctx, this.cfg);
        this.view.paint(i, QP.resolvePose(ch, name), ctx);
        this.view.els[i].lastPose = name;
      } catch (err) {
        console.error('tick failed for character', ch && ch.id, err);
      }
    });
  }

  say(i, pose) {     // pose: the one she is about to take
    const ch = this.cfg.chars[i];
    const L = ch.lines || {};
    const pick = v => { v = QP.loc(v); return Array.isArray(v) && v.length ? v : null; };
    const lines = pick(L[pose]) || pick(L[this.view.els[i].lastPose]) || pick(L.normal) || [];
    if (lines.length) this.view.say(i, lines[Math.floor(Math.random() * lines.length)], (this.cfg.bubble || {}).showSec);
  }

  react(i) {
    const c = this.cfg.chars[i].click || {};
    (this.clickedAt = this.clickedAt || {})[i] = Date.now();
    this.tick();
    if (c.say !== false) this.say(i, c.pose);
    if (c.pose) {
      this.forcePose[i] = c.pose; this.tick();
      clearTimeout(this.pats.get(i));
      this.pats.set(i, setTimeout(() => {
        this.pats.delete(i);
        if (this.forcePose[i] === c.pose) { delete this.forcePose[i]; this.tick(); }
      }, c.ms || 1500));
    }
  }

  clearPats() {
    for (const timer of this.pats.values()) clearTimeout(timer);
    this.pats.clear();
  }

  // The pointer rests on somebody small and asleep, without a sign: she tells her numbers.
  peek(i) {
    if (i === this.peekAt) return;
    this.peekAt = i;
    if (this.peekWait != null) clearTimeout(this.peekWait);
    this.stopPeek?.();
    this.stopPeek = null;
    if (i == null || this.hidden || QP.editing) return;
    this.peekWait = setTimeout(() => {
      this.peekWait = null;
      if (this.hidden || QP.editing || i !== this.peekAt) return;
      const ch = this.cfg.chars[i], pose = ch && QP.resolvePose(ch, this.poseOf(i));
      if (pose && pose.size && !pose.showQuota) this.stopPeek = this.view.say(i, QP.numbers(this.ctxOf(i), this.cfg.display), 3);
    }, 350);
  }

  scheduleChatter() {
    const b = this.cfg.bubble || {};
    const [a, z] = b.autoSec || [45, 110];
    this.chatter = setTimeout(() => {
      if (this.cfg.bubble?.enabled !== false && !QP.editing && this.cfg.chars.length) this.say(Math.floor(Math.random() * this.cfg.chars.length));
      this.scheduleChatter();
    }, (a + Math.random() * (z - a)) * 1000);
  }

  // Somebody blinks, each of them every five seconds or so. A timer and no endless animation:
  // that would redraw a window that always stands on top, sixty times a second, for nothing.
  scheduleBlink() {
    const n = Math.max(1, this.cfg.chars.length);
    this.blinker = setTimeout(() => {
      if (!QP.editing) this.view.blink(Math.floor(Math.random() * n));
      this.scheduleBlink();
    }, (2500 + Math.random() * 5000) / n);
  }

  save(lock) { host.save(this.cfg, { lock }); }  // main closes the editor on success
  cancelEdit() { host.edit(false); }

  // What is under a point: sign text, ledge, or an opaque pixel of a character image.
  // Overlapping frames are checked top to bottom, so a transparent corner passes to the one below.
  hitAt(x, y) {
    for (const el of document.elementsFromPoint(x, y)) {
      if (el.closest('#panel')) return { part: 'panel' };
      const tb = el.closest('.tb');
      if (tb && !tb.hidden && tb.innerHTML) return { i: +tb.dataset.i, part: 'text' };
      if (el.classList.contains('ledge') && !el.hidden) return { i: this.editor.sel.i, part: 'ledge' };
      const f = el.closest('.frame');
      if (f && this.opaqueAt(f, x, y)) return { i: +f.dataset.i, part: 'img' };
    }
    return null;
  }

  opaqueAt(frame, x, y) {
    const e = this.view.els[+frame.dataset.i], layer = frame.classList.contains('front') ? 'front' : 'back';
    const url = e.urls && e.urls[layer];
    if (!url) return false;
    const m = QP.masks[url];
    if (m === undefined) {
      const cache = QP.masks;
      cache[url] = null;
      host.mask(url).then(v => v ? decodeMask(v) : false).catch(() => false).then(mask => {
        if (QP.masks !== cache) return;
        cache[url] = mask;
        this.refreshPointer?.();
      });
      return true;
    }
    if (!m) return true;                 // no mask available: whole box counts
    const r = frame.getBoundingClientRect();
    const mx = Math.floor((x - r.left) / r.width * m.w), my = Math.floor((y - r.top) / r.height * m.h);
    if (mx < 0 || my < 0 || mx >= m.w || my >= m.h) return false;
    return m.a[my * m.w + mx] > 40;
  }

  // Ctrl + mouse wheel over a character: zoom the whole strip, saved shortly after
  bindWheel() {
    document.addEventListener('wheel', e => {
      if (!e.ctrlKey || !this.hitAt(e.clientX, e.clientY)) return;
      e.preventDefault();
      this.setZoom(QP.zoom(this.cfg) + (e.deltaY < 0 ? 0.05 : -0.05));
    }, { passive: false });
  }

  setZoom(z) {
    this.cfg.rail.zoom = Math.round(Math.min(3, Math.max(0.3, z)) * 100) / 100;
    this.relayout();
    if (QP.editing) this.editor.render();
    else {
      const cfg = this.cfg;
      clearTimeout(this.zoomSave);
      this.zoomSave = setTimeout(() => {
        if (!QP.editing && cfg === this.cfg) host.save(cfg, {});
      }, 500);
    }
    this.view.say(0, QP.t('zoom', { n: Math.round(this.cfg.rail.zoom * 100) }), 1.5);
  }

  // Window binding hides the strip by blanking the page; the native window stays up and main
  // keeps it click-through while hidden. Reset the hover state so the next mouse move re-reports it.
  setShown(on) {
    const resume = this.hidden && on;
    this.hidden = !on;
    if (!on) { this.cancelPress?.(); this.peek(null); this.setCursor?.(null); }
    this.over = false;
    document.body.classList.toggle('qp-hidden', !on);
    if (!this.cfg) return;
    // Keep receiving samples while blanked, then evaluate the latest one immediately.
    clearInterval(this.clock);
    clearTimeout(this.chatter);
    clearTimeout(this.blinker);
    if (on) {
      if (resume) this.tick();
      this.clock = setInterval(() => this.tick(), 1000);
      this.scheduleChatter();
      this.scheduleBlink();
    }
  }

  bindPointer() {
    let down = null, point = null, frame = null;
    this.over = false;
    // Check again when the picture under a resting cursor changes. Only track
    // individual animation frames during a glide, and only with a cursor inside.
    const refresh = this.refreshPointer = this.view.onGeometry = () => {
      if (this.hidden || QP.editing || down) return;
      const at = point && this.hitAt(point.x, point.y), hit = !!at;
      if (hit !== this.over) { this.over = hit; host.hit(hit); }
      this.peek(at && at.part === 'img' ? at.i : null);
      if (point && frame == null && this.view.els.some(e => e.back?.glide?.playState === 'running'))
        frame = requestAnimationFrame(() => { frame = null; refresh(); });
    };
    this.setCursor = p => { point = p; refresh(); };
    document.addEventListener('mousemove', e => this.setCursor({ x: e.clientX, y: e.clientY }));
    document.addEventListener('mouseleave', () => this.setCursor(null));
    document.addEventListener('contextmenu', e => { e.preventDefault(); host.menu(); });

    document.addEventListener('pointerdown', e => {
      if (e.button !== 0 || down || this.hidden) return;
      const h = this.hitAt(e.clientX, e.clientY);
      if (h && h.part === 'panel') return;
      if (!h && !QP.editing) return;
      const i = h ? h.i : this.editor.sel.i;
      const part = h ? h.part : 'all';
      this.peek(null);
      down = { id: e.pointerId, x: e.screenX, y: e.screenY, i, part, moved: false, dragging: false };
      if (QP.editing) this.editor.select(i, part);
      e.target.setPointerCapture && e.target.setPointerCapture(e.pointerId);
    });
    document.addEventListener('pointermove', e => {
      if (!down || down.id !== e.pointerId) return;
      const dx = e.screenX - down.x, dy = e.screenY - down.y;
      if (!down.moved && Math.hypot(dx, dy) < 4) return;
      down.moved = true;
      if (QP.editing) { this.editor.dragBy(dx, dy); down.x = e.screenX; down.y = e.screenY; }
      else if (!down.dragging && !this.cfg.rail.locked) { down.dragging = true; document.body.classList.add('dragging'); host.dragStart(); }
    });
    const up = e => {
      if (!down || (e.pointerId != null && down.id !== e.pointerId)) return;
      if (down.dragging) { host.dragEnd(); document.body.classList.remove('dragging'); }
      else if (e.type === 'pointerup' && !down.moved && !QP.editing && down.i != null) this.react(down.i);
      down = null;
      refresh();
    };
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);   // Windows took the pointer away: no pointerup comes
    document.addEventListener('lostpointercapture', up);
    this.cancelPress = () => up({});
    window.addEventListener('blur', this.cancelPress);
  }
}

QP.masks = {};
function decodeMask(v) {
  const bin = atob(v.alpha), a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return { w: v.w, h: v.h, a };
}

QP.zoom = cfg => (cfg.rail && cfg.rail.zoom) || 1;

window.addEventListener('DOMContentLoaded', () => { QP.app = new App(); QP.app.boot(); });
