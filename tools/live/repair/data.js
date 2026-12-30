// The games for training and testing the repairs: correct ones, and broken ones
// next to their corrected selves. `group` names the base game: a group is never in
// training and in testing at once. { held: true } gives the games kept aside, which
// only eval.js --held may look at.
'use strict';
const fs = require('fs');
const path = require('path');
const { ROOT } = require('../../lib/engine.js');
const { devGames, read } = require('../corpus.js');
const PRACTICE = process.env.PRACTICE || '/tmp/claude-0/s/725496518437/scratchpad/practice';
const text = f => fs.readFileSync(f, 'utf8').replace(/\r\n?/g, '\n');
const isThere = f => fs.existsSync(f);
const games = dir => isThere(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.txt')).sort() : [];
const keyOf = dir => { const k = JSON.parse(text(path.join(dir, 'key.json'))); return new Map(Array.isArray(k) ? k.map(c => [c.file, c]) : Object.entries(k).map(([f, c]) => [f, Object.assign({ file: f }, c)])); };

let p1 = null, p3 = null;
const goodP1 = () => p1 || (p1 = new Map(require(path.join(PRACTICE, 'p1/closed/_build/build.js')).parse().map(g => [g.name, g.good])));
const goodP3 = () => { if (!p3) { const r = require(path.join(PRACTICE, 'p3/closed/_build/run.js')); p3 = new Map(r.games.map(g => [g.name, r.good(g.src).trimStart()])); } return p3; };

// Puts a key's fix into the broken game.
function mend(src, c) {
	const at = src.split('\n');
	const bad = [].concat(c.replaces || []), line = c.where - 1;
	if (!bad.length) { at.splice(line, 0, .../^\(put an empty line/.test(c.fix) ? [''] : c.fix.replace(/\n$/, '').split('\n')); return at.join('\n'); }
	const from = at.findIndex((l, i) => Math.abs(i - line) < 3 && l.trim() === bad[0].trim());
	if (from < 0) return null;
	const idx = [];
	let j = from;
	for (const b of bad) { while (j < at.length && at[j].trim() !== b.trim()) j++; if (j >= at.length) return null; idx.push(j++); }
	const fix = c.fix.split('\n');
	idx.forEach((i, k) => { at[i] = k < fix.length ? fix[k] : null; });
	if (fix.length > idx.length) at[idx[idx.length - 1]] = fix.slice(idx.length - 1).join('\n');
	return at.filter(l => l !== null).join('\n');
}

function broken({ held } = {}) {
	const out = [];
	const put = (set, dir, good) => {
		if (!isThere(path.join(dir, 'key.json'))) return;
		const key = keyOf(dir);
		for (const f of games(dir)) {
			const c = key.get(f), src = text(path.join(dir, f)), name = f.replace(/\.txt$/, '');
			if (!c) continue;
			const ok = f.startsWith('ok-');
			let right = null;
			if (!ok) { try { right = good(name, src, c) || null; } catch (e) { right = null; } }
			out.push({ name: set + '/' + name, group: set.slice(0, 2) + '/' + name, set, src, right: ok ? src : right, ok, key: c });
		}
	};
	const p = d => path.join(PRACTICE, d);
	const working = d => (name, src, c) => isThere(path.join(p(d), name + '.txt')) ? text(path.join(p(d), name + '.txt')) : mend(src, c);
	if (held) {
		put('p1closed', p('p1/closed'), n => goodP1().get(n));
	} else {
		put('p1open', p('p1/open'), n => goodP1().get(n));
		put('p2open', p('p2/open'), (n, s, c) => mend(s, c));
		put('p3open', p('p3/open'), n => goodP3().get(n));
		put('p3closed', p('p3/closed'), n => goodP3().get(n));
		put('p4', p('p4/open'), working('p4/working'));
		put('p5', p('p5/open'), working('p5/working'));
	}
	return out;
}

// Games with nothing wrong, for breaking and for telling what rules usually look like.
function correct() {
	const out = [];
	for (const g of broken()) if (g.right) out.push({ name: g.name + '+', group: g.group, set: 'practice', src: g.right });
	for (const f of games(path.join(ROOT, 'workshop/games'))) out.push({ name: 'workshop/' + f, group: 'workshop/' + f, set: 'workshop', src: text(path.join(ROOT, 'workshop/games', f)) });
	for (const f of games(path.join(ROOT, 'drills/answers'))) out.push({ name: 'drill/' + f, group: 'drill/' + f, set: 'drill', src: text(path.join(ROOT, 'drills/answers', f)) });
	for (const f of devGames()) out.push({ name: 'demo/' + f, group: 'demo/' + f, set: 'demo', src: read(f) });
	return out;
}
// Who wrote it. Testing leaves out all games by one writer at a time; the drills and the
// workshop games go with p3, whose writer built on them.
const writer = group => /^p\d\//.test(group) ? group.slice(0, 2) : /^(drill|workshop)/.test(group) ? 'p3' : 'demo';
module.exports = { writer, broken, correct, PRACTICE };
