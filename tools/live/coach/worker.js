#!/usr/bin/env node
// coach.js inside the editor's own worker, and the last checks: quiet on finished exercises (drills/answers is
// only read here, to see that nothing is said), on games that are no exercise, and the same answer every time.
'use strict';
const fs = require('fs'), path = require('path'), ROOT = path.join(__dirname, '../../..'), read = f => fs.readFileSync(f, 'utf8').replace(/\r\n?/g, '\n');
const W = require('../worker-path.js').makeWorker({ 'explain.js': path.join(__dirname, 'as-explain.js') }), { build, options } = require('./check.js'), here = require(ROOT + '/src/js/live/coach.js');
let longest = 0, id = 0;
const ask = src => { W.out.length = 0; id++; W.post({ type: 'game', id, source: src, rules: 'r' + id }); W.post({ type: 'insight', id, what: 'explain', key: 'k' }); const m = W.out.find(m => m.type === 'insight'); if (!m || m.failed) throw new Error(m && m.failed || 'no answer'); if (!m.list.length) return 'null'; longest = Math.max(longest, m.list[0].longest); return JSON.stringify(m.list[0].said); };
const dirs = fs.readdirSync(ROOT + '/drills').filter(d => /^\d\d-/.test(d)); let bad = 0;
for (const d of dirs) if (ask(read(`${ROOT}/drills/answers/${d}.txt`)) !== 'null') { bad++; console.log('speaks on a finished exercise:', d); }
for (const f of fs.readdirSync(ROOT + '/src/demo').filter(f => f.endsWith('.txt')).slice(0, 40)) if (ask(read(ROOT + '/src/demo/' + f)) !== 'null') { bad++; console.log('speaks on', f); }
let same = 0, differ = 0;
for (const [i, a] of require('./attempts.js').entries()) if (i % 4 === 0) { const s = build(a); if (ask(s) === JSON.stringify(here.look(s, options))) same++; else differ++; }
for (const d of dirs) { const r = JSON.parse(ask(read(`${ROOT}/drills/${d}/starter.txt`))); console.log('unedited starter', d, r ? `${r.kind} ${r.line || ''} begun ${r.begun}: ${r.hints[0]}` : 'nothing'); }
console.log(`finished exercises and other games spoken on: ${bad}; worker and node the same: ${same}, different: ${differ}; longest step ${Math.round(longest)} ms`);
process.exit(bad || differ ? 1 : 0);
