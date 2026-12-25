/** Small shared helpers for the UI modules. */

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

export function pctF(x, digits = 0) {
  if (x === null || x === undefined || Number.isNaN(x)) return '–';
  return `${(x * 100).toFixed(digits)}%`;
}

export function signed(x, digits = 1) {
  const v = (x * 100).toFixed(digits);
  return `${x >= 0 ? '+' : ''}${v}%`;
}

export function fmtNum(x) {
  return Number(x).toLocaleString('en-US');
}

export function toast(message, ms = 1800) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

export function downloadText(filename, text) {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** <option> list grouped by latest league, for team <select> elements. */
export function teamOptionsHtml(teams, selectedId) {
  const byLeague = new Map();
  for (const t of teams) {
    if (!byLeague.has(t.league)) byLeague.set(t.league, []);
    byLeague.get(t.league).push(t);
  }
  const order = ['LCS', 'LCK', 'LEC', 'LTA North', 'LTA South'];
  const leagues = [...byLeague.keys()].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return leagues
    .map((lg) => {
      const opts = byLeague
        .get(lg)
        .sort((a, b) => totalGames(b) - totalGames(a) || a.name.localeCompare(b.name))
        .map((t) => `<option value="${esc(t.id)}" ${t.id === selectedId ? 'selected' : ''}>${esc(t.name)}</option>`)
        .join('');
      return `<optgroup label="${esc(lg)}">${opts}</optgroup>`;
    })
    .join('');
}

export function totalGames(team) {
  return Object.values(team.seasons).reduce((a, s) => a + s.games, 0);
}
