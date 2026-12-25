#!/usr/bin/env node
// Checks the on-screen half (runtime/ui.c) through the web build.
//   sh web/build.sh; node tests/ui.js [--frames 400] [--seeds 1] [--only name] [--open] [game.txt...]
// 1. Lockstep: random button presses, held for random times, go to the Playdate
//    runtime and to the original at once (tests/original.js). After every frame
//    the screen, level, board, sounds and picture must be the same.
// 2. Scripts for what the original has no counterpart for, or differs in on purpose.
'use strict';
const fs = require('fs'), path = require('path');
const { Original } = require('./original.js'), { Player, png } = require('./screens.js'), { convert, makeEngine } = require('../converter/convert.js');
const demo = path.join(process.env.PSNEXT || path.join(__dirname, '../..'), 'src/demo'), build = path.join(__dirname, '../build');
const BIT = { l: 1, r: 2, u: 4, d: 8, b: 16, a: 32 }, bits = s => [...s].reduce((a, k) => a | BIT[k], 0);
const opt = { frames: 400, seeds: 1, only: '', files: [] };
for (const a = process.argv.slice(2); a.length;) { const x = a.shift(); if (x == '--open') opt.files.push(...fs.readFileSync(path.join(__dirname, 'open.txt'), 'utf8').trim().split('\n').map(f => path.join(demo, f))); else if (x == '--only') opt.only = a.shift(); else if (x.startsWith('--')) opt[x.slice(2)] = +a.shift(); else opt.files.push(x); }
const FLAGS = 4, CELL = 6, BOARD = 7, CURSOR = 8, META = 100, MOUSE = META + 30;
let bad = 0, good = 0;
const random = seed => { let r = seed * 7919 + 1; return n => { r ^= r << 13; r ^= r >>> 17; r ^= r << 5; return (r >>> 0) % n; }; };
const differ = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d += a[i] != b[i]; return d; };
const converted = new Map(), conv = (src, o = {}) => { const k = src + JSON.stringify(o); if (!converted.has(k)) { converted.clear(); converted.set(k, convert(makeEngine(), src, { silent: true, ...o })); } return converted.get(k); };

// ---------------------------------------------------------------- the two side by side
class Pair {
	constructor(src) {
		this.conv = conv(src); this.o = new Original(src); this.p = new Player(this.conv.data); this.p.sounds.length = 0; this.o.takeSounds(); this.log = []; this.pictures = 0;
		this.vector = Object.values(this.o.state.objects).some(x => x.vector || x.spritetext); // boxes until someone draws them
		this.fault = this.compare();
	}
	message() { return this.o.flags() == 1 ? this.o.get('wordwrap(messagetext||state.levels[curLevelNo].message||"",34,true).length') : 0; }
	compare() {
		const { o, p } = this, f = o.flags(), g = p.x.info(FLAGS); if (f != g) return `screen ${f} here ${g}`;
		if (!(f & 2) && o.level() != p.x.info(0)) return `level ${o.level()} here ${p.x.info(0)}`;
		if (!(f & 3) && o.board() != p.x.info(BOARD) >>> 0) return 'board';
		const a = o.takeSounds().map(s => this.conv.sounds.indexOf(s)).join(), b = p.sounds.splice(0).join(); if (a != b) return `sounds ${a} here ${b}`;
		if (this.message() > 11 || this.vector && !(f & 1)) return ''; // the original cuts a long message off
		if (!(f & 1)) { const [w, h, fits] = o.get('[cellwidth,cellheight,cellwidth*cellheight>=64&&screenwidth*cellwidth<=400&&screenheight*cellheight<=240]'), c = p.x.info(CELL); if (w != c >> 16 || h != (c & 0xffff)) return fits && !o.state.metadata.min_cell_size ? `cell ${w} here ${c >> 16}` : ''; }
		const d = differ(o.paint(this.conv), p.pixels()); if (o.warped && !(f & 1)) return '';
		this.pictures++; return d ? `${d} pixels` : '';
	}
	step(held, ms = 17) { if (this.fault) return; this.o.frame(held, ms); this.p.frame(bits(held), 0, ms); this.held = held; this.fault = this.compare(); }
	press(k, down = 3, up = 24) { this.log.push(k + down); for (let i = 0; i < down; i++) this.step(k); this.wait(up); }
	wait(n) { for (let i = 0; i < n; i++) this.step(''); }
	both(name, ...a) { if (this.fault) return; this.log.push(name + a); this.o[name](...a); this.p.x[{ escape: 'title' }[name] || name](...a); this.p.frame(bits(this.held || ''), 0, 0); this.fault = this.compare(); }
	report(name) {
		if (!this.fault) { good++; return true; }
		bad++; console.log(`FAIL ${name}: ${this.fault}, level ${this.o.level()}, after ${this.log.slice(-10).join(' ')}`);
		const f = path.join(build, 'ui-' + name.replace(/[^\w.-]/g, '_')); fs.writeFileSync(f + '-original.png', png(400, 240, this.o.paint(this.conv))); fs.writeFileSync(f + '-here.png', this.p.png()); return false;
	}
}
function lockstep(name, src, seed) {
	if (!conv(src).state.levels.some(l => l.objects)) return console.log(`skipped ${name}: no levels`);
	if (conv(src).mouse == 'cursor') return cursorGame(name, src, seed);
	const t = lockstep.pair = new Pair(src), rnd = random(seed), { o, p } = t, all = o.state.levels.map((l, i) => i).filter(i => o.state.levels[i].message !== ''), maps = all.filter(i => o.state.levels[i].objects); let n = 0;
	while (n < opt.frames && !t.fault) {
		const q = rnd(100), f = o.flags(); let key = '', hold = 0;
		if (t.message() > 11) { t.log.push('long message'); t.both('jump', maps[rnd(maps.length)]); }
		else if (q < 4 && o.get('timer') > 520 && !(f & 4) && (!(f & 2) || o.get('titleMode') > 1) && !o.get('quittingTitleScreen||quittingMessageScreen')) t.both('escape');
		else if (q < 6 && !(f & 5)) t.both('restart');
		else if (q < 12 && !(f & 4)) t.both('jump', all[rnd(all.length)]);
		else { key = f & 1 ? 'aaaud'[rnd(5)] : 'lrudbalrudlruda'[rnd(15)]; if (!rnd(12)) key += 'lrud'[rnd(4)]; hold = rnd(4) ? 1 + rnd(8) : 10 + rnd(40); t.log.push(key + hold); }
		for (let i = 0, k = hold + 1 + rnd(12); i < k && !t.fault && t.message() <= 11; i++, n++) t.step(i < hold ? key : '');
		if (!t.fault && !rnd(4)) { const was = p.pixels(); p.x.redraw(); p.frame(bits(t.held || ''), 0, 0); if (differ(was, p.pixels())) t.fault = 'a full redraw looks different'; }
	}
	if (t.report(`${name} seed ${seed}`)) console.log(`ok ${name}: ${n} frames, ${t.pictures} pictures the same`);
}
// Clicks made with the cursor against the same clicks in the original.
function cursorGame(name, src, seed) {
	const c = conv(src), o = new Original(src), p = new Player(c.data), rnd = random(seed), maps = o.state.levels.map((l, i) => i).filter(i => o.state.levels[i].objects); let n = 0, fault = '';
	const ids = o.get(`(m=>({ldown:'mouse_left' in m?state.lmbID:m.mouse_clicks?-1:null, rdown:'mouse_right' in m?state.rmbID:m.mouse_clicks?-2:null, ldrag:'mouse_drag' in m?state.dragID:null, rdrag:'mouse_rdrag' in m?state.rdragID:null, lup:'mouse_up' in m?state.lmbupID:null, rup:'mouse_rup' in m?state.rmbupID:null}))(state.metadata)`);
	const click = (id, cell) => { if (id != null && !(o.flags() & 13)) o.get(`mouseInput(${id},${cell})`); }, at = () => p.x.info(CURSOR);
	const same = () => fault || (o.flags() != p.x.info(FLAGS) ? `screen ${o.flags()} here ${p.x.info(FLAGS)}` : !(o.flags() & 3) && o.board() != p.x.info(BOARD) >>> 0 ? 'board' : '');
	const settle = () => { for (let i = 0; i < 100 && !fault; i++) { o.frame('', 17); p.frame(0, 0, 17); fault = same(); if (!(o.flags() & 13) && i > 2) break; } };
	const both = (b, ms, ...click_) => { if (fault) return; if (click_.length) click(...click_); o.frame('', ms); p.frame(b, 0, ms); fault = same(); };
	while (n < opt.frames / 10 && !fault) {
		if (o.flags() || !n) { const l = maps[rnd(maps.length)]; o.jump(l); p.x.jump(l); p.frame(0, 0, 0); settle(); }
		n++; const q = rnd(10);
		if (q < 5) { const k = BIT['lrud'[rnd(4)]]; for (let i = 0; i < 3; i++) both(k, 17); for (let i = 0; i < 5; i++) both(0, 17); }
		else {
			const right = q > 7 && ids.rdown != null, b = BIT[right ? 'b' : 'a'], [down, drag, up] = right ? [ids.rdown, ids.rdrag, ids.rup] : [ids.ldown, ids.ldrag, ids.lup];
			const from = at(); both(b, 1, down, from);
			if (!fault && rnd(2)) { p.frame(b | BIT['lrud'[rnd(4)]], 0, 0); const to = at(); if (to != from) { click(drag, from); click(drag, to); } fault = same(); }
			both(0, 1, up, at()); settle();
		}
	}
	if (fault) { bad++; console.log(`FAIL ${name} seed ${seed}: ${fault} after ${n} clicks`); fs.writeFileSync(path.join(build, 'ui-cursor.png'), p.png()); } else { good++; console.log(`ok ${name}: cursor, ${n} clicks and moves`); }
}

// ---------------------------------------------------------------- small games for settings no open game has
const game = (settings, rules = '', levels = null, sounds = '') => `title Test Game\nauthor Nobody\n${settings}\n
========
OBJECTS
========

Background .
Black

Wall #
White

Player P
White DarkGrey
.0.0.
00000
.111.
.000.
.0.0.

Crate *
White
00000
0...0
0...0
0...0
00000

Target O
White
.....
.000.
.0.0.
.000.
.....

Wide W
White
0000000
0.....0
0000000
translate:left:1

=======
LEGEND
=======

@ = Crate and Target

=======
SOUNDS
=======

titlescreen 1
startgame 2
cancel 3
endgame 4
startlevel 5
undo 6
restart 7
endlevel 8
showmessage 9
closemessage 10
player move 11
crate move 12
${sounds}

================
COLLISIONLAYERS
================

Background
Target
Player, Wall, Crate
Wide

======
RULES
======

[ > Player | Crate ] -> [ > Player | > Crate ]
${rules}

==============
WINCONDITIONS
==============

All Target on Crate

=======
LEVELS
=======

${levels || SMALL}
`;
const SMALL = 'message One\n\n#######\n#..P..#\n#.*.O.#\n#.....#\n#######\n\nmessage Two\n\n#######\n#.P*O.#\n#...W.#\n#######\n';
const row = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join(''), field = (w, h, px, py) => Array.from({ length: h }, (_, y) => row(w, x => x == px && y == py ? 'P' : x == 1 && y == 1 ? '@' : x == 3 && y == 1 ? 'O' : !x || !y || x == w - 1 || y == h - 1 || (x * 7 + y * 5) % 11 == 0 ? '#' : (x * 3 + y * 7) % 17 == 0 ? '*' : (x + y * 3) % 23 == 0 ? 'W' : '.')).join('\n') + '\n';
const LINES = n => Array.from({ length: n }, (_, i) => 'line ' + (i + 1)).join('\\n');
const SECTIONS = 'section First\n\nmessage Hello\n\n#####\n#P*O#\n#####\n\nsection Second With A Rather Long Name Indeed\n\n#####\n#P*O#\n#####\n\nsection Third\n\n#####\n#P*O#\n#####\n' + row(10, i => `\nsection More ${i}\n\n#####\n#P*O#\n#####\n`);
const GAMES = {
	flick: game('flickscreen 9x7', '', field(30, 20, 5, 5)), zoom: game('zoomscreen 11x7', '', field(30, 20, 5, 5)), zoomLargerThanLevel: game('zoomscreen 15x12'),
	smooth: game('smoothscreen 11x7 3x3 0.1', '', field(30, 20, 5, 5)), smoothFlick: game('smoothscreen flick 10x6', '', field(30, 20, 5, 5)), smoothEven: game('smoothscreen 12x8 1x1 0.3', '', field(30, 20, 5, 5)), smoothLargerThanLevel: game('smoothscreen 15x12 3x3 0.2'),
	tween: game('tween_length 0.2'), tweenEase: game('tween_length 0.3\ntween_easing easeinoutquad\ntween_snap 8'), tweenOut: game('tween_length 0.3\ntween_easing easeoutquint\ntween_snap 20\nagain_interval 0.4', '[ Crate | ] -> [ Crate | ] again'), tweenIn: game('tween_length 0.25\ntween_easing easeincubic'), tweenZoom: game('tween_length 0.15\nzoomscreen 9x7', '', field(20, 14, 5, 5)),
	afx: game('animate_interval 0.4', '', null, 'player move afx:slide\ncrate move afx:slide=-1,0.5,0\nplayer cantmove afx:slide\ncrate cantmove afx:fade'), afxMade: game('', '[ action Player ] [ Crate ] -> [ Player ] [ ]\n[ > Player | Target ] -> [ Player | Crate ]', null, 'crate create afx:fade\ncrate destroy afx:fade=1,0'),
	throttle: game('throttle_movement\nrealtime_interval 0.3\nkey_repeat_interval 0.15'), noaction: game('noaction\nkey_repeat_interval 0.1'), norepeat: game('norepeat_action', '[ action Player ] -> [ Player ] message Pressed'),
	realtimeWin: game('realtime_interval 0.7', '[ Player | Target ] -> win'), again: game('again_interval 0.25', '[ > Player | no Wall ] -> [ | Player ]\nright [ Wide | no Wall ] -> [ | Wide ] again'), onStart: game('run_rules_on_level_start', 'right [ Wide | no Wall ] -> [ | Wide ] again'),
	messageInLevel: game('text_message_continue Go on', '[ > Player | Wall ] -> [ Player | Wall ] message Bump'), messageAgain: game('again_interval 0.3', '[ > Player | Wall ] -> [ Player | Wall ] message Bump\nright [ Wide | no Wall ] -> [ | Wide ] again'), left: game('message_text_align left', '', 'message One\\ntwo and some more words that need to be wrapped somewhere\\nthree\n\n' + SMALL),
	eleven: game('', '', `message ${LINES(10)}\n\nmessage ${LINES(11)}\n\n${SMALL}`), skipTitle: game('skip_title_screen'), noundo: game('noundo\nnorestart'), pause: game('enable_pause\nlevel_select', '[ action Player ] -> quit', SECTIONS), pauseNoRestart: game('enable_pause\nnorestart', '[ action Player ] -> quit'),
	select: game('level_select', '', SECTIONS), selectLocked: game('level_select\nlevel_select_lock\nlevel_select_solve_symbol OK', '', SECTIONS), selectAhead: game('level_select\nlevel_select_lock\nlevel_select_unlocked_ahead 2\ncontinue_is_level_select', '', SECTIONS), selectRollover: game('level_select\nlevel_select_lock\nlevel_select_unlocked_rollover 4\nskip_title_screen\ncontinue_is_level_select', '', SECTIONS),
	status: game('status_line', '[ > Player ] -> [ > Player ] status Walking\n[ action Player ] -> [ Player ] status A status line with rather more in it than thirty-four letters'), statusZoom: game('status_line\nzoomscreen 9x5', '[ > Player ] -> [ > Player ] status Walking', field(20, 14, 5, 5)),
	checkpoint: game('', '[ > Player | Wall ] -> [ Player | Wall ] checkpoint', SMALL), twiddle: game('runtime_metadata_twiddling\nrealtime_interval 0.5\nzoomscreen 5x5', '[ > Player | Wall ] -> zoomscreen 9x7\n[ action Player ] -> zoomscreen wipe', field(20, 14, 5, 5)), light: game('background_color white\ntext_color black'),
	link: game('level_select', '[ action Player | ] -> link', 'link O Level 2\n\n#######\n#.OO..#\n#.OP..#\n#..*..#\n#######\n\n#####\n#P*O#\n#...#\n#####\n'),
	longTitle: game('').replace('title Test Game', 'title A title that goes on for quite some time and then some more of it and yet more').replace('author Nobody', 'author A long list of people who made this and also those who helped with it'), cancel: game('tween_length 0.2', '[ > Player | Crate | Crate ] -> cancel'),
};

// ---------------------------------------------------------------- scripts
const checks = {}, assert = (ok, what) => { if (!ok) throw new Error(what); }, player = (src, save) => new Player(conv(src).data, save), board = p => p.x.info(BOARD) >>> 0;
const hold = (p, k, ms, step = 17) => { for (; ms > 0; ms -= step) p.frame(bits(k), 0, step); }, title = p => (p.x.info(FLAGS) & 3) == 3, WALK = 'message One\n\n' + field(20, 12, 5, 5) + '\nmessage Two\n\n#####\n#P*O#\n#####\n';

// The whole game from title to title, winning each level, with the original alongside.
checks.wholeGame = () => { const t = new Pair(game('', '', SMALL)); t.wait(5); t.press('a'); t.press('a');
	for (const k of 'ldrrr') t.press(k); // walks round and pushes the crate
	for (const k of 'lllddr') t.press(k); t.report('wholeGame, playing'); };
checks.winning = () => { const t = new Pair(game('', '', '#####\n#P*O#\n#####\n\nmessage Between\n\n#####\n#P*O#\n#####\n\nmessage End\n')); t.wait(5); t.press('a');
	t.press('r', 3, 80); assert(!t.fault && t.o.flags() == 1 && t.o.level() == 1, 'the level should be won: ' + t.fault); t.press('a', 3, 80); t.press('r', 3, 80); assert(!t.fault && t.o.level() == 3, 'second win ' + t.fault); t.press('a', 3, 80); assert(t.fault || t.o.flags() == 3, 'should be back at the title'); t.press('a'); t.report('winning');
	assert(t.p.saved, 'finishing saves'); };
checks.selectAfterWins = () => { const t = new Pair(game('level_select\nlevel_select_lock', '', SECTIONS)); t.press('a'); t.press('a'); t.press('r', 3, 60); t.press('r', 3, 60); t.both('escape'); for (const k of 'dduuad') t.press(k); t.press('u'); t.press('a'); t.report('selectAfterWins'); };
checks.saveAfterWin = () => { const src = game('level_select', '', SECTIONS), p = player(src); p.press('a'); p.wait(400); p.press('a'); p.wait(300); p.frame(BIT.r); p.wait(40); assert(p.x.info(FLAGS) & 4, 'won'); p.x.saveNow(); // locked in the half second after the win
	const q = player(src, p.saved); p.x.title(); q.press('a'); q.wait(400); assert(q.x.info(0) == 2, 'carries on in the next level, not ' + q.x.info(0)); };
checks.finishedGameSaved = () => { const src = game('', '', '#####\n#P*O#\n#####\n'), p = player(src); p.press('a'); p.wait(300); p.press('r'); p.wait(700); assert(title(p), 'title'); const q = player(src, p.saved), r = player(src); assert(!differ(q.pixels(), r.pixels()), 'a finished game starts from the beginning'); };
checks.resume = () => { const src = game('', '', WALK), p = player(src); p.press('a'); p.wait(300); p.press('a'); p.wait(300); const start = board(p); for (const k of 'dldrrd') p.press(k); const b = board(p); assert(b != start, 'moved'); p.x.saveNow();
	const q = player(src, p.saved); assert(title(q), 'title first'); q.press('a'); q.wait(400); assert(board(q) == b && !q.x.info(FLAGS), 'the same board again'); assert(!differ(p.pixels(), q.pixels()), 'the same picture'); q.x.restart(); q.frame(0); assert(board(q) == start, 'restart still goes to the start of the level');
	const r = player(src, p.saved); r.press('d'); r.press('a'); r.wait(400); assert(r.x.info(0) == 0, 'new game starts over'); };
checks.resumeFirstLevel = () => { const src = game('', '', field(20, 12, 5, 5)), p = player(src); p.press('a'); p.wait(300); p.press('d'); p.press('l'); const b = board(p); p.x.saveNow(); let q = player(src, p.saved); q.press('a'); q.wait(400); assert(board(q) == b, 'the first level is kept too'); q = player(src, p.saved); q.press('d'); q.press('a'); q.wait(400); assert(board(q) != b, 'or started anew'); };
checks.damagedSave = () => { const src = game('', '', WALK), p = player(src); p.press('a'); p.wait(300); p.press('a'); p.wait(300); p.x.saveNow(); for (const n of [0, 3, 8, 19, 40, p.saved.length - 8]) { const q = player(src, p.saved.subarray(0, n)); q.press('a'); q.wait(500); } const x = Buffer.from(p.saved); for (let i = 0; i < x.length; i += 4) { const y = Buffer.from(x); y.writeUInt32LE(0xfffffff0, i); const q = player(src, y); q.press('a'); q.wait(400); } };
checks.crank = () => { const src = game('', '', WALK), p = player(src); p.press('a'); p.wait(300); p.press('a'); p.wait(300); const seen = [board(p)]; for (const k of 'dldrrd') { p.press(k); if (board(p) != seen.at(-1)) seen.push(board(p)); } assert(seen.length > 4, 'moves');
	p.frame(0, 360); p.wait(100); assert(board(p) == seen.at(-1), 'winding on does nothing'); for (let i = 0; i < 3; i++) p.frame(0, -10); assert(board(p) == seen.at(-2), '30 degrees is one move'); p.frame(0, -60); assert(board(p) == seen.at(-4), '60 degrees is two');
	p.frame(0, -20); p.frame(0, 15); p.frame(0, -20); assert(board(p) == seen.at(-4), 'wobbling is not winding'); for (let i = 0; i < 20; i++) p.frame(0, -45); assert(board(p) == seen[0], 'back to the start and no further'); };
checks.crankNoUndo = () => { const p = player(game('noundo', '', WALK)); p.press('a'); p.wait(300); p.press('a'); p.wait(300); p.press('d'); const b = board(p); p.frame(0, -300); p.press('b'); assert(board(p) == b, 'noundo'); };
checks.pages = () => { for (const n of [12, 22, 23, 40]) { const p = player(game('', '', `message ${LINES(n)}\n\n${SMALL}`)), pics = []; p.press('a'); p.wait(300); let k = 0; for (; p.x.info(0) == 0 && k < 9; k++) { pics.push(p.pixels()); p.press('a'); p.wait(100); } assert(k == Math.ceil(n / 11), `${n} lines take ${k} presses`); for (let i = 1; i < k; i++) assert(differ(pics[i], pics[i - 1]), 'page ' + i + ' looks the same'); }
	const c = conv(game('', '', `message ${LINES(40)}\n\n${SMALL}`)); assert(c.texts.length && c.data.includes('line 40'), 'nothing is cut'); };
checks.heldActionDoesNotRunOn = () => { const p = player(game('', '', 'message One\n\nmessage Two\n\n' + SMALL)); hold(p, 'a', 3000); assert(p.x.info(0) == 0 && p.x.info(FLAGS) == 1, 'one press, one screen'); };
checks.quiet = () => { const p = player(game('', '', WALK)); const n = f => { let k = 0; for (let i = 0; i < 60; i++) k += p.frame(0); assert(!k, f + ' is drawn again and again: ' + k); }; n('title'); p.press('a'); p.wait(400); n('message'); p.press('a'); p.wait(400); n('level'); hold(p, 'u', 100); p.wait(100); n('after a move');
	const q = player(game('realtime_interval 0.05')); q.press('a'); q.wait(300); q.press('a'); q.wait(300); let k = 0; for (let i = 0; i < 60; i++) k += q.frame(0); assert(!k, 'ticks that change nothing draw nothing'); };
checks.partial = () => { const p = player(game('', '', WALK)); p.press('a'); p.wait(300); p.press('a'); p.wait(300); p.frame(BIT.d); const r = p.x.info(5), h = p.x.info(CELL) & 0xffff; assert((r & 0xffff) - (r >> 16) <= h * 3, 'a step redraws only the rows round it'); };
checks.largeBoards = () => { // cells under about 8 pixels: a window that follows the player
	for (const [w, h] of [[60, 20], [45, 40], [90, 90]]) for (const [x, y] of [[2, 2], [w - 3, h - 3], [w >> 1, h >> 1]]) { const p = player(game('', '', field(w, h, x, y))); p.press('a'); p.wait(300); const c = p.x.info(CELL); assert((c >> 16) >= 8 && (c & 0xffff) >= 8, `${w}x${h}: cell ${c >> 16}`); const before = p.pixels(); for (const k of 'udlr') { const b = board(p); p.press(k); if (board(p) != b) { assert(differ(before, p.pixels()), 'the move is on the screen'); break; } } } };
checks.menu = () => { const p = player(game('level_select', '', SECTIONS)), words = () => [0, 1, 2, 3].map(i => p.x.menu(i)).filter(x => x >= 0).join(); assert(words() == '', 'title: ' + words()); p.press('a'); p.wait(300); assert(words() == '6,12', 'message: ' + words()); p.press('a'); p.wait(300); assert(words() == '14,6,12', 'level: ' + words()); p.x.pick(6); p.frame(0); assert(words() == '12', 'level select: ' + words()); p.x.pick(12); p.frame(0); assert(title(p) && words() == '', 'back at the title'); };
checks.pauseFromMessage = () => { const t = new Pair(game('enable_pause', '', SMALL)); t.press('a'); t.both('escape'); t.press('a'); t.press('a'); t.both('escape'); t.press('d'); t.press('d'); t.press('a'); t.press('a'); t.report('pauseFromMessage'); };
checks.link = () => { // switched off inside a linked level: it opens there again, with the way back kept
	const p = player(GAMES.link); p.press('a'); p.wait(400); p.press('l'); p.press('a'); p.wait(300); assert(p.x.info(0) == 1, 'followed the link'); p.press('d'); const b = board(p); p.x.saveNow();
	const q = player(GAMES.link, p.saved); q.press('a'); q.wait(400); assert(q.x.info(0) == 1, 'level ' + q.x.info(0)); assert(board(q) == b, 'the board left there'); };
checks.checkpointResume = () => { const src = game('', '[ > Player | Wall ] -> [ Player | Wall ] checkpoint', WALK), p = player(src); p.press('a'); p.wait(300); p.press('a'); p.wait(300); hold(p, 'u', 1800); const b = board(p); hold(p, 'd', 700); p.wait(100); assert(board(p) != b, 'walked on'); p.x.title(); p.frame(0); p.press('a'); p.wait(400); assert(board(p) == b, 'Continue goes to the checkpoint'); const q = player(src, p.saved); q.press('a'); q.wait(400); assert(board(q) == b, 'also after switching off'); };
checks.cursor = () => { const p = new Player(conv(fs.readFileSync(path.join(demo, 'next/picross.txt'), 'utf8')).data); p.x.jump(1); p.wait(100); const c = p.x.info(CURSOR); p.press('r'); assert(p.x.info(CURSOR) != c, 'moves'); hold(p, 'l', 3000); const e = p.x.info(CURSOR); hold(p, 'l', 300); assert(p.x.info(CURSOR) == e, 'stops at the edge'); };

for (const [n, f] of Object.entries(checks)) if (n.includes(opt.only)) try { const b = bad; f(); if (b == bad) { good++; console.log('ok ' + n); } } catch (e) { bad++; console.log(`FAIL ${n}: ${e.message}${e instanceof TypeError || e instanceof RangeError ? e.stack.split('\n')[1] : ''}`); }
for (const [n, src] of Object.entries(GAMES)) if (n.includes(opt.only)) for (let s = 1; s <= opt.seeds; s++) try { lockstep(n, src, s); } catch (e) { bad++; console.log(`FAIL ${n}: ${e.stack.split('\n').slice(0, 3).join(' ')}`); }
for (const f of opt.files) for (let s = 1; s <= opt.seeds; s++) { const n = f.startsWith(demo) ? path.relative(demo, f) : path.basename(f); try { lockstep(n, fs.readFileSync(f, 'utf8'), s); } catch (e) { if (/does not compile|clone/.test(e.message)) console.log(`skipped ${n}: ${e.message.slice(0, 80)}`); else { bad++; console.log(`FAIL ${n}: ${e.stack.split('\n').slice(0, 3).join(' ')}`); } } }
console.log(`${good} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
