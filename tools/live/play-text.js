#!/usr/bin/env node
// Plays a level with the real engine and prints the board as text, in the letters of
// the game's own LEGEND, before the first key and after each one.
//
//   node tools/live/play-text.js game.txt --level N --keys "rrdl"
//
//   keys: u d l r = up down left right, x = action, z = undo, R = restart, . = wait
//   Levels are counted from 1; messages don't count. Without --keys: just the start.
'use strict';
const { makeEngine } = require('../lib/engine.js');
const { read, command, stop } = require('./student-file.js');
const usage = 'node tools/live/play-text.js game.txt --level N --keys "rrdl"\n  u d l r = up down left right, x = action, z = undo, R = restart, . = wait';
const { file, options } = command(usage, { level: 'number', keys: 'text' });
const source = read(file) + '\n';
const keys = (options.keys || '').replace(/[\s,]+/g, '').split('').filter(Boolean);
const NAMES = { u: 'up', l: 'left', d: 'down', r: 'right', x: 'action', z: 'undo', R: 'restart', '.': 'wait' };
const wrong = keys.find(k => !NAMES[k]);
if (wrong) stop('"' + wrong + '" is not a key.\n' + usage);

const run = makeEngine(`
	var easingAliases = {};
	let __left = null, __quiet = false;
	playSound = function () {};
	const __gone = what => function () { __left = what; againing = false; };
	function __start(index) {
		unitTesting = false; IDE = false; titleScreen = false; textMode = false; winning = false; messagetext = '';
		gotoLevel = __gone('The game jumps to another level.');
		gotoLink = __gone('The game goes through a link to another level.');
		goToTitleScreen = goToPauseScreen = gotoLevelSelectScreen = __gone('The game leaves the level.');
		showTempMessage = function () { textMode = true; };
		loadLevelFromState(state, index, 'play');
		return __after();
	}
	// Closes a message and plays the turns that AGAIN asks for.
	function __after() {
		const said = [];
		for (let n = 0; ; n++) {
			if (textMode) { said.push(messagetext); messagetext = ''; textMode = false; checkWin(); }
			if (!againing || winning || __left || n >= 500) break;
			processInput(-1);
		}
		const r = { said, won: winning, left: __left };
		againing = false;
		return r;
	}
	function __key(k) {
		if (k === 'z') DoUndo(false, true);
		else if (k === 'R') DoRestart();
		else processInput({ u: 0, l: 1, d: 2, r: 3, x: 4, '.': -1 }[k]);
		return __after();
	}
`);
let ok = false;
try {
	run('unitTesting = true');
	ok = run('s => { compile(["loadLevel", 0], s); return !!(state && state.rules && !state.invalid && !errorCount); }')(source);
} catch (e) { /* said below */ }
if (!ok) stop('This game has an error in it, so it can\'t be played yet. panel-text.js says what is wrong.');

const state = run('state');
const levels = state.levels.map((l, i) => i).filter(i => state.levels[i].objects && state.levels[i].message === undefined && state.levels[i].target === undefined);
const number = options.level || 1;
if (!levels[number - 1] && levels[number - 1] !== 0) stop('This game has ' + levels.length + ' level' + (levels.length === 1 ? '' : 's') + '.');

// ---- the board in letters --------------------------------------------------------

const background = new Set(Object.values(state.objects).filter(o => o.layer === state.backgroundlayer).map(o => o.id));
const written = {};      // the letters as the author typed them
for (const line of source.split('\n')) { const m = /^\s*(\S)\s*=/.exec(line); if (m) written[m[1].toLowerCase()] = m[1]; }
const id = list => list.filter(o => o >= 0 && !background.has(o)).sort((a, b) => a - b).join();
const drawn = new Set(source.split(/^\s*levels\s*$/im).pop().toLowerCase());
const letters = new Map();
const single = Object.keys(state.glyphDict).filter(k => [...k].length === 1);
for (const k of single.sort((a, b) => drawn.has(b) - drawn.has(a))) {
	const what = id([...state.glyphDict[k]]);
	if (!letters.has(what)) letters.set(what, written[k.toLowerCase()] || k);
}
const spare = [...'0123456789$%&?!+=~^<>/|'].filter(c => !single.includes(c));
const extra = new Map();
const cell = run('i => { const c = curLevel.getCell(i), a = []; for (let o = 0; o < state.objectCount; o++) if (c.get(o)) a.push(o); return a; }');
const title = o => { const n = state.idDict[o]; return (source.match(new RegExp('^\\s*(' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')(?=\\s|$)', 'im')) || [, n])[1]; };
function board() {
	const { width, height } = run('({ width: curLevel.width, height: curLevel.height })'), rows = [], used = new Set();
	for (let y = 0; y < height; y++) {
		let row = '';
		for (let x = 0; x < width; x++) {
			const what = id(cell(x * height + y));
			let ch = letters.get(what);
			if (ch === undefined) {
				ch = what === '' ? ' ' : extra.get(what);
				if (ch === undefined) extra.set(what, ch = spare.shift() || '?');
				if (what !== '') used.add(ch + ' = ' + what.split(',').map(o => title(+o)).join(' and ') + '   (your LEGEND has no letter for this)');
			}
			row += ch;
		}
		rows.push('  ' + row);
	}
	return rows.concat([...used].map(u => '  ' + u)).join('\n');
}

function show(heading, r, before) {
	const now = board();
	console.log('\n' + heading + (before === now ? '   (nothing changed)' : ''));
	console.log(now);
	for (const t of r.said) if (t) console.log('  Message: ' + t);
	if (r.won) console.log('  You won level ' + number + '.');
	if (r.left) console.log('  ' + r.left);
	return now;
}
console.log('Level ' + number + ' of ' + levels.length);
if (state.metadata.realtime_interval) console.log('This game also runs on a clock. Here, time only passes with the key "."');
let r = run('__start')(levels[number - 1]), last = show('Start', r);
for (let i = 0; i < keys.length; i++) {
	if (r.won || r.left) { console.log('\nThe level is over, so the other keys were not used: ' + keys.slice(i).join('')); break; }
	r = run('__key')(keys[i]);
	last = show((i + 1) + '. ' + NAMES[keys[i]], r, last);
}
