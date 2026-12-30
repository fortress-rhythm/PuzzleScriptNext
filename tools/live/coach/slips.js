#!/usr/bin/env node
// Working attempts of our own (not drills/answers) with one slip made at random in a rule, a win condition
// or a list, or with one line forgotten. The slips are made on the text, not by coach.js's own changes.
// A forgotten line is also right when the hint is that a rule for the other directions, or for a marker, isn't there.
//   node tools/live/coach/slips.js [-v] [--each 14] [--dev | --held] [--seed 1] [--part 0/2]
'use strict';
const path = require('path'), ROOT = path.join(__dirname, '../../..'), { build, options, HELD } = require('./check.js'), C = require(ROOT + '/src/js/live/coach.js');
const argv = process.argv.slice(2), val = (f, d) => argv.includes(f) ? argv[argv.indexOf(f) + 1] : d;
const gem = '[ > Player | Gem ] -> [ > Player | > Gem ]', crate = '[ > Player | Crate ] -> [ > Player | > Crate ]', roll = 'horizontal [ > Player | Boulder ] -> [ > Player | > Boulder ]';
const GOOD = require('./solutions.js').filter(g => !g.quirk);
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
	const drill = options.exercises.find(build(g)), judge = a => { const b = C.bench(Object.assign({}, drill, { cases: drill.cases.concat(drill.extra || []) }), options).run(C.readLines(build(a))); return b && b.passed; }, total = drill.cases.length + (drill.extra || []).length;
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
		const nums = r && r.kind === 'trace' ? (r.hints.join(' ').match(/\blines? [\d, and]+/g) || []).join(' ').match(/\d+/g) || [] : [], text = src.split('\n');
		const k = !r ? 'quiet' : r.kind === 'trace' ? j.gone || nums.some(x => text[x - 1].trim() === j.line) ? 'trace, fits' : 'trace, does not name it' : j.gone ? r.kind === 'missing' || r.why === 'left' || r.why === 'wider' ? 'right' : 'wrong' : r.kind === 'line' && r.before.trim() === j.line ? 'right' : 'wrong';
		t.n++; t[k] = (t[k] || 0) + 1; if (r && r.kind !== 'trace') for (const h of [0.6, 0.75]) if (r.sure >= h) { const q = k + ' from ' + h; t[q] = (t[q] || 0) + 1; }
		if (times[times.length - 1] > 4000) console.log('SLOW', g.d, held ? '' : j.line || j.gone, r && r.work, Math.round(times[times.length - 1])); if (r && r.after === j.was) t.exact++; if (r && r.why === 'where') { const q = k + ', only where'; t[q] = (t[q] || 0) + 1; }
		if (argv.includes('-v') && !held && k !== 'right' && k !== 'trace, fits') console.log(`${k.toUpperCase()} ${g.d} ${j.gone ? 'forgot ' + j.gone : j.line + '   was ' + j.was}\n     ${r ? `${r.sure} ${r.kind} ${r.before || ''} -> ${r.after} (${r.all ? 'all' : 'some'} ${r.why}) ${r.hints[0]}` : ''}`);
	});
});
times.sort((a, b) => a - b); console.log(T, 'ms', [0.5, 0.9, 0.999].map(q => Math.round(times[Math.floor(times.length * q)])).join(' / '));
