// src/api/lotteryHistory.js
// Historico online via API publica da CAIXA (servicebus2)
//
// Nota importante: o proxy do Vite (/caixa/...) so existe no modo DEV (web).
// Em builds nativos (APK) e no Tauri (.exe), precisamos usar URL absoluta.

const REMOTE_BASE = "https://servicebus2.caixa.gov.br/portaldeloterias/api";
const DEV_PROXY_BASE = "/caixa/portaldeloterias/api";

function isTauriEnv() {
  return (
    typeof window !== "undefined" &&
    (window.__TAURI__ || window.__TAURI_INTERNALS__ || window.__TAURI_METADATA__)
  );
}

async function resolveBaseUrl() {
  if (isTauriEnv()) return REMOTE_BASE;

  // Prefer Capacitor platform detection over window globals (more robust in Android builds).
  try {
    const { Capacitor } = await import("@capacitor/core");
    const platform = Capacitor.getPlatform?.() || "web";
    if (platform !== "web") return REMOTE_BASE;
  } catch {
    // ignore
  }

  return import.meta.env.DEV ? DEV_PROXY_BASE : REMOTE_BASE;
}

function normalizeNumbers(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    const nums = raw.map((n) => Number(n)).filter((n) => !Number.isNaN(n));
    if (!nums.length) return nums;
    const max = Math.max(...nums);
    const min = Math.min(...nums);
    // Detect 1..100 encoding and normalize to 0..99
    if (max === 100 && min >= 1) {
      return nums.map((n) => Number(n) - 1);
    }
    return nums;
  }
  if (typeof raw === "string") {
    const nums = raw
      .split(/[^0-9]+/)
      .filter(Boolean)
      .map((n) => Number(n))
      .filter((n) => !Number.isNaN(n));
    if (!nums.length) return nums;
    const max = Math.max(...nums);
    const min = Math.min(...nums);
    if (max === 100 && min >= 1) return nums.map((n) => n - 1);
    return nums;
  }
  return [];
}

function mapLotteryName(lotteryType) {
  if (lotteryType === "lotofacil") return "lotofacil";
  if (lotteryType === "lotomania") return "lotomania";
  return lotteryType;
}

function mapResult(item) {
  const numbers = normalizeNumbers(
    item.listaDezenas ||
      item.dezenas ||
      item.numeros ||
      item.resultado ||
      item.numero ||
      item.numero_sorteado
  );

  const faixa1 = Array.isArray(item.listaRateioPremio)
    ? item.listaRateioPremio.find((f) => Number(f?.faixa) === 1)
    : null;

  return {
    contest_number: Number(item.numero || item.numeroConcurso || item.nConcurso || item.concurso),
    draw_date: item.dataApuracao || item.data || item.data_concurso || item.data_concurso_str,
    numbers,
    prize_main: Number(
      faixa1?.valorPremio ??
        item.valorTotalPremioFaixaUm ??
        item.valorPremio ??
        item.valorPremioPrincipal ??
        item.premio ??
        0
    ),
    winners_main: Number(
      faixa1?.numeroDeGanhadores ??
        item.numeroDeGanhadores ??
        item.quantidadeGanhadores ??
        item.ganhadores ??
        0
    ),
  };
}

async function fetchJson(url) {
  if (isTauriEnv()) {
    const { invoke } = await import("@tauri-apps/api/core");
    const text = await invoke("fetch_url", { url });
    return JSON.parse(text);
  }

  // CapacitorHttp (Android/iOS) bypasses CORS, which is required for this API.
  try {
    const { Capacitor, CapacitorHttp } = await import("@capacitor/core");
    const platform = Capacitor.getPlatform?.() || "web";

    if (platform !== "web") {
      const resp = await CapacitorHttp.request({
        method: "GET",
        url,
        responseType: "json",
        headers: {
          Accept: "application/json",
          "User-Agent": "SankaDaSorte/0.1.0",
        },
      });

      if (resp.status < 200 || resp.status >= 300) {
        throw new Error(`Falha ao baixar histórico (HTTP ${resp.status})`);
      }

      if (typeof resp.data === "string") {
        try {
          return JSON.parse(resp.data);
        } catch {
          throw new Error("Resposta inválida da API da CAIXA");
        }
      }

      return resp.data;
    }
  } catch {
    // ignore and fall back to fetch()
  }

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Falha ao baixar histórico (${res.status})`);
  }
  return res.json();
}

export async function fetchLatestOnline(lotteryType) {
  const name = mapLotteryName(lotteryType);
  const baseUrl = await resolveBaseUrl();
  const data = await fetchJson(`${baseUrl}/${encodeURIComponent(name)}`);
  return mapResult(data);
}

export async function fetchHistoryOnline(lotteryType, options = 50) {
  const opts = typeof options === "number" ? { count: options } : (options || {});
  const count = opts.count ?? 50;
  const wantAll = count === "all";
  const concurrency = Math.max(1, Number(opts.concurrency ?? 6));
  const retries = Math.max(0, Number(opts.retries ?? 1));
  const collect = opts.collect !== false;
  const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
  const onBatch = typeof opts.onBatch === "function" ? opts.onBatch : null;
  const existingSet =
    opts.existingContests instanceof Set
      ? opts.existingContests
      : new Set(opts.existingContests || []);

  const name = mapLotteryName(lotteryType);
  const baseUrl = await resolveBaseUrl();
  const latestUrl = `${baseUrl}/${encodeURIComponent(name)}`;

  const delay = (ms) => new Promise((r) => setTimeout(r, ms));

  const fetchJsonWithRetry = async (url) => {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await fetchJson(url);
      } catch (err) {
        lastErr = err;
        if (attempt < retries) await delay(250 * (attempt + 1));
      }
    }
    throw lastErr || new Error("Falha na requisição");
  };

  const fetchContest = async (num) => {
    try {
      const data = await fetchJsonWithRetry(`${baseUrl}/${encodeURIComponent(name)}/${num}`);
      const mapped = mapResult(data);
      if (!mapped?.contest_number || !mapped?.numbers?.length) return null;
      return mapped;
    } catch {
      return null;
    }
  };

  const latest = await fetchJsonWithRetry(latestUrl);
  const latestMapped = mapResult(latest);

  if (!latestMapped.contest_number) {
    throw new Error("Resposta inválida da API da CAIXA");
  }

  const latestNum = latestMapped.contest_number;
  const results = [];

  let done = 0;
  const includeLatest = !existingSet.has(latestNum);
  if (includeLatest) {
    if (collect) results.push(latestMapped);
    done += 1;
    await onBatch?.([latestMapped]);
  }

  const start = wantAll ? 1 : Math.max(1, latestNum - (count - 1));
  const nums = [];
  for (let n = latestNum - 1; n >= start; n--) {
    if (!existingSet.has(n)) nums.push(n);
  }

  const total = nums.length + (includeLatest ? 1 : 0);
  onProgress?.({ done, total, latest: latestNum });

  for (let i = 0; i < nums.length; i += concurrency) {
    const batch = nums.slice(i, i + concurrency);
    const batchResults = await Promise.allSettled(batch.map((num) => fetchContest(num)));

    const mapped = [];
    for (const r of batchResults) {
      if (r.status === "fulfilled" && r.value?.contest_number && r.value?.numbers?.length) {
        mapped.push(r.value);
      }
    }

    if (mapped.length) {
      if (collect) results.push(...mapped);
      await onBatch?.(mapped);
    }

    done += batch.length;
    onProgress?.({ done, total, latest: latestNum });
  }

  if (!collect) return [];

  const unique = new Map();
  for (const r of results) {
    if (r?.contest_number && r?.numbers?.length) unique.set(r.contest_number, r);
  }
  return Array.from(unique.values()).sort((a, b) => b.contest_number - a.contest_number);
}
