// Plays random moves in the original engine and in FastEngine side by side and
// stops at the first difference. For work on fast_engine.js; the official check
// is match.js.
//
//   node tools/live/match-dev.js [--moves 300] [--game text] [--backend js|wasm] [--part 1/2] [--seed 1] [--speed]
//        [--fuzz 200 [--first 1] [--print]]  made-up games numbered from first instead of the examples
//        [--seconds 5]  at most this long per game  [--tables | --no-tables]  force how rules are written  [--wide]  search as on big boards
'use strict';
const path = require('path');
const { devGames, read } = require('./corpus.js');
const { makeEngine } = require('../lib/engine.js');
const FastEngine = require(process.env.FE || path.join(__dirname, '../../src/js/live/fast_engine.js'));

const args = process.argv.slice(2);
const option = (name, value) => args.includes('--' + name) ? args[args.indexOf('--' + name) + 1] : value;
const MOVES = +option('moves', 300), ONLY = option('game', ''), BACKEND = option('backend', 'wasm'), SEED = +option('seed', 1), SECONDS = +option('seconds', 1e9);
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
		if (e) T_flags |= 64; else if (d === false && !T_trial) T_flags |= 8;		// only the cancel command undoes with these arguments
		return T_undo(a, b, c, d, e);
	};
	var T_nosave = false, T_apply = applyRules;
	applyRules = function (a, b, c, d, e) { T_apply(a, b, c, d, e); if (!T_trial) T_nosave = curLevel.commandQueue.includes('nosave'); };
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

function playGame(name, source) {
	const run = makeEngine(EXTRA);
	run('unitTesting = true; s => { compile(["loadLevel", 0], s); }')(FUZZ ? source : read(name));
	run('unitTesting = false');
	const state = run('state');
	const t0 = Date.now();
	const program = FastEngine.compile(state);
	if (program.unsupported) return { name, unsupported: program.unsupported };
	program.backend = BACKEND;
	if (args.includes('--tables')) program.tables = true;
	if (args.includes('--no-tables')) program.tables = false;
	if (args.includes('--wide')) program.wide = true;		// search every board as a big one
	const levels = state.levels.map((l, i) => i).filter(i => state.levels[i].objects && state.levels[i].objects.length);
	const pick = rng(SEED * 7919 + name.length);
	const T_nosave = run('() => T_nosave'), T_turn = run('T_turn'), T_load = run('T_load'), objects = run('() => curLevel.objects');
	const inputs = program.inputs.slice();
	const mouse = ['lmbID', 'rmbID', 'dragID', 'rdragID', 'lmbupID', 'rmbupID'].map(k => state[k]).filter(x => x >= 0);
	const seen = {}, r = { name, moves: 0, turns: 0, seen, tOld: 0, tNew: 0 };
	let left = 0, level = 0, b, w, h, next = 0;
	const log = [];
	while (r.moves < MOVES && Date.now() - t0 < SECONDS * 1000) {
		if (left-- <= 0) {
			level = levels[next++ % levels.length];
			left = 10 + Math.floor(pick() * 60);
			({ width: w, height: h } = state.levels[level]);
			T_load(level);
			b = program.board(w, h);
			if (b.backend && b.backend !== BACKEND) return { name, bad: `asked for ${BACKEND}, got ${b.backend}` };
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
			const nosave = !!(f2 & F.NOSAVE); f2 &= ~F.NOSAVE;		// means something only when the board changed and stays
			const z = process.hrtime.bigint();
			r.tOld += Number(m - a); r.tNew += Number(z - m);
			for (const k in F) if (f1 & F[k]) seen[k] = (seen[k] || 0) + 1;
			if (r1.count) seen.random = (seen.random || 0) + 1;
			const show = what => ({ ...r, bad: `${what} at level ${level} (${w}x${h}) after ${log.length} turns: ${log.slice(-12).join(' ')}; original ${names(f1)}, fast ${names(f2)}${crash1 ? ' ' + crash1.stack.split('\n').slice(0, 3).join(' ') : ''}` });
			// A trial tick that undoes its own turn: the original's own undo is already done, so nothing is left to do.
			if ((f1 & F.UNDO) && (f1 & F.AGAIN) && dir !== -1 && !(f2 & F.UNDO)) f1 &= ~F.UNDO;
			if (f1 !== f2) return show('different flags');
			if ((f1 & F.CHANGED) && nosave !== T_nosave()) return show('different NOSAVE');
			if (nosave) seen.NOSAVE = (seen.NOSAVE || 0) + 1;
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

// ---------------------------------------------------------------- made-up games
// Small nonsense games that use every feature often, to reach the corners that real games seldom do.
function inventGame(seed, dropped) {
	const r = rng(seed * 1000003 + 17), int = n => Math.floor(r() * n), one = list => list[int(list.length)], chance = p => r() < p;
	const layers = 2 + int(6), wide = chance(0.25);
	const objects = [];
	const collision = [['Background']];
	for (let l = 0; l < layers; l++) {
		const list = [];
		for (let k = 0, n = 1 + int(wide ? 7 : 3); k < n; k++) { const name = 'O' + l + 'x' + k; list.push(name); objects.push(name); }
		collision.push(list);
	}
	const playerObjects = [one(objects)];
	if (chance(0.3)) playerObjects.push(one(objects));
	const mates = one(collision.slice(1).concat([objects]));
	const props = { PropA: collision[1 + int(layers)], PropB: mates, PropC: [one(objects), one(objects)].filter((x, i, a) => a.indexOf(x) === i) };
	const names = () => chance(0.2) ? 'Player' : chance(0.25) ? one(['PropA', 'PropB', 'PropC']) : one(objects);
	const L = [];
	const say = t => L.push(t);
	say('title fuzz'); say('author fuzz');
	const mouse = chance(0.15);
	if (mouse) say('mouse_clicks');
	if (chance(0.12)) say('require_player_movement');
	if (chance(0.12)) say('local_radius ' + (1 + int(3)));
	if (chance(0.1)) say('noaction');
	if (chance(0.1)) say('realtime_interval 1');
	say(''); say('========'); say('OBJECTS'); say('========'); say('');
	for (const o of ['Background', ...objects]) { say(o); say('red'); say(''); }
	say('======='); say('LEGEND'); say('======='); say('');
	say('Player = ' + [...new Set(playerObjects)].join(' or '));
	for (const p in props) say(p + ' = ' + props[p].join(' or '));
	const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ', keys = [];
	say('. = Background');
	objects.forEach((o, i) => { if (letters[i]) { say(letters[i] + ' = ' + o); keys.push(letters[i]); } });
	const pair = [one(collision[1]), one(collision[layers])];
	say('0 = ' + pair.join(' and ')); keys.push('0');
	say('======='); say('SOUNDS'); say('======='); say('');
	for (let k = 0, n = chance(0.5) ? int(12) : 0; k < n; k++) say(`${one(objects)} ${one(['move', 'move', 'cantmove', 'create', 'destroy', 'move up', 'move horizontal'])} ${1000 + int(90000) * 100 + 3}`);
	say('================'); say('COLLISIONLAYERS'); say('================'); say('');
	for (const c of collision) say(c.join(', '));
	say('======'); say('RULES'); say('======'); say('');

	const dirs = ['>', '<', '^', 'v', 'up', 'down', 'left', 'right', 'moving', 'stationary', 'action', 'horizontal', 'perpendicular', 'parallel', 'orthogonal', 'no', 'no'].concat(mouse ? ['lclick', 'rclick'] : []);
	const outDirs = ['>', '<', '^', 'v', 'up', 'down', 'left', 'right', 'randomdir', 'stationary', 'action'];
	function rule(late, gosubs) {
		const pre = [], rows = [], after = [];
		if (chance(0.2)) pre.push(one(['up', 'down', 'left', 'right', 'horizontal', 'vertical']));
		if (chance(0.15)) pre.push('random'); else if (chance(0.12)) pre.push('once');
		if (!late && chance(0.25)) pre.push('rigid');
		if (chance(0.15)) pre.push('global');
		const rowCount = chance(0.6) ? 1 : chance(0.8) ? 2 : 3;
		for (let k = 0; k < rowCount; k++) {
			const cells = [], out = [], n = 1 + int(chance(0.8) ? 3 : 5);
			let dots = 0;
			for (let c = 0; c < n; c++) {
				if (c > 0 && dots < 2 && chance(0.15)) { cells.push('...'); out.push('...'); dots++; }
				const left = [], right = [], used = new Set();
				for (let q = 0, m = chance(0.15) ? 0 : 1 + int(2); q < m; q++) {
					const o = names(); if (used.has(o)) continue; used.add(o);
					const d = late ? (chance(0.25) ? 'no' : '') : chance(0.45) ? one(dirs) : '';
					left.push(d + ' ' + o);
					if (d === 'no') { if (chance(0.3)) right.push(o); continue; }
					if (chance(0.8)) right.push((late ? '' : chance(0.6) ? (outDirs.includes(d) || d === '' || chance(0.5) ? one(outDirs) : d) : d === 'stationary' ? '' : d) + ' ' + o);
				}
				if (chance(0.25)) right.push((chance(0.2) ? 'random ' + one(['PropA', 'PropB', 'PropC', one(objects)]) : (chance(0.15) ? 'randomdir ' : '') + one(objects)));
				cells.push(left.join(' ')); out.push(right.join(' '));
			}
			rows.push('[ ' + cells.join(' | ') + ' ]'); after.push('[ ' + out.join(' | ') + ' ]');
		}
		const commands = [];
		if (chance(0.25)) commands.push(one(['again', 'again', 'again', 'cancel', 'cancel', 'restart', 'win', 'checkpoint', 'undo', 'nosave', 'quit', 'link', 'sfx1']));
		if (chance(0.06)) commands.push(one(['again', 'win', 'cancel', 'restart', 'checkpoint']));
		if (gosubs.length && chance(0.3)) commands.push('gosub ' + one(gosubs)); else if (chance(0.03)) commands.push('message hello'); else if (chance(0.02)) commands.push('goto Two');
		return `${late ? 'late ' : ''}${pre.join(' ')} ${rows.join(' ')} -> ${commands.length && chance(0.4) ? '' : after.join(' ')} ${commands.join(' ')}`;
	}
	const subs = chance(0.25) ? ['first', 'second'].slice(0, 1 + int(2)) : [];
	for (const late of [false, true]) {
		const count = late ? int(5) : 1 + int(8);
		let open = false;
		for (let k = 0; k < count; k++) {
			if (!subs.length || chance(0.5)) {
				if (!open && chance(0.12)) { say('startloop'); open = true; } else if (open && chance(0.4)) { say('endloop'); open = false; }
			}
			say((k > 0 && !open && chance(0.2) ? '+ ' : '') + rule(late, late ? [] : subs));
		}
		if (open) say('endloop');
	}
	for (const s of subs) { say('subroutine ' + s); for (let k = 0, n = 1 + int(2); k < n; k++) say(rule(false, chance(0.1) ? subs : [])); }
	say('=============='); say('WINCONDITIONS'); say('=============='); say('');
	for (let k = 0, n = int(3); k < n; k++) say(one([`some ${names()}`, `no ${names()}`, `all ${names()} on ${names()}`, `some ${names()} on ${names()}`, `no ${names()} on ${names()}`]));
	say('======='); say('LEVELS'); say('======='); say('');
	const level = () => {
		const w = 1 + int(chance(0.1) ? 36 : 7), h = 1 + int(chance(0.1) ? 36 : 7), full = 0.2 + r() * 0.6;
		for (let y = 0; y < h; y++) say(Array.from({ length: w }, () => r() < full ? one(keys) : '.').join(''));
		say('');
	};
	say('section One'); say(''); level(); level();
	say('section Two'); say(''); level();
	return L.filter((_, i) => !dropped.has(i + 1)).join('\n');
}
// Removes the lines the compiler objects to until it is content.
function inventValid(seed) {
	let text = inventGame(seed, new Set());
	for (let tries = 0; tries < 12; tries++) {
		const run = makeEngine('var T_lines = []; logError = function (t, line) { errorCount++; T_lines.push(line === undefined ? -1 : line); }; logErrorNoLine = function () { errorCount++; T_lines.push(-1); };');
		const compile = run('unitTesting = true; s => { compile(["loadLevel", 0], s); }');
		// The original compiler can take for ever over a rule with many property names in it: give up on those.
		try { require('vm').runInNewContext('compile(text)', { compile, text }, { timeout: 3000 }); } catch (e) { return null; }
		const bad = [...new Set(run('T_lines'))].filter(x => x > 0);
		if (!run('T_lines').length) return run('!!state.rules') ? text : null;
		if (!bad.length) return null;
		text = text.split('\n').filter((_, i) => !bad.includes(i + 1)).join('\n');
	}
	return null;
}

const FUZZ = +option('fuzz', 0), FIRST = +option('first', 1);
const games = FUZZ ? Array.from({ length: FUZZ }, (_, i) => 'made-up ' + (FIRST + i)).filter((_, i) => i % PARTS === PART - 1) : devGames().filter(n => n.includes(ONLY)).filter((_, i) => i % PARTS === PART - 1);
let good = 0, total = 0, skipped = 0;
const bad = [], seenAll = {};
for (const name of games) {
	let r;
	const t = Date.now();
	let source;
	if (FUZZ) { source = inventValid(+name.split(' ')[1]); if (!source) { skipped++; continue; } if (args.includes('--print')) console.log(source); }
	try { r = playGame(name, source); } catch (e) { r = { name, bad: 'fell over: ' + e.stack.split('\n').slice(0, 4).join(' | ') }; }
	total += r.moves || 0;
	if (r.bad || r.unsupported) { bad.push(name); console.log(`NO  ${name}: ${r.bad || 'unsupported: ' + r.unsupported}`); } else good++;
	for (const k in r.seen) seenAll[k] = (seenAll[k] || 0) + 1;
	if (SPEED && r.seen && !r.bad) console.log(`${name}: ${r.turns} turns, original ${(1e9 * r.turns / r.tOld).toFixed(0)}/s, fast ${(1e9 * r.turns / r.tNew).toFixed(0)}/s, ${Object.entries(r.seen).map(x => x.join(' ')).join(', ')}; ${Date.now() - t} ms`);
}
console.log(`${good} of ${games.length - skipped} games match (${total} moves). Games in which each thing happened:`, JSON.stringify(seenAll));
process.exitCode = bad.length ? 1 : 0;
