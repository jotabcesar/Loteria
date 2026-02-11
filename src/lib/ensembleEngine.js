import { kvGet, kvSet } from "@/lib/persist";
import { countHits, getLatestResult } from "@/utils/lotteryCheck";
import { generateOptimizedGames, scoreGame } from "@/lib/lotteryEngine";
import { generateExplorerGames } from "@/lib/explorerEngine";

const BANDIT_KEY = (lotteryType) => `sds_ensemble_bandit_${lotteryType}`;

function toSet(arr) {
  return new Set(arr);
}

function jaccard(a, b) {
  const A = toSet(a);
  const B = toSet(b);
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  const union = A.size + B.size - inter;
  return union ? inter / union : 0;
}

function cloneProfile(profile) {
  const freq = profile.freq
    ? {
        ...profile.freq,
        map: profile.freq.map,
        antiScore: profile.freq.antiScore,
      }
    : null;
  const recency = profile.recency
    ? {
        ...profile.recency,
        map: profile.recency.map,
        score: profile.recency.score,
      }
    : null;

  return {
    ...profile,
    weights: { ...profile.weights },
    freq,
    recency,
  };
}

function strategyProfile(profile, strategyId) {
  const p = cloneProfile(profile);
  if (strategyId === "hot_focus") {
    if (p.freq) {
      p.freq.antiScore = (n) => {
        const z = ((p.freq.map.get(n) || 0) - p.freq.mean) / p.freq.sd;
        return z;
      };
    }
  }

  if (strategyId === "cold_balance") {
    p.weights.recency = 1.6;
    p.weights.antiPopular = 0.8;
  }

  if (strategyId === "statistical") {
    p.weights.antiPopular = 0.2;
    p.weights.recency = 0.2;
    p.weights.diversity = 0.8;
  }

  if (strategyId === "random_weighted") {
    p.weights.antiPopular = 0.1;
    p.weights.recency = 0.1;
    p.weights.diversity = 0.4;
  }

  return p;
}

function defaultBandit(strategyIds) {
  const counts = {};
  const rewards = {};
  strategyIds.forEach((id) => {
    counts[id] = 0;
    rewards[id] = 0;
  });
  return {
    counts,
    rewards,
    lastContest: null,
    updatedAt: Date.now(),
  };
}

async function loadBandit(lotteryType, strategyIds) {
  const raw = await kvGet(BANDIT_KEY(lotteryType), null);
  if (!raw) return defaultBandit(strategyIds);
  const bandit = {
    ...raw,
    counts: { ...raw.counts },
    rewards: { ...raw.rewards },
  };
  for (const id of strategyIds) {
    if (bandit.counts[id] == null) bandit.counts[id] = 0;
    if (bandit.rewards[id] == null) bandit.rewards[id] = 0;
  }
  return bandit;
}

async function saveBandit(lotteryType, bandit) {
  await kvSet(BANDIT_KEY(lotteryType), bandit);
}

function ucbScore(bandit, strategyId, c = 1.2) {
  const count = bandit.counts[strategyId] || 0;
  const totalCount = Object.values(bandit.counts).reduce((s, v) => s + v, 0);
  if (count === 0) return 5;
  const mean = (bandit.rewards[strategyId] || 0) / count;
  return mean + c * Math.sqrt(Math.log(totalCount + 1) / count);
}

function updateBandit(bandit, strategyId, reward) {
  bandit.counts[strategyId] = (bandit.counts[strategyId] || 0) + 1;
  bandit.rewards[strategyId] = (bandit.rewards[strategyId] || 0) + reward;
  bandit.updatedAt = Date.now();
}

export async function generateEnsembleGames(profile, results, opts = {}) {
  const nGames = Math.max(1, Number(opts.nGames ?? 10));
  const fastMode = Boolean(opts.fastMode);
  const maxJ = opts.diversityJaccardMax ?? (profile.lotteryType === "lotofacil" ? 0.58 : 0.62);

  const strategyIds = [
    "ai_optimal",
    "hot_focus",
    "cold_balance",
    "statistical",
    "random_weighted",
    "explorer",
  ];

  const perStrategy = Math.max(2, Math.ceil((nGames * 1.6) / strategyIds.length));
  const candidates = [];

  for (const id of strategyIds) {
    if (id === "explorer") {
      const explorerGames = await generateExplorerGames(profile, results, {
        nGames: perStrategy,
        fastMode,
      });
      explorerGames.forEach((numbers) => {
        candidates.push({ numbers, strategyId: id });
      });
      continue;
    }

    const sp = strategyProfile(profile, id);
    const engineOpts = {
      nGames: perStrategy,
      candidatesPerGame: id === "random_weighted" || fastMode ? 120 : 260,
      optimizeIters: id === "random_weighted" || fastMode ? 90 : 240,
      mcSims: id === "random_weighted" || fastMode ? 40 : 120,
    };
    if (sp.lotteryType === 'lotomania') engineOpts.universeMode = '0-99';
    const games = generateOptimizedGames(sp, engineOpts);
    games.forEach((numbers) => {
      candidates.push({ numbers, strategyId: id, profile: sp });
    });
  }

  if (!candidates.length) return [];

  const baseScores = candidates.map((c) => {
    const p = c.profile || profile;
    return scoreGame(c.numbers, p, []);
  });
  const minScore = Math.min(...baseScores);
  const maxScore = Math.max(...baseScores);
  const scoreSpan = Math.max(1e-6, maxScore - minScore);

  const bandit = await loadBandit(profile.lotteryType, strategyIds);
  const banditWeights = {};
  for (const id of strategyIds) banditWeights[id] = ucbScore(bandit, id);

  const enriched = candidates.map((c, idx) => {
    const norm = (baseScores[idx] - minScore) / scoreSpan;
    const metaScore = norm * 100 + (banditWeights[c.strategyId] || 0) * 10;
    return { ...c, metaScore };
  });

  enriched.sort((a, b) => b.metaScore - a.metaScore);

  const selected = [];
  for (const cand of enriched) {
    if (selected.length >= nGames) break;
    if (selected.some((g) => jaccard(g, cand.numbers) > maxJ)) continue;
    selected.push(cand.numbers);
  }

  if (selected.length < nGames) {
    for (const cand of enriched) {
      if (selected.length >= nGames) break;
      if (selected.some((g) => jaccard(g, cand.numbers) > 0.9)) continue;
      selected.push(cand.numbers);
    }
  }

  const latest = getLatestResult(results);
  const latestContest = latest?.contest_number;
  const latestNumbers = Array.isArray(latest?.numbers) ? latest.numbers : null;

  if (latestNumbers?.length && latestContest && latestContest !== bandit.lastContest) {
    const byStrategy = {};
    for (const cand of enriched) {
      if (!byStrategy[cand.strategyId]) byStrategy[cand.strategyId] = [];
      byStrategy[cand.strategyId].push(cand.numbers);
    }
    for (const id of strategyIds) {
      const list = byStrategy[id] || [];
      if (!list.length) continue;
      const hits = list.map((nums) => countHits(nums, latestNumbers));
      const reward = Math.max(...hits);
      updateBandit(bandit, id, reward);
    }
    bandit.lastContest = latestContest;
    await saveBandit(profile.lotteryType, bandit);
  }

  return selected;
}
