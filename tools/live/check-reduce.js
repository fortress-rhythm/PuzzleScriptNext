// The solver plays a reduced game: rules that can't matter are left out, and
// objects that nothing tells apart count as one. This plays random moves in the
// full game on the original engine and in the reduced one side by side, and
// checks after every move that they agree on all that counts.
//   node tools/live/check-reduce.js [--dev] [--moves 40] [--levels 3] [--game text]
'use strict';
const path = require('path'), root = path.join(__dirname, '../../');
const corpus = require('./corpus.js'), { load } = require('./original_program.js');
const FastEngine = require(root + 'src/js/live/fast_engine.js'), LiveSolver = require(root + 'src/js/live/solver.js');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };
const moves = +arg('moves', 40), perGame = +arg('levels', 3), only = arg('game', '');
const F = { WIN: 2, AGAIN: 4, LEAVES: 16 | 64 | 128 | 256 | 512, LOOPED: 2048 };
let x = 12345; const rnd = n => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) % n; };
const tally = { compared: 0, levels: 0, reduced: 0, random: 0, notExact: 0, wrong: 0, notExactDiffers: 0 };
let games = process.argv.includes('--dev') ? corpus.devGames() : corpus.allGames();
for (const f of games) {
	if (only && !f.includes(only)) continue;
	let g; try { g = load(corpus.read(f)); } catch (e) { continue; }
	if (!g || !g.levels.length) continue;
	for (let k = 0; k < perGame && k < g.levels.length; k++) {
		const level = g.levels[Math.floor(k * g.levels.length / Math.min(perGame, g.levels.length))];
		if (level.width * level.height > 3000) continue;
		const job = LiveSolver.start(g.program, level, { state: g.state, engine: FastEngine, maxMB: 16, strategy: 'breadth' });
		if (!job.start || !job.searches) continue;
		tally.levels++;
		if (job.info.alike.length || job.info.used.length < job.g.rules.length) tally.reduced++;
		const S = job.g.S, full = g.program.board(level.width, level.height), small = job.board;
		let draws = 0; full.setRandom(() => { draws++; return 0.5; }); small.setRandom(() => { draws++; return 0.5; });
		const seen = o => { const a = o.map((v, i) => v & job.info.matter[i % S]); if (job.normal) job.normal(a); return a; };
		let a = new Int32Array(job.first), b = new Int32Array(job.start), bad = null;
		for (let m = 0; m < moves; m++) {
			const input = job.inputs[rnd(job.inputs.length)];
			if (input.kind && input.kind !== 'press') continue;
			full.load(a); small.load(b); draws = 0;
			job.held = 0; const f1 = job.play(full, input);
			job.held = 0; const f2 = job.play(small, input);
			if (draws) { tally.random++; break; }
			if ((f1 | f2) & F.LOOPED) break;
			tally.compared++;
			const mask = F.WIN | F.LEAVES;
			if ((f1 & mask) !== (f2 & mask)) { bad = 'flags ' + (f1 & mask) + ' ' + (f2 & mask); }
			else if (!(f1 & mask)) {
				const p = seen(new Int32Array(full.objects)), q = seen(new Int32Array(small.objects));
				for (let i = 0; i < p.length && !bad; i++) if (p[i] !== q[i]) bad = 'cell ' + Math.floor(i / S);
			}
			if (bad) {
				if (job.info.exact) { tally.wrong++; console.log('DIFFERS', only || process.argv.includes('--dev') ? f + ' level ' + level.index : '(a game)', 'move', m, bad); }
				else tally.notExactDiffers++;
				break;
			}
			if (f1 & mask) break;
			a = new Int32Array(full.objects); b = new Int32Array(small.objects); if (job.normal) job.normal(b);
		}
	}
}
console.log(tally);
process.exit(tally.wrong ? 1 : 0);
