#!/usr/bin/env node
// Checks a file of sentences with their promises (see BRIEF.md): is every line well formed, does the
// rule given with it keep the promise, and does the wrong rule break it?
//   node tools/live/intent/lines.js file.jsonl [-v]
'use strict';
const fs = require('fs'), path = require('path');
const I = require('../../../src/js/live/intent.js'), FE = require('../../../src/js/live/fast_engine.js');
const { compileSource } = require('../check-explain.js');
const ACTS = ['push', 'pull', 'swap', 'block', 'pass', 'gone', 'become', 'make', 'leave', 'move', 'lose', 'win', 'goal', 'spread'];
const FIELDS = { act: ACTS, what: 0, who: 0, by: 0, to: 0, only: 0, on: 0, all: [true], while: [true], when: ['meet', 'walk', 'on', 'next', 'line', 'press', 'turn', 'none'], dir: ['up', 'down', 'left', 'right'], axis: ['h', 'v'], rel: ['toward', 'away', 'same', 'opposite', 'random'], quant: ['every', 'some', 'none'], far: [true], one: [true], many: [true, false], not: [true] };
const WHERE = ['rule', 'top', 'message', 'title', 'section'];
function game(e, rules, wins) {
	const layers = ['Background'].concat(e.layers.filter(l => !/^background$/i.test(l.trim()))), objs = layers.join(' ').split(/[\s,]+/).filter(Boolean);
	const sq = objs.map(o => `${o}\nblack\n`).join('\n'), groups = (e.groups || []).filter(Boolean);
	const has = objs.some(o => /^player$/i.test(o)) || groups.some(g => /^\s*player\s*=/i.test(g));
	const p = has ? 'Player' : objs[1], first = groups.find(g => /^\s*player\s*=/i.test(g)), one = first ? first.split('=')[1].trim().split(/\s+/)[0] : p;
	return `title t\n${(e.settings || []).join('\n')}\n\nOBJECTS\n\n${sq}\nLEGEND\n. = Background\n@ = ${one}\n${groups.join('\n')}\n\nSOUNDS\n\nCOLLISIONLAYERS\n${layers.map(l => l.trim().split(/[\s,]+/).join(', ')).join('\n')}\n\nRULES\n${rules.join('\n')}\n\nWINCONDITIONS\n${(wins || []).join('\n')}\n\nLEVELS\n\n....\n.@..\n....\n`;
}
function check(e) {
	const bad = [];
	if (!e.text || typeof e.text !== 'string') return ['no text'];
	if (!WHERE.includes(e.where)) bad.push('where must be one of ' + WHERE.join(' '));
	if (!Array.isArray(e.layers) || !e.layers.length) return bad.concat('no layers');
	if (!Array.isArray(e.promises)) return bad.concat('no promises (use [] when the sentence promises nothing)');
	for (const p of e.promises) for (const k in p) { if (!(k in FIELDS)) bad.push('unknown field ' + k); else if (FIELDS[k] && !FIELDS[k].includes(p[k])) bad.push(`${k} can't be ${JSON.stringify(p[k])}`); }
	if (bad.length || !e.promises.length) return bad;
	const run = (rules, wins, name) => {
		const c = compileSource(game(e, rules, wins));
		if (c.errors.length || !c.state) { bad.push(`${name} does not compile: ${c.errors.map(x => x.text).join('; ').slice(0, 200)}`); return null; }
		const w = I.makeWorld(c.state, FE);
		if (!w) { bad.push(name + ': cannot be played'); return null; }
		return e.promises.map(p => { for (const k of ['what', 'who', 'by', 'to', 'only', 'on']) for (const n of [].concat(p[k] || [])) if (!w.members(n).length) bad.push(`${name}: there is no "${n}"`); return I.test(w, p).kept; });
	};
	const good = run(e.rules || [], e.wins, 'rules');
	if (good) good.forEach((v, i) => { if (v !== true) bad.push(`promise ${i + 1} (${e.promises[i].act}) ${v === false ? 'is broken by' : 'cannot be tried with'} your rules`); });
	if (e.wrong || e.wrongWins) { const b = run(e.wrong || e.rules || [], e.wrongWins || e.wins, 'wrong'); if (b && !b.includes(false)) bad.push('the wrong rules keep the promise too'); }
	return bad;
}
module.exports = { game, check, ACTS };
if (require.main === module) {
	const T = { lines: 0, fine: 0, silent: 0 }, acts = {}, seen = new Set();
	fs.readFileSync(process.argv[2], 'utf8').split('\n').forEach((l, i) => {
		if (!l.trim()) return;
		T.lines++;
		let e; try { e = JSON.parse(l); } catch (x) { console.log(`line ${i + 1}: not JSON: ${x.message}`); return; }
		let bad; try { bad = check(e); } catch (x) { bad = ['checker stopped: ' + x.message]; }
		const key = String(e.text).toLowerCase(); if (seen.has(key)) bad.push('the same sentence twice'); seen.add(key);
		if (bad.length) console.log(`line ${i + 1}: ${bad.join(' | ')}   "${e.text}"`); else { T.fine++; if (!e.promises.length) T.silent++; for (const p of e.promises) acts[p.act] = (acts[p.act] || 0) + 1; }
	});
	console.log(`${T.fine} of ${T.lines} lines are fine; ${T.silent} promise nothing. Promises: ${Object.entries(acts).map(x => x.join(' ')).join(', ')}`);
	void path;
}
