// How many levels of the example games get an answer within a time budget.
//   node tools/live/bench-solve.js [--dev | --lessons] [--ms 2000] [--sample N] [--jobs 2] [--game text] [--check] [--original] [--strategy a,b] [--workers 3] [--list] [--cpu]
// --check replays every answer in the original engine and searches small "impossible" levels with it.
// Only totals are printed for games outside the tuning list.
'use strict';
const fs = require('fs'), path = require('path');
const { fork } = require('child_process');
const corpus = require('./corpus.js');
const original = require('./original_program.js');
const LiveSolver = require('../../src/js/live/solver.js');
const fastFile = path.join(__dirname, '../../src/js/live/fast_engine.js');
const args = process.argv.slice(2);
const flag = n => args.includes('--' + n);
const value = (n, d) => { const i = args.indexOf('--' + n); return i < 0 ? d : args[i + 1]; };
const ms = +value('ms', 2000);
// --cpu counts the time this thread really ran instead of the clock on the wall:
// for when other programs are using the machine.
const clock = flag('cpu') ? () => { const c = process.threadCpuUsage(); return (c.user + c.system) / 1000; } : () => performance.now();
LiveSolver.setClock(clock);

function replay(g, level, r) {
	const ref = original.load(g.source), b = ref.program.board(level.width, level.height), S = ref.state.STRIDE_OBJ;
	const F = ref.program.F, m = ref.state.metadata;
	let x = 1;
	const seed = s => { x = (Math.imul(s, 0x9e3779b1) ^ 0x5bd1e995) | 1; };
	b.setRandom(() => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; });
	b.load(level.objects);
	let f = 0;
	const ticks = () => { let n = 0; while ((f & F.AGAIN) && n++ < 500) { f = b.turn(-1); if (f & F.WIN) return true; } return false; };
	if ('run_rules_on_level_start' in m) { seed(1); f = b.turn(-1); if (ticks()) return r.moves === ''; }
	for (const s of r.movesDetail) {
		seed(s.seed);
		if (s.dir === 5) {
			const c = s.x * level.height + s.y, right = s.button === 'right';
			for (const id of s.kind ? [{ press: ref.state.lmbID, drag: ref.state.dragID, release: ref.state.lmbupID }[s.kind]] : [right ? ref.state.rmbID : ref.state.lmbID, right ? ref.state.rmbupID : ref.state.lmbupID]) {
				if (id === undefined) continue;
				const before = new Int32Array(b.objects);
				b.objects[c * S + (id >> 5)] |= 1 << (id & 31);
				f = b.turn(5, c);
				if (f & F.WIN) return true;
				if (f & F.CANCEL) b.load(before);
				if (ticks()) return true;
			}
			continue;
		}
		f = b.turn(s.dir, s.button ? s.x * level.height + s.y : undefined);
		if (f & F.WIN || ticks()) return true;
	}
	return false;
}
// Plain exhaustive search by the original engine; null when it gives up.
function exhaust(g, level, budget) {
	const ref = original.load(g.source), p = ref.program, F = p.F, b = p.board(level.width, level.height), S = ref.state.STRIDE_OBJ;
	const t = Date.now();
	b.load(level.objects);
	if ('run_rules_on_level_start' in ref.state.metadata) b.move(-1);
	const start = new Int32Array(b.objects), seen = new Set([start.join()]), queue = [start];
	const ids = [ref.state.lmbID, ref.state.rmbID].filter(i => i !== undefined);
	const moves = p.inputs.concat(p.isRealtime ? [-1] : []);
	for (let q = 0; q < queue.length; q++) {
		if (Date.now() - t > budget) return null;
		const one = f => {
			if (f & F.WIN) return true;
			const k = b.objects.join();
			if (!(f & (F.RESTART | F.UNDO | F.GOTO | F.LINK | F.QUIT)) && !seen.has(k)) { seen.add(k); queue.push(new Int32Array(b.objects)); }
			return false;
		};
		for (const d of moves) { b.load(queue[q]); if (one(b.move(d))) return true; }
		for (const id of ids) for (let c = 0; c < level.width * level.height; c++) {
			b.load(queue[q]); b.objects[c * S + (id >> 5)] |= 1 << (id & 31);
			if (one(b.move(5, c))) return true;
		}
	}
	return false;
}

// The games people are taught with. Every level of these must be answered well inside the budget.
const ROOT = path.join(__dirname, '..', '..');
function lessonGames() {
	const out = [];
	for (const dir of ['workshop/games', 'drills/answers']) for (const f of fs.readdirSync(path.join(ROOT, dir))) if (f.endsWith('.txt')) out.push('../../' + dir + '/' + f);
	return out;
}
function runGame(name) {
	const source = corpus.read(name), t0 = clock();
	const g = original.load(source);
	if (!g) return [];
	g.source = source;
	const compiled = clock();
	let program = g.program, slow = true;
	if (!flag('original') && fs.existsSync(fastFile)) {
		const p = require(fastFile).compile(g.state);
		if (!p.unsupported) { program = p; slow = false; }
	}
	const compileMs = compiled - t0;
	const every = +value('every', 1), at = +value('at', 0);
	const workers = +value('workers', 1);
	const names = (value('strategy') || '').split(',').filter(Boolean);
	return g.levels.filter((l, i) => i % every === at % every).map(level => {
		let r, took = 0;
		try {
			// With --workers 3: what three workers would answer, each with its own processor.
			for (let k = 0; k < workers; k++) {
				const t = clock();
				const s = LiveSolver.start(program, level, { state: g.state, engine: slow ? null : require(fastFile), strategy: names.length ? names : undefined, part: workers > 1 ? { index: k, of: workers } : undefined });
				while (clock() - t < ms) { if (s.step(Math.min(50, ms - (clock() - t))) || s.result().status === 'won') break; }
				const q = s.result(), used = clock() - t;
				if (!r || (q.status !== 'unknown' && (r.status === 'unknown' || used < took))) { r = q; took = used; }
				if (r.status === 'impossible') break;
			}
		} catch (e) { r = { status: 'unknown', reason: 'error: ' + e.message, moves: '' }; }
		const out = { name, level: level.index, size: level.width + 'x' + level.height, status: r.status, reason: r.reason, moves: r.moves, positions: r.positions, luck: r.luck, shortest: r.shortest, ms: took, compileMs, slow };
		if (flag('check')) {
			if (r.status === 'won') out.wrong = !replay(g, level, r);
			if (r.status === 'impossible') { const e = exhaust(g, level, 3000); out.wrong = e === true; out.checked = e !== null; }
		}
		return out;
	});
}

if (process.send) {
	process.on('message', name => { let out; try { out = runGame(name); } catch (e) { out = [{ name, status: 'unknown', reason: 'crash: ' + e.message }]; } process.send(out); });
} else {
	const dev = new Set(corpus.devGames());
	let games = flag('lessons') ? lessonGames() : flag('dev') ? [...dev] : corpus.allGames();
	if (value('game')) games = games.filter(g => g.includes(value('game')));
	if (value('sample')) { const n = +value('sample'); games = games.filter((g, i) => i % Math.ceil(games.length / n) === 0); }
	const all = [], waiting = games.slice();
	const jobs = Math.min(+value('jobs', 1), games.length);
	let live = 0;
	const report = () => {
		const n = all.length, by = f => { const m = {}; all.forEach(r => { const k = f(r); m[k] = (m[k] || 0) + 1; }); return m; };
		const answered = r => r.status !== 'unknown';
		if (flag('lessons') || games.every(g => dev.has(g))) {
			for (const g of games) {
				const rs = all.filter(r => r.name === g), bad = rs.filter(r => !answered(r));
				if (rs.length && (bad.length || flag('list'))) console.log(g.padEnd(40), `${rs.length - bad.length}/${rs.length}`, rs[0].slow ? '(original engine)' : '', bad.slice(0, 12).map(r => `${r.level}:${r.size}:${r.reason}:${r.positions}`).join(' '));
			}
			for (const r of all) if (r.wrong) console.log('WRONG', r.name, r.level, r.status, r.reason, r.moves);
		}
		console.log('status', by(r => r.status), 'reasons', by(r => r.reason && r.reason.replace(/:.*/, '') || 'won' + (r.luck ? ' with luck' : '')));
		console.log(`answered ${all.filter(answered).length} of ${n}: ${(100 * all.filter(answered).length / n).toFixed(1)}% within ${ms} ms${flag('cpu') ? ' of processor time' : ''}; counting compile time ${(100 * all.filter(r => answered(r) && r.ms + r.compileMs <= ms).length / n).toFixed(1)}%`);
		if (flag('check')) console.log('wrong answers', all.filter(r => r.wrong).length, ' impossible answers confirmed by exhaustive search', all.filter(r => r.checked).length);
		if (flag('lessons')) {
			const slowest = all.reduce((a, b) => (b.ms > a.ms ? b : a));
			console.log(`slowest: ${slowest.name} level ${slowest.level}, ${slowest.ms.toFixed(0)} ms`);
			if (!all.every(answered) || slowest.ms > ms / 2 || all.some(r => r.wrong)) { console.log('FAILED: every level of these games should be answered in half the budget'); process.exitCode = 1; }
		}
		if (value('out')) fs.writeFileSync(value('out'), JSON.stringify(all));
	};
	for (let i = 0; i < jobs; i++) {
		const c = fork(__filename, args);
		live++;
		const next = () => { if (waiting.length) c.send(waiting.shift()); else { c.disconnect(); if (!--live) report(); } };
		c.on('message', rs => { all.push(...rs); next(); });
		next();
	}
}
