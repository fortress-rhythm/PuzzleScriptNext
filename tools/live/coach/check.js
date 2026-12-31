#!/usr/bin/env node
// How well coach.js points at what is wrong in broken attempts at the course's exercises.
//   node tools/live/coach/check.js [-v] [--drill 07] [--held | --dev] [--file attempts.js] [--same]
// --same: also that its own quick way of running the checks agrees with exercises.js on every attempt
// Totals only for the drills in HELD unless --held -v: those were not looked at while it was made.
'use strict';
const fs = require('fs'), path = require('path'), ROOT = path.join(__dirname, '../../..');
const C = require(ROOT + '/src/js/live/coach.js'), FastEngine = require(ROOT + '/src/js/live/fast_engine.js'), exercises = require(ROOT + '/src/js/live/exercises.js');
const { compileSource } = require('../check-explain.js'), { makeEngine } = require('../../lib/engine.js');
const argv = process.argv.slice(2), val = f => argv.includes(f) ? argv[argv.indexOf(f) + 1] : null, HELD = ['07', '12'];
const options = { compile: compileSource, FastEngine, exercises };
const starter = d => fs.readFileSync(path.join(ROOT, 'drills', fs.readdirSync(path.join(ROOT, 'drills')).find(f => f.startsWith(d + '-')), 'starter.txt'), 'utf8').replace(/\r\n?/g, '\n');
function build(a) {
	let s = starter(a.d);
	const put = (name, next, list) => { s = s.replace(new RegExp('(^' + name + '[ \\t]*\\n=*\\n)[\\s\\S]*?(\\n=+\\n' + next + '[ \\t]*$)', 'mi'), (m, x, y) => x + '\n' + list.join('\n') + '\n' + y); };
	if (a.r) put('RULES', 'WINCONDITIONS', a.r);
	if (a.w) put('WINCONDITIONS', 'LEVELS', a.w);
	if (a.l) put('COLLISIONLAYERS', 'RULES', a.l);
	if (a.g) s = s.replace(/(\n=+\nSOUNDS)/i, (m) => '\n' + a.g.join('\n') + '\n' + m);
	if (a.o) s = s.replace(/(\n=+\nLEGEND)/i, m => '\n' + a.o.join('\n') + '\n' + m);
	return s;
}
if (require.main === module) {
	if (argv.includes('--layers')) {
		const text = fs.readFileSync(ROOT + '/src/js/live/coach.js', 'utf8'), was = new Function('return ' + /const LAYERS = (\{[\s\S]*?\n\t\});?/.exec(text)[1])();
		let bad = 0;
		for (const d in was) { const now = /\nCOLLISIONLAYERS\n=+\n([\s\S]*?)\n=+\nRULES/.exec(starter(d))[1].split('\n').filter(l => l.trim()).map(l => l.toLowerCase().replace(/\s+/g, '')); if (JSON.stringify(now) !== JSON.stringify(was[d])) { bad++; console.log('out of date:', d); } }
		console.log(bad ? 'LAYERS in coach.js: ' + bad + ' out of date' : 'LAYERS in coach.js are up to date'); process.exit(bad ? 1 : 0);
	}
	const list = require(val('--file') ? path.resolve(val('--file')) : './attempts.js'), T = {}, times = [], tries = [];
	const engine = argv.includes('--same') ? makeEngine(exercises.HOOKS) : null;
	let differ = 0;
	list.forEach((a, n) => {
		const held = HELD.includes(a.d);
		if (val('--drill') && a.d !== val('--drill') || argv.includes('--held') && !held || argv.includes('--dev') && held) return;
		const src = build(a), c = compileSource(src), t = T[held ? 'held' : 'dev'] = T[held ? 'held' : 'dev'] || { attempts: 0, right: 0, wrong: 0, quiet: 0, 'does not compile': 0, 'nothing wrong': 0 };
		const talk = argv.includes('-v') && (!held || argv.includes('--held'));
		t.attempts++;
		if (c.errors.length) { t['does not compile']++; if (talk) console.log('ERRORS', n, a.d, c.errors.map(e => e.text).join(' ')); return; }
		if (engine) { const d = exercises.find(src), s = exercises.steps(src, d, engine); let r; do r = s.next(); while (!r.done); const b = C.bench(d, options).run(C.readLines(src)); if (!b || b.passed !== r.value.passed) { differ++; console.log('the checks disagree', a.d, n, b && b.passed, r.value.passed); } }
		{ const d = exercises.find(src), b = C.bench(Object.assign({}, d, { cases: d.cases.concat(d.extra || []) }), options).run(C.readLines(src)); if (b && b.pass.every(Boolean)) { t['nothing wrong']++; if (talk) console.log('NOTHING WRONG', n, a.r.join(' ; ')); return; } }
		const u = process.cpuUsage().user, r = C.look(src, options); times.push((process.cpuUsage().user - u) / 1000);
		if (r) tries.push(r.work);
		const names = r && r.kind === 'trace' && new Set((r.hints.join(' ').match(/\blines? [\d, and]+/g) || []).join(' ').match(/\d+/g) || []), code = names && src.split('\n'), fits = r && (r.kind === 'trace' ? [].concat(a.bad || []).some(b => [...names].some(x => code[x - 1].includes(b))) || a.missing !== undefined && r.line === null : r.kind === 'line' ? [].concat(a.bad || []).some(b => r.before.includes(b)) : a.missing !== undefined && a.missing.split('|').some(m => r.about.name.includes(m))), k = !r ? 'quiet' : r.kind === 'trace' ? fits ? 'trace, names the line' : 'trace, does not' : fits ? 'right' : 'wrong';
		t[k] = (t[k] || 0) + 1; if (r && r.kind === 'line') { const q = k + (r.why === 'where' ? ', only where' : ', with a reason'); t[q] = (t[q] || 0) + 1; }
		if (talk) console.log(`${k.toUpperCase().padEnd(5)} ${n} ${a.d} ${r ? `${r.sure} ${r.kind} ${r.before || ''}\n        ${r.hints.join('\n        ')}\n        -> ${r.after} ${r.all ? '(all)' : ''} ${r.why || ''} ${r.work}` : ''}${k === 'right' || k === 'trace, names the line' ? '' : `\n        should be: ${a.bad || ''} ${a.missing !== undefined ? 'missing ' + a.missing : ''} | ${a.r.join(' ; ')} ${a.w || ''}`}`);
	});
	const m = l => { l = l.sort((x, y) => x - y); return [l[l.length >> 1], l[Math.floor(l.length * 0.9)], l[l.length - 1]].map(Math.round).join(' / '); };
	console.log(T, 'ms (median / 90% / most):', m(times), 'versions tried:', m(tries), engine ? 'checks that disagree: ' + differ : '');
}
module.exports = { build, options, HELD };
