// For testing the referee: the original engine dressed up as the fast one, with a
// fault planted on purpose. An honest copy must pass; every faulty one must be caught.
//
//   node tools/live/match.js --self-test
//   node tools/live/match.js --game microban.txt --sabotage wrong-cell
'use strict';
const { F } = require('./match_original.js');

// Each fault, a development game where it can show, and what it does.
const FAULTS = [
	['skip-rule', 'microban.txt', 'the last rule line is missing'],
	['skip-direction', 'heroes_of_sokoban.txt', 'one rule is missing in one direction only'],
	['skip-late', 'heroes_of_sokoban_3.txt', 'the last late rule is missing'],
	['swap-rules', 'heroes_of_sokoban_3.txt', 'two neighbouring rule groups in the wrong order'],
	['swap-draws', 'dropswap.txt', 'two random numbers used in the wrong order, once'],
	['extra-draw', 'dropswap.txt', 'one random number too many, once'],
	['wrong-cell', 'microban.txt', 'one object wrong in one cell, once in 2,000 turns'],
	['missed-again', 'collapse.txt', 'AGAIN not reported, once in 300 times'],
	['extra-again', 'collapse.txt', 'one AGAIN too many, once'],
	['missed-win', 'limerick.txt', 'a win not reported, once'],
	['false-win', 'microban.txt', 'a win that is none, once'],
	['won-lies', 'microban.txt', 'won() is always false or always true, the turns are right'],
	['missed-cancel', 'modality.txt', 'a cancel not reported, once'],
	['cancel-kept', 'modality.txt', 'the board not put back after a cancel, once'],
	['missed-restart', 'manic_ammo.txt', 'a restart not reported, once'],
	['missed-checkpoint', 'plus/kye.txt', 'a checkpoint not reported, once'],
	['missed-message', 'plus/kye.txt', 'a message not reported, once'],
	['missed-movement', 'blockfaker.txt', 'require_player_movement ignored'],
	['missed-tick', 'chaos wizard.txt', 'ticks do nothing'],
	['wrong-click', 'next/picross.txt', 'clicks land one cell off'],
	['stale-board', 'microban.txt', 'load() leaves one cell as it was, once in 50 loads'],
	['bad-move', 'collapse.txt', 'move() forgets the last AGAIN turn'],
	['unsupported', 'microban.txt', 'the engine says it cannot do this game'],
	['throws', 'microban.txt', 'the engine throws, once'],
	['hangs', 'microban.txt', 'the engine never returns'],
];

function standInEngine(own, fault) {
	const bits = F;
	return {
		F: bits,
		compile(state) {
			const drop = (groups, g, r) => { groups[g].splice(r, 1); if (!groups[g].length) throw new Error('the fault would empty a rule group'); };
			if (fault === 'skip-rule' || fault === 'skip-late') {
				// Never matches, but stays in place, so nothing else moves.
				const groups = fault === 'skip-late' ? state.lateRules : state.rules, line = groups[groups.length - 1][0].lineNumber;
				for (const g of groups) for (const r of g) if (r.lineNumber === line) { r.findMatches = () => []; r.tryApply = () => false; }
			}
			if (fault === 'skip-direction') drop(state.rules, 0, state.rules[0].length - 1);
			if (fault === 'swap-rules') [state.rules[0], state.rules[1]] = [state.rules[1], state.rules[0]];
			if (fault === 'missed-movement') delete state.metadata.require_player_movement;
			const count = { turns: 0, draws: 0, loads: 0, told: 0, seen: {} };	// over the whole run, not one board
			return {
				unsupported: fault === 'unsupported' ? 'this is only a test' : null,
				board: (w, h) => sabotage(own.standIn(w, h), fault, w, h, own.stride, count),
			};
		},
	};
}

function sabotage(b, fault, width, height, stride, count) {
	let kept = null;
	const nth = (what, n) => (count.seen[what] = (count.seen[what] || 0) + 1) === n;
	const plain = b.turn;
	const load = b.load;
	if (fault === 'stale-board') b.load = a => {
		const old = b.objects[(b.objects.length >> 1)];
		load(a);
		if (++count.loads % 50 === 0) b.objects[b.objects.length >> 1] = old;
	};
	if (fault === 'swap-draws' || fault === 'extra-draw') {
		const set = b.setRandom;
		b.setRandom = fn => set(() => {
			const draws = ++count.draws;
			if (fault === 'extra-draw' && draws === 100) fn();
			if (fault === 'swap-draws' && draws === 100) { kept = fn(); return fn(); }
			if (kept !== null) { const k = kept; kept = null; return k; }
			return fn();
		});
	}
	b.turn = (dir, coord, id) => {
		const turns = ++count.turns;
		const before = new Int32Array(b.objects);
		if (fault === 'missed-tick' && dir === -1) return 0;
		if (fault === 'wrong-click' && dir >= 6) coord = (coord + 1) % (width * height);
		if (fault === 'throws' && turns === 700) throw new Error('planted');
		if (fault === 'hangs' && turns === 700) for (;;);
		let f = plain(dir, coord, id);
		if (fault === 'wrong-cell' && turns % 2000 === 0) { b.objects[(turns / 2000 * 7) % (width * height) * stride] ^= 2; f |= F.CHANGED; }
		if (fault === 'missed-again' && (f & F.AGAIN) && nth('again', 300)) f &= ~F.AGAIN;
		if (fault === 'extra-again' && !(f & (F.AGAIN | F.WIN)) && turns >= 300 && nth('extra', 1)) f |= F.AGAIN;
		if (fault === 'missed-win' && (f & F.WIN) && nth('win', 2)) f &= ~F.WIN;
		if (fault === 'false-win' && !(f & F.WIN) && turns === 900) f |= F.WIN;
		if (fault === 'missed-cancel' && (f & F.CANCEL) && nth('cancel', 20)) f &= ~F.CANCEL;
		if (fault === 'cancel-kept' && (f & F.CANCEL) && nth('kept', 20)) b.objects[0] ^= 2;
		if (fault === 'missed-restart' && (f & F.RESTART) && nth('restart', 2)) f &= ~F.RESTART;
		if (fault === 'missed-checkpoint' && (f & F.CHECKPOINT) && nth('checkpoint', 2)) f &= ~F.CHECKPOINT;
		if (fault === 'missed-message' && (f & F.MESSAGE) && nth('message', 2)) f &= ~F.MESSAGE;
		return f;
	};
	const turn = b.turn;
	b.move = (dir, coord, id) => {
		let f = turn(dir, coord, id), all = f, n = 0;
		while ((f & F.AGAIN) && n++ < 500) {
			const before = new Int32Array(b.objects);
			f = turn(-1); all |= f;
			if (fault === 'bad-move' && !(f & F.AGAIN)) b.objects.set(before);
		}
		return all & ~F.AGAIN;
	};
	if (fault === 'won-lies') { const won = b.won; b.won = () => { const w = won(); return ++count.told > 40 ? !w : w; }; }
	return b;
}

async function selfTest(play, options) {
	const base = { ...options, quiet: true, moves: 6000, rearranged: 2000, patience: 8000 };
	const games = [...new Set(FAULTS.map(f => f[1]))];
	let ok = true;
	const t0 = Date.now();
	const honest = await play(games, { ...base, sabotage: '' });
	for (const g of honest.list) {
		const good = g.verdict === 'pass';
		if (!good) { ok = false; console.log(`WRONG   honest copy of ${g.game}: ${g.verdict} ${g.compileError || g.broken || g.refereeError || (g.mismatches[0] && g.mismatches[0].what)}`); }
	}
	console.log(`${honest.list.filter(g => g.verdict === 'pass').length} of ${honest.list.length} honest copies pass (${honest.list.reduce((s, g) => s + g.real.turns + g.rearranged.turns, 0)} boards)`);
	let caught = 0;
	for (const [fault, game, what] of FAULTS) {
		const { list: [g] } = await play([game], { ...base, sabotage: fault });
		const m = g.mismatches[0], said = g.compileError || (m && `${m.what.split('\n')[0]}${m.cells && m.cells.length ? ` (${m.cells.length} cells)` : ''}, episode ${m.episode} move ${m.move}`);
		if (g.verdict === 'FAIL') caught++; else ok = false;
		console.log(`${g.verdict === 'FAIL' ? 'caught ' : 'MISSED '} ${fault.padEnd(18)} ${what}\n          ${g.verdict === 'FAIL' ? String(said).split('\n')[0] : `${g.verdict} ${g.refereeError || g.broken || ''}`}`);
	}
	console.log(`\n${caught} of ${FAULTS.length} planted faults caught. ${((Date.now() - t0) / 1000).toFixed(0)} s.`);
	return ok;
}

module.exports = { standInEngine, selfTest, FAULTS };
