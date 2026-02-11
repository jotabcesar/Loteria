import { buildProfile } from '../src/lib/lotteryEngine.js';
import { generateTriangularGames } from '../src/lib/triangularEngine.js';

function makeFakeHistory(count = 200) {
  const history = [];
  for (let i = 0; i < count; i++) {
    const draw = [];
    while (draw.length < 50) {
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

    const res = generateTriangularGames(profile, history, { nGames: 1, fast: true });
    console.log('triangular output type:', Array.isArray(res));
    console.log('length:', res.length);
    res.forEach((entry, i) => {
      console.log(i, entry.group, 'numbers.length=', entry.numbers.length);
    });
  } catch (err) {
    console.error('Error during triangular test:', err);
    process.exitCode = 1;
  }
})();
