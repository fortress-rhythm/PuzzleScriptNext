#!/usr/bin/env node
// Checks the workshop games on the real PuzzleScript Next engine.
//
//   node workshop/check.js               every game compiles, every level is won by its
//                                        solution in solutions.json, and every SWITCH and
//                                        LIST suggestion compiles. Fast: this is what CI runs.
//   node workshop/check.js --record      search for the shortest solution to every level
//                                        and write them to solutions.json. Run it after
//                                        changing a level.
//   node workshop/check.js --report      also search every level under every SWITCH and
//                                        LIST suggestion, one at a time: which levels break,
//                                        and which get shorter or longer. Slow (minutes).
//   node workshop/check.js my-game.txt   search a game that has no stored solutions, such
//                                        as one a participant made. --report works here too.
//
// The search is breadth-first over the arrow keys, so a solution it finds is a
// shortest one, which is a rough measure of difficulty. It gives up after
// STATE_LIMIT positions.
//
// The games mark what a participant may change with comment lines:
//   // SWITCH: ...         the next line is a rule, prelude line or win condition,
//                          written as  // something  (switched off)
//   // LIST: ...           comment lines, one of them  // Try: X , then  Name = ... ;
//                          X is a suggested value for the list
// Keep those markers when editing a game, so this script keeps testing them.

'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeEngine } = require('../drills/check.js');

const GAMES = path.join(__dirname, 'games');
const SOLUTIONS = path.join(__dirname, 'solutions.json');
const STATE_LIMIT = 300000;

const engine = makeEngine();
const run = code => vm.runInContext(code, engine);
vm.runInContext(`
	function __start(src, index) {
		unitTesting = true; errorStrings = []; errorStringsOnly = []; errorCount = 0; __won = false;
		compile(["loadLevel", index], src, null);
		__settle();
	}
	function __compileOnly(src) {
		__start(src, 0);
		return { errors: errorCount, messages: errorStringsOnly.map(s => String(s).replace(/<[^>]*>/g, '')),
			levels: state.levels ? state.levels.map(l => l.message === undefined) : [] };
	}
	function __replay(src, index, keys) {
		__start(src, index);
		for (const k of keys) {
			if (__won) break;
			processInput('ULDR'.indexOf(k));
			__settle();
		}
		return __won;
	}
	function __solve(src, index, limit) {
		__start(src, index);
		if (__won) return { moves: '', states: 1 };
		const seen = new Set([curLevel.objects.join(',')]);
		let frontier = [{ bak: backupLevel(), path: '' }];
		while (frontier.length) {
			const next = [];
			for (const node of frontier) {
				for (let d = 0; d < 4; d++) {
					restoreLevel(node.bak);
					__won = false; againing = false; backups = [];
					processInput(d);
					__settle();
					if (__won) return { moves: node.path + 'ULDR'[d], states: seen.size };
					const key = curLevel.objects.join(',');
					if (seen.has(key)) continue;
					seen.add(key);
					if (seen.size > limit) return { moves: null, states: seen.size, limited: true };
					next.push({ bak: backupLevel(), path: node.path + 'ULDR'[d] });
				}
			}
			frontier = next;
		}
		return { moves: null, states: seen.size };
	}
`, engine);

// Each marked change, as the whole game with that one change made.
function variants(src) {
	const lines = src.split('\n');
	const out = [];
	for (let i = 0; i + 1 < lines.length; i++) {
		const sw = lines[i].match(/^\s*\/\/\s*SWITCH:\s*(.*)$/);
		if (sw) {
			const target = lines[i + 1];
			if (!/^\s*\/\/\s*\S/.test(target)) throw new Error(`line ${i + 2}: a SWITCH must be followed by a switched-off line`);
			const on = lines.slice();
			on[i + 1] = target.replace(/^(\s*)\/\/\s?/, '$1');
			out.push({ name: `SWITCH ${sw[1]}`, src: on.join('\n') });
			continue;
		}
		if (/^\s*\/\/\s*LIST:/.test(lines[i])) {
			// comment lines, one of them "// Try: X", then the list itself
			let j = i, tryValue = null;
			for (; j < lines.length && /^\s*\/\//.test(lines[j]); j++) {
				const t = lines[j].match(/Try:\s*([^()]*?)\s*(\(.*)?$/);
				if (t) tryValue = t[1];
			}
			const m = (lines[j] || '').match(/^(\s*\w+\s*=\s*)(.*)$/);
			if (!m || !tryValue) throw new Error(`line ${i + 1}: a LIST needs a "// Try: ..." line, then  Name = ...`);
			const changed = lines.slice();
			changed[j] = m[1] + tryValue;
			out.push({ name: `LIST ${m[1].trim()} ${tryValue}`, src: changed.join('\n') });
		}
	}
	return out;
}

// The indexes in state.levels of the real levels, skipping messages.
function levelIndexes(src) {
	const info = run(`__compileOnly(${JSON.stringify(src)})`);
	if (info.errors) return { errors: info.messages };
	return { indexes: info.levels.flatMap((isLevel, i) => isLevel ? [i] : []) };
}

const solve = (src, index) => run(`__solve(${JSON.stringify(src)}, ${index}, ${STATE_LIMIT})`);
const replay = (src, index, keys) => run(`__replay(${JSON.stringify(src)}, ${index}, ${JSON.stringify(keys)})`);
const describe = r => r.moves !== null ? `${r.moves.length} moves` : r.limited ? 'search gave up' : 'CANNOT BE WON';

function checkGame(file, opts, stored) {
	const name = path.basename(file);
	const src = fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
	console.log(`\n${path.relative(process.cwd(), file)}`);
	const lv = levelIndexes(src);
	if (lv.errors) {
		console.log('  FAIL  does not compile:\n        ' + lv.errors.join('\n        '));
		return { bad: 1 };
	}
	let bad = 0;
	const known = stored[name] || [];
	const found = [];
	lv.indexes.forEach((index, n) => {
		const keys = known[n];
		if (keys !== undefined && !opts.record) {
			const ok = replay(src, index, keys);
			if (!ok) bad++;
			found.push({ moves: keys });
			console.log(`  ${ok ? 'ok  ' : 'FAIL'}  level ${n + 1}: ${ok ? `won in ${keys.length} moves` : `its stored solution ${keys || '(none)'} no longer wins: if you changed the level, run --record`}`);
			return;
		}
		const r = solve(src, index);
		found.push(r);
		if (r.moves === null) bad++;
		console.log(`  ${r.moves !== null ? 'ok  ' : 'FAIL'}  level ${n + 1}: ${describe(r)}${r.moves !== null ? `  ${r.moves}` : ''}`);
	});
	for (const v of variants(src)) {
		if (!opts.report) {
			const info = run(`__compileOnly(${JSON.stringify(v.src)})`);
			if (info.errors) { bad++; console.log(`  FAIL  ${v.name}: does not compile:\n        ` + info.messages.join('\n        ')); }
			else console.log(`  ok    ${v.name}: compiles`);
			continue;
		}
		const vlv = levelIndexes(v.src);
		if (vlv.errors) { bad++; console.log(`  FAIL  ${v.name}: does not compile:\n        ` + vlv.errors.join('\n        ')); continue; }
		const cells = vlv.indexes.map((index, n) => {
			const r = solve(v.src, index);
			const was = found[n] && found[n].moves, now = r.moves;
			if (now === null) return `${n + 1}:${r.limited ? '?' : 'X'}`;
			if (was == null || now.length === was.length) return `${n + 1}:=`;
			return `${n + 1}:${now.length < was.length ? '-' : '+'}${Math.abs(now.length - was.length)}`;
		});
		console.log(`  --    ${v.name}\n          ${cells.join('  ')}`);
	}
	return { bad, solutions: found.map(r => r.moves) };
}

function main(argv) {
	const opts = { report: argv.includes('--report'), record: argv.includes('--record') };
	const files = argv.filter(a => !a.startsWith('--'));
	const ours = !files.length;
	const list = ours ? fs.readdirSync(GAMES).filter(f => f.endsWith('.txt')).sort().map(f => path.join(GAMES, f)) : files;
	const stored = ours && fs.existsSync(SOLUTIONS) ? JSON.parse(fs.readFileSync(SOLUTIONS, 'utf8')) : {};
	let bad = 0;
	const record = {};
	for (const f of list) {
		const r = checkGame(f, opts, stored);
		bad += r.bad;
		if (r.solutions) record[path.basename(f)] = r.solutions;
	}
	if (opts.record && ours) {
		if (bad) console.log('\nNot writing solutions.json: fix the problems above first.');
		else { fs.writeFileSync(SOLUTIONS, JSON.stringify(record, null, '\t') + '\n'); console.log(`\nWrote ${path.relative(process.cwd(), SOLUTIONS)}.`); }
	}
	if (opts.report) console.log('\nIn the variant rows: = same length, -N shorter, +N longer, X cannot be won, ? search gave up.');
	console.log(bad ? `\n${bad} problem(s).` : '\nAll good.');
	process.exit(bad ? 1 : 0);
}

main(process.argv.slice(2));
