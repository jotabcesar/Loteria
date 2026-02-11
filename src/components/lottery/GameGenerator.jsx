import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { motion, AnimatePresence } from "framer-motion";
import {
  Sparkles,
  Brain,
  Flame,
  Snowflake,
  Shuffle,
  TrendingUp,
  Zap,
  Save,
  Copy,
  RefreshCw,
  Loader2,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import NumberBall from "./NumberBall";
import { formatForInjoloca } from "@/utils/injolocaFormat";
import { buildProfile, generateOptimizedGames, scoreGame } from "@/lib/lotteryEngine";
import { generateExplorerGames } from "@/lib/explorerEngine";
import { generateEnsembleGames } from "@/lib/ensembleEngine";
import { generateTriangularGames } from "@/lib/triangularEngine";
import { countHits } from "@/utils/lotteryCheck";
import PrizeSummary from './PrizeSummary';
import { getDailyLimitInfo, incrementDailyUsage } from "@/lib/dailyLimit";
import { isAndroidCapacitor } from "@/lib/nativePlatform";
import { maybeShowInterstitial } from "@/lib/ads";
import PaywallDialog from "@/components/monetization/PaywallDialog";
import { Progress } from "@/components/ui/progress";

const STRATEGIES = [
  {
    id: "ai_optimal",
    name: "IA Otimizada",
    description: "Combina múltiplos padrões para máxima probabilidade",
    icon: Brain,
    color: "from-violet-500 to-purple-600",
  },
  {
    id: "hot_focus",
    name: "Números Quentes",
    description: "Prioriza números com maior frequência histórica",
    icon: Flame,
    color: "from-red-500 to-orange-500",
  },
  {
    id: "cold_balance",
    name: "Equilibrado",
    description: "Mix de números quentes, frios e atrasados",
    icon: Snowflake,
    color: "from-blue-500 to-cyan-500",
  },
  {
    id: "statistical",
    name: "Estatístico",
    description: "Baseado em distribuição estatística ideal",
    icon: TrendingUp,
    color: "from-emerald-500 to-green-600",
  },
  {
    id: "random_weighted",
    name: "Aleatório Ponderado",
    description: "Aleatoriedade com peso em padrões históricos",
    icon: Shuffle,
    color: "from-amber-500 to-yellow-500",
  },
  {
    id: "explorer_ai",
    name: "IA Exploradora",
    description: "Aprendizado contínuo e exploração de padrões novos",
    icon: Zap,
    color: "from-sky-500 to-indigo-600",
  },
  {
    id: "fechamento_triangular",
    name: "Fechamento Triangular (A/B/C)",
    description: "Quentes + Frios + Intermediários por score (determinístico)",
    icon: Flame,
    color: "from-rose-500 to-pink-500",
  },
  {
    id: "ensemble",
    name: "Ensemble Inteligente",
    description: "Combina todas as estratégias e ranqueia os melhores",
    icon: Sparkles,
    color: "from-emerald-500 to-teal-600",
  },
];

const MIN_BETS = 1;
const MAX_BETS_PER_GENERATION = 500;

const GENERATING_MESSAGES = [
  "Analisando histórico...",
  "Calculando padrões...",
  "Otimizando números...",
  "Lotomania usa mais cálculos, um instante...",
  "Quase lá...",
];

function clampQuantity(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < MIN_BETS) return MIN_BETS;
  return Math.min(MAX_BETS_PER_GENERATION, n);
}

// quick rotate picker for fallback fast generation
function rotateFast(list, k, count, step) {
  const out = [];
  if (!list || !list.length) return out;
  const n = list.length;
  let idx = (k * step) % n;
  const seen = new Set();
  while (out.length < Math.min(count, n)) {
    const val = list[idx];
    if (!seen.has(val)) { seen.add(val); out.push(val); }
    idx = (idx + step) % n;
  }
  return out.sort((a,b)=>a-b);
}

export default function GameGenerator({
  lotteryType,
  results,
  latestResult,
  subscription,
  onSaveGame,
  isGenerating,
  setIsGenerating,
}) {
  const [generatedGames, setGeneratedGames] = useState([]);
  const [selectedStrategy, setSelectedStrategy] = useState("ai_optimal");
  const [quantity, setQuantity] = useState(1);
  const [quantityInput, setQuantityInput] = useState("1");
  const latestNumbers = Array.isArray(latestResult?.numbers) ? latestResult.numbers : null;

  const setQuantitySafe = (value) => {
    const q = clampQuantity(value);
    setQuantity(q);
    setQuantityInput(String(q));
  };
  const [paywallOpen, setPaywallOpen] = useState(false);
  const [limitInfo, setLimitInfo] = useState(null);
  const [generatingMessage, setGeneratingMessage] = useState(GENERATING_MESSAGES[0]);
  const [generatingProgress, setGeneratingProgress] = useState(0);
  const [sampleTriangular, setSampleTriangular] = useState(null);
  const [compareDistGen, setCompareDistGen] = useState(null);
  const [compareDistSaved, setCompareDistSaved] = useState(null);

  useEffect(() => {
    if (!isGenerating) {
      setGeneratingProgress(0);
      return;
    }
    setGeneratingProgress(5);
    let msgIndex = 0;
    const msgInterval = setInterval(() => {
      msgIndex = (msgIndex + 1) % GENERATING_MESSAGES.length;
      setGeneratingMessage(GENERATING_MESSAGES[msgIndex]);
    }, 2800);
    const progressInterval = setInterval(() => {
      setGeneratingProgress((p) => (p >= 85 ? 85 : p + Math.random() * 8 + 4));
    }, 600);
    return () => {
      clearInterval(msgInterval);
      clearInterval(progressInterval);
    };
  }, [isGenerating]);

  const generateGame = async () => {
    if (!results || results.length < 5) {
      toast.error("É necessário ter histórico de resultados para gerar jogos");
      return;
    }

    const android = await isAndroidCapacitor();
    if (android) {
      if (subscription?.isLoading && typeof subscription?.refresh === "function") {
        try {
          await subscription.refresh();
        } catch {
          // ignore
        }
      }

      const isSubscribed = Boolean(subscription?.isSubscribed);
      if (!isSubscribed) {
        const qCheck = clampQuantity(quantityInput);
        const info = await getDailyLimitInfo(lotteryType, qCheck);
        if (!info.canGenerate) {
          setLimitInfo(info);
          setPaywallOpen(true);
          return;
        }
      }
    }

    const q = clampQuantity(quantityInput);
    setQuantitySafe(q);

    setIsGenerating(true);

    try {
      const history = results
        .map((r) => (Array.isArray(r.numbers) ? r.numbers.map((n) => Number(n)) : []))
        .filter((arr) => arr.length > 0);

      let universeMode;
      if (lotteryType === "lotomania" && history.length) {
        const flat = history.flat();
        const min = Math.min(...flat);
        const max = Math.max(...flat);
        if (max === 100 && min >= 1) universeMode = "1-100";
        if (min === 0) universeMode = "0-99";
      }

      const profile = buildProfile(lotteryType, history, {
        window: 500,
        universeMode,
        preferDraw: true,
      });

      let selectedGames = [];
      let scoreProfile = profile;

      if (selectedStrategy === "explorer_ai") {
        selectedGames = await generateExplorerGames(profile, results, {
          nGames: q,
          fastMode: android,
        });
      } else if (selectedStrategy === "fechamento_triangular") {
        // retorna uma lista com objetos { group, numbers } (3 entries per k)
        // use fast mode for Lotomania when many games requested
        const useFast = lotteryType === 'lotomania' && q > 5;
        const tri = await generateTriangularGames(profile, results, { nGames: q, fast: useFast });
        selectedGames = tri; // keep group info for later mapping
        // if user requested a quick sample, also keep small sample state
        if (q >= 1) {
          setSampleTriangular(tri.slice(0, Math.min(tri.length, 6)));
        }
      } else if (selectedStrategy === "ensemble") {
        selectedGames = await generateEnsembleGames(profile, results, {
          nGames: q,
          fastMode: android,
        });
      } else {
        // Ajuste fino por estratégia
        if (selectedStrategy === "hot_focus") {
          const { freq } = profile;
          if (freq) {
            freq.antiScore = (n) => {
              const z = ((freq.map.get(n) || 0) - freq.mean) / freq.sd;
              return z; // favorece números mais frequentes
            };
          }
        }

        if (selectedStrategy === "cold_balance") {
          profile.weights.recency = 1.6;
          profile.weights.antiPopular = 0.8;
        }

        if (selectedStrategy === "statistical") {
          profile.weights.antiPopular = 0.2;
          profile.weights.recency = 0.2;
          profile.weights.diversity = 0.8;
        }

        if (selectedStrategy === "random_weighted") {
          profile.weights.antiPopular = 0.1;
          profile.weights.recency = 0.1;
          profile.weights.diversity = 0.4;
        }

        scoreProfile = profile;

        const engineOpts = {
          nGames: q,
          candidatesPerGame: selectedStrategy === "random_weighted" || android ? 120 : 280,
          optimizeIters: selectedStrategy === "random_weighted" || android ? 80 : 260,
          mcSims: selectedStrategy === "random_weighted" || android ? 60 : 140,
        };

        // For Lotomania force universeMode 0..99 to keep internal encoding consistent
        if (lotteryType === 'lotomania') engineOpts.universeMode = '0-99';

        // Speed adjustments for Lotomania: reduce heavy params when many games requested
        if (lotteryType === "lotomania") {
          if (q > 5) {
            engineOpts.candidatesPerGame = Math.max(80, Math.floor(engineOpts.candidatesPerGame * 0.6));
            engineOpts.optimizeIters = Math.max(40, Math.floor(engineOpts.optimizeIters * 0.5));
            engineOpts.mcSims = Math.max(40, Math.floor(engineOpts.mcSims * 0.6));
          }
        }

        // Fast deterministic fallback for very large Lotomania requests
        if (lotteryType === 'lotomania' && q > 50) {
          const items = [];
          for (let n = profile.cfg?.minN ?? 0; n <= (profile.cfg?.maxN ?? 99); n++) items.push(n);
          const fastGames = [];
          const step = 7;
          for (let i = 0; i < q; i++) {
            const picked = rotateFast(items, i, profile.cfg?.betK ?? 50, step + (i % 5));
            fastGames.push(picked);
          }
          selectedGames = fastGames;
        } else {
          // use Web Worker for heavy generation to avoid freezing UI
          const shouldUseWorker = typeof Worker !== 'undefined' && (engineOpts.optimizeIters > 120 || engineOpts.candidatesPerGame > 200 || q > 5);
          if (shouldUseWorker) {
            selectedGames = await new Promise((resolve, reject) => {
              try {
                const worker = new Worker(new URL('../../lib/generator.worker.js', import.meta.url), { type: 'module' });
                const id = String(Date.now()) + '-' + Math.random().toString(36).slice(2,8);
                const onMessage = (ev) => {
                  const data = ev.data || {};
                  if (data.id !== id) return;
                  worker.removeEventListener('message', onMessage);
                  worker.terminate();
                  if (data.error) {
                    reject(new Error(data.error));
                    return;
                  }

                  // If caller requested triangular mode, validate and log the structured result
                  try {
                    const res = data.result || [];
                    if (selectedStrategy === 'fechamento_triangular') {
                      console.log('triangular-result', Array.isArray(res), res.length, res[0]);
                      // Expect Array<{group, numbers}>
                      if (!Array.isArray(res)) {
                        console.warn('triangular: unexpected non-array result from worker', res);
                        resolve([]);
                        return;
                      }
                      // In Lotomania there should be 3 groups (A,B,C) each with 50 numbers
                      if (lotteryType === 'lotomania') {
                        if (res.length !== 3) console.warn('triangular: expected 3 groups for lotomania', res.length);
                        for (const entry of res) {
                          if (!entry || !Array.isArray(entry.numbers)) {
                            console.warn('triangular: invalid entry format', entry);
                          } else if (entry.numbers.length !== (profile?.cfg?.betK ?? 50)) {
                            console.warn('triangular: unexpected numbers.length', entry.numbers.length, 'expected', profile?.cfg?.betK ?? 50);
                          }
                        }
                      } else if (lotteryType === 'lotofacil') {
                        for (const entry of res) {
                          if (!entry || !Array.isArray(entry.numbers) || entry.numbers.length !== (profile?.cfg?.betK ?? 15)) {
                            console.warn('triangular: unexpected lotofacil entry', entry);
                          }
                        }
                      }
                      resolve(res);
                      return;
                    }
                    // Non-triangular: pass through
                    resolve(res);
                  } catch (err) {
                    reject(err);
                  }
                };
                worker.addEventListener('message', onMessage);
                // send minimal serializable data: history and opts
                const mode = selectedStrategy === 'fechamento_triangular' ? 'triangular' : 'opt';
                worker.postMessage({ id, lotteryType: profile.lotteryType, history, engineOpts: { ...engineOpts, nGames: q, fast: (lotteryType === 'lotomania' && q > 5) }, profileWindow: 500, mode });
              } catch (err) { reject(err); }
            });
          } else {
            if (selectedStrategy === 'fechamento_triangular') {
              // fallback to local triangular when worker not available
              selectedGames = generateTriangularGames(profile, history, { nGames: q, fast: (lotteryType === 'lotomania' && q > 5) });
              } else {
              // ensure universeMode forced for local generation as well
              if (lotteryType === 'lotomania') engineOpts.universeMode = '0-99';
              selectedGames = generateOptimizedGames(profile, engineOpts);
            }
          }
        }
      }

      let games = [];
      if (selectedStrategy === "fechamento_triangular") {
        // selectedGames is array of {group, numbers}
        games = selectedGames.map((entry) => {
          const numbers = entry.numbers;
          const score = scoreGame(numbers, scoreProfile, []);
          const confidence = Math.max(1, Math.min(99, Math.round((score - 40) * 1.1)));
          return {
            group: entry.group,
            numbers,
            strategy: selectedStrategy,
            confidence_score: confidence,
            lottery_type: lotteryType,
          };
        });
      } else {
        games = selectedGames.map((numbers) => {
          const score = scoreGame(numbers, scoreProfile, []);
          const confidence = Math.max(1, Math.min(99, Math.round((score - 40) * 1.1)));
          return {
            numbers,
            strategy: selectedStrategy,
            confidence_score: confidence,
            lottery_type: lotteryType,
          };
        });
      }

      await new Promise((resolve) => setTimeout(resolve, 800));

      setGeneratedGames(games);
      setGeneratingProgress(100);
      toast.success(`${games.length} jogo(s) gerado(s) com sucesso!`);

      const isSubscribed = Boolean(subscription?.isSubscribed);
      if (android && !isSubscribed) {
        await incrementDailyUsage(lotteryType, q);
        await maybeShowInterstitial({ every: 3 });
      }
    } catch (error) {
      console.error(error);
      toast.error("Erro ao gerar jogos");
    } finally {
      setIsGenerating(false);
    }
  };

  const copyToClipboard = (numbers) => {
    const text = numbers.map((n) => String(n).padStart(2, "0")).join(" - ");
    navigator.clipboard.writeText(text);
    toast.success("Números copiados!");
  };

  const copyForInjoloca = (numbers) => {
    const text = formatForInjoloca(numbers);
    if (!text) {
      toast.error("Não foi possível formatar o jogo para o INJOLOCA");
      return;
    }

    navigator.clipboard.writeText(text);
    toast.success("Copiado no formato INJOLOCA!");
  };

  // --- Prize summary / conferência ---
  const [compareContest, setCompareContest] = useState(latestResult?.contest_number || "");
  const findResultByContest = (contestNumber) => {
    if (!results || !results.length) return null;
    return results.find((r) => Number(r?.contest_number) === Number(contestNumber));
  };

  const computeHitsDistribution = (gamesList, result) => {
    const dist = new Map();
    if (!result || !result.numbers) return dist;
    for (const g of gamesList || []) {
      const hits = countHits(g.numbers, result.numbers);
      dist.set(hits, (dist.get(hits) || 0) + 1);
    }
    return dist;
  };

  const compareNow = () => {
    const r = findResultByContest(compareContest || latestResult?.contest_number);
    if (!r) { toast.error('Concurso não encontrado'); return; }
    const genDist = computeHitsDistribution(generatedGames, r);
    // try to read saved games from localStorage as best-effort
    let saved = [];
    try {
      const key = `sds_saved_${lotteryType}`;
      const raw = window.localStorage.getItem(key);
      saved = raw ? JSON.parse(raw) : [];
    } catch {}
    const savedDist = computeHitsDistribution(saved, r);
    // set maps to render PrizeSummary cards
    setCompareDistGen(genDist);
    setCompareDistSaved(savedDist);
    const formatDist = (m) => {
      const entries = Array.from(m.entries()).sort((a,b)=>b[0]-a[0]);
      return entries.map(([hits,count]) => `${count}×${hits}`).join(', ') || '0';
    };
    toast.success(`Gerados: ${formatDist(genDist)} · Salvos: ${formatDist(savedDist)}`);
  };

  const currentStrategy = STRATEGIES.find((s) => s.id === selectedStrategy);

  return (
    <div className="space-y-6">
      <PaywallDialog
        open={paywallOpen}
        onOpenChange={setPaywallOpen}
        lotteryType={lotteryType}
        limitInfo={limitInfo}
        subscription={subscription}
      />
      <Card className="border-0 shadow-xl bg-white/80 backdrop-blur-sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-slate-800">
            <Sparkles className="w-5 h-5 text-amber-500" />
            Gerador de Jogos com IA
          </CardTitle>
          <p className="text-sm text-slate-500">
            Selecione uma estratégia e gere jogos otimizados
          </p>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {STRATEGIES.map((strategy) => (
              <motion.button
                key={strategy.id}
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                onClick={() => setSelectedStrategy(strategy.id)}
                className={`p-4 rounded-xl text-left transition-all ${
                  selectedStrategy === strategy.id
                    ? `bg-gradient-to-br ${strategy.color} text-white shadow-lg`
                    : "bg-slate-50 hover:bg-slate-100 text-slate-700"
                }`}
              >
                <strategy.icon
                  className={`w-5 h-5 mb-2 ${
                    selectedStrategy === strategy.id ? "text-white" : "text-slate-500"
                  }`}
                />
                <h4 className="font-semibold text-sm">{strategy.name}</h4>
                <p
                  className={`text-xs mt-1 ${
                    selectedStrategy === strategy.id ? "text-white/80" : "text-slate-500"
                  }`}
                >
                  {strategy.description}
                </p>
              </motion.button>
            ))}
          </div>

          <div className="space-y-4">
            <div className="p-4 rounded-xl bg-violet-50/80 border-2 border-violet-200">
              <p className="text-sm font-medium text-slate-700 mb-2">Quantidade de jogos (digite ou use os atalhos)</p>
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm text-slate-600 whitespace-nowrap">Digite aqui:</span>
                <Input
                  id="quantity-input"
                  type="number"
                  min={MIN_BETS}
                  max={MAX_BETS_PER_GENERATION}
                  placeholder="Ex: 25"
                  value={quantityInput}
                  onChange={(e) => setQuantityInput(e.target.value)}
                  onBlur={() => setQuantitySafe(quantityInput)}
                  className="w-28 h-11 text-center text-lg font-semibold border-2 border-violet-400 bg-white shadow-md ring-2 ring-violet-200"
                  aria-label="Número de apostas a gerar (1 a 500)"
                />
                <span className="text-sm text-slate-500">(1 a {MAX_BETS_PER_GENERATION})</span>
                <span className="text-xs text-slate-400 hidden sm:inline">ou atalhos:</span>
                <div className="flex gap-1.5 flex-wrap">
                  {[1, 5, 10, 20, 50].map((n) => (
                    <Button
                      key={n}
                      variant={quantity === n ? "default" : "outline"}
                      size="sm"
                      onClick={() => setQuantitySafe(n)}
                      className={quantity === n ? "bg-violet-600 hover:bg-violet-700" : ""}
                    >
                      {n}
                    </Button>
                  ))}
                </div>
              </div>
            </div>

            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 mt-2 flex items-center gap-3">
              <Input
                type="number"
                placeholder="Concurso # (enter)"
                value={compareContest}
                onChange={(e) => setCompareContest(e.target.value)}
                className="w-32"
              />
              <Button size="sm" onClick={compareNow}>Conferir concurso</Button>
              <span className="text-sm text-slate-500">(compara gerados e salvos com o concurso selecionado)</span>
            </div>
            {compareDistGen && (
              <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <h4 className="text-sm font-medium mb-2">Gerados</h4>
                  <PrizeSummary lotteryType={lotteryType} distMap={compareDistGen} />
                </div>
                <div>
                  <h4 className="text-sm font-medium mb-2">Salvos</h4>
                  <PrizeSummary lotteryType={lotteryType} distMap={compareDistSaved} />
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <Button
                onClick={generateGame}
                disabled={isGenerating || !results || results.length < 5}
                className="bg-gradient-to-r from-violet-600 to-purple-600 hover:from-violet-700 hover:to-purple-700 shadow-lg"
              >
                {isGenerating ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    Gerando...
                  </>
                ) : (
                  <>
                    <Zap className="w-4 h-4 mr-2" />
                    Gerar {clampQuantity(quantityInput)} Jogo{clampQuantity(quantityInput) > 1 ? "s" : ""}
                  </>
                )}
              </Button>
            </div>

            {isGenerating && (
              <div className="space-y-3">
                {selectedStrategy === 'fechamento_triangular' && sampleTriangular && (
                  <details className="mt-3 p-3 bg-slate-50 border border-slate-100 rounded">
                    <summary className="text-sm font-medium">Amostra Triangular (primeros items)</summary>
                    <pre className="text-xs mt-2 max-h-64 overflow-auto">{JSON.stringify(sampleTriangular, null, 2)}</pre>
                  </details>
                )}
                <div className="p-4 rounded-xl bg-violet-50 border border-violet-200 space-y-3">
                  <div className="flex items-center gap-3">
                    <Loader2 className="w-5 h-5 text-violet-600 animate-spin flex-shrink-0" />
                    <p className="text-sm font-medium text-violet-800">{generatingMessage}</p>
                  </div>
                  <Progress value={generatingProgress} className="h-2 bg-violet-100" />
                  {lotteryType === "lotomania" && (
                    <p className="text-xs text-violet-600">A Lotomania gera 50 números por jogo e leva mais tempo. O app está trabalhando.</p>
                  )}
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <AnimatePresence>
        {generatedGames.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="space-y-4"
          >
            {generatedGames.some((g) => g.group) ? (
              // grouped rendering for Fechamento Triangular
              (() => {
                const groups = { A: [], B: [], C: [] };
                for (const g of generatedGames) {
                  if (g.group && groups[g.group]) groups[g.group].push(g);
                }
                const titles = { A: "A (Quentes)", B: "B (Frios)", C: "C (Intermediários)" };
                return Object.keys(groups).map((key) => {
                  const list = groups[key];
                  if (!list.length) return null;
                  return (
                    <div key={key} className="space-y-3">
                      <h3 className="text-sm font-semibold text-slate-700">{titles[key]}</h3>
                      <div className="space-y-2">
                        {list.map((game, idx) => (
                          <Card key={`${key}-${idx}`} className="border-0 shadow-xl bg-white/80 backdrop-blur-sm overflow-hidden">
                            <div className={`h-1 bg-gradient-to-r ${currentStrategy?.color}`} />
                            <CardContent className="p-6">
                              <div className="flex items-center justify-between mb-4">
                                <div className="flex items-center gap-3">
                                  <Badge className="bg-violet-100 text-violet-700">{titles[key]} #{idx + 1}</Badge>
                                  <Badge variant="outline" className="border-amber-300 text-amber-700">
                                    <Sparkles className="w-3 h-3 mr-1" />
                                    Confiança: {game.confidence_score}%
                                  </Badge>
                                  {latestNumbers?.length ? (
                                    <Badge variant="outline" className="border-emerald-300 text-emerald-700">
                                      {countHits(game.numbers, latestNumbers)} acertos no último {latestResult?.contest_number ? `#${latestResult.contest_number}` : ""}
                                    </Badge>
                                  ) : null}
                                </div>
                                <div className="flex gap-2">
                                  <Button variant="ghost" size="icon" onClick={() => copyToClipboard(game.numbers)}>
                                    <Copy className="w-4 h-4" />
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    title="Copiar para INJOLOCA"
                                    onClick={() => copyForInjoloca(game.numbers)}
                                  >
                                    <Copy className="w-4 h-4 text-amber-500" />
                                  </Button>
                                  <Button variant="ghost" size="icon" onClick={() => onSaveGame(game)}>
                                    <Save className="w-4 h-4" />
                                  </Button>
                                </div>
                              </div>

                              <div className="flex flex-wrap gap-2">
                                {game.numbers.map((num, numIdx) => (
                                  <NumberBall key={num} number={num} size="lg" selected delay={numIdx * 0.03} />
                                ))}
                              </div>
                            </CardContent>
                          </Card>
                        ))}
                      </div>
                    </div>
                  );
                });
              })()
            ) : (
              // default rendering
              generatedGames.map((game, idx) => (
                <Card
                  key={idx}
                  className="border-0 shadow-xl bg-white/80 backdrop-blur-sm overflow-hidden"
                >
                  <div className={`h-1 bg-gradient-to-r ${currentStrategy?.color}`} />
                  <CardContent className="p-6">
                    <div className="flex items-center justify-between mb-4">
                      <div className="flex items-center gap-3">
                        <Badge className="bg-violet-100 text-violet-700">Jogo #{idx + 1}</Badge>
                        <Badge variant="outline" className="border-amber-300 text-amber-700">
                          <Sparkles className="w-3 h-3 mr-1" />
                          Confiança: {game.confidence_score}%
                        </Badge>
                        {latestNumbers?.length ? (
                          <Badge variant="outline" className="border-emerald-300 text-emerald-700">
                            {countHits(game.numbers, latestNumbers)} acertos no último{" "}
                            {latestResult?.contest_number ? `#${latestResult.contest_number}` : ""}
                          </Badge>
                        ) : null}
                      </div>
                      <div className="flex gap-2">
                        <Button variant="ghost" size="icon" onClick={() => copyToClipboard(game.numbers)}>
                          <Copy className="w-4 h-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          title="Copiar para INJOLOCA"
                          onClick={() => copyForInjoloca(game.numbers)}
                        >
                          <Copy className="w-4 h-4 text-amber-500" />
                        </Button>
                        <Button variant="ghost" size="icon" onClick={() => onSaveGame(game)}>
                          <Save className="w-4 h-4" />
                        </Button>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {game.numbers.map((num, numIdx) => (
                        <NumberBall key={num} number={num} size="lg" selected delay={numIdx * 0.03} />
                      ))}
                    </div>
                  </CardContent>
                </Card>
              ))
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
