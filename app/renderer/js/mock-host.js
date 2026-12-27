// Browser preview without Electron: serve the app folder over http and open
// renderer/index.html (?edit=1 opens adjust mode, ?state=warning|critical|sleep picks sample data, ?no5h=1 drops the main Claude 5h window, ?ended=1 ends the second Claude plan, ?lang=en).
if (!window.host) (function () {
  const q = new URLSearchParams(location.search);
  const handlers = {};
  const now = Date.now() / 1000;
  const state = q.get('state') || 'normal';
  const used = { normal: [18, 41, 28, 5, 16, 30, 15, 6, 34], warning: [63, 82, 40, 20, 91, 50, 40, 92, 80], critical: [96, 100, 70, 60, 93, 100, 88, 100, 100], sleep: [18, 41, 28, 5, 16, 30, 15, 6, 34] }[state];
  const win = (id, u, h) => ({ id, used_pct: u, resets_at: now + h * 3600 });
  const data = {
    quotaAt: Date.now(), agentsAt: Date.now(),
    quota: {
      claude: q.get('no5h') ? { ok: true, windows: [win('7d', used[1], 70)], extras: { no_5h_window: true } }
        : { ok: true, windows: [win('5h', used[0], 2.2), win('7d', used[1], 70)] },
      claude2: q.get('ended') ? { ok: null, enabled: false, windows: [] } : { ok: true, windows: [win('5h', used[2], 3.5), win('7d', used[3], 90)] },
      codex: { ok: true, windows: [win('7d', used[4], 120)] },
      grok: { ok: true, windows: [win('7d', used[5], 60)] },
      antigravity: { ok: true, windows: [win('5h', used[6], 3), win('7d', used[7], 130)] },
      mistral: { ok: true, windows: [win('vibe_month', used[8], 100)] },
    },
    agents: [
      { id: 'cli:claude', state: 'working', last_activity_age_sec: 5 },
      { id: 'cli:codex', state: state === 'sleep' ? 'sleeping' : 'idle', last_activity_age_sec: 4000 },
      { id: 'cli:grok', state: 'sleeping', last_activity_age_sec: state === 'sleep' ? 9000 : 600 },
      { id: 'cli:qwen', state: 'working', doing: 'Writing unit tests', last_activity_age_sec: 20 },
      { id: 'cli:antigravity', state: 'working', last_activity_age_sec: 9 },
      { id: 'cli:vibe', state: 'idle', last_activity_age_sec: 300 },
      { id: 'local:main', state: 'working', doing: '2 件在跑｜Qwen4 35B-A3B', last_activity_age_sec: 4 },
    ],
  };
  if (q.has('offline')) { data.quotaAt -= 181000; data.error = 'preview'; }
  if (q.has('noagents')) data.agents = null;
  // ?all=working|idle|sleeping: everybody in one state
  if (q.has('all')) for (const a of data.agents || []) Object.assign(a, { state: q.get('all'), last_activity_age_sec: q.get('all') === 'sleeping' ? 9000 : 5 });
  // ?awake=cli:claude,cli:codex: these are at work, everybody else is asleep
  if (q.has('awake')) for (const a of data.agents || []) { const up = q.get('awake').split(',').includes(a.id); Object.assign(a, { state: up ? 'working' : 'sleeping', last_activity_age_sec: up ? 5 : 9000 }); }
  async function loadCfg() {
    const cfg = await (await fetch('../pets/config.json')).json();
    cfg.chars = [];
    for (const id of cfg.characters) {
      const ch = await (await fetch(`../pets/characters/${id}/character.json`)).json();
      ch.id = id; ch.base = new URL(`../pets/characters/${id}/`, location.href).href;
      cfg.chars.push(ch);
    }
    cfg.version = 1;
    cfg.langResolved = q.get('lang') || 'zh-TW';
    cfg.strings = (await (await fetch('../i18n.json')).json())[cfg.langResolved];
    return cfg;
  }
  let saved;
  window.host = {
    init: async () => {
      saved = await loadCfg();
      return { cfg: structuredClone(saved), data, editing: q.has('edit'), room: +q.get('room') || 0 };   // ?room=823: px to the edge of the screen
    },
    on: (ch, fn) => { handlers[ch] = fn; },
    size: (w, h) => { document.title = `size ${w}x${h}`; },
    mask: async () => null,
    hit: () => {}, menu: () => {}, dragStart: () => {}, dragEnd: () => {},
    save: (cfg, { lock } = {}) => {
      saved = structuredClone(cfg);
      if (lock) { saved.rail.locked = true; handlers.editing(false); }
      handlers.config(structuredClone(saved));
    },
    edit: on => { handlers.editing(on); if (!on) handlers.config(structuredClone(saved)); },
  };
})();
