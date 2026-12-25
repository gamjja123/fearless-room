/**
 * Fearless Room — pure engine (no DOM).
 *
 * Everything the UI needs to reason about draft rules, opponent tendencies and
 * the win-probability model lives here so it can be unit-tested in the browser
 * (tests/test.html) and reasoned about in isolation.
 */

// ---------------------------------------------------------------------------
// Draft rules (validated against all 1,683 complete GRID drafts)
// ---------------------------------------------------------------------------

/**
 * Which side of the draft acts on each of the 20 steps, relative to the
 * first-pick team: 1 = first-pick team, 0 = second-pick team.
 *
 *   bans 1-6   FP SP FP SP FP SP
 *   picks 1-6  FP SP SP FP FP SP
 *   bans 7-10  SP FP SP FP
 *   picks 7-10 SP FP FP SP
 */
export const DRAFT_PATTERN = '10101010011001010110';

export const DRAFT_SEQUENCE = (() => {
  const steps = [];
  for (let i = 0; i < DRAFT_PATTERN.length; i += 1) {
    const seq = i + 1;
    let type;
    if (seq <= 6) type = 'ban';
    else if (seq <= 12) type = 'pick';
    else if (seq <= 16) type = 'ban';
    else type = 'pick';
    steps.push({
      seq,
      type,
      side: DRAFT_PATTERN[i] === '1' ? 'FP' : 'SP',
      pickIndex: type === 'pick' ? steps.filter((s) => s.type === 'pick').length + 1 : null,
      banIndex: type === 'ban' ? steps.filter((s) => s.type === 'ban').length + 1 : null,
    });
  }
  return steps;
})();

export const SERIES_WINS_NEEDED = { Bo1: 1, Bo3: 2, Bo5: 3 };

export function gameBucket(gameNumber) {
  if (gameNumber <= 1) return 'G1';
  if (gameNumber === 2) return 'G2';
  return 'G3+';
}

/** The 10 champions picked in a completed game (become Fearless-locked). */
export function pickedChampions(actions) {
  return actions.filter((a) => a && a.type === 'pick').map((a) => a.champ);
}

// ---------------------------------------------------------------------------
// Store: indexes + aggregation helpers over the committed aggregates
// ---------------------------------------------------------------------------

export function createStore(data) {
  const champIdx = new Map(data.champions.map((c, i) => [c.name, i]));
  const teamById = new Map(data.teams.map((t) => [t.id, t]));
  const teamByName = new Map(data.teams.map((t) => [t.name, t]));

  // Team pick shares across every draft game (2025-2026): share[teamId][champIdx]
  const share = new Map();
  for (const team of data.teams) {
    const arr = new Float64Array(data.champions.length);
    let games = 0;
    const cells = data.cells[team.id] || {};
    for (const key of Object.keys(cells)) {
      const [ng, , rows] = cells[key];
      games += ng;
      for (const r of rows) arr[r[0]] += r[1];
    }
    if (games > 0) for (let i = 0; i < arr.length; i += 1) arr[i] /= games;
    share.set(team.id, arr);
  }

  return { data, champIdx, teamById, teamByName, share };
}

export function teamShare(store, teamId, champName) {
  const i = store.champIdx.get(champName);
  const arr = store.share.get(teamId);
  if (i === undefined || !arr) return 0;
  return arr[i];
}

/**
 * Sum the team cube for a filter slice.
 * @returns {{games:number,wins:number,champs:Array<{idx:number,picks:number,wins:number,bansFor:number,bansAgainst:number,sumSlot:number,early:number}>}}
 */
export function aggregateTeam(store, teamId, { season = 'all', order = 'all', bucket = 'all' } = {}) {
  const cells = store.data.cells[teamId] || {};
  const seasons = season === 'all' ? ['2025', '2026'] : [season];
  const orders = order === 'all' ? ['first', 'second'] : [order];
  const buckets = bucket === 'all' ? ['G1', 'G2', 'G3+'] : [bucket];
  const map = new Map();
  let games = 0;
  let wins = 0;
  for (const s of seasons) {
    for (const o of orders) {
      for (const b of buckets) {
        const cell = cells[`${s}|${o}|${b}`];
        if (!cell) continue;
        games += cell[0];
        wins += cell[1];
        for (const r of cell[2]) {
          let row = map.get(r[0]);
          if (!row) {
            row = { idx: r[0], picks: 0, wins: 0, bansFor: 0, bansAgainst: 0, sumSlot: 0, early: 0 };
            map.set(r[0], row);
          }
          row.picks += r[1];
          row.wins += r[2];
          row.bansFor += r[3];
          row.bansAgainst += r[4];
          row.sumSlot += r[5];
          row.early += r[6];
        }
      }
    }
  }
  return { games, wins, champs: Array.from(map.values()) };
}

/** Rows for the scout table: adds names and rates, sorted by presence. */
export function scoutRows(store, agg) {
  const rows = agg.champs.map((r) => {
    const name = store.data.champions[r.idx].name;
    const presence = r.picks + r.bansFor + r.bansAgainst;
    return {
      ...r,
      name,
      pickRate: agg.games ? r.picks / agg.games : 0,
      banRate: agg.games ? r.bansFor / agg.games : 0,
      bannedAgainstRate: agg.games ? r.bansAgainst / agg.games : 0,
      winRate: r.picks ? r.wins / r.picks : null,
      avgSlot: r.picks ? r.sumSlot / r.picks : null,
      presence,
      presenceRate: agg.games ? presence / agg.games : 0,
    };
  });
  rows.sort((a, b) => b.presence - a.presence || b.picks - a.picks || a.name.localeCompare(b.name));
  return rows;
}

// ---------------------------------------------------------------------------
// Win probability model
// ---------------------------------------------------------------------------

export const sigmoid = (x) => 1 / (1 + Math.exp(-x));
export const logit = (p) => Math.log(p / (1 - p));

/**
 * Live win probability for the current draft state.
 *
 * logit P(first-pick team wins) = intercept
 *   + eloDiff * (eloFP - eloSP) / 400
 *   + blueSign * (+1 if FP is blue else -1)
 *   + comfortDiff * (sum share_FP(c) for FP picks - sum share_SP(c) for SP picks)
 *
 * Unfilled pick slots contribute zero comfort (= league-average comfort), so
 * the number moves only through picked champions and the Elo prior.
 */
export function winProbability(store, game, ourTeamId) {
  const model = store.data.model;
  const fp = store.teamById.get(game.fpTeamId);
  const sp = store.teamById.get(game.teams.find((t) => t.id !== game.fpTeamId).id);
  const eloFP = fp ? fp.elo : 1500;
  const eloSP = sp ? sp.elo : 1500;
  const eloTerm = model.coef.eloDiff * ((eloFP - eloSP) / 400);
  const fpIsBlue = game.blueTeamId === game.fpTeamId;
  const blueTerm = model.coef.blueSign * (fpIsBlue ? 1 : -1);

  let comfortDiff = 0;
  for (const a of game.actions) {
    if (!a || a.type !== 'pick') continue;
    const s = teamShare(store, a.teamId, a.champ);
    if (a.teamId === game.fpTeamId) comfortDiff += s;
    else comfortDiff -= s;
  }
  const comfortTerm = model.coef.comfortDiff * comfortDiff;
  const base = model.intercept + eloTerm + blueTerm;
  const total = base + comfortTerm;
  const pFP = sigmoid(total);
  const pFPrior = sigmoid(base);
  const pOur = ourTeamId === game.fpTeamId ? pFP : 1 - pFP;
  const pOurPrior = ourTeamId === game.fpTeamId ? pFPrior : 1 - pFPrior;
  return {
    pFP,
    pOur,
    pOurPrior,
    eloTerm,
    blueTerm,
    comfortTerm,
    comfortDiff,
    logit: total,
  };
}

/** A new empty game given who has first pick and who is on blue side. */
export function createGame(number, fpTeamId, blueTeamId, teamIds) {
  return {
    number,
    fpTeamId,
    blueTeamId,
    teams: teamIds.map((id) => ({ id, side: id === blueTeamId ? 'blue' : 'red' })),
    actions: new Array(DRAFT_SEQUENCE.length).fill(null),
    step: 0,
    winner: null,
  };
}

export function actorOf(game, step = game.step) {
  if (step >= DRAFT_SEQUENCE.length) return null;
  const s = DRAFT_SEQUENCE[step];
  return s.side === 'FP' ? game.fpTeamId : game.teams.find((t) => t.id !== game.fpTeamId).id;
}

export function currentStepInfo(game) {
  if (game.step >= DRAFT_SEQUENCE.length) return null;
  const s = DRAFT_SEQUENCE[game.step];
  return { ...s, teamId: actorOf(game, game.step) };
}

/** Champions unavailable at the current step (Fearless locks + this game's bans/picks). */
export function unavailableChampions(game, locks) {
  const out = new Set(locks || []);
  for (const a of game.actions) if (a && a.champ) out.add(a.champ);
  return out;
}

export function applyAction(game, champ) {
  if (game.step >= DRAFT_SEQUENCE.length) return null;
  const step = DRAFT_SEQUENCE[game.step];
  const teamId = actorOf(game, game.step);
  const next = {
    ...game,
    actions: game.actions.slice(),
    step: game.step + 1,
  };
  next.actions[game.step] = {
    seq: step.seq,
    type: step.type,
    champ,
    teamId,
    side: step.side,
    pickIndex: step.pickIndex,
    banIndex: step.banIndex,
  };
  return next;
}

export function undoAction(game) {
  if (game.step === 0) return game;
  const actions = game.actions.slice();
  actions[game.step - 1] = null;
  return { ...game, actions, step: game.step - 1 };
}

// ---------------------------------------------------------------------------
// Opponent tendency + recommendations
// ---------------------------------------------------------------------------

/**
 * Slice the opponent's book for the current game's situation.
 * Falls back to season-wide when the slice is too thin (< minGames).
 */
export function tendencySlice(store, teamId, game) {
  const season = '2026';
  const order = game.fpTeamId === teamId ? 'first' : 'second';
  const bucket = gameBucket(game.number);
  let agg = aggregateTeam(store, teamId, { season, order, bucket });
  let scope = `${season} · ${order === 'first' ? 'first pick' : 'second pick'} · ${bucket}`;
  if (agg.games < 4) {
    agg = aggregateTeam(store, teamId, { season, order });
    scope = `${season} · ${order === 'first' ? 'first pick' : 'second pick'} · all games`;
  }
  if (agg.games < 4) {
    agg = aggregateTeam(store, teamId, { season });
    scope = `${season} · all games`;
  }
  if (agg.games < 4) {
    agg = aggregateTeam(store, teamId, {});
    scope = '2025–2026 · all games';
  }
  return { agg, scope, rows: scoutRows(store, agg) };
}

/**
 * Rank available champions for the current step.
 * @returns {Array<{champ,name,score,why:string[],delta:number}>}
 */
export function recommendations(store, game, locks, ourTeamId, limit = 6) {
  const step = currentStepInfo(game);
  if (!step) return [];
  const blocked = unavailableChampions(game, locks);
  const oppId = game.teams.find((t) => t.id !== ourTeamId).id;
  const actorIsUs = step.teamId === ourTeamId;
  const opp = tendencySlice(store, oppId, game);
  const own = tendencySlice(store, ourTeamId, game);
  const oppRow = new Map(opp.rows.map((r) => [r.name, r]));
  const ownRow = new Map(own.rows.map((r) => [r.name, r]));
  const before = winProbability(store, game, ourTeamId);

  const out = [];
  for (const champ of store.data.champions.map((c) => c.name)) {
    if (blocked.has(champ)) continue;
    const o = oppRow.get(champ);
    const w = ownRow.get(champ);
    const oppPick = o ? o.pickRate : 0;
    const ownPick = w ? w.pickRate : 0;
    const ownShare = teamShare(store, ourTeamId, champ);
    const oppShare = teamShare(store, oppId, champ);

    let score = 0;
    const why = [];
    let delta = 0;

    if (step.type === 'ban') {
      // Deny the opponent's comfort; also factor how often they ban against it.
      score = oppPick * 1.0 + oppShare * 0.6 + (o ? o.bannedAgainstRate * 0.2 : 0);
      if (o && o.picks > 0) {
        why.push(`they pick it ${pct(o.pickRate)} (${o.picks}/${opp.agg.games})`);
        if (o.winRate !== null) why.push(`${Math.round(o.winRate * 100)}% win with it`);
      }
      if (oppShare > 0.02) why.push(`opponent comfort ${pct(oppShare)}`);
      // What it costs us if the opponent would pick it next (swing).
      if (actorIsUs || step.teamId === oppId) {
        const sim = applyAction(game, champ);
        delta = winProbability(store, sim, ourTeamId).pOur - before.pOur;
      }
    } else {
      // Our pick: own comfort + deny opponent comfort + model swing.
      score = ownPick * 1.0 + ownShare * 0.6 + oppPick * 0.35 + oppShare * 0.25;
      if (w && w.picks > 0) why.push(`our comfort ${pct(w.pickRate)} (${w.picks}/${own.agg.games})`);
      if (o && o.picks > 0) why.push(`denies their ${pct(o.pickRate)} pick`);
      const sim = applyAction(game, champ);
      delta = winProbability(store, sim, ourTeamId).pOur - before.pOur;
      if (Math.abs(delta) >= 0.0005) why.push(`win prob ${delta >= 0 ? '+' : ''}${(delta * 100).toFixed(1)}%`);
    }
    out.push({ champ, score, why, delta, oppPick, ownPick });
  }
  out.sort((a, b) => b.score - a.score || b.delta - a.delta || a.champ.localeCompare(b.champ));
  return out.slice(0, limit);
}

/** Most likely champion for the opponent's current step (for the "simulate opponent" button). */
export function likelyOpponentAction(store, game, locks, ourTeamId) {
  const step = currentStepInfo(game);
  if (!step) return null;
  const oppId = game.teams.find((t) => t.id !== ourTeamId).id;
  if (step.teamId !== oppId) return null;
  const blocked = unavailableChampions(game, locks);
  const opp = tendencySlice(store, oppId, game);
  if (!opp.rows.length) return store.data.champions.find((c) => !blocked.has(c.name)).name;
  for (const r of opp.rows) {
    if (blocked.has(r.name)) continue;
    if (step.type === 'ban' && r.bansFor > 0) return r.name;
    if (step.type === 'pick' && r.picks > 0) return r.name;
  }
  const pool = opp.rows.filter((r) => !blocked.has(r.name));
  return pool.length ? pool[0].name : null;
}

export function pct(x, digits = 0) {
  if (x === null || x === undefined || Number.isNaN(x)) return '–';
  return `${(x * 100).toFixed(digits)}%`;
}

// ---------------------------------------------------------------------------
// First Selection (2026): the loser of the previous game holds it
// ---------------------------------------------------------------------------

/**
 * Resolve the Game 1 / next-game setup from First Selection.
 *
 * @param {'us'|'them'} holder who holds First Selection ('us' = our team)
 * @param {'pick'|'blue'|'red'} holderChoice what the holder takes
 * @param {'blue'|'red'|'first'|'second'} otherChoice the other team's choice of the remaining option
 * @returns {{fpTeamId:string, blueTeamId:string, fpIsHolder:boolean}}
 */
export function resolveFirstSelection(ourTeamId, oppTeamId, holder, holderChoice, otherChoice) {
  const holderId = holder === 'us' ? ourTeamId : oppTeamId;
  const otherId = holder === 'us' ? oppTeamId : ourTeamId;
  if (holderChoice === 'pick') {
    // holder drafts first; the other team picks its side
    const otherBlue = otherChoice !== 'red';
    return {
      fpTeamId: holderId,
      blueTeamId: otherBlue ? otherId : holderId,
      fpIsHolder: true,
    };
  }
  // holder takes a side; the other team chooses first or second pick
  const holderBlue = holderChoice === 'blue';
  const otherFirst = otherChoice !== 'second';
  return {
    fpTeamId: otherFirst ? otherId : holderId,
    blueTeamId: holderBlue ? holderId : otherId,
    fpIsHolder: false,
  };
}

/** What the other team's remaining choice must be for a given holder choice. */
export function remainingOptions(holderChoice) {
  return holderChoice === 'pick' ? ['blue', 'red'] : ['first', 'second'];
}

/** Data-driven default First Selection choice for a team (2026, game 2+). */
export function firstSelectionTendency(store, teamId) {
  const t = store.teamById.get(teamId);
  const fs = t && t.firstSelection;
  if (!fs || !fs.n) return { n: 0, pickRate: null, sideRate: null, blueRate: null, redRate: null, top: 'pick' };
  const pickRate = fs.pickOrder / fs.n;
  const sideRate = fs.side / fs.n;
  const blueRate = fs.side ? fs.blue / fs.side : 0;
  const redRate = fs.side ? fs.red / fs.side : 0;
  return {
    n: fs.n,
    pickRate,
    sideRate,
    blueRate,
    redRate,
    top: pickRate >= sideRate ? 'pick' : redRate >= blueRate ? 'red' : 'blue',
  };
}

// ---------------------------------------------------------------------------
// Match plan export (Markdown)
// ---------------------------------------------------------------------------

export function buildMatchPlan(store, series) {
  const our = store.teamById.get(series.ourTeamId);
  const opp = store.teamById.get(series.oppTeamId);
  const lines = [];
  lines.push(`# Fearless Room — Match Plan: ${our.name} vs ${opp.name}`);
  lines.push('');
  lines.push(`Series: ${series.format} · Generated ${new Date().toISOString().slice(0, 10)}`);
  lines.push(`Elo: ${our.name} ${our.elo} vs ${opp.name} ${opp.elo}`);
  lines.push('');
  lines.push('## Series log');
  series.games.forEach((g) => {
    const fp = store.teamById.get(g.fpTeamId).name;
    const blue = store.teamById.get(g.blueTeamId).name;
    lines.push(`### Game ${g.number} — first pick: ${fp} · blue side: ${blue}`);
    const bansFP = g.actions.filter((a) => a && a.type === 'ban' && a.side === 'FP').map((a) => a.champ);
    const bansSP = g.actions.filter((a) => a && a.type === 'ban' && a.side === 'SP').map((a) => a.champ);
    const picksFP = g.actions.filter((a) => a && a.type === 'pick' && a.side === 'FP').map((a) => a.champ);
    const picksSP = g.actions.filter((a) => a && a.type === 'pick' && a.side === 'SP').map((a) => a.champ);
    lines.push(`- First-pick team bans: ${bansFP.join(', ') || '–'}`);
    lines.push(`- First-pick team picks: ${picksFP.join(', ') || '–'}`);
    lines.push(`- Second-pick team bans: ${bansSP.join(', ') || '–'}`);
    lines.push(`- Second-pick team picks: ${picksSP.join(', ') || '–'}`);
    if (g.winner) lines.push(`- Winner: ${store.teamById.get(g.winner).name}`);
    if (g.winProb !== null && g.winProb !== undefined) {
      lines.push(`- Model win prob (our side, end of draft): ${(g.winProb * 100).toFixed(1)}%`);
    }
    lines.push('');
  });
  return lines.join('\n');
}
