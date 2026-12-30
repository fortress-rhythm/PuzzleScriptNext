#!/usr/bin/env node
// Working attempts of our own (not drills/answers) with one slip made at random in a rule, a win condition
// or a list, or with one line forgotten. The slips are made on the text, not by coach.js's own changes.
//   node tools/live/coach/slips.js [-v] [--each 14] [--dev | --held] [--seed 1] [--part 0/2]
'use strict';
const path = require('path'), ROOT = path.join(__dirname, '../../..'), { build, options, HELD } = require('./check.js'), C = require(ROOT + '/src/js/live/coach.js');
const argv = process.argv.slice(2), val = (f, d) => argv.includes(f) ? argv[argv.indexOf(f) + 1] : d;
const gem = '[ > Player | Gem ] -> [ > Player | > Gem ]', crate = '[ > Player | Crate ] -> [ > Player | > Crate ]', roll = 'horizontal [ > Player | Boulder ] -> [ > Player | > Boulder ]';
const GOOD = [
	{ d: '01', r: [crate] }, { d: '02', r: ['[ < Player | Crate ] -> [ < Player | < Crate ]'] }, { d: '02', r: ['[ Crate | > Player ] -> [ > Crate | > Player ]'] },
	{ d: '03', g: ['Pushable = Crate or Barrel'], r: ['[ > Player | Pushable ] -> [ > Player | > Pushable ]', '[ > Pushable | Pushable ] -> [ > Pushable | > Pushable ]'] },
	{ d: '03', g: ['Pushable = Crate or Barrel', 'Pusher = Player or Crate or Barrel'], r: ['[ > Pusher | Pushable ] -> [ > Pusher | > Pushable ]'] },
	{ d: '04', r: ['left [ > Player | EastOnly ] -> [ Player | EastOnly ]', 'vertical [ > Player | EastOnly ] -> [ Player | EastOnly ]', 'down [ > Player | NorthOnly ] -> [ Player | NorthOnly ]', 'horizontal [ > Player | NorthOnly ] -> [ Player | NorthOnly ]'] },
	{ d: '05', r: [crate, '[ > Player | Hole ] -> [ Player | Hole ]', 'late [ Crate Hole ] -> [ ]'] },
	{ d: '06', r: [gem, 'late [ Player Coin ] -> [ Player ]'], w: ['No Coin', 'All Pedestal on Gem'] }, { d: '06', r: [gem, '[ > Player | Coin ] -> [ > Player | ]'], w: ['All Gem on Pedestal', 'No Coin'] },
	{ d: '07', r: ['[ > Player HasKey | Door ] -> [ > Player | ]', '[ > Player | Door ] -> [ Player | Door ]', 'late [ HasKey no Player ] [ Player ] -> [ ] [ Player HasKey ]', 'late [ Player Key no HasKey ] -> [ Player HasKey ]'] },
	{ d: '08', o: ['Mark\nBlue\n'], l: ['Background', 'GateOpen', 'Player, Wall, GateShut', 'Mark'], r: ['[ action Player ] [ GateShut ] -> [ action Player ] [ Mark ]', '[ action Player ] [ GateOpen no Player ] -> [ action Player ] [ GateShut ]', '[ Mark ] -> [ GateOpen ]'] },
	{ d: '09', r: ['[ Magnet | ... | Crate ] -> [ Magnet | ... | < Crate ]'] }, { d: '09', r: ['[ Crate | ... | Magnet ] -> [ > Crate | ... | Magnet ]'] },
	{ d: '10', g: ['Solid = Player or Wall or Boulder'], r: [roll, 'late down [ Boulder | no Solid ] -> [ | Boulder ]'] }, { d: '10', r: [roll, 'late down [ Boulder | no Player no Wall no Boulder ] -> [ | Boulder ]'] },
	{ d: '11', r: ['[ > Player | PortalA ] [ PortalB ] -> [ | PortalA ] [ PortalB Player ]', '[ > Player | PortalB ] [ PortalA ] -> [ | PortalB ] [ PortalA Player ]'] },
	{ d: '12', r: ['[ > Player | Crate ] -> [ > Player | > Crate ]', '[ > Player | Water ] -> [ Player | Water ]', 'late [ Crate Water ] -> [ Bridge ]', 'late [ Player Coin ] -> [ Player ]'], w: ['No Coin', 'All Player on Exit'] },
];
let seed = +val('--seed', 1) * 7919;
const rnd = n => { seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((seed ^ (seed >>> 13)) >>> 0) % n; }, pick = l => l[rnd(l.length)];
const SWAP = [['>', '<'], ['<', '>'], ['>', ''], ['<', ''], ['late', ''], ['...', ''], ['no', ''], ['|', ''], ['left', 'right'], ['down', 'up'], ['vertical', 'horizontal'], ['horizontal', 'vertical'], ['horizontal', ''], ['down', ''], ['left', ''], ['action', ''], ['or', 'and'], ['All', 'Some'], ['No', 'Some'], ['No', 'All'], ['>', 'moving'], ['action', '>']];
function slip(text, names) {
	const w = text.split(' '), k = rnd(10);
	if (k < 5) { const s = pick(SWAP), at = w.map((x, i) => x === s[0] ? i : -1).filter(i => i >= 0); if (!at.length) return null; const i = pick(at); if (s[1]) w[i] = s[1]; else w.splice(i, 1); }
	else if (k < 7) { const at = w.map((x, i) => names.includes(x) ? i : -1).filter(i => i >= 0), i = pick(at); w[i] = pick(names); }
	else if (k < 8) { const at = w.map((x, i) => names.includes(x) ? i : -1).filter(i => i >= 0), i = pick(at); w.splice(i, 1); if (/^(>|<|no|action|or|on)$/.test(w[i - 1] || '')) w.splice(i - 1, 1); }
	else if (k < 9) { const at = w.map((x, i) => names.includes(x) ? i : -1).filter(i => i >= 0), i = pick(at); w.splice(i, 0, pick(['>', '<', 'no', 'stationary'])); }
	else w.unshift(pick(['late', 'right', 'up', 'horizontal']));
	return w.join(' ').replace(/\s+/g, ' ').trim();
}
const T = {}, times = [], [part, parts] = val('--part', '0/1').split('/').map(Number);
GOOD.forEach((g, gi) => {
	const held = HELD.includes(g.d), kind = held ? 'held' : 'dev';
	if (argv.includes('--dev') && held || argv.includes('--held') && !held) return;
	const drill = options.exercises.find(build(g)), judge = a => { const b = C.bench(drill, options).run(C.readLines(build(a))); return b && b.passed; }, total = drill.cases.length;
	if (judge(g) !== total) { console.log('OWN SOLUTION FAILS', g.d, g.r.join(' ; '), judge(g), 'of', total); return; }
	const names = [...new Set((g.r.concat(g.w || [], g.g || [])).join(' ').match(/[A-Z]\w+/g))].filter(x => !['All', 'Some', 'No'].includes(x)), seen = new Set(), jobs = [];
	g.r.forEach((r, i) => { if (![gem, crate, roll].includes(r) || !['05', '06', '10'].includes(g.d)) jobs.push({ a: Object.assign({}, g, { r: g.r.filter((x, j) => j !== i) }), gone: r }); });
	(g.w || []).forEach((r, i) => jobs.push({ a: Object.assign({}, g, { w: g.w.filter((x, j) => j !== i) }), gone: r }));
	for (let n = 0, tries = 0; n < +val('--each', 14) && tries < 300; tries++) {
		const f = pick(g.g ? ['r', 'r', 'r', 'r', 'g'] : g.w ? ['r', 'r', 'r', 'w'] : ['r']), i = rnd(g[f].length), s = slip(g[f][i], names);
		if (!s || s === g[f][i] || seen.has(f + i + s)) continue;
		seen.add(f + i + s);
		const a = Object.assign({}, g, { [f]: g[f].map((x, j) => j === i ? s : x) }), p = judge(a);
		if (p === null || p === total) continue;
		n++; jobs.push({ a, line: s, was: g[f][i] });
	}
	jobs.forEach((j, n) => {
		if (n % parts !== part) return;
		const src = build(j.a), p = judge(j.a), t = T[kind + (j.gone ? ' forgotten' : ' slip')] = T[kind + (j.gone ? ' forgotten' : ' slip')] || { n: 0, right: 0, wrong: 0, quiet: 0, exact: 0 };
		if (p === null || p === total) return;
		const u = process.cpuUsage().user, r = C.look(src, options); times.push((process.cpuUsage().user - u) / 1000);
		const k = !r ? 'quiet' : j.gone ? r.kind === 'missing' ? 'right' : 'wrong' : r.kind === 'line' && r.before.trim() === j.line ? 'right' : 'wrong';
		t.n++; t[k]++; if (r) for (const h of [0.6, 0.75]) if (r.sure >= h) { const q = k + ' from ' + h; t[q] = (t[q] || 0) + 1; }
		if (times[times.length - 1] > 4000) console.log('SLOW', g.d, held ? '' : j.line || j.gone, r && r.work, Math.round(times[times.length - 1])); if (r && r.after === j.was) t.exact++;
		if (argv.includes('-v') && !held && k !== 'right') console.log(`${k.toUpperCase()} ${g.d} ${j.gone ? 'forgot ' + j.gone : j.line + '   was ' + j.was}\n     ${r ? `${r.sure} ${r.kind} ${r.before || ''} -> ${r.after} (${r.all ? 'all' : 'some'}) ${r.hints[0]}` : ''}`);
	});
});
times.sort((a, b) => a - b); console.log(T, 'ms', [0.5, 0.9, 0.999].map(q => Math.round(times[Math.floor(times.length * q)])).join(' / '));
