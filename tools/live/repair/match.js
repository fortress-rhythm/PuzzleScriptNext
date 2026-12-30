// Is an edit the right answer? Right means: the edited game plays and looks the same
// as the corrected game (however it was written), or, for things where many answers are
// as good (a colour, which square of a level), the same place and the same sort of edit.
'use strict';
const LR = require('../../../src/js/live/repair.js');
const FE = require('../../../src/js/live/fast_engine.js');

// How a game plays, from its own text, on boards that don't depend on how it is written.
function plays(compile, source, plan, moves) {
	const c = compile(source);
	if (c.errors.length || !c.state) return null;
	const out = { looks: LR.looks(c.state), levels: [], strewn: 0, count: 0 };
	let p;
	try { p = LR.player(FE, c.state, { spent: 0 }); } catch (e) { return null; }
	const ls = c.state.levels.filter(l => l.objects && l.message === undefined);
	out.count = ls.length;
	if (!p) { out.levels = ['unplayed']; return out; }
	for (const l of ls.slice(0, 6)) { if (l.width * l.height > 1500) continue; const r = p.explore(l, moves, moves); out.levels.push(r.sig + ':' + r.won); }
	out.strewn = p.strewn(plan).sig;
	return out;
}
const same = (a, b) => !!a && !!b && a.count === b.count && a.levels.join() === b.levels.join();

// The lines in which the right game differs from the broken one (0-based, in the broken one).
function changedLines(bad, good) {
	const a = bad.split('\n').map(l => l.trim()), b = good.split('\n').map(l => l.trim());
	let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
	let q = 0; while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
	const A = a.slice(p, a.length - q), B = b.slice(p, b.length - q), out = new Set();
	if (A.length * B.length > 4e6) { for (let i = 0; i < A.length; i++) out.add(p + i); return out; }
	const t = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1));
	for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) t[i][j] = A[i] === B[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
	let i = 0, j = 0;
	while (i < A.length || j < B.length) {
		if (i < A.length && j < B.length && A[i] === B[j]) { i++; j++; }
		else if (i < A.length && (j >= B.length || t[i + 1][j] >= t[i][j + 1])) { out.add(p + i); i++; }
		else { out.add(p + i - 1); out.add(p + i); j++; }      // something is missing between these two
	}
	return out;
}

// -> a function (candidate) => 'same' | 'place' | null, given a gathered game
function judge(compile, g, bad, good) {
	const quick = g.sigOf(good);
	const plan = LR.strewPlan(g.d), right = plays(compile, good, plan, 700), lines = changedLines(bad, good);
	const sectionOf = i => g.d.section[i];
	const cache = new Map(), badSet = new Set(bad.split('\n').map(l => l.trim())), added = good.split('\n').map(l => l.trim()).filter(l => l.includes('->') && !badSet.has(l)), gone = bad.split('\n').filter(l => l.includes('->')).length;
	if (good.split('\n').filter(l => l.includes('->')).length <= gone) added.length = 0;
	const squash = s => s.toLowerCase().replace(/[ \t]+/g, ' ').replace(/ *\n+/g, '\n').trim();
	const goodText = squash(good);
	return c => {
		const e = c.e, t = LR.applyTo(g.d.lines, e.ch);
		if (squash(t) === goodText && !/^level-blank/.test(e.tag)) return 'same';
		const touches = e.ch.some(x => lines.has(x[0]));
		const kind = LR.kindOf(e.tag), secs = new Set([...lines].map(sectionOf));
		if (e.bare) return touches ? 'place' : null;
		if (e.note !== undefined && lines.has(e.ch[0][0]) && ['objects', 'levels', 'top'].includes(sectionOf(e.ch[0][0]))) return 'place';
		if (kind === 'sprite' && secs.has('objects') && touches && e.tag !== 'sprite-same') return 'place';
		if (e.tag === 'legend-letter' && touches && secs.has('legend')) return 'place';
		if (/^switch/.test(e.tag) && (touches || e.fresh)) { const w = e.word, inBad = new RegExp('^\\s*' + w + '\\b', 'im').test(bad), inGood = new RegExp('^\\s*' + w + '\\b', 'im').test(good); if (e.tag === 'switch+' && !inBad && inGood) return 'place'; if (e.tag === 'switch~' && touches && inGood) return 'place'; if (e.tag === 'switch-' && inBad && !inGood) return 'place'; if (e.tag === 'switch+' || e.tag === 'switch~') return null; }
		// the same level, the same letter put in or taken out
		if (kind === 'level' && e.level !== undefined && secs.has('levels')) {
			const l = g.d.levels[e.level];
			const here = l && [...lines].some(i => i >= l.from - 1 && i <= l.to + 1);
			if (here && /^level-blank/.test(e.tag) && good.split('\n').length !== bad.split('\n').length) return 'place';
			if (here && e.now && good.split('\n').length === bad.split('\n').length) {
				const n = (s, ch) => s.toLowerCase().split(ch.toLowerCase()).length - 1, A = l.rows.map(r => r.text).join(''), B = l.rows.map(r => good.split('\n')[r.line] || '').join('');
				if (Math.sign(n(B, e.now) - n(A, e.now)) > 0 && e.tag !== 'level-hole' && e.tag !== 'level-wall-') return 'place';
				if ((e.tag === 'level-hole' || e.tag === 'level-wall-') && touches) return 'place';
			}
			if (here && e.tag === 'level-width' && touches) return 'place';
		}
		// a missing rule about the same things, put a little differently
		if (e.fresh && e.to && secs.has('rules')) { const nms = r => (r.toLowerCase().match(/[a-z_]\w+/g) || []).filter(w => g.d.names.has(w)).filter((w, i, a) => a.indexOf(w) === i).sort().join(); if (added.length === 1 && nms(added[0]) === nms(e.ch[0][1].split('\n').pop()) && added[0].includes('late') === e.to.prefix.includes('late') && c.dyn && c.dyn.g['z:newRuleActs']) return 'place'; }
		if (!right) return null;
		const key = JSON.stringify(e.ch);
		if (cache.has(key)) return cache.get(key);
		let v = null;
		// the quick look has to agree before the thorough one is worth it
		if (quick !== null && c.dyn && c.dyn.sig && c.dyn.sig !== quick) return null;
		const p = plays(compile, t, plan, 700);
		if (same(p, right) && (p.strewn === right.strewn || touches) && (p.looks === right.looks || !['collisionlayers', 'objects', 'top'].some(x => secs.has(x)) || touches)) v = 'same';
		// nothing to be seen in play: only the same place will do
		if (v && c.dyn && c.dyn.nothing && !touches) v = null;
		cache.set(key, v);
		return v;
	};
}
module.exports = { plays, judge, changedLines, same };
