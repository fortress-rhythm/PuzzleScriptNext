// Plays random moves in the original engine and in FastEngine side by side and
// stops at the first difference. For work on fast_engine.js; the official check
// is match.js.
//
//   node tools/live/match-dev.js [--moves 300] [--game text] [--backend js|wasm] [--part 1/2] [--seed 1] [--speed]
'use strict';
const path = require('path');
const { devGames, read } = require('./corpus.js');
const { makeEngine } = require('../lib/engine.js');
const FastEngine = require(path.join(__dirname, '../../src/js/live/fast_engine.js'));

const args = process.argv.slice(2);
const option = (name, value) => args.includes('--' + name) ? args[args.indexOf('--' + name) + 1] : value;
const MOVES = +option('moves', 300), ONLY = option('game', ''), BACKEND = option('backend', 'js'), SEED = +option('seed', 1);
const [PART, PARTS] = option('part', '1/1').split('/').map(Number);
const SPEED = args.includes('--speed');
const F = FastEngine.F;

// The original, with the parts that leave the level replaced by notes that they were reached.
const EXTRA = `
	playSound = function () {};
	var T_flags = 0, T_left = false, T_goto;
	gotoLevel = function (i) { T_flags |= 128; T_left = true; T_goto = i; };
	gotoLink = function () { T_flags |= 256; T_left = true; };
	goToTitleScreen = gotoLevelSelectScreen = goToPauseScreen = function () { T_flags |= 512; T_left = true; };
	DoRestart = function () { T_flags |= 16; T_left = true; };
	showTempMessage = function () { T_flags |= 1024; };
	logErrorCacheable = function () { T_flags |= 2048; };
	storage_set = function () {};
	var T_undo = DoUndo;
	DoUndo = function (a, b, c, d, e) {
		if (e) T_flags |= 64; else if (curLevel.commandQueue.indexOf('cancel') >= 0 && !T_trial) T_flags |= 8;
		return T_undo(a, b, c, d, e);
	};
	var T_trial = false, T_process = processInput;
	processInput = function (dir, a, trial, bak, coord) {
		if (!trial) return T_process(dir, a, trial, bak, coord);
		const keep = T_flags; T_trial = true;
		try { return T_process(dir, a, trial, bak, coord); } finally { T_trial = false; T_flags = keep | T_flags & (64 | 128 | 256 | 512); }
	};
	function T_turn(dir, coord, obj, randomfn) {
		T_flags = 0; T_left = false; T_goto = undefined;
		winning = againing = textMode = titleScreen = false; hasUsedCheckpoint = false; linkStack = [];
		RandomGen = { uniform: randomfn };
		messagetext = '';
		const bak = backupLevel(), start = curLevel.objects.slice();
		backups = [bak];
		let gave = false;
		if (obj !== undefined) { const c = curLevel.getCell(coord); c.ibitset(obj); curLevel.setCell(coord, c); }
		processInput(dir, undefined, undefined, obj === undefined ? undefined : bak, coord);
		if (winning) T_flags |= 2;
		if (againing) T_flags |= 4;
		if (hasUsedCheckpoint) T_flags |= 32;
		winning = againing = textMode = false;
		if (T_left) { curLevel.objects.set(start); T_flags &= ~6; }
		for (let i = 0; i < start.length; i++) if (start[i] !== curLevel.objects[i]) { T_flags |= 1; break; }
		return T_flags;
	}
	function T_load(n) { curLevelNo = n; curLevel = state.levels[n].clone(); RebuildLevelArrays(); state.metadata = deepClone(state.default_metadata); oldflickscreendat = []; }
`;

function rng(seed) {		// mulberry32
	let a = seed | 0;
	const f = () => { f.count++; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
	f.count = 0;
	return f;
}

const names = f => Object.keys(F).filter(k => f & F[k]).join('+') || 'none';

function playGame(name) {
	const run = makeEngine(EXTRA);
	run('unitTesting = true; s => { compile(["loadLevel", 0], s); }')(read(name));
	run('unitTesting = false');
	const state = run('state');
	const t0 = Date.now();
	const program = FastEngine.compile(state);
	if (program.unsupported) return { name, unsupported: program.unsupported };
	program.backend = BACKEND;
	const levels = state.levels.map((l, i) => i).filter(i => state.levels[i].objects && state.levels[i].objects.length);
	const pick = rng(SEED * 7919 + name.length);
	const T_turn = run('T_turn'), T_load = run('T_load'), objects = run('() => curLevel.objects');
	const inputs = program.inputs.slice();
	const mouse = ['lmbID', 'rmbID', 'dragID', 'rdragID', 'lmbupID', 'rmbupID'].map(k => state[k]).filter(x => x >= 0);
	const seen = {}, r = { name, moves: 0, turns: 0, seen, tOld: 0, tNew: 0 };
	let left = 0, level = 0, b, w, h, next = 0;
	const log = [];
	while (r.moves < MOVES) {
		if (left-- <= 0) {
			level = levels[next++ % levels.length];
			left = 10 + Math.floor(pick() * 60);
			({ width: w, height: h } = state.levels[level]);
			T_load(level);
			b = program.board(w, h);
			b.load(state.levels[level].objects);
			log.length = 0;
			if (levels.length > 0 && 'run_rules_on_level_start' in state.metadata) { r.starts = true; }
		}
		let dir, coord, obj;
		if (program.usesMouse && pick() < 0.7) {
			coord = Math.floor(pick() * w * h);
			if (mouse.length && (pick() < 0.8 || !state.metadata.mouse_clicks)) { dir = 5; obj = mouse[Math.floor(pick() * mouse.length)]; } else dir = pick() < 0.7 ? 6 : 7;
		} else if (program.isRealtime && pick() < 0.4) dir = -1;
		else dir = inputs[Math.floor(pick() * inputs.length)];
		r.moves++;
		for (let ticks = 0; ticks < 60; ticks++) {
			const seed = Math.floor(pick() * 1e9), r1 = rng(seed), r2 = rng(seed);
			r.turns++;
			log.push(dir + (coord === undefined ? '' : '@' + coord + ':' + obj));
			let f1, f2, crash1 = null;
			const a = process.hrtime.bigint();
			try { f1 = T_turn(dir, coord, obj, r1); } catch (e) { crash1 = e; f1 = F.CRASH; }
			const m = process.hrtime.bigint();
			b.setRandom(r2);
			f2 = b.turn(dir, coord, obj);
			const z = process.hrtime.bigint();
			r.tOld += Number(m - a); r.tNew += Number(z - m);
			for (const k in F) if (f1 & F[k]) seen[k] = (seen[k] || 0) + 1;
			if (r1.count) seen.random = (seen.random || 0) + 1;
			const show = what => ({ ...r, bad: `${what} at level ${level} (${w}x${h}) after ${log.length} turns: ${log.slice(-12).join(' ')}; original ${names(f1)}, fast ${names(f2)}${crash1 ? ' ' + crash1.stack.split('\n').slice(0, 3).join(' ') : ''}` });
			// A trial tick that undoes its own turn: the original's own undo is already done, so nothing is left to do.
			if ((f1 & F.UNDO) && (f1 & F.AGAIN) && dir !== -1 && !(f2 & F.UNDO)) f1 &= ~F.UNDO;
			if (f1 !== f2) return show('different flags');
			if (f1 & F.CRASH) { left = 0; break; }
			const o1 = objects();
			for (let i = 0; i < o1.length; i++) if (o1[i] !== b.objects[i]) return show(`different board in cell ${i / b.code.S | 0}`);
			if (r1.count !== r2.count) return show(`random numbers drawn ${r1.count} and ${r2.count}`);
			if (f1 & (F.WIN | F.RESTART)) { left = 0; break; }
			if (!(f1 & F.AGAIN)) break;
			dir = -1; coord = obj = undefined;
		}
	}
	return r;
}

const games = devGames().filter(n => n.includes(ONLY)).filter((_, i) => i % PARTS === PART - 1);
let good = 0, total = 0;
const bad = [], seenAll = {};
for (const name of games) {
	let r;
	const t = Date.now();
	try { r = playGame(name); } catch (e) { r = { name, bad: 'fell over: ' + e.stack.split('\n').slice(0, 4).join(' | ') }; }
	total += r.moves || 0;
	if (r.bad || r.unsupported) { bad.push(name); console.log(`NO  ${name}: ${r.bad || 'unsupported: ' + r.unsupported}`); } else good++;
	for (const k in r.seen) seenAll[k] = (seenAll[k] || 0) + 1;
	if (SPEED && !r.bad) console.log(`${name}: ${r.turns} turns, original ${(1e9 * r.turns / r.tOld).toFixed(0)}/s, fast ${(1e9 * r.turns / r.tNew).toFixed(0)}/s, ${Object.entries(r.seen).map(x => x.join(' ')).join(', ')}; ${Date.now() - t} ms`);
}
console.log(`${good} of ${games.length} games match (${total} moves). Games in which each thing happened:`, JSON.stringify(seenAll));
process.exitCode = bad.length ? 1 : 0;
