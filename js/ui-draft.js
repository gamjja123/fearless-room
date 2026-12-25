/**
 * Fearless Room — Draft Room UI (state machine + rendering).
 */
import {
  DRAFT_SEQUENCE,
  SERIES_WINS_NEEDED,
  applyAction,
  undoAction,
  createGame,
  currentStepInfo,
  winProbability,
  recommendations,
  likelyOpponentAction,
  pickedChampions,
  unavailableChampions,
  tendencySlice,
  resolveFirstSelection,
  remainingOptions,
  firstSelectionTendency,
  buildMatchPlan,
  teamShare,
  pct,
} from './engine.js';
import { esc, pctF, signed, toast, downloadText, teamOptionsHtml, totalGames } from './util.js';

const LABELS = {
  pick: 'First pick',
  blue: 'Blue side',
  red: 'Red side',
  first: 'First pick',
  second: 'Second pick',
};

// ---------------------------------------------------------------------------
// Series state helpers
// ---------------------------------------------------------------------------

export function defaultSetup(state) {
  const store = state.store;
  const c9 = store.teamByName.get('Cloud9 Kia') || store.data.teams[0];
  const opp = store.teamByName.get('LYON') || store.data.teams.find((t) => t.id !== c9.id);
  return {
    ourTeamId: c9.id,
    oppTeamId: opp.id,
    format: 'Bo3',
    holder: 'us',
    holderChoice: 'pick',
    otherChoice: 'blue',
  };
}

function currentGame(series) {
  return series.games[series.games.length - 1];
}

/** Champions locked by Fearless Draft from games played before ``gameIndex``. */
export function locksFor(series, gameIndex) {
  const locks = new Set();
  for (let i = 0; i < gameIndex; i += 1) {
    const g = series.games[i];
    for (const c of pickedChampions(g.actions)) locks.add(c);
  }
  return locks;
}

function defaultPendingFS(store, loserTeamId, series) {
  const holder = loserTeamId === series.ourTeamId ? 'us' : 'them';
  const tend = firstSelectionTendency(store, loserTeamId);
  const holderChoice = tend.n ? tend.top : 'pick';
  const otherChoice = holderChoice === 'pick' ? 'blue' : 'first';
  return { holder, holderChoice, otherChoice };
}

function normalizeOther(holderChoice, otherChoice) {
  const options = remainingOptions(holderChoice);
  return options.includes(otherChoice) ? otherChoice : options[0];
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export function draftAction(state, act, payload) {
  const store = state.store;
  const d = state.draft;

  if (act === 'fs-holder') {
    const fs = fsTarget(state);
    fs.holder = payload;
    return true;
  }
  if (act === 'fs-choice') {
    const fs = fsTarget(state);
    fs.holderChoice = payload;
    fs.otherChoice = normalizeOther(payload, fs.otherChoice);
    return true;
  }
  if (act === 'fs-other') {
    const fs = fsTarget(state);
    fs.otherChoice = payload;
    return true;
  }
  if (act === 'fs-tendency') {
    const fs = fsTarget(state);
    const holderId = fs.holder === 'us' ? d.setup.ourTeamId : d.setup.oppTeamId;
    const tend = firstSelectionTendency(store, holderId);
    if (!tend.n) {
      toast('No First Selection sample for this team in 2026');
      return true;
    }
    fs.holderChoice = tend.top;
    fs.otherChoice = normalizeOther(tend.top, fs.otherChoice);
    return true;
  }
  if (act === 'start-series') {
    const s = d.setup;
    if (s.ourTeamId === s.oppTeamId) {
      toast('Pick two different teams');
      return true;
    }
    const res = resolveFirstSelection(s.ourTeamId, s.oppTeamId, s.holder, s.holderChoice, s.otherChoice);
    const g = createGame(1, res.fpTeamId, res.blueTeamId, [s.ourTeamId, s.oppTeamId]);
    d.series = {
      ourTeamId: s.ourTeamId,
      oppTeamId: s.oppTeamId,
      format: s.format,
      games: [g],
      phase: 'draft',
      wins: { us: 0, them: 0 },
      pendingFS: null,
    };
    d.ui.search = '';
    return true;
  }
  if (act === 'new-series') {
    d.series = null;
    return true;
  }
  if (act === 'reset-series') {
    if (d.series) {
      const res = resolveFirstSelection(d.series.ourTeamId, d.series.oppTeamId, d.series.firstHolder || 'us', d.series.firstChoice || 'pick', d.series.firstOther || 'blue');
      const g = createGame(1, res.fpTeamId, res.blueTeamId, [d.series.ourTeamId, d.series.oppTeamId]);
      d.series = { ...d.series, games: [g], phase: 'draft', wins: { us: 0, them: 0 }, pendingFS: null };
    }
    return true;
  }

  const series = d.series;
  if (!series) return false;
  const game = currentGame(series);
  const idx = series.games.length - 1;

  if (act === 'pick-champ') {
    if (series.phase !== 'draft') return false;
    const locks = locksFor(series, idx);
    const blocked = unavailableChampions(game, locks);
    if (blocked.has(payload)) return false;
    const next = applyAction(game, payload);
    series.games[idx] = next;
    if (next.step === DRAFT_SEQUENCE.length) {
      series.phase = 'gameOver';
      next.winProb = winProbability(store, next, series.ourTeamId).pOur;
    }
    return true;
  }
  if (act === 'auto-opponent') {
    if (series.phase !== 'draft') return false;
    let g = game;
    const locks = locksFor(series, idx);
    let guard = 0;
    while (g.step < DRAFT_SEQUENCE.length && guard < 25) {
      const step = currentStepInfo(g);
      if (!step || step.teamId === series.ourTeamId) break;
      const champ = likelyOpponentAction(store, g, locks, series.ourTeamId);
      if (!champ) break;
      g = applyAction(g, champ);
      guard += 1;
    }
    series.games[idx] = g;
    if (g.step === DRAFT_SEQUENCE.length) {
      series.phase = 'gameOver';
      g.winProb = winProbability(store, g, series.ourTeamId).pOur;
    }
    return true;
  }
  if (act === 'undo') {
    if (series.phase === 'draft') {
      series.games[idx] = undoAction(game);
      return true;
    }
    if (series.phase === 'gameOver') {
      series.phase = 'draft';
      series.games[idx] = undoAction(game);
      return true;
    }
    return false;
  }
  if (act === 'winner') {
    if (series.phase !== 'gameOver') return false;
    const winnerId = payload === 'us' ? series.ourTeamId : series.oppTeamId;
    game.winner = winnerId;
    series.wins[payload] += 1;
    const need = SERIES_WINS_NEEDED[series.format];
    if (series.wins.us >= need || series.wins.them >= need) {
      series.phase = 'seriesOver';
    } else {
      series.phase = 'between';
      series.pendingFS = defaultPendingFS(store, winnerId === series.ourTeamId ? series.oppTeamId : series.ourTeamId, series);
    }
    return true;
  }
  if (act === 'start-next-game') {
    if (series.phase !== 'between') return false;
    const fs = series.pendingFS;
    const res = resolveFirstSelection(series.ourTeamId, series.oppTeamId, fs.holder, fs.holderChoice, fs.otherChoice);
    const g = createGame(series.games.length + 1, res.fpTeamId, res.blueTeamId, [series.ourTeamId, series.oppTeamId]);
    series.games.push(g);
    series.phase = 'draft';
    series.pendingFS = null;
    d.ui.search = '';
    return true;
  }
  if (act === 'export-plan') {
    const md = buildMatchPlan(store, series);
    const opp = store.teamById.get(series.oppTeamId);
    downloadText(`fearless-room-match-plan-vs-${opp.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.md`, md);
    toast('Match plan downloaded');
    return true;
  }
  return false;
}

function fsTarget(state) {
  return state.draft.series ? state.draft.series.pendingFS : state.draft.setup;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

export function renderDraft(root, state) {
  const d = state.draft;
  root.innerHTML = d.series ? seriesHtml(state) : setupHtml(state);
}

function winLoss(team, season) {
  const s = team.seasons[season];
  if (!s) return '—';
  return `${s.wins}–${s.games - s.wins}`;
}

function setupHtml(state) {
  const store = state.store;
  const s = state.draft.setup;
  const our = store.teamById.get(s.ourTeamId);
  const opp = store.teamById.get(s.oppTeamId);
  return `
  <div class="card setup-card">
    <div class="card-head">
      <div>
        <h2>Series setup</h2>
        <p class="sub">In 2026 the team that wins <b>First Selection</b> chooses either the map side or the draft order (first / second pick); the opponent gets the remaining choice. From Game 2 on, the team that lost the previous game holds it.</p>
      </div>
      <span class="tag">Hard Fearless · 2026 rules</span>
    </div>
    <div class="setup-grid">
      <div>
        <label class="lbl" for="setupOur">Our team</label>
        <select class="select" id="setupOur" data-setup="ourTeamId">${teamOptionsHtml(store.data.teams, s.ourTeamId)}</select>
        <label class="lbl" for="setupOpp" style="margin-top:10px">Opponent</label>
        <select class="select" id="setupOpp" data-setup="oppTeamId">${teamOptionsHtml(store.data.teams, s.oppTeamId)}</select>
        <span class="lbl" style="margin-top:10px;display:block">Series format</span>
        <div class="seg" data-setup-seg="format">
          ${['Bo1', 'Bo3', 'Bo5'].map((f) => `<button data-v="${f}" class="${s.format === f ? 'on' : ''}">${f}</button>`).join('')}
        </div>
      </div>
      <div>
        <span class="lbl">Matchup facts</span>
        <div class="fact" style="display:block;margin-bottom:6px">Elo <b>${Math.round(our.elo)}</b> · 2026 <b>${winLoss(our, '2026')}</b> · ${esc(our.league)}</div>
        <div class="fact" style="display:block;margin-bottom:6px">Elo <b>${Math.round(opp.elo)}</b> · 2026 <b>${winLoss(opp, '2026')}</b> · ${esc(opp.league)}</div>
        <div class="fact" style="display:block">${esc(our.name)} draft games: <b>${totalGames(our)}</b><br>${esc(opp.name)} draft games: <b>${totalGames(opp)}</b></div>
        <p class="fs-hint">Every number in the Draft Room comes from the 1,683 complete drafts in the 2025–2026 GRID corpus.</p>
      </div>
      <div class="fs-panel" data-fs-scope="setup">
        ${fsWidgetHtml(state, s)}
      </div>
    </div>
    <div style="margin-top:14px; display:flex; gap:10px; align-items:center; flex-wrap:wrap">
      <button class="btn primary" data-act="start-series">Start series →</button>
      <span class="sub">After each game pick the winner — the loser gets First Selection for the next game and the 10 picks are Fearless-locked.</span>
    </div>
  </div>
  <div class="card">
    <h2>How the Draft Room works</h2>
    <div class="three-col" style="margin-top:8px">
      <div class="bucket"><h3>1 · Draft with the 2026 rules</h3><p class="sub">The 20-step order (FP–SP–FP…), First Selection resolved before each game, and Hard Fearless locks that shrink the pool from 163 champions in Game 1 to 123 in Game 5.</p></div>
      <div class="bucket"><h3>2 · Pick with evidence</h3><p class="sub">Every turn ranks the available champions from the opponent's scouted tendency slice (2026 · pick order · game index) and shows the sample behind it.</p></div>
      <div class="bucket"><h3>3 · Track the win probability</h3><p class="sub">A calibrated logistic model (Elo + side + team comfort, 5-fold CV 64.9% accuracy) updates as picks go in; the Elo prior stays visible.</p></div>
    </div>
  </div>`;
}

/** First Selection widget used for Game 1 (setup) and between games. */
function fsWidgetHtml(state, fs) {
  const store = state.store;
  const series = state.draft.series;
  const ourId = series ? series.ourTeamId : state.draft.setup.ourTeamId;
  const oppId = series ? series.oppTeamId : state.draft.setup.oppTeamId;
  const holderId = fs.holder === 'us' ? ourId : oppId;
  const otherId = fs.holder === 'us' ? oppId : ourId;
  const holder = store.teamById.get(holderId);
  const other = store.teamById.get(otherId);
  const res = resolveFirstSelection(ourId, oppId, fs.holder, fs.holderChoice, fs.otherChoice);
  const tend = firstSelectionTendency(store, holderId);
  const rem = remainingOptions(fs.holderChoice);
  const pickTeam = store.teamById.get(res.fpTeamId);
  const blueTeam = store.teamById.get(res.blueTeamId);
  const choiceBtn = (v, label) =>
    `<button class="btn small ${fs.holderChoice === v ? 'primary' : ''}" data-act="fs-choice" data-v="${v}">${label}</button>`;
  return `
    <span class="lbl">Who holds First Selection?</span>
    <div class="row">
      <button class="btn small ${fs.holder === 'us' ? 'primary' : ''}" data-act="fs-holder" data-v="us">${esc(store.teamById.get(ourId).name)}</button>
      <button class="btn small ${fs.holder === 'them' ? 'primary' : ''}" data-act="fs-holder" data-v="them">${esc(store.teamById.get(oppId).name)}</button>
    </div>
    <div class="row">
      <span class="lbl">${esc(holder.name)} choose:</span>
      ${choiceBtn('pick', 'First pick')}${choiceBtn('blue', 'Blue side')}${choiceBtn('red', 'Red side')}
    </div>
    <div class="row">
      <span class="lbl">${esc(other.name)} take${rem.length === 2 ? 's' : ''} the rest:</span>
      ${rem.map((v) => `<button class="btn small ${fs.otherChoice === v ? 'primary' : ''}" data-act="fs-other" data-v="${v}">${LABELS[v]}</button>`).join('')}
    </div>
    <div class="fs-result">→ <b>${esc(pickTeam.name)}</b> first pick · <b>${esc(blueTeam.name)}</b> on blue side (<span style="color:var(--theirs)">red: ${esc(store.teamById.get(res.blueTeamId === ourId ? oppId : ourId).name)}</span>)</div>
    <div class="fs-hint">${tend.n
      ? `${esc(holder.name)} with First Selection (2026, G2+, n=${tend.n}): first pick ${pct(tend.pickRate)} · side ${pct(tend.sideRate)} (blue ${tend.n ? Math.round(tend.blueRate * 100) : 0}% / red ${Math.round(tend.redRate * 100)}%)`
      : `${esc(holder.name)} has no 2026 First Selection sample (2025 season only).`}
      ${tend.n ? ` <button class="btn small ghost" data-act="fs-tendency">Use tendency</button>` : ''}
    </div>`;
}

function seriesHtml(state) {
  const store = state.store;
  const series = state.draft.series;
  const idx = series.games.length - 1;
  const game = currentGame(series);
  const locks = locksFor(series, idx);
  const our = store.teamById.get(series.ourTeamId);
  const opp = store.teamById.get(series.oppTeamId);
  const need = SERIES_WINS_NEEDED[series.format];

  return `
  <div class="card setup-card" style="padding:10px 14px">
    <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">
      <div style="font-size:15px"><b style="color:var(--ours)">${esc(our.name)}</b> <span style="color:var(--dim)">vs</span> <b style="color:var(--theirs)">${esc(opp.name)}</b></div>
      <span class="tag">${series.format} · first to ${need}</span>
      <span class="fact">Series <b>${series.wins.us}–${series.wins.them}</b></span>
      <span class="fact">Elo <b>${Math.round(our.elo)}</b> vs <b>${Math.round(opp.elo)}</b></span>
      <span class="fact">Game <b>${game.number}</b>${game.winner ? ` · <b>${game.winner === series.ourTeamId ? 'W' : 'L'}</b>` : ''}</span>
      <span style="flex:1"></span>
      <button class="btn small" data-act="export-plan">Export match plan (.md)</button>
      <button class="btn small ghost" data-act="new-series">New series</button>
    </div>
  </div>
  ${bannerHtml(state, game)}
  ${betweenHtml(state, game)}
  <div class="draft-grid">
    <div style="display:flex;flex-direction:column;gap:12px">
      ${teamCardHtml(state, game, series.ourTeamId)}
      ${teamCardHtml(state, game, series.oppTeamId)}
    </div>
    <div>
      ${wpBarHtml(state, game)}
      ${poolHtml(state, game, locks)}
    </div>
    <div style="display:flex;flex-direction:column;gap:12px">
      ${recHtml(state, game, locks)}
      ${oppFactsHtml(state, game)}
      ${logHtml(state)}
    </div>
  </div>`;
}

function bannerHtml(state, game) {
  const store = state.store;
  const series = state.draft.series;
  const ourId = series.ourTeamId;
  const step = currentStepInfo(game);
  const dots = DRAFT_SEQUENCE.map((s, i) => {
    const a = game.actions[i];
    const teamId = s.side === 'FP' ? game.fpTeamId : game.teams.find((t) => t.id !== game.fpTeamId).id;
    const cls = [
      'tl-dot',
      s.type === 'pick' ? 'pick' : 'ban',
      teamId === ourId ? 'ours' : 'theirs',
      a ? 'done' : '',
      i === game.step && series.phase === 'draft' ? 'current' : '',
    ].filter(Boolean).join(' ');
    const team = store.teamById.get(teamId).name;
    const title = `${s.seq}. ${team} ${s.type}${a ? ` — ${a.champ}` : ''}`;
    return `<span class="${cls}" title="${esc(title)}">${s.type === 'pick' ? s.pickIndex : '×'}</span>`;
  }).join('');

  let label;
  if (series.phase === 'draft' && step) {
    const team = store.teamById.get(step.teamId);
    label = `<span class="step-num">STEP ${step.seq} / 20</span>
      <span class="step-who">${esc(team.name)} · ${step.type === 'pick' ? `PICK ${step.pickIndex}` : `BAN ${step.banIndex}`}</span>
      <span class="step-type">${step.teamId === ourId ? 'your move — pick from the pool or a recommendation' : 'opponent turn — use “Play opponent turn” or pick for them'}</span>`;
  } else if (series.phase === 'gameOver') {
    label = `<span class="step-num">GAME ${game.number} · DRAFT COMPLETE</span><span class="step-who">Who won Game ${game.number}?</span>`;
  } else if (series.phase === 'between') {
    label = `<span class="step-num">GAME ${game.number} COMPLETE</span><span class="step-who">First Selection for Game ${game.number + 1}</span>`;
  } else {
    label = `<span class="step-num">SERIES COMPLETE</span><span class="step-who">${esc(state.store.teamById.get(series.wins.us >= SERIES_WINS_NEEDED[series.format] ? ourId : series.oppTeamId).name)} win the series ${series.wins.us}–${series.wins.them}</span>`;
  }
  const ours = series.phase === 'draft' && step ? step.teamId === ourId : false;
  return `<div class="step-banner ${ours ? 'ours' : 'theirs'}">
    ${label}
    <span class="spacer"></span>
    <div class="timeline" aria-label="Draft timeline">${dots}</div>
    <button class="btn small" data-act="undo" ${series.phase === 'between' || series.phase === 'seriesOver' ? 'disabled' : ''}>Undo</button>
  </div>`;
}

function betweenHtml(state, game) {
  const store = state.store;
  const series = state.draft.series;
  if (series.phase === 'gameOver') {
    const wp = winProbability(store, game, series.ourTeamId);
    return `<div class="card between-card">
      <h2>Game ${game.number} — draft complete · model win prob <span style="color:var(--ours)">${pctF(wp.pOur, 1)}</span> for ${esc(store.teamById.get(series.ourTeamId).name)}</h2>
      <div class="btns">
        <button class="btn win" data-act="winner" data-v="us">${esc(store.teamById.get(series.ourTeamId).name)} won</button>
        <button class="btn lose" data-act="winner" data-v="them">${esc(store.teamById.get(series.oppTeamId).name)} won</button>
        <span class="sub">The loser holds First Selection for the next game; all 10 picks from this game become Fearless-locked.</span>
      </div>
    </div>`;
  }
  if (series.phase === 'between') {
    const fs = series.pendingFS;
    const holderId = fs.holder === 'us' ? series.ourTeamId : series.oppTeamId;
    return `<div class="card between-card">
      <h2>Game ${series.games.length} result recorded → Game ${series.games.length + 1} setup</h2>
      <p class="sub" style="margin-top:4px">${esc(store.teamById.get(holderId).name)} lost Game ${series.games.length} and holds First Selection for Game ${series.games.length + 1}. ${locksFor(series, series.games.length).size} champions are Fearless-locked.</p>
      <div class="fs-panel" data-fs-scope="pending" style="margin-top:8px">
        ${fsWidgetHtml(state, fs)}
      </div>
      <div class="btns">
        <button class="btn primary" data-act="start-next-game">Start Game ${series.games.length + 1} →</button>
      </div>
    </div>`;
  }
  if (series.phase === 'seriesOver') {
    const won = series.wins.us >= SERIES_WINS_NEEDED[series.format];
    return `<div class="card between-card">
      <h2>Series complete — ${won ? '<span style="color:var(--good)">WIN</span>' : '<span style="color:var(--bad)">LOSS</span>'} ${series.wins.us}–${series.wins.them} (${series.format})</h2>
      <div class="btns">
        <button class="btn primary" data-act="export-plan">Export match plan (.md)</button>
        <button class="btn" data-act="new-series">New series</button>
      </div>
    </div>`;
  }
  return '';
}

function teamCardHtml(state, game, teamId) {
  const store = state.store;
  const series = state.draft.series;
  const team = store.teamById.get(teamId);
  const isOurs = teamId === series.ourTeamId;
  const side = teamId === game.blueTeamId ? 'blue' : 'red';
  const isFP = game.fpTeamId === teamId;
  const wp = winProbability(store, game, series.ourTeamId);
  const p = isOurs ? wp.pOur : 1 - wp.pOur;
  const bans = game.actions.filter((a) => a && a.type === 'ban' && a.teamId === teamId);
  const picks = game.actions.filter((a) => a && a.type === 'pick' && a.teamId === teamId);
  const step = currentStepInfo(game);
  const banSlotTarget = series.phase === 'draft' && step && step.teamId === teamId && step.type === 'ban';
  const pickSlotTarget = series.phase === 'draft' && step && step.teamId === teamId && step.type === 'pick';

  const banSlots = Array.from({ length: 5 }, (_, i) => {
    const a = bans[i];
    if (a) return `<div class="ban-slot filled ${isOurs ? '' : 'theirs'}" title="Ban ${a.banIndex}: ${esc(a.champ)}">${esc(a.champ)}</div>`;
    const target = banSlotTarget && bans.length === i;
    return `<div class="ban-slot" ${target ? 'style="border-color:rgba(232,238,249,.75);border-style:solid"' : ''}>BAN ${i + 1}</div>`;
  }).join('');

  const pickSlots = Array.from({ length: 5 }, (_, i) => {
    const a = picks[i];
    if (a) {
      const share = teamShare(store, teamId, a.champ);
      return `<div class="pick-slot filled ${isOurs ? '' : 'theirs'}">
        <span class="slot-num">${a.pickIndex}</span><span>${esc(a.champ)}</span>
        <span class="pick-note" title="Team pick share 2025–2026">comfort ${pct(share)}</span>
      </div>`;
    }
    const target = pickSlotTarget && picks.length === i;
    return `<div class="pick-slot empty ${target ? 'current-target' : ''}">
      <span class="slot-num">${i + 1}</span><span>${target ? 'your pick…' : 'empty pick slot'}</span>
    </div>`;
  }).join('');

  return `<div class="card team-card ${isOurs ? 'ours' : 'theirs'}">
    <div class="team-head">
      <span class="tn" style="color:${isOurs ? 'var(--ours)' : 'var(--theirs)'}">${esc(team.name)}</span>
      <span class="side-chip ${side}">${side}</span>
      <span class="side-chip ${isFP ? 'blue' : 'red'}">${isFP ? '1st pick' : '2nd pick'}</span>
      <span class="elo">Elo ${Math.round(team.elo)}</span>
    </div>
    <div class="wp-big"><span class="wp-num" style="color:${isOurs ? 'var(--ours)' : 'var(--theirs)'}">${(p * 100).toFixed(1)}%</span><span class="wp-lbl">win probability</span></div>
    <div class="slot-block">
      <div class="lbl">Bans</div>
      <div class="ban-slots">${banSlots}</div>
    </div>
    <div class="slot-block">
      <div class="lbl">Picks</div>
      <div class="pick-slots">${pickSlots}</div>
    </div>
  </div>`;
}

function wpBarHtml(state, game) {
  const store = state.store;
  const series = state.draft.series;
  const wp = winProbability(store, game, series.ourTeamId);
  const our = store.teamById.get(series.ourTeamId);
  const opp = store.teamById.get(series.oppTeamId);
  const priorPct = wp.pOurPrior * 100;
  const pctOur = wp.pOur * 100;
  const edge = wp.pOur - wp.pOurPrior;
  return `<div class="card" style="padding:12px 14px;margin-bottom:12px">
    <div class="wp-labels">
      <span><b style="color:var(--ours)">${esc(our.name)}</b> <b>${pctOur.toFixed(1)}%</b></span>
      <span><b>${(100 - pctOur).toFixed(1)}%</b> <b style="color:var(--theirs)">${esc(opp.name)}</b></span>
    </div>
    <div class="wp-track">
      <div class="wp-fill" style="width:${pctOur.toFixed(1)}%"></div>
      <div class="wp-prior" style="left:calc(${priorPct.toFixed(1)}% - 1px)" title="Elo + side prior without picks: ${priorPct.toFixed(1)}%"></div>
    </div>
    <div class="wp-meta">
      <span>Elo prior ${priorPct.toFixed(1)}% → comfort edge ${signed(edge)}</span>
      <span title="logit = intercept + elo + blue + comfort">logit ${wp.logit.toFixed(3)} · comfort ${wp.comfortDiff.toFixed(3)}</span>
    </div>
  </div>`;
}

function leaguePresence(store) {
  if (!store._presence) {
    const arr = new Float64Array(store.data.champions.length);
    for (const c of store.data.champions) {
      const i = store.champIdx.get(c.name);
      arr[i] = (c['2025'].picks + c['2025'].bans + c['2026'].picks + c['2026'].bans);
    }
    store._presence = arr;
  }
  return store._presence;
}

function poolHtml(state, game, locks) {
  const store = state.store;
  const series = state.draft.series;
  const ourId = series.ourTeamId;
  const oppId = series.oppTeamId;
  const step = currentStepInfo(game);
  const blockedThisGame = unavailableChampions(game, locks);
  const ourTurn = step && step.teamId === ourId;
  const oppTurn = step && step.teamId === oppId;

  // ranks: our turn -> recommendation score for every available champion
  let score = new Map();
  let rank = new Map();
  if (ourTurn) {
    const recs = recommendations(store, game, locks, ourId, 400);
    recs.forEach((r, i) => {
      score.set(r.champ, r.score);
      rank.set(r.champ, i + 1);
    });
  } else if (oppTurn) {
    const slice = tendencySlice(store, oppId, game);
    slice.rows.forEach((r) => {
      const v = step.type === 'ban' ? r.banRate + r.pickRate * 0.2 : r.pickRate;
      score.set(r.name, v);
    });
    for (const c of store.data.champions) {
      if (!score.has(c.name)) score.set(c.name, teamShare(store, oppId, c.name) * 0.5);
    }
  }

  const search = (state.draft.ui.search || '').toLowerCase();
  const sort = state.draft.ui.sort || 'rec';
  const presence = leaguePresence(store);
  let champs = store.data.champions.map((c) => c.name);
  if (search) champs = champs.filter((n) => n.toLowerCase().includes(search));
  if (state.draft.ui.hideUsed !== false) champs = champs.filter((n) => !blockedThisGame.has(n));

  champs.sort((a, b) => {
    if (sort === 'name') return a.localeCompare(b);
    if (sort === 'meta') return presence[store.champIdx.get(b)] - presence[store.champIdx.get(a)] || a.localeCompare(b);
    if (ourTurn || oppTurn) {
      const d = (score.get(b) || 0) - (score.get(a) || 0);
      if (Math.abs(d) > 1e-9) return d;
    }
    return presence[store.champIdx.get(b)] - presence[store.champIdx.get(a)] || a.localeCompare(b);
  });

  const chips = champs.map((name) => {
    const own = teamShare(store, ourId, name);
    const opp = teamShare(store, oppId, name);
    const r = rank.get(name);
    const isRec = ourTurn && r && r <= 6;
    const cls = ['champ', isRec ? 'rec' : ''].filter(Boolean).join(' ');
    const tooltip = `${name} — ${esc(store.teamById.get(ourId).name)} comfort ${pct(own)} · ${esc(store.teamById.get(oppId).name)} comfort ${pct(opp)}`;
    return `<button class="${cls}" data-act="pick-champ" data-champ="${esc(name)}" title="${esc(tooltip)}" ${!ourTurn && !oppTurn ? 'disabled' : ''}>
      ${isRec ? `<span class="ctag">#${r}</span>` : ''}
      <span class="cname">${esc(name)}</span>
      <span class="cmeta">
        <span class="cbar own"><i style="width:${Math.min(100, own * 280).toFixed(0)}%"></i></span>
        <span class="cbar opp"><i style="width:${Math.min(100, opp * 280).toFixed(0)}%"></i></span>
      </span>
    </button>`;
  }).join('');

  const lockChips = [...locks].sort().map((c) => `<span class="lock-chip">${esc(c)}</span>`).join('');
  const disabled = !step;
  return `<div class="card pool-card">
    <div class="pool-head">
      <input type="search" class="search" id="poolSearch" placeholder="Search champion…" value="${esc(state.draft.ui.search || '')}" />
      <div class="seg" data-pool-seg="sort">
        <button data-v="rec" class="${sort === 'rec' ? 'on' : ''}">Best available</button>
        <button data-v="meta" class="${sort === 'meta' ? 'on' : ''}">Meta</button>
        <button data-v="name" class="${sort === 'name' ? 'on' : ''}">A–Z</button>
      </div>
      <label class="sub" style="display:flex;align-items:center;gap:4px;white-space:nowrap">
        <input type="checkbox" id="hideUsed" ${state.draft.ui.hideUsed !== false ? 'checked' : ''}/> hide unavailable
      </label>
    </div>
    <div class="champ-pool" ${disabled ? 'style="opacity:.55"' : ''}>${chips || '<p class="sub">No champion matches.</p>'}</div>
    <div class="locks-strip">
      ${locks.size ? `<span class="sub">Fearless lock (${locks.size}):</span> ${lockChips}` : '<span class="sub">No Fearless locks yet — Game 1 has the full champion pool.</span>'}
    </div>
  </div>`;
}

function recHtml(state, game, locks) {
  const store = state.store;
  const series = state.draft.series;
  const ourId = series.ourTeamId;
  const oppId = series.oppTeamId;
  const step = currentStepInfo(game);

  if (!step) {
    if (series.phase === 'seriesOver') {
      return `<div class="card rec-card"><h2>Series complete</h2><p class="sub" style="margin-top:6px">Export the match plan or start a new series.</p></div>`;
    }
    if (series.phase === 'between') {
      return `<div class="card rec-card"><h2>Next game setup</h2><p class="sub" style="margin-top:6px">Resolve First Selection above to start Game ${game.number + 1}.</p></div>`;
    }
    return `<div class="card rec-card"><h2>Draft complete</h2><p class="sub" style="margin-top:6px">Pick the winner in the card above — then First Selection decides Game ${game.number + 1}.</p></div>`;
  }

  if (step.teamId === ourId) {
    const recs = recommendations(store, game, locks, ourId, 6);
    const items = recs.map((r, i) => `<button class="rec" data-act="pick-champ" data-champ="${esc(r.champ)}">
        <span class="rec-top"><span class="rec-rank">#${i + 1}</span><span class="rec-name">${esc(r.champ)}</span>
        <span class="rec-delta ${r.delta < 0 ? 'neg' : ''}">${signed(r.delta)} win prob</span></span>
        <span class="rec-why">${r.why.map((w) => `<span class="why-line">· ${esc(w)}</span>`).join('')}</span>
      </button>`).join('');
    return `<div class="card rec-card">
      <div class="card-head"><div><h2>Your ${step.type === 'pick' ? 'pick' : 'ban'} — best available</h2><p class="sub">Slice + model, updated for the current draft.</p></div></div>
      <div class="rec-list">${items || '<p class="sub">No recommendations.</p>'}</div>
    </div>`;
  }

  // opponent's turn: show their likely action + auto button
  const slice = tendencySlice(store, oppId, game);
  const blocked = unavailableChampions(game, locks);
  const pool = slice.rows.filter((r) => !blocked.has(r.name));
  const ordered = [...pool].sort((a, b) => (step.type === 'ban' ? b.banRate - a.banRate || b.pickRate - a.pickRate : b.pickRate - a.pickRate));
  const top = ordered.slice(0, 5);
  const items = top.map((r) => `<div class="rec" style="cursor:default">
      <span class="rec-top"><span class="rec-name">${esc(r.name)}</span>
      <span class="rec-delta" style="color:var(--muted)">${step.type === 'ban' ? `bans it ${pct(r.banRate)}` : `picks it ${pct(r.pickRate)}`}</span></span>
      <span class="rec-why">· ${step.type === 'ban' ? `bans ${r.bansFor}/${slice.agg.games}` : `picks ${r.picks}/${slice.agg.games}`} · win ${r.winRate === null ? '–' : pct(r.winRate)}</span>
    </div>`).join('');
  return `<div class="card rec-card">
    <div class="card-head"><div><h2>Opponent's turn — likely ${step.type}</h2><p class="sub">${esc(slice.scope)} · n=${slice.agg.games}</p></div></div>
    <div class="rec-list">${items || '<p class="sub">No tendency sample.</p>'}</div>
    <div style="margin-top:8px"><button class="btn primary small" data-act="auto-opponent">Play opponent turn →</button></div>
  </div>`;
}

function oppFactsHtml(state, game) {
  const store = state.store;
  const series = state.draft.series;
  const slice = tendencySlice(store, series.oppTeamId, game);
  const picks = [...slice.rows].filter((r) => r.picks > 0).sort((a, b) => b.pickRate - a.pickRate).slice(0, 3);
  const bans = [...slice.rows].filter((r) => r.bansFor > 0).sort((a, b) => b.banRate - a.banRate).slice(0, 3);
  return `<div class="card rec-card">
    <h2>Opponent at a glance</h2>
    <p class="sub" style="margin-bottom:6px">${esc(slice.scope)} · n=${slice.agg.games} games</p>
    <div class="sub" style="margin-bottom:3px">Most picked</div>
    ${picks.map((r) => `<div class="bucket" style="padding:5px 8px;margin-bottom:4px"><div class="brow"><span class="bn">${esc(r.name)}</span><span class="bv">${pct(r.pickRate)} · ${r.picks}g</span></div></div>`).join('')}
    <div class="sub" style="margin:6px 0 3px">Most banned</div>
    ${bans.map((r) => `<div class="bucket" style="padding:5px 8px;margin-bottom:4px"><div class="brow"><span class="bn">${esc(r.name)}</span><span class="bv">${pct(r.banRate)} · ${r.bansFor}g</span></div></div>`).join('')}
  </div>`;
}

function logHtml(state) {
  const store = state.store;
  const series = state.draft.series;
  const rows = series.games.map((g) => {
    const fp = store.teamById.get(g.fpTeamId);
    const blue = store.teamById.get(g.blueTeamId);
    const picks = g.actions.filter((a) => a && a.type === 'pick');
    const done = g.step === DRAFT_SEQUENCE.length;
    const res = g.winner ? (g.winner === series.ourTeamId ? 'W' : 'L') : '—';
    const lockCount = done ? pickedChampions(g.actions).length : 0;
    const wp = done ? ` · model ${pctF(g.winProb ?? winProbability(store, g, series.ourTeamId).pOur, 0)}` : '';
    return `<div class="log-game">
      <span class="lg-no">G${g.number}</span>
      <span class="lg-res ${res === 'W' ? 'w' : res === 'L' ? 'l' : ''}">${res}</span>
      <span class="lg-meta">1st pick: ${esc(fp.name)} · blue: ${esc(blue.name)}${wp}</span>
      <span class="lg-champs">${picks.length ? picks.map((a) => esc(a.champ)).join(', ') : 'no picks yet'}${lockCount ? ` · 🔒${lockCount}` : ''}</span>
    </div>`;
  }).join('');
  return `<div class="card rec-card"><h2>Series log</h2><div style="margin-top:6px">${rows}</div></div>`;
}
