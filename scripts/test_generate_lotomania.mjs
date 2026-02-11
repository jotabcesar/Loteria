import { buildProfile, generateOptimizedGames } from '../src/lib/lotteryEngine.js';

function makeFakeHistory(count = 200) {
  const history = [];
  for (let i = 0; i < count; i++) {
    const draw = [];
    while (draw.length < 20) {
      const n = Math.floor(Math.random() * 100); // 0..99
      if (!draw.includes(n)) draw.push(n);
    }
    draw.sort((a, b) => a - b);
    history.push(draw);
  }
  return history;
}

(async () => {
  try {
    const history = makeFakeHistory(200);
    const profile = buildProfile('lotomania', history, { window: 500, preferDraw: true });

    console.log('Profile cfg:', profile.cfg);

    const t0 = Date.now();
    const games = generateOptimizedGames(profile, { nGames: 3 });
    const t1 = Date.now();

    console.log(`Generated ${games.length} games in ${t1 - t0} ms`);
    games.forEach((g, i) => console.log(i + 1, g.join(', ')));
  } catch (err) {
    console.error('Error during test:', err);
    process.exitCode = 1;
  }
})();
