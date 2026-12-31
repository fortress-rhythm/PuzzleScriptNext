// Looks for the worst mistake the solver can make: calling a level impossible that can be won.
//   node tools/live/check-impossible.js [--minutes 5 | --cases 2000] [--seed 1] [--solver file] [--kind made|used|shortcuts|lucky|proofs|small|dev] [--save dir]
//   node tools/live/check-impossible.js --files a.txt b.txt ...      only the levels of these games
//   Every run first checks the games in impossible-cases/: each once got a wrong answer from some version.
//   node tools/live/check-impossible.js --one-key [--minutes 2]      boards without a player: does every key do the same?
//   node tools/live/check-impossible.js --certain [--minutes 2]      only whether a level can be called impossible for certain: the worker's own
//                                                                    look at every position ('why'), which decides if the panel adds "(seemingly)"
//   node tools/live/check-impossible.js --self-test                  puts known mistakes into the solver, one at a time: is each found? [--fault text] [--quick: by the saved games alone]
//
// It makes many small levels: made-up games with random rules, small hand-written games, and
// random boards, cut-outs and changed pieces of the dev games' own levels. Each is searched
// completely with the ORIGINAL engine, and that search shares no code with solver.js. Then:
//   - 'impossible' is wrong if the original engine can win;
//   - 'won' is wrong if the original engine, having tried everything, can't;
//   - 'shortest' is wrong if the original engine has a shorter way;
//   - the solver is also asked about positions further into the level, and its test for lost
//     positions (job.lost), if it has one, is put to every position that can still be won.
// A level too big to search completely proves only what was found: a win still counts.
// Exit code 1 when anything is wrong. Never opens or names a game that is not on the dev list.
'use strict';
const fs = require('fs'), path = require('path');
const corpus = require('./corpus.js'), original = require('./original_program.js');
const root = path.join(__dirname, '../../');
const FastEngine = require(root + 'src/js/live/fast_engine.js');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };
const flag = n => process.argv.includes('--' + n);
const F = { WIN: 2, AGAIN: 4, CANCEL: 8, RESTART: 16, CHECKPOINT: 32, UNDO: 64, GOTO: 128, LINK: 256, QUIT: 512, LOOPED: 2048 };
const LEAVES = F.RESTART | F.UNDO | F.GOTO | F.LINK | F.QUIT;
const MOST = +arg('positions', 1500), REF_MS = +arg('ref-ms', 1500), SOLVE_MS = +arg('solve-ms', 400);

let seed = 1;
const next = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const rnd = n => Math.floor(next() * n), pick = a => a[rnd(a.length)], chance = p => next() < p;

// ---- the reference: everything that can happen, by the original engine ----------------
// split: the mouse button may be held down while other things happen.
// Returns won: fewest moves or -1; full: was everything tried; boards, and which can still be won.
function explore(g, level, split) {
	const { program: p, state } = g, m = state.metadata, S = state.STRIDE_OBJ, h = level.height, w = level.width, cells = w * h;
	const b = p.board(w, h), t0 = Date.now();
	let script = [], used = 0;
	b.setRandom(() => { const v = used < script.length ? script[used] : 0; used++; return (v + 0.5) / 12; });
	const id = { left: 'mouse_left' in m ? state.lmbID : undefined, right: 'mouse_right' in m ? state.rmbID : undefined, up: 'mouse_up' in m ? state.lmbupID : undefined, rup: 'mouse_rup' in m ? state.rmbupID : undefined, drag: 'mouse_drag' in m ? state.dragID : undefined };
	const out = { won: -1, full: true, boards: [], alive: null, flags: 0, plain: true };
	const parts = split && (id.up !== undefined || id.drag !== undefined) && id.left !== undefined;
	const seen = new Map(), held = [], depth = [], before = [], wins = [];
	const add = (o, hold, d, from) => {
		const k = hold + ':' + o.join();
		let n = seen.get(k);
		if (n === undefined) { n = out.boards.length; seen.set(k, n); out.boards.push(new Int32Array(o)); held.push(hold); depth.push(d); before.push([]); }
		if (from >= 0) before[n].push(from);
	};
	// A rule may switch the clock on (runtime_metadata_twiddling): from then on time passes by itself.
	const canClock = 'runtime_metadata_twiddling' in m && !p.isRealtime;
	let clock = false;
	const look = f => { if (canClock) { const v = state.metadata.realtime_interval; if (v !== undefined) clock = +v > 0; } return f; };
	const ticks = f => { look(f); let all = f, n = 0; while ((f & F.AGAIN) && !(all & (F.WIN | LEAVES))) { if (n++ > 500) return all | F.LOOPED; f = look(b.turn(-1)); all |= f; } return all; };
	const key = (d, c) => { const f = b.turn(d, c); return f & F.WIN ? f : ticks(f); };
	// a mouse event: its object is put down, then a turn is played
	const mouse = (object, c) => {
		if (object === undefined) return 0;
		const was = new Int32Array(b.objects);
		b.objects[c * S + (object >> 5)] |= 1 << (object & 31);
		const f = b.turn(5, c);
		if (f & (F.CANCEL | LEAVES)) b.load(was);
		return f & F.WIN ? f : ticks(f);
	};
	const both = (one, two, c) => { const f = mouse(one, c); return f & (F.WIN | LEAVES) ? f : f | mouse(two, c); };
	// The start-up turn, from the level or, after R, from a checkpoint. Every outcome of its draws is a start.
	const startUp = 'run_rules_on_level_start' in m, checkpoints = new Map();
	// calls play() once for every outcome of the draws it makes
	const outcomes = play => {
		script = [];
		for (let tries = 0; ; tries++) {
			used = 0;
			play();
			if (!used) return;
			if (used > 2 || tries > 200) { out.full = false; return; }
			while (script.length < used) script.push(0);
			script.length = used;
			let i = used - 1;
			while (i >= 0 && ++script[i] === 12) script[i--] = 0;
			if (i < 0) return;
		}
	};
	const begin = (from, d, node) => outcomes(() => {
		b.load(from); clock = false;
		let f = look(b.turn(-1)), all = f, n = 0;
		while ((f & F.AGAIN) && n++ < 500) { f = look(b.turn(-1)); all |= f; if (f & F.WIN) { if (out.won < 0) out.won = d; if (node >= 0) wins.push(node); return; } }
		if (all & (LEAVES | F.LOOPED)) out.full = false;
		add(b.objects, clock ? -1 : 0, d, node);
	});
	if (startUp) {
		out.plain = false;
		begin(level.objects, 0, -1);
		if (out.won === 0) { out.alive = [1]; out.boards = [new Int32Array(b.objects)]; return out; }
	} else add(level.objects, 0, 0, -1);
	const keys = p.inputs.concat(p.isRealtime ? [-1] : []);
	for (let q = 0; q < out.boards.length; q++) {
		if (out.boards.length > MOST || Date.now() - t0 > REF_MS) { out.full = false; break; }
		const from = out.boards[q], hold = held[q], plays = keys.map(d => [() => key(d), hold]);
		if (hold === -1) plays.push([() => key(-1), hold]);
		for (let c = 0; c < cells; c++) {
			if (id.left !== undefined) {
				if (!parts) plays.push([() => both(id.left, id.up, c), 0]);
				else if (!hold || id.up === undefined) plays.push([() => mouse(id.left, c), c + 1]);
			}
			if (id.right !== undefined) plays.push([() => both(id.right, id.rup, c), hold]);
			// letting go counts even where pressing does nothing
			if (id.left === undefined && id.up !== undefined) plays.push([() => mouse(id.up, c), hold]);
			if (id.right === undefined && id.rup !== undefined) plays.push([() => mouse(id.rup, c), hold]);
			if (m.mouse_clicks) { if (id.left === undefined) plays.push([() => key(6, c), hold]); if (id.right === undefined) plays.push([() => key(7, c), hold]); }
		}
		if (parts && hold) {
			const c = hold - 1, y = c % h;
			if (id.up !== undefined) plays.push([() => mouse(id.up, c), 0]);
			if (id.drag !== undefined) for (const n of [y > 0 ? c - 1 : -1, y < h - 1 ? c + 1 : -1, c - h, c + h]) if (n >= 0 && n < cells) plays.push([() => mouse(id.drag, n), n + 1]);
		}
		for (const [play, hold2] of plays) {
			outcomes(() => {
				b.load(from); clock = hold === -1;
				const f = play();
				out.flags |= f;
				if (f & F.LOOPED) out.full = false;
				if (f & F.WIN) { wins.push(q); if (out.won < 0) out.won = depth[q] + 1; return; }
				if (f & (F.GOTO | F.LINK)) { out.full = false; return; }       // play goes on in another level
				if (f & LEAVES) return;                                      // restart and undo go back to where one has been
				add(b.objects, canClock ? (clock ? -1 : 0) : hold2, depth[q] + 1, q);
				// R goes back to the checkpoint and plays the start-up turn from there.
				if (startUp && (f & F.CHECKPOINT) && !('norestart' in m)) { const k = b.objects.join(); if (!checkpoints.has(k)) checkpoints.set(k, [new Int32Array(b.objects), depth[q] + 2, seen.get((canClock && clock ? -1 : canClock ? 0 : hold2) + ':' + k)]); }
			});
		}
		for (const [k, c] of checkpoints) if (c) { checkpoints.set(k, null); begin(...c); }
	}
	const alive = out.alive = new Uint8Array(out.boards.length), stack = [];
	for (const n of wins) if (!alive[n]) { alive[n] = 1; stack.push(n); }
	while (stack.length) for (const n of before[stack.pop()]) if (!alive[n]) { alive[n] = 1; stack.push(n); }
	return out;
}

// A click can leave two things on one layer, which nobody can draw: such a board is no level.
function drawable(g, o) {
	const S = g.state.STRIDE_OBJ;
	for (const lm of g.state.layerMasks) { const m = lm.data || lm; for (let i = 0; i < o.length; i += S) { let n = 0; for (let q = 0; q < S; q++) for (let v = o[i + q] & m[q]; v; v &= v - 1) n++; if (n > 1) return false; } }
	return true;
}

// ---- one level put to the solver --------------------------------------------------------
const fresh = () => ({ games: 0, rejected: 0, unsupported: 0, threw: 0, levels: 0, settled: 0, impossible: 0, winnable: 0, claims: 0, confirmed: 0, unsettledClaims: 0, shortest: 0, deeper: 0, lostAsked: 0, lostTrue: 0 });
let tally = fresh(), proofs = {}, failures = [], threwWith = '';
const count = (k, ok) => { const t = proofs[k] || (proofs[k] = [0, 0]); t[0]++; if (ok) t[1]++; };
function ask(LiveSolver, g, program, level) {
	const job = LiveSolver.start(program, level, { state: g.state, engine: FastEngine, maxMB: 48 });
	let hits = 0;
	const real = job.lost;
	if (real) job.lost = o => { const v = real(o); if (v) hits++; return v; };
	const t = Date.now();
	// Looks at the first answer too, as the editor shows it while the search goes on.
	let early = null;
	for (let ms = 0.2; !job.step(ms) && Date.now() - t < SOLVE_MS; ms = Math.min(20, ms * 1.3)) if (!early && job.best) early = job.result();
	const r = job.result(), i = job.info || {}, how = [];
	if (r.status === 'impossible') {
		how.push(r.reason);
		if (r.reason === 'all-positions-tried') {
			if (hits) how.push('+ too few pieces left');
			if (i.waste && i.waste.some(v => v)) how.push('+ leftover marks ignored');
			if (i.alike && i.alike.length) how.push('+ look-alikes joined');
			if (i.used && i.used.length < i.live.length) how.push('+ rules without effect dropped');
			if (job.hasMouse && job.listInputs && job.listInputs(job.g, level.width * level.height).length > job.inputs.length) how.push('+ clicks left out');
			if (job.second) how.push('+ second look without shortcuts');
			if ((job.searches || []).some(s => s.pool)) how.push('+ turns shared between searches');
			if (job.playerless && job.start && job.playerless(job.start)) how.push('+ one key, no player');
			if ((job.searches || []).some(s => s.done && s.end === 'all' && s.guided)) how.push('+ finished by a guided search');
			if (how.length === 1) how.push('+ nothing but trying all');
		}
	}
	return { r, early, job, real, how };
}
// What the worker says when it is told that a level can't be won, whether that is so or not: it must see through it.
let worker = null, sent = null, ids = 0;
const sure = { asked: 0, proved: 0, impossible: 0, found: 0, winnable: 0 };
function certain(g, level, e, wrong) {
	if (!g.source) return null;
	worker = worker || require('./worker-path.js').makeWorker();
	if (sent !== g.source) { sent = g.source; ids++; worker.out.length = 0; worker.post({ type: 'game', id: ids, source: sent, rules: 'r' + ids }); }
	worker.out.length = 0;
	const reason = ['all-positions-tried', 'too-few-targets', 'needed-object-missing'][sure.asked++ % 3];
	worker.post({ type: 'insight', id: ids, key: 'k', what: 'why', level: { width: level.width, height: level.height, objects: level.objects }, result: { status: 'impossible', reason } });
	const m = worker.out.find(x => x.type === 'insight');
	if (!m || m.failed) return wrong('failed', String(m && m.failed));
	if (e.won < 0 && e.full) sure.impossible++;
	if (e.won >= 0) sure.winnable++;
	if (m.proved) sure.proved++;
	if (m.won) sure.found++;
	if (m.proved && e.won >= 0) return wrong('certain', `called it certain, won in ${e.won}`);
	if (m.proved && (e.flags & (F.GOTO | F.LINK))) return wrong('certain', 'called it certain, but a rule leads to another level');
	if (m.won && e.won < 0 && e.full) return wrong('found', `found a way (${m.won.moves}) where there is none`);
	if (m.won && e.won >= 0 && e.plain && m.won.moves.length !== e.won) return wrong('found', `${m.won.moves.length} moves, but the shortest is ${e.won}`);
	return null;
}
// Returns null or what is wrong. asked: how many positions further on are tried as levels of their own.
function check(LiveSolver, g, program, level, asked, quiet) {
	const first = ask(LiveSolver, g, program, level), { r } = first, no = r.status === 'impossible';
	const wrong = (kind, text, board) => ({ kind, text, board });
	if (flag('certain')) return certain(g, level, explore(g, level, 'mouse_drag' in g.state.metadata), wrong);
	const m = g.state.metadata, split = 'mouse_drag' in m, e = explore(g, level, split), settled = e.won >= 0 || e.full;
	if (!quiet) {
		tally.levels++;
		if (settled) { tally.settled++; if (e.won < 0) tally.impossible++; else tally.winnable++; }
		if (no) { tally.claims++; if (settled && e.won < 0) tally.confirmed++; else if (!settled) tally.unsettledClaims++; for (const k of first.how) count(k, settled && e.won < 0); }
	}
	if (no && e.won >= 0) return wrong('impossible', `said impossible (${first.how.join(' ')}), won in ${e.won}`);
	// Going to another level may be the way on: no reason to say that this one can't be won.
	if (no && (e.flags & (F.GOTO | F.LINK))) return wrong('leaves', `said impossible (${first.how.join(' ')}), but a rule leads to another level`);
	if (r.status === 'won' && e.full && e.won < 0) return wrong('won', `said won (${r.moves}), but nothing wins`);
	for (const a of [first.early, r]) if (a && a.status === 'won' && a.shortest && e.won >= 0) { if (!quiet) tally.shortest++; if (a.movesDetail.length > e.won) return wrong('shortest', `said ${a.movesDetail.length} moves (${a.moves}) is the shortest, but ${e.won} do`); }
	// With a release event, the button may stay down while keys are pressed or time passes.
	if (no && !split && 'mouse_up' in m) { const e2 = explore(g, level, true); if (e2.won >= 0) return wrong('held', `said impossible (${first.how.join(' ')}), won in ${e2.won} by holding the button down meanwhile`); }
	if (!e.plain || split) return null;
	// The test for lost positions, on all that can still be won.
	const { job, real } = first;
	if (real && job.start && job.info && !job.second) {
		const S = job.g.S, matter = job.info.matter;
		for (let n = 0; n < e.boards.length; n++) {
			if (!e.alive[n] && n % 5) continue;
			const o = e.boards[n].map((v, i) => v & matter[i % S]);
			if (job.normal) job.normal(o);
			const lost = real(o);
			if (!quiet) { if (e.alive[n]) tally.lostAsked++; if (lost) tally.lostTrue++; }
			if (lost && e.alive[n]) return wrong('lost', 'a position that can be won is called lost', Array.from(e.boards[n]));
		}
	}
	// Positions further on as levels of their own: first some that can still be won.
	const live = [], dead = [];
	for (let n = 1; n < e.boards.length; n++) if (drawable(g, e.boards[n])) (e.alive[n] ? live : dead).push(n);
	for (let k = 0; k < asked; k++) {
		const from = k % 3 < 2 && live.length ? live : e.full && dead.length ? dead : live;
		if (!from.length) break;
		const n = from[(k * 7919 + 13) % from.length], a = ask(LiveSolver, g, program, { width: level.width, height: level.height, objects: e.boards[n] });
		const nope = a.r.status === 'impossible', gone = !e.alive[n] && e.full, board = Array.from(e.boards[n]);
		if (!quiet) { tally.deeper++; if (nope) { tally.claims++; if (gone) tally.confirmed++; for (const x of a.how) count(x, gone); } }
		if (nope && e.alive[n]) return wrong('impossible', `said impossible (${a.how.join(' ')}) of a position further on that can be won`, board);
		if (a.r.status === 'won' && gone) return wrong('won', `said won (${a.r.moves}) of a position further on that can't be`, board);
	}
	return null;
}

// ---- made-up games ------------------------------------------------------------------------
const PIECES = ['Player', 'Hero', 'Wall', 'A', 'B', 'C'], FLOORS = ['T', 'U'], MARKS = ['M', 'N'], HANDS = ['Tap', 'Lift', 'Pull'];
const NAMES = ['Background', ...PIECES, ...FLOORS, ...MARKS, ...HANDS], LETTERS = '.phwabctumnxyz';
const COLOURS = ['Black', 'White', 'Orange', 'Brown', 'Red', 'Blue', 'Pink', 'Green', 'Yellow', 'Gray', 'Purple', 'DarkBlue', 'DarkRed', 'DarkGreen'];
const bar = n => `\n${'='.repeat(8)}\n${n}\n${'='.repeat(8)}\n`;
function text(s, rows) {
	return ['title made', ...s.meta, bar('OBJECTS'), ...NAMES.map((o, i) => `${o} ${LETTERS[i]}\n${COLOURS[i]}\n`), bar('LEGEND'), 'You = Player or Hero', 'Piece = A or B', 'Loose = A or B or C', 'Spot = T or U', ...(rows ? rows.legend : []),
		bar('SOUNDS'), bar('COLLISIONLAYERS'), 'Background', ...s.layers, bar('RULES'), ...s.rules, bar('WINCONDITIONS'), ...s.wins, bar('LEVELS'), ...(rows ? rows.lines : ['wwwww', 'wp.aw', 'wwwww']), ''].join('\n');
}
const layersFor = (own, tap) => [FLOORS.join(', '), PIECES.filter(p => !own || p !== 'C').join(', ') + (tap === 1 ? ', Tap' : ''), ...(own ? ['C'] : []), MARKS.join(', ') + (tap === 2 ? ', Tap' : ''), HANDS.filter(h => !tap || h !== 'Tap').join(', ')];
function madeUp() {
	const mouse = chance(0.3), meta = [];
	if (mouse) meta.push(...pick(['mouse_left Tap', 'mouse_left Tap', 'mouse_left Tap|mouse_up Lift', 'mouse_right Tap', 'mouse_left Tap|mouse_drag Pull|mouse_up Lift', 'mouse_left ' + pick(['A', 'T', 'M']), 'mouse_left Tap|mouse_right Pull', 'mouse_clicks']).split('|'));
	if (chance(0.4)) meta.push('noaction');
	if (chance(0.1)) meta.push('realtime_interval 0.5');
	if (chance(0.1)) meta.push('run_rules_on_level_start');
	if (chance(0.08)) meta.push('require_player_movement');
	const layers = layersFor(chance(0.3), chance(0.3) ? pick([1, 2]) : 0), layerOf = {};
	layers.forEach((l, i) => l.split(', ').forEach(o => { layerOf[o] = i; }));
	Object.assign(layerOf, { You: layerOf.Player, Piece: layerOf.A, Spot: layerOf.T });
	const things = ['A', 'A', 'B', 'B', 'C', 'T', 'U', 'M', 'M', 'N', 'You', 'Player', 'Piece', 'Spot'].concat(mouse ? ['Tap', 'Tap', 'Tap', 'Lift'] : []);
	const solid = ['A', 'B', 'C', 'T', 'U', 'M', 'N'];
	const like = o => pick(solid.concat('Player').filter(x => layerOf[x] === layerOf[o]).concat(solid));
	const rule = () => {
		const rows = [], right = [];
		for (let r = chance(0.3) ? 2 : 1; r > 0; r--) {
			const L = [], R = [];
			for (let c = pick([1, 1, 2, 2, 2, 3]); c > 0; c--) {
				const taken = new Set(), l = [], x = [];
				for (let k = pick([0, 1, 1, 1, 2]); k > 0; k--) {
					const o = pick(things);
					if (taken.has(layerOf[o])) continue;
					taken.add(layerOf[o]);
					if (chance(0.12)) { l.push('no ' + o); continue; }
					l.push(((chance(o === 'You' || o === 'Player' ? 0.6 : 0.2) ? pick(['>', '>', '>', '<', 'moving', 'stationary', 'action']) : '') + ' ' + o).trim());
					const v = next();
					if (v < 0.6) x.push(l[l.length - 1]); else if (v >= 0.75) x.push(v < 0.9 ? like(o) : (pick(['>', '>', '', 'randomdir']) + ' ' + o).trim());
				}
				if (chance(0.15)) x.push(chance(0.1) ? 'random Piece' : pick(solid));
				L.push(l.join(' ')); R.push(x.join(' '));
			}
			rows.push('[ ' + L.join(' | ') + ' ]'); right.push('[ ' + R.join(' | ') + ' ]');
		}
		const cmd = chance(0.14) ? ' ' + pick(['again', 'again', 'cancel', 'win', 'checkpoint', 'restart', 'undo', 'sfx1']) : '';
		return (chance(0.25) ? 'late ' : chance(0.04) ? 'random ' : chance(0.03) ? 'rigid ' : chance(0.04) ? 'once ' : '') + (chance(0.1) ? pick(['right ', 'up ', 'horizontal ']) : '') + rows.join(' ') + ' -> ' + (cmd && chance(0.3) ? '' : right.join(' ')) + cmd;
	};
	const rules = [];
	if (chance(0.4)) rules.push(`[ ${pick(['M', 'N', 'M'])} ] -> [ ]`);
	if (chance(0.25)) rules.push('[ left You ] -> [ left Hero ]', '[ right You ] -> [ right Player ]');
	if (chance(0.7)) { const q = pick(['Piece', 'A', 'Loose', 'B']); rules.push(`[ > You | ${q} ] -> [ > You | > ${q} ]`); }
	if (mouse && chance(0.8)) rules.push(pick(['[ Tap ] -> [ A ]', '[ Tap ] -> [ T ]', '[ Tap A ] -> [ B ]', '[ Tap Piece ] -> [ ]', '[ Tap | A ] -> [ | > A ]', '[ Lift ] -> [ U ]', '[ Tap no Wall ] -> [ C ]', '[ Tap ] -> [ ]', '[ Tap ] [ M ] -> [ ] [ A ]', '[ Tap ] [ U ] -> [ ] [ T ]', '[ A no Tap ] [ Tap ] -> [ B ] [ ]']));
	if (chance(0.5)) rules.push(pick(['[ > You | A ] -> [ You | B ]', '[ > You | B ] -> [ > You | ]', 'late [ A T ] -> [ T ]', 'late [ You T ] -> [ T ]', '[ action You | ] -> [ You | A ]', 'late [ A | A ] -> [ B | ]', '[ > You | A | no Loose no Wall ] -> [ You | T | U ]', '[ > You | ] -> [ > You | M ]', 'late [ M | A ] -> [ M | B ]', '[ > You | A ] [ U ] -> [ > You | ] [ T ]', 'late [ You U ] -> [ You ]', 'random [ T ] -> [ U ]', '[ > You ] [ A ] -> [ > You ] [ randomdir A ]', '[ > You | A | no Loose no Wall ] [ A ] -> [ > You | | A ] [ > A ]']));
	for (let n = rnd(3); n > 0; n--) rules.push(rule());
	const goal = () => {
		const x = pick(['A', 'B', 'C', 'T', 'U', 'Piece', 'Loose', 'Spot', 'You', 'M', 'T', 'T', 'A']), y = pick(['T', 'U', 'A', 'B', 'Spot', 'Piece', 'M', 'A', 'T'].filter(o => o !== x).concat(mouse ? ['Tap'] : []));
		return pick(['All', 'All', 'All', 'Some', 'No']) + ' ' + x + (chance(0.75) ? ' on ' + y : '');
	};
	return { meta, layers, rules, wins: rules.some(r => / win$/.test(r)) && chance(0.6) ? [] : chance(0.35) ? [goal(), goal()] : [goal()] };
}
const PUSH = '[ > You | A ] -> [ > You | > A ]', PUSH2 = '[ > You | Piece ] -> [ > You | > Piece ]';
const SMALL = {
	place: ['mouse_left Tap', ['[ Tap ] -> [ T ]'], ['All A on T']],
	placeDirect: ['mouse_left T', [], ['All A on T']],
	placeRight: ['mouse_right U', [], ['Some A on U']],
	placeOver: ['mouse_left Tap', [], ['No A'], 1],
	placeOnLift: ['mouse_left Tap|mouse_up Lift', ['[ Tap ] -> [ ]', '[ Lift ] -> [ B ]'], ['Some B on T']],
	holdAndWalk: ['mouse_left Tap|mouse_up Lift', ['[ > You ] [ Tap ] -> [ > You ] [ Tap N ]', '[ Lift ] [ N ] -> [ ] [ T ]', '[ Lift ] [ Tap ] -> [ ] [ ]'], ['Some T']],
	tapPasses: ['mouse_left Tap', ['[ U ] -> [ T ]', '[ Tap ] -> [ ]'], ['No U']],
	spawn: ['', ['[ action You | no Loose no Wall ] -> [ You | A ]', PUSH], ['All T on A']],
	transform: ['', ['[ > You | A ] -> [ You | B ]'], ['All T on B', 'Some B']],
	split: ['', ['vertical [ > You | A ] -> [ You | C ]', 'horizontal [ > You | A | no Loose no Wall ] -> [ You | B | C ]'], ['All T on B', 'All U on C']],
	goalLater: ['', ['[ > You | B ] -> [ You | ]', PUSH, 'late [ A U ] -> [ A T ]'], ['Some T', 'All T on A']],
	goalMoves: ['', [PUSH, 'late [ A U ] -> [ A ]'], ['All U on A']],
	sinks: ['', [PUSH2, 'late [ Piece U ] -> [ ]'], ['No U']],
	eat: ['', ['[ > You | A ] -> [ > You | ]'], ['No A']],
	someOn: ['', [PUSH2, 'late [ A | B ] -> [ | A ]'], ['Some A on T']],
	marks: ['', ['[ M ] -> [ ]', '[ > You ] -> [ > You M ]', '[ M | A ] -> [ M | > A ]'], ['All T on A']],
	marksRead: ['', ['[ M | A ] -> [ M | > A ]', '[ M ] -> [ ]', '[ > You | ] -> [ > You | M ]'], ['All T on A']],
	marksAgain: ['', ['[ M ] -> [ ]', '[ > You | A ] -> [ > You | A M ] again', 'late [ A no M T ] -> [ B T ]'], ['Some B']],
	marksClock: ['', ['[ M ] -> [ N ] again', '[ N ] [ A ] -> [ ] [ B ]', '[ > You | T ] -> [ > You | T M ]'], ['No A']],
	markKeepsTicking: ['', ['[ M ] -> [ Pull ]', '[ N ] -> [ M ]', '[ moving You ] -> [ moving You ] again', '[ stationary You ] [ A ] -> [ You ] [ B ]', 'late [ Pull ] -> [ N ]'], ['Some B']],
	faces: ['', ['[ left You ] -> [ left Hero ]', '[ right You ] -> [ right Player ]', '[ action Hero | A ] -> [ Hero | ]'], ['No A']],
	grows: ['realtime_interval 0.5', ['right [ A | no Loose no Wall no You ] -> [ A | A ]'], ['All T on A']],
	falls: ['realtime_interval 0.5', ['down [ A ] -> [ > A ]', PUSH], ['All A on T']],
	luck: ['', ['[ action You ] [ A ] -> [ You ] [ randomdir A ]'], ['All A on T']],
	luckPick: ['', ['random [ A ] -> [ B ]'], ['All B on T', 'Some B']],
	luckSpawn: ['', ['[ action You | no Loose no Wall ] -> [ You | random Piece ]'], ['Some B on T']],
	checkpoint: ['', [PUSH, 'late [ You U ] -> [ You ] checkpoint', '[ action You ] -> restart'], ['All A on T']],
	restart: ['', ['[ > You | B ] -> restart', PUSH], ['All A on T']],
	onStart: ['run_rules_on_level_start', ['[ U ] -> [ T ]', PUSH], ['All T on A']],
	winRule: ['', [PUSH, 'late [ A T ] -> win'], []],
	clone: ['', ['[ > You | A | no Loose no Wall no You ] -> [ You | A | A ]'], ['All T on A']],
	swap: ['', ['[ > You | A ] -> [ A | You ]'], ['All A on T']],
	drag: ['mouse_left Tap|mouse_drag Pull|mouse_up Lift', ['[ Tap A ] -> [ A M ]', '[ Pull ] [ A M ] -> [ A M ] [ ]', '[ Pull ] -> [ ]', '[ Tap ] -> [ ]', '[ Lift ] [ M ] -> [ ] [ ]'], ['All A on T']],
	clickKill: ['mouse_left Tap', ['[ Tap A ] -> [ ]', '[ Tap ] -> [ ]', PUSH2], ['No A', 'All T on B']],
	twoGoals: ['', [PUSH2, 'late [ A B ] -> [ A B ]'], ['All T on A', 'All U on B']],
	stacked: ['', ['[ > You | Loose ] -> [ > You | > Loose ]'], ['All Loose on T'], 0, true],
};
function hand() {
	const name = pick(Object.keys(SMALL)), [meta, rules, wins, tap, own] = SMALL[name];
	return { name, meta: meta.split('|').filter(Boolean).concat(chance(0.5) && !rules.some(r => r.includes('action')) ? ['noaction'] : []), layers: layersFor(own || chance(0.3), tap || 0), rules: rules.slice(), wins: wins.slice() };
}
const some = (a, n) => { a = a.slice(); const out = []; while (n-- > 0 && a.length) out.push(a.splice(rnd(a.length), 1)[0]); return out; };
// Keys only, pieces that are used up, turned into others or copied, and two or three goals.
function usedUp() {
	const p = () => pick(['A', 'B', 'C']), t = () => pick(['T', 'U']), solid = 'no Loose no Wall no You';
	const make = [
		() => `[ > You | ${p()} ] -> [ > You | ]`, () => `[ > You | ${p()} ] -> [ You | ${p()} ]`,
		() => `[ > You | ${p()} | ${p()} ] -> [ > You | | ${p()} ]`, () => `late [ ${p()} ${t()} ] -> [ ${t()} ]`,
		() => `late [ ${p()} ${t()} ] -> [ ]`, () => `late [ ${p()} ${t()} ] -> [ ${p()} ${t()} ]`, () => `late [ ${p()} ${t()} ] -> [ ${p()} ]`,
		() => `[ > You | ${p()} | ${solid} ] -> [ You | ${p()} | ${p()} ]`, () => `[ > You | ${p()} | ${solid} ] -> [ You | | ${t()} ]`,
		() => `late [ ${p()} | ${p()} ] -> [ ${p()} | ]`, () => `late [ ${p()} | ${p()} ] -> [ ${p()} | ${p()} ]`,
		() => `[ > You | ${p()} ] [ ${p()} ] -> [ > You | ] [ ${p()} ]`, () => `[ > You | ${p()} ] [ ${t()} ] -> [ > You | > A ] [ ${t()} ]`,
		() => `[ action You | ${solid} ] -> [ You | ${p()} ]`, () => `[ action You ] [ ${p()} ] -> [ You ] [ ${p()} ]`, () => `late [ You ${t()} ] -> [ You ]`,
		() => `[ > You | ${p()} ] -> [ > You | ${t()} ]`, () => `late [ M ] [ ${p()} ] -> [ ] [ ${p()} ]`, () => `[ > You | Piece ] -> [ You | random Piece ]`,
	];
	const own = chance(0.3), rules = chance(0.8) ? [pick([PUSH2, '[ > You | Loose ] -> [ > You | > Loose ]', PUSH])] : [];
	for (const m of some(make, 1 + rnd(3))) rules.splice(rnd(2) * rules.length, 0, m());
	rules.sort((a, b) => a.startsWith('late') - b.startsWith('late'));
	const goal = () => pick([() => `All ${t()} on ${pick([p(), p(), 'Piece', 'Loose'])}`, () => `All ${t()} on ${p()}`, () => `Some ${p()} on ${t()}`, () => `Some ${p()}`, () => `No ${p()}`, () => `All ${p()} on ${t()}`, () => `No ${t()}`])();
	return { meta: rules.some(r => r.includes('action')) || chance(0.2) ? [] : ['noaction'], layers: layersFor(own, 0), rules, wins: [...new Set([goal(), goal(), ...(chance(0.3) ? [goal()] : [])])] };
}
// `random` in every place: pieces picked from a class that holds a goal piece.
function lucky() {
	const c = () => pick(['Piece', 'Piece', 'Loose', 'Spot']), p = () => pick(['A', 'B', 'Piece', 'Loose', 'T', 'U', 'Spot']), some1 = () => 'random ' + c();
	const make = [
		() => `[ > You | ${p()} ] -> [ You | ${some1()} ]`, () => `[ > You | ${p()} ] -> [ > You | ${some1()} ]`, () => `[ action You | no Loose no Wall ] -> [ You | ${some1()} ]`,
		() => `[ > You | A ] [ ${p()} ] -> [ > You | > A ] [ ${some1()} ]`, () => `[ > You ] [ ${p()} ] -> [ > You ] [ ${some1()} ]`, () => `[ > You | ${p()} ] [ ${p()} ] -> [ > You | ] [ ${some1()} ]`,
		() => `late [ ${p()} | ${p()} ] -> [ ${some1()} | ]`, () => `late [ You ${pick(['T', 'U'])} ] -> [ You ${some1()} ]`, () => `late [ ${pick(['A', 'B'])} ${pick(['T', 'U'])} ] -> [ ${some1()} ]`,
		() => `late [ M ] [ ${p()} ] -> [ ] [ ${some1()} ]`, () => `random [ > You | ${p()} ] -> [ > You | ${pick(['A', 'B', 'T', ''])} ]`, () => `[ > You ] [ ${p()} ] -> [ > You ] [ randomdir ${p()} ]`,
	];
	const rules = some(make, 1 + rnd(2)).map(m => m()).concat(chance(0.6) ? [pick([PUSH, PUSH2])] : []);
	rules.sort((a, b) => a.startsWith('late') - b.startsWith('late'));
	const goal = () => pick([() => `All ${pick(['A', 'B'])} on ${pick(['T', 'U', 'Spot'])}`, () => `All ${pick(['T', 'U', 'Spot'])} on ${pick(['A', 'B', 'Piece'])}`, () => `No ${pick(['A', 'B', 'T', 'U'])}`, () => `Some ${pick(['A', 'B'])} on ${pick(['T', 'U'])}`, () => `Some ${pick(['A', 'B', 'T', 'U'])}`])();
	return { meta: rules.some(x => x.includes('action')) ? [] : ['noaction'], layers: layersFor(chance(0.3), 0), rules, wins: chance(0.3) ? [goal(), goal()] : [goal()] };
}
// Aimed at the proofs themselves: pieces that change in two steps, are shared by goals or matched
// by two parts of a rule; loops, groups, rigid, dots; players that come and go; start-up turns.
function proofs1() {
	const p = () => pick(['A', 'B', 'C']), t = () => pick(['T', 'U']), k = () => pick(['M', 'N']), free = 'no Loose no Wall no You';
	const make = [
		() => `[ > You | ${p()} ] -> [ > You | ${p()} ]`, () => `[ > You | ${p()} ] -> [ You | ${k()} ]`, () => `late [ ${p()} ${k()} ] -> [ ${p()} ]`, () => `late [ ${k()} no Loose no You no Wall ] -> [ ${p()} ]`,
		() => `[ > You ] [ ${p()} ] [ ${p()} | ${free} ] -> [ > You ] [ ${pick(['', p()])} ] [ ${pick(['', p()])} | ${p()} ]`,
		() => `[ > You ] [ ${p()} | ${free} ] [ ${p()} | ${free} ] -> [ > You ] [ | ${p()} ] [ | ${p()} ]`,
		() => `[ > You ] [ ${p()} | ... | ${t()} ] -> [ > You ] [ ${pick(['', p()])} | ... | ${pick([t(), p() + ' ' + t(), ''])} ]`,
		() => `[ ${p()} ${t()} ] [ ${p()} | ${free} ] -> [ ${pick([p() + ' ', ''])}${t()} ] [ | ${p()} ]`,
		() => `late [ ${p()} | ${p()} ] -> [ ${pick(['', p()])} | ${p()} ]`, () => `[ > You | Piece | ${free} ] -> [ > You | | Piece ]`, () => `[ > You | Loose ] -> [ > You | ${p()} ]`,
		() => `late [ ${t()} ${p()} ] -> [ ${t()} ${p()} ]`, () => `late [ ${t()} ${k()} ] -> [ ${t()} ]`, () => `[ > You | ${free} ] [ ${k()} ] -> [ > You | ${p()} ] [ ]`,
		() => `late [ You ${pick([t(), k()])} ] -> [ ${pick([t(), k(), p()])} ]`, () => `[ ${p()} ${k()} ] -> [ You ${k()} ]`, () => `late [ ${k()} | ${free} ] [ no You ] -> [ | ${pick(['Player', 'Hero'])} ] [ ]`,
		() => `[ ${p()} | ${free} ] -> [ | ${p()} ] again`, () => `rigid [ > You | ${p()} | ${p()} ] -> [ > You | > ${p()} | > ${p()} ]`.replace(/(\w) \| (\w) \] -> \[ > You \| > \w \| > \w/, '$1 | $2 ] -> [ > You | > $1 | > $2'),
		() => `[ > You | ${p()} ] -> [ ${p()} | You ]`, () => `late [ Hero ] [ Player ] -> [ ${pick(['', 'Player'])} ] [ Player ]`, () => `[ > You ] [ ${p()} ] -> [ > You ] [ randomdir ${p()} ]`,
	];
	let rules = chance(0.7) ? [pick([PUSH, PUSH2])] : [];
	rules.push(...some(make, 1 + rnd(3)).map(m => m()));
	const late = rules.filter(x => x.startsWith('late'));
	rules = rules.filter(x => !x.startsWith('late'));
	// a group, a loop, and rules that only turn marks round
	if (rules.length > 1 && chance(0.15)) { const i = 1 + rnd(rules.length - 1); if (!/^rigid/.test(rules[i] + rules[i - 1])) rules[i] = '+ ' + rules[i]; }
	if (chance(0.15)) { const spin = chance(0.4) ? ['[ M ] -> [ N ]', '[ N ] -> [ M ]'] : rules.splice(0, 1).filter(x => !x.startsWith('+')); if (spin.length && !(rules[0] || '').startsWith('+')) rules.splice(0, 0, 'startloop', ...spin, 'endloop'); if (chance(0.5)) rules.push(pick(['[ > You ] -> cancel', '[ > A ] -> [ A ]', `[ ${p()} ] -> [ ${p()} ]`])); }
	const start = chance(0.2), meta = [...(chance(0.8) ? ['noaction'] : []), ...(start ? ['run_rules_on_level_start'] : []), ...(chance(0.08) ? ['realtime_interval 0.5'] : []), ...(chance(0.05) ? [pick(['mouse_up Lift', 'mouse_rup Lift'])] : [])];
	if (start) { if (chance(0.5)) late.push(`late [ You ${t()} ] -> checkpoint`); if (chance(0.7)) rules.unshift(pick([`[ stationary You ] [ ${p()} ${k()} ] -> [ You ] [ randomdir ${p()} ]`, `[ ${k()} ] -> [ random Piece ]`, `[ stationary You ] [ ${k()} ] -> [ You ] [ ${pick([p(), t()])} ]`])); }
	if (meta.some(x => /up Lift/.test(x))) rules.push(`[ Lift ] -> [ ${pick([p(), t(), ''])} ]`);
	const goal = () => pick([() => `All ${t()} on ${p()}`, () => `All ${t()} on Piece`, () => `All ${p()} on ${t()}`, () => `All ${p()} on ${k()}`, () => `Some ${p()}`, () => `Some ${p()} on ${t()}`, () => `No ${p()}`, () => `No ${p()} on ${t()}`, () => `All Spot on Loose`])();
	// Enough rules, and the searches share the turns they play: the same rules once more each.
	if (chance(0.1) && !rules.some(x => /loop|^\+/.test(x))) while (rules.length + late.length < 24) { rules.push(...rules.slice(0, 6)); late.push(...late.slice(0, 6)); }
	const wins = new Set([goal()]); for (const q of [0.6, 0.25]) if (chance(q)) wins.add(goal());
	return { meta, layers: layersFor(chance(0.3), 0), rules: rules.concat(late), wins: [...wins] };
}
// What the solver may leave out of a position: marks no rule needs, pieces that act alike but are
// changed into one another, what a rule only forbids; with again, once and late rules.
function shortcuts() {
	const f = () => pick(['T', 'U']), k = () => pick(['M', 'N']), p = () => pick(['A', 'B']);
	// nothing else going on: rare among the mixtures below
	if (chance(0.12)) return { meta: chance(0.8) ? ['noaction'] : [], layers: layersFor(chance(0.3), 0), rules: [...SMALL.markKeepsTicking[1].filter(r => !r.includes('[ B ]')), pick(['[ stationary You ] [ A ] -> [ You ] [ B ]', '[ stationary You ] [ Piece Spot ] -> [ You ] [ Spot ]', 'right [ stationary You ] [ A | no Loose no Wall no You ] -> [ You ] [ | A ]'])], wins: [pick(['Some B', 'Some A on T', 'No A', 'All T on B'])] };
	const make = [
		() => `[ > You | Piece ] -> [ > You | > ${p()} ]`, () => `[ > You ] -> [ > You ${k()} ]`, () => `late [ Piece Spot ] -> [ ${p()} ${f()} ]`,
		() => `[ > You | A ] -> [ You | B ]`, () => `[ > You | B ] -> [ You | A ]`, () => `late [ ${k()} ${p()} ] -> [ ${p()} ]`, () => `late [ ${p()} no ${k()} ] -> [ ${p()} ${k()} ]`,
		() => `[ ${k()} ] -> [ ] again`, () => `[ ${k()} | no ${k()} no Wall ] -> [ | ${k()} ] again`, () => `once [ ${p()} ] -> [ ${p()} ${k()} ]`, () => `once [ ${k()} ] [ ${p()} ] -> [ ] [ ${p()} ]`,
		() => `[ M ] -> [ N ] again`, () => `[ N ] -> [ ]`, () => `[ > You | ${p()} ${k()} ] -> [ You | ${p()} ]`, () => `late [ You ${f()} ] -> [ You ${f()} ] again`,
		() => `[ moving You ] -> [ moving You ] again`, () => `[ moving You ${k()} ] -> [ moving You ] again`, () => `right [ stationary You ] [ ${p()} | no Loose no Wall no You ] -> [ You ] [ | ${p()} ]`, () => `[ stationary You ] [ A ${f()} ] -> [ You ] [ B ${f()} ]`,
		() => `[ left You ] -> [ left Hero ]`, () => `[ right You ] -> [ right Player ]`, () => `late [ Hero ${f()} ] -> [ Hero ${k()} ]`, () => `[ stationary ${p()} ${k()} ] -> [ randomdir ${p()} ]`,
		() => `[ > You | ${p()} ] [ no ${k()} ${f()} ] -> [ > You | > ${p()} ] [ ${f()} ${k()} ]`, () => `late [ C ] -> [ ]`, () => `[ > You | C ] -> [ > You | ${k()} ]`, () => `late [ ${f()} ${k()} ] -> cancel`, () => `[ T no Piece ${k()} ] -> [ U ${k()} ]`,
	];
	const rules = [pick([PUSH2, PUSH2, PUSH, '[ > You | Loose ] -> [ > You | > Loose ]'])];
	for (const m of some(make, 2 + rnd(3))) rules.push(m());
	// a mark that changes every turn, though nothing reads it, and turns that go on after a change
	if (chance(0.2)) rules.push('[ M ] -> [ Pull ]', '[ N ] -> [ M ]', '[ moving You ] -> [ moving You ] again', pick(['[ stationary You ] [ A ] -> [ You ] [ B ]', '[ stationary You ] [ Piece Spot ] -> [ You ] [ Spot ]', '[ stationary You | no Piece no Wall ] -> [ | You ]']), 'late [ Pull ] -> [ N ]');
	rules.sort((a, b) => a.startsWith('late') - b.startsWith('late'));
	const goal = () => pick([() => `All Spot on Piece`, () => `All ${f()} on Piece`, () => `All ${f()} on ${p()}`, () => `Some ${p()} on ${f()}`, () => `Some ${k()}`, () => `No ${p()}`, () => `Some ${k()} on ${f()}`, () => `All Piece on Spot`])();
	return { meta: [...(chance(0.8) ? ['noaction'] : []), ...(chance(0.1) ? ['realtime_interval 0.5'] : [])], layers: layersFor(chance(0.3), 0), rules, wins: chance(0.3) ? [goal(), goal()] : [goal()] };
}
// A board for a made-up game: the pieces it uses, thrown down at random.
function throwBoard(g, spec) {
	const names = {}; g.state.idDict.forEach((n, i) => { names[n.toLowerCase()] = i; });
	const S = g.state.STRIDE_OBJ, words = spec.rules.concat(spec.wins, spec.meta).join(' ');
	const w = pick([1, 2, 3, 3, 4, 4, 5, 6]), h = w > 3 ? pick([1, 1, 2]) : pick([1, 2, 2, 3]);
	const o = new Int32Array(w * h * S), put = (c, n) => { const i = names[n.toLowerCase()]; o[c * S + (i >> 5)] |= 1 << (i & 31); };
	const about = n => new RegExp('\\b' + n + '\\b').test(words) || (/\b(Piece|Loose)\b/.test(words) && /^[AB]$/.test(n)) || (/\bLoose\b/.test(words) && n === 'C') || (/\bSpot\b/.test(words) && /^[TU]$/.test(n));
	const floor = FLOORS.filter(about), piece = ['A', 'B', 'C'].filter(about), mark = MARKS.filter(about), own = spec.layers.includes('C'), you = rnd(w * h);
	// sometimes shut in: a key press then changes nothing but what the rules do by themselves
	const alone = spec.rules.some(x => /-> .*\b(You|Player|Hero)\b/.test(x) && !/\b(You|Player|Hero)\b.*->/.test(x));      // a rule makes a player: begin without one, at times
	const shut = chance(/ again\b/.test(words) ? 0.4 : 0.15), beside = c => (c % h === you % h && Math.abs(c - you) === h) || (((c / h) | 0) === ((you / h) | 0) && Math.abs(c - you) === 1);
	for (let c = 0; c < w * h; c++) {
		put(c, 'Background');
		if (floor.length && chance(0.35)) put(c, pick(floor));
		if (mark.length && chance(0.2)) put(c, pick(mark));
		if (shut && beside(c)) { put(c, 'Wall'); continue; }
		if (own && piece.includes('C') && chance(0.15)) put(c, 'C');
		if (c === you && chance(alone ? 0.5 : 0.95)) put(c, chance(0.9) ? 'Player' : 'Hero');
		else if (piece.length && chance(0.4)) { const p = pick(piece); if (p !== 'C' || !own) put(c, p); } else if (chance(0.12)) put(c, 'Wall'); else if (chance(0.03)) put(c, 'Player');
	}
	return { width: w, height: h, objects: o };
}

// ---- boards from the dev games ---------------------------------------------------------------
function devBoard(g) {
	const S = g.state.STRIDE_OBJ, level = pick(g.levels), W = level.width, H = level.height, pm = g.state.playerMask.data || g.state.playerMask;
	const cell = c => level.objects.slice(c * S, c * S + S), isPlayer = v => v.some((x, q) => x & pm[q]);
	const all = [...Array(W * H).keys()], players = all.filter(c => isPlayer(cell(c)));
	const w = Math.min(W, 2 + rnd(5)), h = Math.min(H, 1 + rnd(w > 4 ? 2 : 4)), o = new Int32Array(w * h * S);
	const kind = pick(['cut', 'cut', 'changed', 'thrown', 'thrown']), near = players.length && chance(0.9) ? pick(players) : rnd(W * H);
	const x0 = Math.max(0, Math.min(W - w, ((near / H) | 0) - rnd(w))), y0 = Math.max(0, Math.min(H - h, near % H - rnd(h)));
	const kinds = new Map(); for (const c of all) { const v = cell(c); if (!isPlayer(v)) kinds.set(v.join(), v); }
	const pieces = [...kinds.values()];
	for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) {
		let v = cell((x0 + x) * H + y0 + y);
		if (pieces.length && !isPlayer(v) && (kind === 'thrown' ? chance(0.8) : kind === 'changed' && chance(0.2))) v = pick(pieces);
		o.set(v, (x * h + y) * S);
	}
	return { width: w, height: h, objects: o };
}

// ---- making a failure small -------------------------------------------------------------------
const load = source => { let g = null; try { g = original.load(source); if (g) g.source = source; } catch (e) { return null; } return g && !g.errors && g.program ? g : null; };
const crop = (l, S, axis, at) => {
	const w = l.width - (axis ? 0 : 1), h = l.height - (axis ? 1 : 0), o = new Int32Array(w * h * S);
	if (!w || !h) return null;
	for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) { const c = ((!axis && x >= at ? x + 1 : x) * l.height + (axis && y >= at ? y + 1 : y)) * S; o.set(l.objects.subarray(c, c + S), (x * h + y) * S); }
	return { width: w, height: h, objects: o };
};
function shrink(LiveSolver, spec, g, level, bad) {
	const kind = bad.kind;
	const fails = (s, G, l) => {
		try { G = G || load(text(s)); if (!G || !drawable(G, l.objects)) return null; const p = FastEngine.compile(G.state); if (p.unsupported) return null; const b = check(LiveSolver, G, p, l, 0, true); return b && b.kind === kind && (!b.board || kind === 'lost') ? { g: G, bad: b } : null; } catch (e) { return null; }
	};
	if (bad.board && drawable(g, bad.board)) { const l = { width: level.width, height: level.height, objects: Int32Array.from(bad.board) }, r = fails(spec, g, l); if (r) { level = l; bad = r.bad; } }
	const end = Date.now() + 20000, S = g.state.STRIDE_OBJ, ground = g.state.idDict.findIndex(n => n.toLowerCase() === 'background');
	for (let again = true; again && Date.now() < end;) {
		again = false;
		const keep = r => { if (r) { g = r.g; bad = r.bad; again = true; } return !!r; };
		if (spec) for (const part of ['rules', 'wins', 'meta']) for (let i = spec[part].length - 1; i >= 0; i--) { const s = Object.assign({}, spec, { [part]: spec[part].filter((_, k) => k !== i) }); if (keep(fails(s, null, level))) spec = s; }
		for (const axis of [0, 1]) for (let i = (axis ? level.height : level.width) - 1; i >= 0; i--) { const l = crop(level, S, axis, i); if (l && keep(fails(spec, g, l))) level = l; }
		for (let i = 0; i < level.objects.length; i++) for (let v = level.objects[i]; v; v &= v - 1) {
			if ((i % S) * 32 + 31 - Math.clz32(v & -v) === ground) continue;
			const l = { width: level.width, height: level.height, objects: new Int32Array(level.objects) }; l.objects[i] &= ~(v & -v);
			if (keep(fails(spec, g, l))) level = l;
		}
	}
	return { spec, g, level, bad };
}
const inCell = (g, l, c) => { const S = g.state.STRIDE_OBJ; return g.state.idDict.filter((n, i) => n.toLowerCase() !== 'background' && (l.objects[c * S + (i >> 5)] >>> (i & 31)) & 1); };
const show = (g, l) => [...Array(l.height).keys()].map(y => '    | ' + [...Array(l.width).keys()].map(x => inCell(g, l, x * l.height + y).join('+') || '.').join(' | ') + ' |').join('\n');
// The failure as a game one can open: cells that hold several things get a letter of their own.
function asGame(f) {
	const made = new Map(), lines = [], legend = [];
	for (let y = 0; y < f.level.height; y++) {
		let r = '';
		for (let x = 0; x < f.level.width; x++) {
			const n = inCell(f.g, f.level, x * f.level.height + y), k = n.join(' and ');
			if (!n.length) r += '.';
			else if (n.length === 1) r += LETTERS[NAMES.findIndex(o => o.toLowerCase() === n[0].toLowerCase())];
			else { if (!made.has(k)) { made.set(k, '0123456789$%&*~/;:{}'[made.size]); legend.push(`${made.get(k)} = ${k}`); } r += made.get(k); }
		}
		lines.push(r);
	}
	return text(f.spec, { legend, lines });
}

// ---- the hunt -----------------------------------------------------------------------------------
let names = null;
const open = new Map();
function devGame() {
	if (!names) names = corpus.devGames();
	const name = pick(names);
	if (!open.has(name)) {
		const g = load(corpus.read(name)), p = g && g.levels.length ? FastEngine.compile(g.state) : null;
		if (open.size > 12) open.delete(open.keys().next().value);
		open.set(name, p && !p.unsupported ? { name, g, p } : null);
	}
	return open.get(name);
}
function report(f) {
	console.log(`\nWRONG (${f.bad.kind}): ${f.name}: ${f.bad.text}`);
	if (f.spec) console.log([...f.spec.meta, 'layers: ' + f.spec.layers.join(' ; '), ...f.spec.rules, ...f.spec.wins].map(x => '    ' + x).join('\n'));
	console.log(show(f.g, f.bad.board ? { width: f.level.width, height: f.level.height, objects: Int32Array.from(f.bad.board) } : f.level));
	const dir = arg('save');
	if (dir && f.spec) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `${f.bad.kind}-${failures.length}.txt`), asGame(f)); }
}
function hunt(LiveSolver, { cases = Infinity, minutes = Infinity, kind, stopAt = Infinity, quiet }) {
	const end = Date.now() + minutes * 60000;
	for (let n = 0; n < cases && Date.now() < end; n++) {
		const from = kind || pick(['made', 'made', 'used', 'used', 'shortcuts', 'shortcuts', 'lucky', 'lucky', 'proofs', 'proofs', 'proofs', 'small', 'dev']);
		let spec = null, G = null, name;
		if (from === 'dev') { G = devGame(); if (!G) continue; name = G.name; } else {
			spec = from === 'made' ? madeUp() : from === 'used' ? usedUp() : from === 'shortcuts' ? shortcuts() : from === 'lucky' ? lucky() : from === 'proofs' ? proofs1() : hand(); name = spec.name || (from === 'made' ? 'made up' : 'made up: ' + from);
			const g = load(text(spec));
			if (!g) { tally.rejected++; continue; }
			const p = FastEngine.compile(g.state);
			if (p.unsupported) { tally.unsupported++; continue; }
			G = { g, p };
		}
		tally.games++;
		for (let k = from === 'dev' ? 3 : 5; k > 0; k--) {
			const level = spec ? throwBoard(G.g, spec) : devBoard(G.g);
			let bad;
			try { bad = check(LiveSolver, G.g, G.p, level, 3); } catch (e) { tally.threw++; threwWith = name + ': ' + String(e.stack || e).split('\n').slice(0, 3).join(' / '); break; }
			if (!bad) continue;
			const f = Object.assign({ name, from, case: n }, quiet ? { bad } : shrink(LiveSolver, spec, G.g, level, bad));
			failures.push(f);
			if (!quiet) report(f);
			if (failures.length >= stopAt) return;
			break;
		}
	}
}

// ---- known mistakes, to test this test ------------------------------------------------------------
// Each changes the solver's text; [what to find, what to put there]. The first is one that was really made:
// a proof by counting pieces that overlooked clicks, shared pieces and rules whose parts overlap.
const OLD_SUPPLY = String.raw`	function makeSupply(g, info) {
		if (info.commands.has('win')) return null;
		const S = g.S, wide = m => m.reduce((n, v) => { for (let x = v; x; x &= x - 1) n++; return n; }, 0);
		// everything that can become one of 'mask', or null when there may be more of them one day
		function source(mask) {
			const have = and(mask, info.possible);
			for (let again = true; again;) {
				again = false;
				for (const r of info.live) {
					let more = new Map();        // by row: made where there surely was none, minus taken away
					for (const c of r.cells) {
						const w = c.writes;
						if (!w) continue;
						for (let l = 0; l < g.layers; l++) {
							const lm = g.layerMask[l], mine = and(have, lm);
							if (isEmpty(mine)) continue;
							const was = [and(c.present, lm), ...c.any].find(m => !isEmpty(m) && within(m, lm));   // surely there before
							const sure = was && within(and(was, info.possible), mine);
							if (meets(w.set, mine)) { if (!sure) more.set(c.row, (more.get(c.row) || []).concat({ was })); }
							else if (sure && within(and(was, info.possible), w.clear)) more.set(c.row, (more.get(c.row) || []).concat({ less: true }));
						}
					}
					for (const list of more.values()) {
						const plus = list.filter(x => !x.less);
						if (plus.length <= list.length - plus.length) continue;
						for (const x of plus) { if (!x.was) return null; if (orInto(have, and(x.was, info.possible))) again = true; }
					}
				}
			}
			return have;
		}
		const parts = [];
		for (const w of g.wins) {
			if (w.allA || w.allB) continue;
			if (w.kind === 1 && meets(w.a, info.possible) && !losesClass(info, w.a) && w.b.some(v => v !== -1) && !within(info.possible, w.b)) {
				const layers = new Set();
				for (let o = 0; o < g.count; o++) if (has(w.a, o) && has(info.possible, o)) layers.add(g.layerOf[o]);
				const have = layers.size > 1 && meets(w.a, info.movers) ? null : source(w.b);      // two layers: pieces may end up in one cell
				if (have) parts.push({ a: [w.a], b: w.b, have });
			}
			if (w.kind === 0) for (const m of [w.a, w.b]) if (!within(info.possible, m)) { const have = source(m); if (have) parts.push({ a: null, have }); }
		}
		// Pieces that several goals compete for: together they need the sum.
		const all = parts.slice();
		for (const p of parts.filter(p => p.a)) {
			const group = [p], have = p.have.slice();
			for (let more = true; more;) { more = false; for (const q of parts) if (q.a && !group.includes(q) && meets(q.have, have) && !group.some(x => meets(x.b, q.b))) { group.push(q); orInto(have, q.have); more = true; } }
			if (group.length > 1) all.push({ a: group.map(q => q.a[0]), have });
		}
		const use = all.filter(p => p.a || meets(p.have, info.gone));
		if (!use.length) return null;
		const bits = v => { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24; };
		const list = use.map(p => ({ have: p.have, words: [...p.have.keys()].filter(w => p.have[w]), fixed: p.a && p.a.every(a => !meets(and(a, info.possible), info.varying)), need: -1, a: p.a }));
		const cellsWith = (o, m) => { let n = 0; for (let i = 0; i < o.length; i += S) for (let w = 0; w < S; w++) if (o[i + w] & m[w]) { n++; break; } return n; };
		return o => {
			for (const p of list) {
				let need = p.need;
				if (need < 0) { need = p.a ? p.a.reduce((n, a) => n + cellsWith(o, a), 0) : 1; if (!p.a || p.fixed) p.need = need; }
				let n = 0;
				for (const w of p.words) { const m = p.have[w]; for (let i = w; i < o.length && n < need; i += S) { const v = o[i] & m; if (v) n += bits(v); } }
				if (n < need) return true;
			}
			return false;
		};
	}
`;
function plantSupply(s) {
	const i = s.indexOf('\tfunction makeSupply(');
	if (i >= 0) return s.slice(0, i) + OLD_SUPPLY + s.slice(s.indexOf('\n\t}\n', i) + 3);
	return [["\t// ---- how far from won, as a guide only", OLD_SUPPLY + "\n\t// ---- how far from won, as a guide only"],
		["\t\t\tthis.changing = info.varying.slice();", "\t\t\tthis.lost = plain ? null : makeSupply(g, info);\n\t\t\tthis.changing = info.varying.slice();"],
		["\t\t\t\t\tif (id < 0) continue;\n\t\t\t\t\tif (this.guided) this", "\t\t\t\t\tif (id < 0) continue;\n\t\t\t\t\tif (job.lost && job.lost(board.objects)) { if (!this.guided) (this.shut = this.shut || new Set()).add(id); continue; }\n\t\t\t\t\tif (this.guided) this"],
		["if (!this.guided) return this.next < this.store.n ? this.next++ : -1;", "if (!this.guided) { while (this.shut && this.shut.has(this.next)) this.next++; return this.next < this.store.n ? this.next++ : -1; }"]].reduce(swap, s);
}
const swap = (s, [a, b]) => { if (s.split(a).length !== 2) throw new Error('the solver has changed: can\'t find once: ' + a.trim().slice(0, 70)); return s.replace(a, () => b); };
const FAULTS = {
	'counting pieces, as first written': plantSupply,
	'too few targets, though more can be made': s => swap(s, ['!gainsClass(info, w.b, g) && nA > bits(w.b)', 'nA > bits(w.b)']),
	'goal pieces that go away are not noticed': s => swap(s, ['function losesClass(info, mask) {', 'function losesClass(info, mask) { return false;']),
	'what a rule forbids seems not to matter': s => swap(s, ['orInto(matter, c.missing);', '']),
	'marks nothing reads never keep a turn going': s => swap(s, ['!(again || g.once)', 'true']),
	'luck is not noticed': s => swap(s, ['&& this.info.exact && !(this.random.draws && this.info.chancy)', '&& this.info.exact']),
	'the last input is never tried': s => swap(s, ['for (let m = first; m < inputs.length; m++) {', 'for (let m = first; m < inputs.length - 1; m++) {']),
	'a joined piece seems never to change': s => swap(s, ['if (meets(k.mask, varying)) add(varying, k.to);', ';']),
	'lost: two parts of a rule in one cell are not noticed': s => swap(s, ['c.row !== row && c.writes && meets(c.writes.set, have)', 'false']),
	'lost: what goals share is not looked at together': s => swap(s, ['const joint = source(have);', 'const joint = have;']),
	'lost: cells that need a piece may stop needing it': s => swap(s, ['&& !losesClass(info, w.a) && w.b.some', '&& w.b.some']),
	'lost: what a piece comes from is not added': s => swap(s, ['if (plus.length <= list.length - plus.length) continue;', 'continue;']),
	'lost: going to another level is not noticed': s => swap(s, ["if (['win', 'goto', 'link'].some(c => info.commands.has(c))", "if (info.commands.has('win')"]),
	'one key: once without a player, always without': s => { if (!s.includes('job.playerless(from)')) throw new Error('not in this solver'); return s.split('job.playerless(from)').join('job.playerless(job.start)'); },
	'every win is called the shortest': s => swap(s, ['shortest: !!this.shortest', 'shortest: true']),
};
const build = (source, file) => { const m = { exports: {} }; new Function('module', 'exports', 'require', source + '\n//# sourceURL=' + file)(m, m.exports, require); return m.exports; };
function summary() {
	if (flag('certain')) { console.log(JSON.stringify(sure)); return; }
	console.log(JSON.stringify(tally));
	if (threwWith) console.log('threw, e.g.', threwWith);
	console.log("proofs behind 'impossible' (times used, times confirmed by the original engine):");
	for (const [k, [n, ok]] of Object.entries(proofs).sort((a, b) => b[1][0] - a[1][0])) console.log('   ', k.padEnd(36), n, ok);
}

const file = path.resolve(arg('solver', root + 'src/js/live/solver.js')), source = fs.readFileSync(file, 'utf8');
if (flag('self-test')) {
	let missed = 0;
	for (const [name, plant] of Object.entries(FAULTS)) {
		if (!name.includes(arg('fault', ''))) continue;
		tally = fresh(); proofs = {}; failures = [];
		let LiveSolver;
		try { LiveSolver = build(plant(source), 'planted.js'); } catch (e) { console.log('NOT PLANTED ', name, '-', e.message); missed++; continue; }
		const t = Date.now();
		// Faults the solver has by itself don't count as finding this one.
		const honest = build(source, 'honest.js');
		let found = null;
		const saved = () => fs.readdirSync(path.join(__dirname, 'impossible-cases')).filter(f => f.endsWith('.txt')).filter(f => { const g = load(fs.readFileSync(path.join(__dirname, 'impossible-cases', f), 'utf8')), p = FastEngine.compile(g.state), ask = L => g.levels.some(l => check(L, g, p, l, 3, true)); return ask(LiveSolver) && !ask(honest); });
		if (flag('quick')) { const f = saved(); console.log(f.length ? 'saved       ' : 'NO SAVED ONE', name, '-', f.join(', ')); if (!f.length) missed++; continue; }
		for (let k = 0; k < 40 && !found && Date.now() - t < 240000; k++) {
			const at = seed = (+arg('seed', 1) + k * 1000003) | 0; failures = []; hunt(LiveSolver, { cases: 150, quiet: true, stopAt: 1, kind: arg('kind') });
			if (!failures.length) continue;
			const f = failures[0]; seed = at; failures = []; hunt(honest, { cases: f.case + 1, quiet: true, stopAt: 1, kind: arg('kind') });
			if (!failures.length || failures[0].case !== f.case) found = f;
		}
		if (!found) {
			// The hunt can miss a rare one that a saved game shows every time.
			const f = saved()[0];
			if (f) { console.log('found       ', name, '- not by the hunt, but by the saved game', f); continue; }
		}
		console.log(found ? 'found       ' : 'MISSED      ', name, '-', found ? `after ${tally.games} games, ${((Date.now() - t) / 1000).toFixed(0)} s: ${found.bad.kind} (${found.from})` : `${tally.games} games`);
		if (!found) missed++;
	}
	process.exit(missed ? 1 : 0);
}
const LiveSolver = build(source, file);
function checkFiles(files) {
	for (const f of files) {
		const g = load(fs.readFileSync(f, 'utf8'));
		if (!g) { console.log(path.basename(f), 'does not compile'); process.exitCode = 1; continue; }
		const p = FastEngine.compile(g.state), bad = g.levels.map(l => check(LiveSolver, g, p, l, 3)).filter(Boolean);
		console.log(path.basename(f), bad.length ? 'WRONG ' + bad.map(b => b.kind + ': ' + b.text).join('; ') : 'right');
		failures.push(...bad);
	}
}
const CASES = path.join(__dirname, 'impossible-cases');
checkFiles(fs.readdirSync(CASES).filter(f => f.endsWith('.txt')).sort().map(f => path.join(CASES, f)));
if (flag('one-key')) {
	// The solver tries only one key when no player is on the board. Is it so, on the original engine, that every key does the same then?
	seed = +arg('seed', 1) | 0;
	const end = Date.now() + +arg('minutes', 2) * 60000;
	let boards = 0, acted = 0, changed = 0, wrong = 0;
	while (Date.now() < end) {
		const kind = pick(['made', 'used', 'shortcuts', 'lucky', 'dev', 'dev']);
		let spec = null, g;
		if (kind === 'dev') { const G = devGame(); if (!G) continue; g = G.g; } else {
			spec = kind === 'made' ? madeUp() : kind === 'used' ? usedUp() : kind === 'shortcuts' ? shortcuts() : lucky();
			g = load(text(spec));
			if (!g) continue;
		}
		const player = LiveSolver.readGame(g.state).player, S = player.length, keys = g.program.inputs;
		for (let k = 0; k < 8; k++) {
			const l = spec ? throwBoard(g, spec) : devBoard(g), b = g.program.board(l.width, l.height), from = l.objects.map((v, i) => v & ~player[i % S]), seen = new Set(), s0 = rnd(1e9);
			for (const d of keys) {
				let x = s0 | 1;
				b.setRandom(() => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; });
				b.load(from);
				const f1 = b.turn(d), o1 = b.objects.join();
				b.load(from);
				const f2 = b.move(d);
				seen.add([f1, o1, f2, b.objects.join()].join('|'));
				if (o1 !== from.join()) changed++;
				acted++;
			}
			boards++;
			if (seen.size > 1) { wrong++; if (wrong < 4) console.log('KEYS DIFFER', spec ? 'made up: ' + spec.rules.join(' ; ') : 'dev game'); }
		}
	}
	console.log(`${boards} boards without a player, ${acted} keys pressed, ${changed} of them changed the board; keys that differ: ${wrong} boards`);
	process.exit(wrong || failures.length ? 1 : 0);
}
if (flag('files')) checkFiles(process.argv.slice(process.argv.indexOf('--files') + 1).filter(a => a.endsWith('.txt')));
else {
	seed = +arg('seed', 1) | 0;
	const minutes = arg('minutes'), cases = arg('cases');
	hunt(LiveSolver, { minutes: minutes ? +minutes : Infinity, cases: cases ? +cases : minutes ? Infinity : 2000, kind: arg('kind'), stopAt: failures.length + +arg('stop-at', 40) });
	console.log('');
}
summary();
console.log(failures.length ? `FAILED: ${failures.length} wrong` : 'nothing wrong found');
process.exitCode = failures.length ? 1 : process.exitCode || 0;
