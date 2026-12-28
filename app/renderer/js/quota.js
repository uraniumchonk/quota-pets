// Turns the raw data-server payload into one context object per character.
// The context is what rules (rules.js) and the sign text (view.js) read.
window.QP = window.QP || {};

QP.SEV_RANK = { normal: 0, warning: 1, critical: 2 };

QP.severityOf = function (used, given, th) {
  let s = 'normal';
  if (used != null && used >= th.critical) s = 'critical';
  else if (used != null && used >= th.warning) s = 'warning';
  if (given && QP.SEV_RANK[given] > QP.SEV_RANK[s]) s = given;
  return s;
};

// UI strings come from app/i18n.json through cfg.strings (set by main for the chosen language).
QP.strings = {};
QP.lang = 'zh-TW';
QP.t = function (key, vars) {
  let s = QP.strings[key] ?? key;
  for (const [k, v] of Object.entries(vars || {})) s = s.split('{' + k + '}').join(v);
  return s;
};
// Character text may be a plain string or { "zh-TW": "...", "en": "..." }. Only an object whose
// keys are all language codes counts as per-language text; anything else is returned as is.
const LANG_KEY = /^[a-z]{2}(-[A-Za-z]{2,4})?$/;
QP.loc = function (v) {
  if (v == null || typeof v !== 'object' || Array.isArray(v)) return v;
  const keys = Object.keys(v);
  if (!keys.length || !keys.every(k => LANG_KEY.test(k))) return v;
  return v[QP.lang] ?? v['zh-TW'] ?? v.en ?? Object.values(v)[0];
};
QP.stateLabel = s => QP.t('state.' + s) === 'state.' + s ? s : QP.t('state.' + s);

function quotaNumber(v) {
  if (typeof v === 'string' && v.trim()) v = Number(v);
  return Number.isFinite(v) ? v : null;
}

QP.buildContext = function (ch, data, cfg, now) {
  data = data || {};
  const th = cfg.thresholds || { warning: 75, critical: 90 };
  const quota = data.quota || {};
  // A plan the server no longer lists, or marks enabled: false, takes its lines off the sign;
  // a character with nothing else to show keeps them, so the sign never goes blank.
  let items = Array.isArray(ch.quota) ? ch.quota : [];
  const listed = items.filter(item => quota[item.provider] && quota[item.provider].enabled !== false);
  if (listed.length) items = listed;
  const rows = items.map(item => {
    const q = quota[item.provider];
    const available = q && q.enabled !== false && q.ok !== false;
    const w = available && Array.isArray(q.windows) ? q.windows.find(x => x && x.id === item.window) : null;
    // agentstat no_5h_window: the official reply has no 5h window (a plan without a 5h limit).
    // The row says so instead of showing the same dash as missing data.
    const noLimit = !w && item.window === '5h' && !!available && q.extras?.no_5h_window === true;
    const reset = quotaNumber(w?.resets_at);
    const resetsAt = reset > 0 ? reset * 1000 : null;
    // A passed deadline says nothing about usage in the new window. Wait for its sample.
    const expired = resetsAt != null && resetsAt <= now;
    const pct = quotaNumber(w?.used_pct);
    const used = !expired && pct != null && pct >= 0 && pct <= 100 ? pct : null;
    return {
      label: QP.loc(item.label) || item.provider + ' ' + item.window,
      used, left: used == null ? null : 100 - used,
      resetsAt: expired ? null : resetsAt,
      severity: w && !expired ? QP.severityOf(used, w.severity, th) : 'normal',
      missing: used == null,
      noLimit, optional: item.optional === true,
    };
  });
  // "optional": true on a line of character.json: a window that the plan does not have takes no room on the sign
  if (rows.some(r => !r.noLimit)) for (let i = rows.length; i--;) if (rows[i].noLimit && rows[i].optional) rows.splice(i, 1);
  let worst = 'normal', minLeft = null, worstRow = null;
  for (const r of rows) {
    if (QP.SEV_RANK[r.severity] > QP.SEV_RANK[worst]) worst = r.severity;
    if (r.left != null && (minLeft == null || r.left < minLeft)) { minLeft = r.left; worstRow = r; }
  }
  const ageSinceFetch = data.agentsAt ? Math.max(0, now - data.agentsAt) / 1000 : 0;
  const agentsStale = data.agentsError && ageSinceFetch >= 3 * (cfg.pollAgentsSec || 20);
  // "agent" may be a list: the first one the server knows
  const agent = !agentsStale && Array.isArray(data.agents) && [].concat(ch.agent || []).map(id => data.agents.find(a => a && a.id === id)).find(Boolean);
  const age = agent && agent.last_activity_age_sec;
  const stale = !data.quotaAt || (data.error && now - data.quotaAt >= 3 * (cfg.pollQuotaSec || 60) * 1000);
  return {
    rows, worstRow,
    severity: worst,
    minLeft,
    source: stale ? 'offline' : 'ok',
    agentState: agent && typeof agent.state === 'string' ? agent.state : 'unknown',
    agentDoing: agent && typeof agent.doing === 'string' ? agent.doing : '',
    idleSec: Number.isFinite(age) && age >= 0 ? age + ageSinceFetch : null,
    hour: new Date(now).getHours(),
    now,
  };
};

QP.fmtLeft = function (ms) {
  if (ms == null) return '';
  if (ms > 0 && ms < 60000) return QP.t('time.ltMin');
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return QP.t('time.m', { m });
  const h = Math.floor(m / 60);
  if (h < 48) return QP.t('time.hm', { h, m: m % 60 });
  return QP.t('time.dh', { d: Math.floor(h / 24), h: h % 24 });
};
