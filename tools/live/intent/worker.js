#!/usr/bin/env node
// Whole games through the editor's own worker.js: how often a broken promise names the mistake, and how
// often one is called broken in a game that is right.
//   node tools/live/intent/worker.js [-v] [--twice]
'use strict';
const path = require('path'), { ask } = require('../worker-path.js'), D = require('../repair/data.js');
const I = require('../../../src/js/live/intent.js'), FE = require('../../../src/js/live/fast_engine.js'), { compileSource } = require('../check-explain.js');
const files = { 'explain.js': path.join(__dirname, 'as-explain.js') }, W = require('../worker-path.js').makeWorker(files), argv = process.argv.slice(2);
let id = 0;
const said = src => { W.out.length = 0; id++; W.post({ type: 'game', id, source: src, rules: 'r' + id }); W.post({ type: 'insight', id, what: 'explain', budget: 1500, key: 'k' }); const a = W.out.find(m => m.type === 'insight') || {}, c = W.out.find(m => m.type === 'compiled') || {}; if (a.failed) throw new Error(a.failed); return { list: JSON.parse(JSON.stringify(a.list || [])), errors: (c.errors || []).length }; };
void ask;
const B = [], K = []; let differ = 0;
for (const g of D.broken()) {
	const r = said(g.src); if (argv.includes('--twice') && JSON.stringify(r) !== JSON.stringify(said(g.src))) differ++;
	if (g.ok) { K.push({ g, set: g.set, l: r.list }); continue; }
	const right = g.right ? compileSource(g.right) : null, ok = right && !right.errors.length && r.list.length ? I.prepare('', null, { FastEngine: FE, promises: r.list }).check(right) : [];
	// near: it also points at a rule the key changes
	r.list.forEach((p, i) => { p.names2 = ok[i] === true; p.at = p.lines.concat(p.line).some(n => Math.abs(n - g.key.where) <= 1); });
	B.push({ g, set: g.set, l: r.list, errors: r.errors });
	if (g.right) K.push({ g: { name: g.name + '+' }, set: g.set, l: said(g.right).list });
}
if (argv.includes('-v')) { for (const r of B) for (const p of r.l) if (p.confidence >= 0.5) console.log(p.names2 ? 'NAMES' : 'other', r.g.name, p.confidence, p.act, JSON.stringify(p.said)); for (const r of K) for (const p of r.l) if (p.confidence >= 0.5) console.log('  FALSE', r.g.name, p.confidence, p.act, JSON.stringify(p.said)); }
for (const t of [0.2, 0.4, 0.5, 0.6, 0.7, 0.8]) {
	const row = (n, b, k) => { const f = r => r.l.filter(p => p.confidence >= t); return `${n} from ${t}: broken games ${b.length} (${b.filter(r => !r.errors).length} without error messages), speaks in ${b.filter(r => f(r).length).length}, names the mistake ${b.filter(r => f(r).some(p => p.names2)).length} (of these on its line ${b.filter(r => f(r).some(p => p.names2 && p.at)).length}); correct games ${k.length}, falsely broken in ${k.filter(r => f(r).length).length}`; };
	if (t === 0.6) for (const s of [...new Set(B.map(r => r.set))]) console.log(row(s, B.filter(r => r.set === s), K.filter(r => r.set === s)));
	console.log(row('ALL', B, K));
}
if (argv.includes('--twice')) console.log('answers that differ when asked again:', differ);
