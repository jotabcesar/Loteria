// src/lib/lotteryEngine.js
// Motor avançado: perfil + amostragem ponderada + otimização + diversidade + score probabilístico
// Suporta Lotofácil (1..25, aposta 15) e Lotomania (0..99 ou 1..100, aposta 50)

function mean(arr) { return arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0; }
function variance(arr) {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  return arr.reduce((s, v) => s + (v - m) * (v - m), 0) / arr.length;
}
function std(arr) { return Math.sqrt(variance(arr)); }
function sortNum(a, b) { return a - b; }
function toSet(arr) { return new Set(arr); }

function intersectCount(aArr, bArr) {
  const a = toSet(aArr);
  let c = 0;
  for (const x of bArr) if (a.has(x)) c++;
  return c;
}

function countEvens(arr) { let c = 0; for (const x of arr) if (x % 2 === 0) c++; return c; }
function countConsecutives(arr) {
  const s = toSet(arr);
  let c = 0;
  for (const x of s) if (s.has(x + 1)) c++;
  return c;
}

function finalIndex(n) { return ((n % 10) + 10) % 10; }

// ===== RNG =====
function stableRandomInt(maxExclusive) {
  if (maxExclusive <= 0) return 0;
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

function sampleWithoutReplacement(minN, maxN, k) {
  const U = [];
  for (let i = minN; i <= maxN; i++) U.push(i);
  for (let i = 0; i < k; i++) {
    const j = i + stableRandomInt(U.length - i);
    [U[i], U[j]] = [U[j], U[i]];
  }
  return U.slice(0, k).sort(sortNum);
}

function weightedSampleWithoutReplacement(items, weights, k) {
  const chosen = [];
  const w = weights.slice();
  const idx = items.map((_, i) => i);

  for (let t = 0; t < k; t++) {
    let total = 0;
    for (const wi of w) total += wi;
    if (total <= 0) break;

    let r = Math.random() * total;
    let pick = 0;
    for (let i = 0; i < w.length; i++) {
      r -= w[i];
      if (r <= 0) { pick = i; break; }
    }

    chosen.push(items[idx[pick]]);
    w.splice(pick, 1);
    idx.splice(pick, 1);
  }

  return chosen.sort(sortNum);
}

function mutateGame(game, cfg) {
  const { minN, maxN, k } = cfg;
  const s = new Set(game);
  const swaps = 1 + stableRandomInt(3);

  for (let t = 0; t < swaps; t++) {
    const arr = Array.from(s);
    s.delete(arr[stableRandomInt(arr.length)]);

    for (let tries = 0; tries < 300; tries++) {
      const cand = minN + stableRandomInt(maxN - minN + 1);
      if (!s.has(cand)) { s.add(cand); break; }
    }
  }

  let out = Array.from(s).sort(sortNum);
  while (out.length > k) out.splice(stableRandomInt(out.length), 1);
  while (out.length < k) {
    const cand = minN + stableRandomInt(maxN - minN + 1);
    if (!out.includes(cand)) out.push(cand);
  }
  return out.sort(sortNum);
}

function jaccard(a, b) {
  const A = toSet(a), B = toSet(b);
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  const union = A.size + B.size - inter;
  return union ? inter / union : 0;
}

function zScorePenalty(value, targetMean, targetSd) {
  const sd = targetSd || 1;
  return Math.abs((value - targetMean) / sd);
}

// ===== Lotofácil grid =====
function lotofacilGridCounts(draw) {
  const rows = new Array(5).fill(0);
  const cols = new Array(5).fill(0);
  let border = 0;
  for (const n of draw) {
    const idx = n - 1;
    const r = Math.floor(idx / 5);
    const c = idx % 5;
    rows[r]++; cols[c]++;
    const isBorder = r === 0 || r === 4 || c === 0 || c === 4;
    if (isBorder) border++;
  }
  return { rows, cols, border };
}

// ===== Configs =====
function getLotteryConfig(lotteryType, opts = {}) {
  if (lotteryType === "lotofacil") {
    return { lotteryType, minN: 1, maxN: 25, drawK: 15, betK: 15, universeSize: 25 };
  }
  if (lotteryType === "lotomania") {
    const universeMode = opts.universeMode || "0-99";
    const minN = universeMode === "1-100" ? 1 : 0;
    const maxN = universeMode === "1-100" ? 100 : 99;
    return { lotteryType, universeMode, minN, maxN, universeSize: 100, drawK: 20, betK: 50 };
  }
  throw new Error(`lotteryType inválido: ${lotteryType}`);
}

function defaultWeights(lotteryType) {
  if (lotteryType === "lotofacil") {
    return {
      fitEvens: 1.2,
      fitSum: 1.6,
      fitRepeat: 1.0,
      fitConsec: 0.8,
      fitLows: 0.9,
      fitGrid: 0.9,
      fitBorder: 0.6,
      antiPopular: 0.6,
      recency: 0.8,
      diversity: 1.4,
      mcHits: 1.2,
    };
  }
  return {
    fitEvens: 1.0,
    fitSum: 1.2,
    fitRepeat: 1.1,
    fitConsec: 0.25,
    fitFinalsDisp: 0.9,
    fitBandsDisp: 1.0,
    antiPopular: 0.4,
    recency: 0.6,
    diversity: 1.2,
    mcHits: 1.0,
  };
}

function bandIndexLotomania(n, cfg) {
  return Math.min(4, Math.floor((n - cfg.minN) / 20));
}

// ===== Targets projection (sorteio->aposta) =====
function projectTargetsForBet(targetsDraw, drawK, betK) {
  if (!targetsDraw) return null;
  const r = betK / drawK;
  const sr = Math.sqrt(r);
  const out = JSON.parse(JSON.stringify(targetsDraw));

  const scaleMeanSd = (obj) => {
    if (!obj) return obj;
    return { mean: obj.mean * r, sd: Math.max(1e-9, obj.sd * sr) };
  };

  if (out.evens) out.evens = scaleMeanSd(out.evens);
  if (out.sums) out.sums = scaleMeanSd(out.sums);
  if (out.consec) out.consec = scaleMeanSd(out.consec);

  if (out.repeats) {
    const baselineMean = 10; // 50*20/100
    const baselineSd = 2.3;
    out.repeats = { mean: baselineMean, sd: baselineSd };
  }

  if (out.finalsDisp) out.finalsDisp = { mean: out.finalsDisp.mean, sd: Math.max(1e-9, out.finalsDisp.sd * sr) };
  if (out.bandsDisp)  out.bandsDisp  = { mean: out.bandsDisp.mean,  sd: Math.max(1e-9, out.bandsDisp.sd  * sr) };

  if (out.lows) out.lows = scaleMeanSd(out.lows);
  if (out.rowsColsDisp) out.rowsColsDisp = { mean: out.rowsColsDisp.mean, sd: Math.max(1e-9, out.rowsColsDisp.sd) };
  if (out.border) out.border = scaleMeanSd(out.border);

  return out;
}

// ===== Profile =====
export function buildProfile(lotteryType, history = [], opts = {}) {
  const window = opts.window ?? 500;
  const cfg0 = getLotteryConfig(lotteryType, { universeMode: opts.universeMode });

  const raw = (history || []).slice(-window).map(d => [...new Set(d)].sort(sortNum));

  let cfg = cfg0;
  if (lotteryType === "lotomania" && !opts.universeMode && raw.length) {
    const maxSeen = Math.max(...raw.flat());
    const minSeen = Math.min(...raw.flat());
    if (maxSeen === 100 && minSeen >= 1) cfg = getLotteryConfig("lotomania", { universeMode: "1-100" });
  }

  const draws = raw.filter(d => d.length === cfg.drawK);
  const bets  = raw.filter(d => d.length === cfg.betK);
  const preferDraw = opts.preferDraw !== false;
  const base = (preferDraw && draws.length) ? draws : (bets.length ? bets : draws);
  const baseKind = (preferDraw && draws.length) ? "draw" : (bets.length ? "bet" : "draw");

  if (!base.length) {
    return {
      lotteryType,
      windowUsed: 0,
      cfg,
      baseKind: "none",
      targets: null,
      targetsForBet: null,
      freq: null,
      lastDraw: (draws.length ? draws[draws.length - 1] : null),
      weights: defaultWeights(lotteryType),
      recency: null,
    };
  }

  const evens = [];
  const sums = [];
  const consec = [];
  const repeats = [];

  const finalsDisp = [];
  const bandsDisp = [];

  const lows = [];
  const rowsColsDisp = [];
  const borderCount = [];

  for (let i = 0; i < base.length; i++) {
    const d = base[i];
    evens.push(countEvens(d));
    sums.push(d.reduce((s, v) => s + v, 0));
    consec.push(countConsecutives(d));
    if (i > 0) repeats.push(intersectCount(d, base[i - 1]));

    if (lotteryType === "lotomania") {
      const finals = new Array(10).fill(0);
      const bands = new Array(5).fill(0);
      for (const x of d) {
        finals[finalIndex(x)]++;
        bands[bandIndexLotomania(x, cfg)]++;
      }
      finalsDisp.push(std(finals));
      bandsDisp.push(std(bands));
    }

    if (lotteryType === "lotofacil") {
      lows.push(d.filter(x => x >= 1 && x <= 12).length);
      const grid = lotofacilGridCounts(d);
      rowsColsDisp.push(std([...grid.rows, ...grid.cols]));
      borderCount.push(grid.border);
    }
  }

  const targets = {
    evens:   { mean: mean(evens), sd: std(evens) || 1 },
    sums:    { mean: mean(sums),  sd: std(sums)  || 1 },
    consec:  { mean: mean(consec),sd: std(consec)|| 1 },
    repeats: { mean: mean(repeats.length ? repeats : [0]), sd: std(repeats.length ? repeats : [1]) || 1 },
  };

  if (lotteryType === "lotomania") {
    targets.finalsDisp = { mean: mean(finalsDisp), sd: std(finalsDisp) || 1 };
    targets.bandsDisp  = { mean: mean(bandsDisp),  sd: std(bandsDisp)  || 1 };
  }

  if (lotteryType === "lotofacil") {
    targets.lows         = { mean: mean(lows), sd: std(lows) || 1 };
    targets.rowsColsDisp = { mean: mean(rowsColsDisp), sd: std(rowsColsDisp) || 1 };
    targets.border       = { mean: mean(borderCount), sd: std(borderCount) || 1 };
  }

  const freqBase = draws.length ? draws : base;
  const freqMap = new Map();
  for (const d of freqBase) for (const x of d) freqMap.set(x, (freqMap.get(x) || 0) + 1);

  const freqArr = [];
  for (let n = cfg.minN; n <= cfg.maxN; n++) freqArr.push(freqMap.get(n) || 0);
  const fMean = mean(freqArr);
  const fSd = std(freqArr) || 1;

  // recência: quanto mais tempo sem sair, maior score
  const recencyMap = new Map();
  for (let n = cfg.minN; n <= cfg.maxN; n++) recencyMap.set(n, base.length);
  base.forEach((draw, idx) => {
    for (const n of draw) {
      const last = recencyMap.get(n);
      recencyMap.set(n, Math.min(last, idx));
    }
  });

  const lastDraw = draws.length ? draws[draws.length - 1] : (baseKind === "draw" ? base[base.length - 1] : null);

  const targetsForBet =
    (lotteryType === "lotomania" && baseKind === "draw")
      ? projectTargetsForBet(targets, cfg.drawK, cfg.betK)
      : targets;

  return {
    lotteryType,
    windowUsed: base.length,
    cfg,
    baseKind,
    targets,
    targetsForBet,
    freq: {
      map: freqMap,
      mean: fMean,
      sd: fSd,
      antiScore(n) {
        const z = ((freqMap.get(n) || 0) - fMean) / fSd;
        return -z;
      },
    },
    recency: {
      map: recencyMap,
      score(n) {
        const v = recencyMap.get(n) || 0;
        return v / Math.max(1, base.length);
      },
    },
    lastDraw,
    weights: defaultWeights(lotteryType),
  };
}

// ===== Monte Carlo expected hits =====
function simulateExpectedHits(game, profile, sims = 200) {
  const cfg = profile.cfg;
  const drawK = cfg.drawK;

  const items = [];
  const weights = [];
  for (let n = cfg.minN; n <= cfg.maxN; n++) {
    items.push(n);
    const f = profile.freq?.map?.get(n) || 1;
    weights.push(f + 1);
  }

  let totalHits = 0;
  for (let i = 0; i < sims; i++) {
    const draw = weightedSampleWithoutReplacement(items, weights, drawK);
    totalHits += intersectCount(game, draw);
  }

  return totalHits / sims;
}

// ===== Scoring =====
export function scoreGame(game, profile, selectedGames = [], mcHits = null) {
  const cfg = profile.cfg || getLotteryConfig(profile.lotteryType);
  const w = profile.weights || defaultWeights(profile.lotteryType);
  const t = (profile.lotteryType === "lotomania" && profile.targetsForBet) ? profile.targetsForBet : profile.targets;

  const ev = countEvens(game);
  const su = game.reduce((s, v) => s + v, 0);
  const co = countConsecutives(game);

  let rep = 0;
  if (profile.lastDraw) rep = intersectCount(game, profile.lastDraw);

  let penalty = 0;
  if (t?.evens)   penalty += w.fitEvens * zScorePenalty(ev, t.evens.mean, t.evens.sd);
  if (t?.sums)    penalty += w.fitSum   * zScorePenalty(su, t.sums.mean, t.sums.sd);
  if (t?.consec)  penalty += (w.fitConsec ?? 0) * zScorePenalty(co, t.consec.mean, t.consec.sd);
  if (t?.repeats && profile.lastDraw) penalty += w.fitRepeat * zScorePenalty(rep, t.repeats.mean, t.repeats.sd);

  if (profile.lotteryType === "lotomania") {
    const finals = new Array(10).fill(0);
    const bands = new Array(5).fill(0);
    for (const x of game) {
      finals[finalIndex(x)]++;
      bands[bandIndexLotomania(x, cfg)]++;
    }
    const fd = std(finals);
    const bd = std(bands);
    if (t?.finalsDisp) penalty += w.fitFinalsDisp * zScorePenalty(fd, t.finalsDisp.mean, t.finalsDisp.sd);
    if (t?.bandsDisp)  penalty += w.fitBandsDisp  * zScorePenalty(bd, t.bandsDisp.mean, t.bandsDisp.sd);
  }

  if (profile.lotteryType === "lotofacil") {
    const low = game.filter(x => x >= 1 && x <= 12).length;
    const grid = lotofacilGridCounts(game);
    const gridDisp = std([...grid.rows, ...grid.cols]);
    if (t?.lows)         penalty += w.fitLows * zScorePenalty(low, t.lows.mean, t.lows.sd);
    if (t?.rowsColsDisp) penalty += w.fitGrid * zScorePenalty(gridDisp, t.rowsColsDisp.mean, t.rowsColsDisp.sd);
    if (t?.border)       penalty += w.fitBorder * zScorePenalty(grid.border, t.border.mean, t.border.sd);
  }

  let anti = 0;
  if (profile.freq?.antiScore) {
    for (const x of game) anti += profile.freq.antiScore(x);
    anti = anti / game.length;
  }

  let recency = 0;
  if (profile.recency?.score) {
    for (const x of game) recency += profile.recency.score(x);
    recency = recency / game.length;
  }

  let divPenalty = 0;
  if (selectedGames.length) {
    let maxJ = 0;
    for (const g of selectedGames) maxJ = Math.max(maxJ, jaccard(game, g));
    divPenalty = maxJ;
  }

  const mc = (mcHits != null ? mcHits : 0);

  const score = 100
    - (penalty * 10)
    + (anti * 3 * (w.antiPopular ?? 1))
    + (recency * 6 * (w.recency ?? 1))
    + (mc * 4 * (w.mcHits ?? 1))
    - (divPenalty * 20 * (w.diversity ?? 1));

  return score;
}

function passesLightConstraints(game, profile, genCfg) {
  if (profile.lotteryType === "lotofacil") {
    const ev = countEvens(game);
    if (ev <= 3 || ev >= 12) return false;
    const co = countConsecutives(game);
    if (co >= 9) return false;
    const grid = lotofacilGridCounts(game);
    if (grid.border <= 6 || grid.border >= 13) return false;
    return true;
  }

  const ev = countEvens(game);
  if (ev <= 14 || ev >= 36) return false;

  const bands = new Array(5).fill(0);
  const finals = new Array(10).fill(0);
  for (const x of game) {
    bands[bandIndexLotomania(x, genCfg)]++;
    finals[finalIndex(x)]++;
  }
  if (Math.max(...bands) >= 18) return false;
  if (Math.max(...finals) >= 10) return false;

  return true;
}

function diversifyIfNeeded(game, profile, selected, maxJ, genCfg) {
  if (!selected.length) return game;

  let worst = 0;
  for (const g of selected) worst = Math.max(worst, jaccard(game, g));
  if (worst <= maxJ) return game;

  let best = game;
  let bestScore = scoreGame(game, profile, selected);

  for (let tries = 0; tries < 120; tries++) {
    const s = new Set(game);
    const swaps = 4 + stableRandomInt(4);
    for (let t = 0; t < swaps; t++) {
      const arr = Array.from(s);
      s.delete(arr[stableRandomInt(arr.length)]);
      for (let k = 0; k < 400; k++) {
        const x = genCfg.minN + stableRandomInt(genCfg.maxN - genCfg.minN + 1);
        if (!s.has(x)) { s.add(x); break; }
      }
    }
    let cand = Array.from(s).sort(sortNum);
    while (cand.length > genCfg.k) cand.splice(stableRandomInt(cand.length), 1);
    while (cand.length < genCfg.k) {
      const x = genCfg.minN + stableRandomInt(genCfg.maxN - genCfg.minN + 1);
      if (!cand.includes(x)) cand.push(x);
    }
    cand.sort(sortNum);

    if (!passesLightConstraints(cand, profile, genCfg)) continue;

    let j = 0;
    for (const g of selected) j = Math.max(j, jaccard(cand, g));
    if (j > maxJ) continue;

    const sc = scoreGame(cand, profile, selected);
    if (sc > bestScore) { best = cand; bestScore = sc; }
  }

  return best;
}

// ===== Generator =====
export function generateOptimizedGames(profile, opts = {}) {
  const cfg = profile.cfg || getLotteryConfig(profile.lotteryType);
  const genCfg = { minN: cfg.minN, maxN: cfg.maxN, k: cfg.betK };

  const nGames = opts.nGames ?? 20;
  const isLotomania = profile.lotteryType === "lotomania";
  const candidatesPerGame = opts.candidatesPerGame ?? (isLotomania ? 60 : 280);
  const optimizeIters = opts.optimizeIters ?? (isLotomania ? 80 : 280);
  const diversityMax = opts.diversityJaccardMax ?? (isLotomania ? 0.62 : 0.58);
  const mcSims = opts.mcSims ?? (isLotomania ? 30 : 120);
  const mcTopCandidates = Math.max(1, Number(opts.mcTopCandidates ?? (isLotomania ? 100 : Math.min(200, candidatesPerGame))));

  const selected = [];

  // pesos iniciais para amostragem
  const items = [];
  const weights = [];
  for (let n = cfg.minN; n <= cfg.maxN; n++) {
    items.push(n);
    const f = profile.freq?.map?.get(n) || 1;
    const r = profile.recency?.score?.(n) || 0;
    const anti = profile.freq?.antiScore?.(n) || 0;
    weights.push(1 + f + r * 5 + anti * 2);
  }

  for (let gi = 0; gi < nGames; gi++) {
    // Stage 1: sample many candidates and score quickly (no MC)
    const quickCandidates = [];
    for (let c = 0; c < candidatesPerGame; c++) {
      const cand = weightedSampleWithoutReplacement(items, weights, genCfg.k);
      if (!passesLightConstraints(cand, profile, genCfg)) continue;
      const quick = scoreGame(cand, profile, selected, null);
      quickCandidates.push({ cand, quick });
    }

    // If no candidate passed, fallback to random sample
    if (!quickCandidates.length) {
      const fallback = sampleWithoutReplacement(genCfg.minN, genCfg.maxN, genCfg.k);
      let current = fallback;
      let currentQuick = scoreGame(current, profile, selected, null);
      let currentFull = null;

      // optimize with quick scoring and compute MC only for promising proposals
      for (let it = 0; it < optimizeIters; it++) {
        const mutated = mutateGame(current, genCfg);
        if (!passesLightConstraints(mutated, profile, genCfg)) continue;
        const mutatedQuick = scoreGame(mutated, profile, selected, null);
        if (mutatedQuick >= currentQuick) {
          const mc = simulateExpectedHits(mutated, profile, mcSims);
          const mutatedFull = scoreGame(mutated, profile, selected, mc);
          const baseCompare = currentFull != null ? currentFull : currentQuick;
          if (mutatedFull >= baseCompare) {
            current = mutated; currentQuick = mutatedQuick; currentFull = mutatedFull;
          }
        } else {
          // allow occasional uphill move based on quick scores (annealing)
          const temp = 0.12;
          const prob = Math.exp((mutatedQuick - currentQuick) / (Math.max(1, 10) * temp));
          if (Math.random() < prob) { current = mutated; currentQuick = mutatedQuick; currentFull = null; }
        }
      }

      // ensure final MC evaluation
      const finalMc = simulateExpectedHits(current, profile, mcSims);
      const finalFull = scoreGame(current, profile, selected, finalMc);
      current = diversifyIfNeeded(current, profile, selected, diversityMax, genCfg);
      selected.push(current);
      continue;
    }

    // Stage 2: take top quick candidates and evaluate Monte Carlo only on them
    quickCandidates.sort((a, b) => b.quick - a.quick);
    const topList = quickCandidates.slice(0, Math.min(mcTopCandidates, quickCandidates.length));

    let best = null;
    let bestScore = -Infinity;
    for (const item of topList) {
      const cand = item.cand;
      const mc = simulateExpectedHits(cand, profile, mcSims);
      const s = scoreGame(cand, profile, selected, mc);
      if (s > bestScore) { best = cand; bestScore = s; }
    }

    if (!best) best = sampleWithoutReplacement(genCfg.minN, genCfg.maxN, genCfg.k);

    // Local optimization: prefer quick comparisons and run MC only for promising mutations
    let current = best;
    let currentQuick = scoreGame(current, profile, selected, null);
    let currentFull = null;

    for (let it = 0; it < optimizeIters; it++) {
      const mutated = mutateGame(current, genCfg);
      if (!passesLightConstraints(mutated, profile, genCfg)) continue;
      const mutatedQuick = scoreGame(mutated, profile, selected, null);
      if (mutatedQuick >= currentQuick) {
        const mc = simulateExpectedHits(mutated, profile, mcSims);
        const mutatedFull = scoreGame(mutated, profile, selected, mc);
        const baseCompare = currentFull != null ? currentFull : currentQuick;
        if (mutatedFull >= baseCompare) {
          current = mutated; currentQuick = mutatedQuick; currentFull = mutatedFull;
        }
      } else {
        const temp = 0.12;
        const prob = Math.exp((mutatedQuick - currentQuick) / (Math.max(1, 10) * temp));
        if (Math.random() < prob) { current = mutated; currentQuick = mutatedQuick; currentFull = null; }
      }
    }

    // final MC evaluation for chosen candidate
    const finalMc = simulateExpectedHits(current, profile, mcSims);
    current = diversifyIfNeeded(current, profile, selected, diversityMax, genCfg);
    selected.push(current);
  }

  return selected;
}

export function generateGames({ lotteryType, history, nGames = 20, profileWindow = 500, engineOpts = {}, universeMode }) {
  const profile = buildProfile(lotteryType, history, { window: profileWindow, universeMode, preferDraw: true });
  return generateOptimizedGames(profile, { nGames, ...engineOpts });
}
