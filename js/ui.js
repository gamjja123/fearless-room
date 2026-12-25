/**
 * Fearless Room — app bootstrap, Opponent Scout and Methodology views.
 */
import {
  createStore,
  aggregateTeam,
  scoutRows,
  pct,
} from './engine.js';
import { esc, fmtNum, toast, teamOptionsHtml, totalGames as countGames } from './util.js';
import { defaultSetup, draftAction, renderDraft } from './ui-draft.js';

const state = {
  store: null,
  tab: 'scout',
  scout: { teamId: null, season: 'all', order: 'all', bucket: 'all', search: '', showAll: false },
  scoutFearlessSeason: '2026',
  draft: { setup: null, series: null, ui: { search: '', sort: 'rec', hideUsed: true } },
};

async function boot() {
  const response = await fetch('data/app-data.json');
  const data = await response.json();
  state.store = createStore(data);
  state.draft.setup = defaultSetup(state);
  state.scout.teamId = (state.store.teamByName.get('Cloud9 Kia') || data.teams[0]).id;

  document.getElementById('dataBadge').textContent =
    `${fmtNum(data.meta.draftGameCount)} drafts · ${fmtNum(data.meta.gameCount)} games · ${data.meta.championCount} champs`;

  bindTabs();
  bindScout();
  bindDraft();
  renderScout();
  renderMethod();
  window.FearlessRoom = { state };
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function bindTabs() {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
}

function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.tab').forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === `pane-${tab}`));
  if (tab === 'draft') renderDraft(document.getElementById('draftRoot'), state);
  if (tab === 'method') renderMethod();
}

// ---------------------------------------------------------------------------
// Scout
// ---------------------------------------------------------------------------

function bindScout() {
  const teamSelect = document.getElementById('scoutTeam');
  teamSelect.addEventListener('change', () => {
    state.scout.teamId = teamSelect.value;
    renderScout();
  });
  const segs = [
    ['fSeason', 'season'],
    ['fOrder', 'order'],
    ['fBucket', 'bucket'],
  ];
  for (const [id, key] of segs) {
    document.getElementById(id).addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-v]');
      if (!btn) return;
      state.scout[key] = btn.dataset.v;
      document.querySelectorAll(`#${id} button`).forEach((b) => b.classList.toggle('on', b === btn));
      renderScout();
    });
  }
  document.getElementById('fearlessSeason').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-v]');
    if (!btn) return;
    state.scoutFearlessSeason = btn.dataset.v;
    document.querySelectorAll('#fearlessSeason button').forEach((b) => b.classList.toggle('on', b === btn));
    renderScout();
  });
  document.getElementById('champSearch').addEventListener('input', (e) => {
    state.scout.search = e.target.value;
    renderScoutTable();
  });
  document.getElementById('toggleRows').addEventListener('click', () => {
    state.scout.showAll = !state.scout.showAll;
    document.getElementById('toggleRows').textContent = state.scout.showAll ? 'Show top 12' : 'Show all';
    renderScoutTable();
  });
}

function populateTeamSelect() {
  const select = document.getElementById('scoutTeam');
  select.innerHTML = teamOptionsHtml(state.store.data.teams, state.scout.teamId);
}

function filterScopeText() {
  const s = state.scout;
  const parts = [];
  parts.push(s.season === 'all' ? '2025–2026' : s.season);
  parts.push(s.order === 'all' ? 'both draft orders' : s.order === 'first' ? 'first pick' : 'second pick');
  parts.push(s.bucket === 'all' ? 'all games in series' : s.bucket);
  return parts.join(' · ');
}

function renderScout() {
  const store = state.store;
  if (!document.getElementById('scoutTeam').options.length) populateTeamSelect();
  const team = store.teamById.get(state.scout.teamId);
  const f = state.scout;

  // team facts
  const gamesTotal = countGames(team);
  const w26 = team.seasons['2026'];
  const w25 = team.seasons['2025'];
  document.getElementById('scoutTeamFacts').innerHTML = [
    `<span class="fact">Elo <b>${Math.round(team.elo)}</b></span>`,
    `<span class="fact">${esc(team.league)}</span>`,
    w26 ? `<span class="fact">2026 <b>${w26.wins}–${w26.games - w26.wins}</b></span>` : '',
    w25 ? `<span class="fact">2025 <b>${w25.wins}–${w25.games - w25.wins}</b></span>` : '',
    `<span class="fact">Draft games <b>${gamesTotal}</b></span>`,
    team.recent && team.recent[0] ? `<span class="fact">Last game <b>${esc(team.recent[0][0])}</b></span>` : '',
  ].join('');

  const agg = aggregateTeam(store, team.id, { season: f.season, order: f.order, bucket: f.bucket });
  const rows = scoutRows(store, agg);

  // KPI cards
  const fpAgg = aggregateTeam(store, team.id, { season: f.season, order: 'first', bucket: f.bucket });
  const g3Agg = aggregateTeam(store, team.id, { season: f.season, order: f.order, bucket: 'G3+' });
  const uniquePicks = rows.filter((r) => r.picks > 0).length;
  const topBan = [...rows].filter((r) => r.bansFor > 0).sort((a, b) => b.banRate - a.banRate)[0];
  const kpi = (label, value, sub, small) =>
    `<div class="kpi"><div class="k-label">${label}</div><div class="k-value" ${small ? 'style="font-size:17px;line-height:1.35"' : ''}>${value}</div><div class="k-sub">${sub}</div></div>`;
  document.getElementById('scoutKpis').innerHTML = [
    kpi('Games analyzed', fmtNum(agg.games), `${esc(filterScopeText())}`),
    kpi('Win rate', agg.games ? pct(agg.wins / agg.games) : '–', `${agg.wins}–${agg.games - agg.wins}`),
    kpi('First-pick win %', fpAgg.games ? pct(fpAgg.wins / fpAgg.games) : '–', `n=${fpAgg.games} first-pick games`),
    kpi('Fearless G3+ win %', g3Agg.games ? pct(g3Agg.wins / g3Agg.games) : '–', `n=${g3Agg.games} games in G3+`),
    kpi('Champions picked', String(uniquePicks), `of ${store.data.champions.length} in corpus`),
    kpi('Top ban target', topBan ? esc(topBan.name) : '–', topBan ? `banned ${pct(topBan.banRate)} · picked ${pct(topBan.pickRate)}` : 'no bans', true),
  ].join('');

  document.getElementById('scoutScope').textContent = `${filterScopeText()} · n=${agg.games} games`;
  state._scoutRows = rows;
  state._scoutAgg = agg;
  renderScoutTable();

  // Side panels
  const pickTargets = [...rows].filter((r) => r.picks > 0).sort((a, b) => b.pickRate - a.pickRate).slice(0, 5);
  const maxPick = pickTargets.length ? pickTargets[0].pickRate : 1;
  document.getElementById('scoutBanTargets').innerHTML = pickTargets
    .map((r) => `<li><span class="rname">${esc(r.name)}</span><br><span class="rmeta">${pct(r.pickRate)} pick · ${r.picks} games · win ${r.winRate === null ? '–' : pct(r.winRate)}</span>
      <div class="mini-bar"><i style="width:${Math.min(100, (r.pickRate / maxPick) * 100).toFixed(0)}%"></i></div></li>`)
    .join('') || '<li class="sub">No picks in this slice.</li>';

  const respect = [...rows].filter((r) => r.bansAgainst > 0).sort((a, b) => b.bannedAgainstRate - a.bannedAgainstRate).slice(0, 5);
  const maxBanAgainst = respect.length ? respect[0].bannedAgainstRate : 1;
  document.getElementById('scoutRespectBans').innerHTML = respect
    .map((r) => `<li><span class="rname">${esc(r.name)}</span><br><span class="rmeta">${pct(r.bannedAgainstRate)} banned vs them · ${r.bansAgainst} games</span>
      <div class="mini-bar amber"><i style="width:${Math.min(100, (r.bannedAgainstRate / maxBanAgainst) * 100).toFixed(0)}%"></i></div></li>`)
    .join('') || '<li class="sub">No bans in this slice.</li>';

  // First Selection
  const fs = team.firstSelection;
  const fsEl = document.getElementById('scoutFirstSelection');
  if (fs && fs.n > 0) {
    fsEl.innerHTML = `
      <div class="fs-grid">
        <div class="fs-stat"><div class="v">${pct(fs.pickOrder / fs.n)}</div><div class="l">take first pick (${fs.pickOrder}/${fs.n})</div></div>
        <div class="fs-stat"><div class="v">${pct(fs.side / fs.n)}</div><div class="l">take a side (${fs.side}/${fs.n})</div></div>
        <div class="fs-stat"><div class="v">${fs.side ? pct(fs.red / fs.side) : '–'}</div><div class="l">red when taking a side (${fs.red}/${fs.side})</div></div>
      </div>
      <p class="sub" style="margin-top:8px">When ${esc(team.name)} holds First Selection (2026, game 2+ after a loss) they chose first pick ${fs.pickOrder}/${fs.n} times${fs.side ? ` and a side ${fs.side}/${fs.n} times (blue ${fs.blue}, red ${fs.red})` : ''}.</p>`;
  } else {
    fsEl.innerHTML = `<p class="sub">No 2026 First Selection sample for this team (the rule started in 2026; game 2+ only).</p>`;
  }

  // Fearless shift
  renderFearless(team);

  // Objectives
  renderObjectives(team);

  // Recent
  const recent = team.recent || [];
  document.getElementById('scoutRecent').innerHTML = recent
    .map((r) => {
      const opp = store.teamById.get(r[1]);
      return `<div class="recent-row">
        <span class="res ${r[2] === 'W' ? 'w' : 'l'}">${r[2]}</span>
        <span class="meta">${esc(r[0])}</span>
        <span>vs ${esc(opp ? opp.name : r[1])}</span>
        <span class="meta">${r[4] === 'FP' ? 'first pick' : 'second pick'} · ${esc(r[3])} side · G${r[7]}</span>
        <span class="meta">${esc(r[5] || '')}</span>
      </div>`;
    })
    .join('') || '<p class="sub">No recent games.</p>';

  document.getElementById('scoutFootnote').textContent =
    `n = ${agg.games} draft-complete games in the selected slice (${filterScopeText()}). Source: GRID official esports data via the Sky's The Limit 2026 starter repo. This app stores aggregates only — no raw GRID rows.`;
}

function renderScoutTable() {
  const rows = state._scoutRows || [];
  const search = (state.scout.search || '').toLowerCase();
  let list = rows;
  if (search) list = rows.filter((r) => r.name.toLowerCase().includes(search));
  const total = list.length;
  if (!state.scout.showAll && !search) list = list.slice(0, 12);
  const maxPick = Math.max(1e-9, ...rows.map((r) => r.pickRate));
  const maxPres = Math.max(1e-9, ...rows.map((r) => r.presenceRate));
  const maxBan = Math.max(1e-9, ...rows.map((r) => r.banRate));
  const maxBanA = Math.max(1e-9, ...rows.map((r) => r.bannedAgainstRate));

  const body = document.querySelector('#scoutTable tbody');
  body.innerHTML = list
    .map((r) => {
      const wl = `${r.wins}–${r.picks - r.wins}`;
      const wr = r.winRate === null ? '–' : pct(r.winRate);
      const wrCls = r.winRate === null ? '' : r.winRate >= 0.55 ? 'win-hi' : r.winRate <= 0.45 ? 'win-lo' : '';
      const bar = (value, max, cls, text) =>
        `<td class="num cell-bar"><div class="bar-bg ${cls}" style="width:${Math.min(100, (value / max) * 100).toFixed(0)}%"></div><span>${text}</span></td>`;
      return `<tr>
        <td class="cname">${esc(r.name)}</td>
        <td class="num">${r.picks || '–'}</td>
        ${bar(r.pickRate, maxPick, '', pct(r.pickRate))}
        <td class="num">${r.picks ? wl : '–'}</td>
        <td class="num ${wrCls}">${wr}</td>
        ${bar(r.banRate, maxBan, 'amber', pct(r.banRate))}
        ${bar(r.bannedAgainstRate, maxBanA, 'teal', pct(r.bannedAgainstRate))}
        ${bar(r.presenceRate, maxPres, '', pct(r.presenceRate))}
        <td class="num">${r.avgSlot === null ? '–' : r.avgSlot.toFixed(1)}</td>
      </tr>`;
    })
    .join('');
  document.getElementById('toggleRows').textContent = state.scout.showAll ? 'Show top 12' : `Show all (${total})`;
  if (!state.scout.showAll && !search && total > 12) {
    document.getElementById('toggleRows').textContent = `Show all (${total})`;
  }
}

function renderFearless(team) {
  const store = state.store;
  const season = state.scoutFearlessSeason;
  const buckets = ['G1', 'G2', 'G3+'];
  document.getElementById('scoutFearless').innerHTML = buckets
    .map((bucket) => {
      const agg = aggregateTeam(store, team.id, { season, bucket });
      const rows = scoutRows(store, agg)
        .filter((r) => r.picks > 0)
        .sort((a, b) => b.picks - a.picks)
        .slice(0, 5);
      const max = rows.length ? rows[0].picks : 1;
      return `<div class="bucket">
        <h3><span>${bucket === 'G3+' ? 'Game 3+' : bucket === 'G1' ? 'Game 1' : 'Game 2'}</span><span class="bg-count">${agg.games} games</span></h3>
        ${rows
          .map(
            (r) => `<div class="brow"><span class="bn">${esc(r.name)}</span><span class="bbar"><i style="width:${Math.round((r.picks / max) * 100)}%"></i></span><span class="bv">${r.picks} · ${pct(r.pickRate)}</span></div>`,
          )
          .join('') || '<p class="sub">No games in this bucket.</p>'}
      </div>`;
    })
    .join('');
}

const OBJ_LABELS = [
  ['firstBlood', 'First blood'],
  ['firstVoidgrub', 'First Voidgrub'],
  ['firstDragon', 'First dragon'],
  ['firstHerald', 'First herald'],
  ['firstBaron', 'First baron'],
  ['firstAtakhan', 'First Atakhan'],
  ['firstTower', 'First tower'],
  ['firstTurretPlate', 'First turret plate'],
];

function renderObjectives(team) {
  const season = state.scout.season;
  const seasons = season === 'all' ? Object.keys(team.objectives || {}) : [season];
  const merged = {};
  let games = 0;
  for (const s of seasons) {
    const obj = (team.objectives || {})[s];
    if (!obj) continue;
    games = Math.max(games, obj.firstBlood ? obj.firstBlood.games : 0);
    for (const [key] of OBJ_LABELS) {
      const v = obj[key];
      if (!v) continue;
      merged[key] = merged[key] || { first: 0, games: 0 };
      merged[key].first += v.first;
      merged[key].games = Math.max(merged[key].games, v.games);
    }
  }
  const tag = season === 'all' ? '2025–2026' : season;
  document.getElementById('macroSeasonTag').textContent = tag;
  const el = document.getElementById('scoutObjectives');
  if (!games) {
    el.innerHTML = `<p class="sub">No ${tag} games for this team.</p>`;
    return;
  }
  el.innerHTML = OBJ_LABELS.map(([key, label]) => {
    const v = merged[key];
    const rate = v && v.games ? v.first / v.games : null;
    return `<div class="obj-row"><span>${label}</span>
      <span class="ob-track"><i style="width:${rate === null ? 0 : Math.round(rate * 100)}%"></i></span>
      <span class="ob-val">${v ? `${v.first}/${v.games} · ${pct(rate)}` : '–'}</span></div>`;
  }).join('');
}

// ---------------------------------------------------------------------------
// Draft wiring
// ---------------------------------------------------------------------------

function bindDraft() {
  const root = document.getElementById('draftRoot');
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-setup-seg]')) {
      const btn = e.target.closest('button[data-v]');
      if (btn) {
        state.draft.setup.format = btn.dataset.v;
        renderDraft(root, state);
      }
      return;
    }
    if (e.target.closest('[data-pool-seg]')) {
      const btn = e.target.closest('button[data-v]');
      if (btn) {
        state.draft.ui.sort = btn.dataset.v;
        renderDraft(root, state);
      }
      return;
    }
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    const payload = el.dataset.v || el.dataset.champ || null;
    const changed = draftAction(state, act, payload);
    if (changed) renderDraft(root, state);
  });
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset && t.dataset.setup) {
      state.draft.setup[t.dataset.setup] = t.value;
      renderDraft(root, state);
      return;
    }
    if (t.id === 'hideUsed') {
      state.draft.ui.hideUsed = t.checked;
      renderDraft(root, state);
    }
  });
  root.addEventListener('input', (e) => {
    if (e.target.id === 'poolSearch') {
      state.draft.ui.search = e.target.value;
      renderDraft(root, state);
      const input = root.querySelector('#poolSearch');
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Methodology
// ---------------------------------------------------------------------------

function renderMethod() {
  const data = state.store.data;
  const meta = data.meta;
  const model = data.model;
  const m = model.metrics;
  const root = document.getElementById('methodRoot');
  const num = (x, d = 1) => (x === undefined || x === null ? '–' : Number(x).toFixed(d));
  const pctOf = (x) => `${(x * 100).toFixed(1)}%`;

  root.innerHTML = `
  <div class="method-grid">
    <div class="card">
      <h2>What Fearless Room solves</h2>
      <p>Pre-match draft prep for League of Legends coaches still lives in spreadsheets: opponent pick/ban frequencies, “who bans what against whom”, and manual notes about how a team's draft changes when the Fearless pool shrinks. Meanwhile, the 2026 season changed the rules underneath them:</p>
      <ul>
        <li><b>First Selection</b> (2026): the team with the selection chooses either the <i>map side</i> or the <i>draft order</i> (first or second pick); the opponent gets the remaining choice. Blue side no longer means first pick.</li>
        <li><b>Hard Fearless Draft</b>: a champion picked in any game of a series is locked for both teams for the rest of the series (not bans). By Game 5, 40 picks + 10 bans are out.</li>
      </ul>
      <p>Fearless Room turns the 1,683 complete GRID drafts (2025–2026) into a coach-facing loop: <b>scout the opponent → simulate the draft under the 2026 rules → track the win probability → export a match plan</b>.</p>
    </div>

    <div class="card">
      <h2>Data</h2>
      <ul>
        <li><b>Source:</b> GRID official esports data via the <i>Sky's The Limit 2026</i> starter repository (Cloud9 × JetBrains hackathon).</li>
        <li><b>Coverage:</b> ${meta.seriesCount} valid series · ${fmtNum(meta.gameCount)} games · ${fmtNum(meta.draftGameCount)} with a complete 20-step draft · ${meta.teamCount} teams · ${meta.championCount} champions · ${esc(meta.firstGameAt)} → ${esc(meta.lastGameAt)} (${meta.seasons.join(', ')}).</li>
        <li><b>Leagues:</b> LCK, LEC, LCS, LTA North, LTA South (incl. LCS Promotion 2026 and LTA Cross-Conference 2025).</li>
        <li><b>Excluded:</b> ${meta.excluded.invalid_series || 0} GRID-invalid series, ${meta.excluded.incomplete_draft || 0} games with incomplete drafts, ${meta.excluded.draft_pattern_mismatch || 0} draft-order anomaly.</li>
        <li><b>License:</b> the GRID files are proprietary and never committed. This app ships only aggregates (counts by team × season × draft order × game index), model coefficients, Elo ratings and results — rebuilt reproducibly by <code>scripts/extract_series.py</code> + <code>scripts/build_dataset.py</code> from a local clone.</li>
      </ul>
    </div>

    <div class="card">
      <h2>Rules engine</h2>
      <p>The 20-step draft order was derived from the data and validated on every complete draft: <span class="formula" style="display:inline-block;padding:2px 6px">${meta.draftOrderPattern}</span> (1 = first-pick team).</p>
      <ul>
        <li><b>1–6 bans</b> FP SP FP SP FP SP · <b>7–12 picks</b> FP SP SP FP FP SP</li>
        <li><b>13–16 bans</b> SP FP SP FP · <b>17–20 picks</b> SP FP FP SP</li>
        <li><b>First Selection resolver:</b> holder chooses side or pick order → opponent chooses the other → we derive who picks first and who is on blue side.</li>
        <li><b>First Selection evidence:</b> from Game 2 on the loser of the previous game holds it, so the data shows what each team actually chose.</li>
        <li><b>Fearless validation:</b> across every valid multi-game series in 2025–2026, no champion was ever picked twice in the same series under this rule — 0 violations.</li>
      </ul>
    </div>

    <div class="card">
      <h2>Win-probability model</h2>
      <p>L2-regularised logistic regression (scikit-learn) on ${fmtNum(model.trainingGames)} games. It predicts <i>P(first-pick team wins)</i>:</p>
      <div class="formula">logit = ${num(model.intercept, 4)}
  + ${num(model.coef.eloDiff, 4)} · (Elo_FP − Elo_SP) / 400   // pre-game Elo, K=24, start 1500
  + ${num(model.coef.blueSign, 4)} · blueSign                  // +1 if FP is on blue side, else −1
  + ${num(model.coef.comfortDiff, 4)} · comfortDiff            // Σ share_FP(pick) − Σ share_SP(pick)</div>
      <div class="coef-grid">
        <div class="coef">intercept <b>${num(model.intercept, 4)}</b></div>
        <div class="coef">Elo coef <b>${num(model.coef.eloDiff, 4)}</b></div>
        <div class="coef">side coef <b>${num(model.coef.blueSign, 4)}</b></div>
        <div class="coef">comfort coef <b>${num(model.coef.comfortDiff, 4)}</b></div>
      </div>
      <p style="margin-top:8px"><b>comfort</b> = the share of a team's draft games in which it picked that champion (2025–2026, leave-one-out in training). Unfilled pick slots add 0 comfort, so the bar starts at the Elo+side prior and moves as picks go in.</p>
      <table class="metric-table" style="margin-top:8px">
        <thead><tr><th>Evaluation</th><th class="num">n</th><th class="num">Accuracy</th><th class="num">Log loss</th><th class="num">Brier</th></tr></thead>
        <tbody>
          <tr><td>5-fold CV by series (shipped model)</td><td class="num">${fmtNum(meta.draftGameCount)}</td><td class="num">${pctOf(m.cv.accuracy)}</td><td class="num">${num(m.cv.logLoss, 4)}</td><td class="num">${num(m.cv.brier, 4)}</td></tr>
          <tr><td>Baseline: higher Elo wins</td><td class="num">${fmtNum(meta.draftGameCount)}</td><td class="num">${pctOf(m.baselines.higherEloCvAccuracy)}</td><td class="num">–</td><td class="num">–</td></tr>
          <tr><td>Baseline: Elo-only logistic</td><td class="num">${fmtNum(meta.draftGameCount)}</td><td class="num">${pctOf(m.baselines.eloOnlyCv.accuracy)}</td><td class="num">${num(m.baselines.eloOnlyCv.logLoss, 4)}</td><td class="num">–</td></tr>
          <tr><td>Holdout: train 2025 → test 2026</td><td class="num">${fmtNum(m.holdout2025to2026.n)}</td><td class="num">${pctOf(m.holdout2025to2026.accuracy)}</td><td class="num">${num(m.holdout2025to2026.logLoss, 4)}</td><td class="num">${num(m.holdout2025to2026.brier, 4)}</td></tr>
          <tr><td>Holdout baseline: Elo-only</td><td class="num">${fmtNum(m.baselines.eloOnlyHoldout.n)}</td><td class="num">${pctOf(m.baselines.eloOnlyHoldout.accuracy)}</td><td class="num">${num(m.baselines.eloOnlyHoldout.logLoss, 4)}</td><td class="num">–</td></tr>
          <tr><td>In-sample (all games)</td><td class="num">${fmtNum(m.inSample.n)}</td><td class="num">${pctOf(m.inSample.accuracy)}</td><td class="num">${num(m.inSample.logLoss, 4)}</td><td class="num">${num(m.inSample.brier, 4)}</td></tr>
        </tbody>
      </table>
      <details class="more">
        <summary>What we tried that did not work (kept honest)</summary>
        <p style="margin-top:6px">${esc(model.metrics.note)}</p>
        <p>We also tested league-wide meta presence as a pick feature: it added no measurable out-of-sample signal on top of comfort.</p>
      </details>
    </div>

    <div class="card">
      <h2>How recommendations are computed</h2>
      <ul>
        <li><b>Context slice</b> for the opponent (and for us): 2026 season · the team's pick order in this game (first/second) · game bucket (G1 / G2 / G3+). If the slice has fewer than 4 games, we fall back to a wider slice (drop bucket → drop order → all games) and always show the scope and n.</li>
        <li><b>Ban score</b> = opponent pick rate in the slice + 0.6 × opponent all-time comfort + 0.2 × how often they ban against it. We show “they pick it 37% (17/46) · 61% win with it”.</li>
        <li><b>Pick score</b> = our pick rate + 0.6 × our comfort + 0.35 × their pick rate + 0.25 × their comfort (a pick denies their pool too). We show the model's win-probability delta for that pick.</li>
        <li><b>Opponent turn</b>: the “Play opponent turn” button takes their most frequent available action in the same slice.</li>
      </ul>
    </div>

    <div class="card">
      <h2>Limitations</h2>
      <ul>
        <li>Tendencies are descriptive, not causal: a 37% pick rate is an observed frequency with the sample shown, not proof it is optimal.</li>
        <li>No player-level, role-level or patch-level modelling. GRID's LoL feeds here do not carry roles or per-player draft slots; the meta shifts between patches (our 2025→2026 test shows champion effects do not carry over).</li>
        <li>Elo is a single rating from match results (K=24), not a Glicko or team-form model; small samples (promotion teams) are noisy.</li>
        <li>Comfort treats champions as one-hot team affinity; it does not model champion pairs, counters or composition.</li>
        <li>First Selection choices are only observable from Game 2 onward; Game 1 choices are an input for the coach.</li>
      </ul>
    </div>

    <div class="card">
      <h2>Reproduce &amp; tooling</h2>
      <div class="formula"># 1. clone the hackathon data next to this repo (never inside it)
git clone https://github.com/cloud9esports/stl-hackathon-2026-grid-starter.git ../data/grid-starter
# 2. extract LoL series (streams .zst, writes ignored derived/series.jsonl)
python scripts/extract_series.py --data-dir ../data/grid-starter --out derived/series.jsonl
# 3. build aggregates + model (writes data/app-data.json, derived/report.json)
python scripts/build_dataset.py --series derived/series.jsonl --data-dir ../data/grid-starter
# 4. tests
python -m pytest tests/test_pipeline.py -q
python tests/ui_smoke.py   # Playwright smoke test of the static site</div>
      <p style="margin-top:8px"><b>JetBrains tooling:</b> PyCharm Community Edition 2025.3 was used as the project IDE — see <code>docs/TOOLING.md</code> and the committed <code>.idea/</code> folder (inspection profile, run configurations for the pipeline and tests).</p>
      <p><b>AI disclosure:</b> code drafting/review was assisted by an AI coding agent; the data pipeline, model and UI were verified with the tests listed above. See <code>AI_SHOWCASE.md</code>.</p>
    </div>
  </div>`;
}

boot().catch((err) => {
  console.error(err);
  document.getElementById('dataBadge').textContent = 'Failed to load data';
  toast(`Failed to load data: ${err.message}`, 4000);
});
