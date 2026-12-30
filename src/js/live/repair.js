// Finds the one small edit that most likely mends a beginner's game. It writes
// down every plausible small edit, looks at what speaks for and against each
// (names, comments, how usual the rule looks, what happens when the edited game
// is played with the fast engine) and turns that into probabilities with weights
// learned from games broken on purpose (tools/live/repair/train.js, which writes
// repair_model.js). "Nothing is wrong" is one of the candidates.
//
//   LiveRepair.rank(source, { compile, FastEngine, budget }) ->
//     { none: p, edits: [{ kind, detail, line, before, after, moreLines, p, evidence, same }] }
//
// Work is counted (moves played, games compiled), not timed, so the answer does
// not depend on the machine. Four times the budget in ms is a hard stop.
// Works in a worker and in node. No DOM, no globals of the engine.
'use strict';

const LiveRepair = (function () {

const SECTIONS = ['objects', 'legend', 'sounds', 'collisionlayers', 'rules', 'winconditions', 'levels', 'tags', 'mappings'];
const MAIN = SECTIONS.slice(0, 7);
const REL = new Set(['>', '<', '^', 'v']), ABS = new Set(['up', 'down', 'left', 'right']);
const MODS = new Set(['>', '<', '^', 'v', 'up', 'down', 'left', 'right', 'moving', 'stationary', 'parallel', 'perpendicular', 'no', 'random', 'randomdir', 'action', 'horizontal', 'vertical', 'orthogonal']);
const PREFIXES = new Set(['late', 'rigid', 'random', 'up', 'down', 'left', 'right', 'horizontal', 'vertical', 'orthogonal', 'moving', 'parallel', 'perpendicular']);
const DIRS = new Set(['up', 'down', 'left', 'right', 'horizontal', 'vertical', 'orthogonal']);
const COMMANDS = /^(cancel|checkpoint|restart|win|again|undo|nosave|quit|sfx\d+|goto|gosub|link|log|status|message)$/i;
const COLOURS = ['black', 'white', 'grey', 'darkgrey', 'lightgrey', 'gray', 'darkgray', 'lightgray', 'red', 'darkred', 'lightred', 'brown', 'darkbrown', 'lightbrown', 'orange', 'yellow', 'green', 'darkgreen', 'lightgreen', 'blue', 'lightblue', 'darkblue', 'purple', 'pink', 'transparent'];

// ------------------------------------------------------------------ reading

function distance(a, b, most) {
	if (Math.abs(a.length - b.length) > most) return 99;
	let p2 = null, p = [];
	for (let j = 0; j <= b.length; j++) p[j] = j;
	for (let i = 1; i <= a.length; i++) {
		const c = [i];
		for (let j = 1; j <= b.length; j++) {
			c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) c[j] = Math.min(c[j], p2[j - 2] + 1);
		}
		p2 = p; p = c;
	}
	return p[b.length];
}
const wordsOf = name => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([a-zA-Z])(\d)/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function readRule(code, line, tail) {
	const m = /^\s*(\+?)\s*(.*?)\s*$/.exec(code), text = m[2];
	const r = { line, plus: !!m[1], prefix: [], L: [], R: [], cmds: [], msg: null, tail: tail || '', ok: false, text };
	const at = text.indexOf('->');
	let odd = false;
	if (at < 0) return r;
	const side = (s, out, left) => {
		let rest = s.trim();
		if (left) {
			const k = rest.indexOf('[');
			if (k < 0) return null;
			r.prefix = rest.slice(0, k).trim().split(/\s+/).filter(Boolean).map(w => w.toLowerCase());
			rest = rest.slice(k);
		}
		while (rest[0] === '[') {
			const e = rest.indexOf(']');
			if (e < 0) return null;
			const cells = rest.slice(1, e).split('|').map(cell => {
				const w = cell.trim().split(/\s+/).filter(Boolean), atoms = [];
				if (w.length === 1 && w[0] === '...') return null;
				if (w.some(x => x.includes('..') || /^(or|and|if|then)$/i.test(x))) odd = true;
				for (let i = 0; i < w.length; i++) {
					let mod = '';
					while (i < w.length - 1 && MODS.has(w[i].toLowerCase())) { mod = mod ? mod + ' ' + w[i].toLowerCase() : w[i].toLowerCase(); i++; }
					atoms.push({ m: mod, n: w[i] });
				}
				return atoms;
			});
			out.push(cells);
			rest = rest.slice(e + 1).trim();
		}
		return rest;
	};
	const l = side(text.slice(0, at), r.L, true);
	if (l !== '' || !r.L.length) return r;
	const rest = side(text.slice(at + 2), r.R, false);
	if (rest === null || /[[\]|]/.test(rest)) return r;
	const w = rest.split(/\s+/).filter(Boolean);
	for (let i = 0; i < w.length; i++) {
		if (/^message$/i.test(w[i])) { r.msg = w.slice(i + 1).join(' '); break; }
		r.cmds.push(w[i]);
	}
	r.ok = !odd && r.prefix.every(p => PREFIXES.has(p));
	return r;
}
function writeCell(c) { return c === null ? '...' : c.map(a => (a.m ? a.m + ' ' : '') + a.n).join(' '); }
function writeSide(s) { return s.map(p => '[ ' + p.map(writeCell).join(' | ') + ' ]').join(' ').replace(/ {2,}/g, ' '); }
function writeRule(r) {
	let s = (r.plus ? '+ ' : '') + (r.prefix.length ? r.prefix.join(' ') + ' ' : '') + writeSide(r.L) + ' ->';
	if (r.R.length) s += ' ' + writeSide(r.R);
	if (r.cmds.length) s += ' ' + r.cmds.join(' ');
	if (r.msg !== null) s += ' message ' + r.msg;
	return s;
}
const copyAtoms = s => s.map(p => p.map(c => c && c.map(a => ({ m: a.m, n: a.n }))));
function copyRule(r) {
	return { line: r.line, plus: r.plus, prefix: r.prefix.slice(), L: copyAtoms(r.L), R: copyAtoms(r.R), cmds: r.cmds.slice(), msg: r.msg, tail: r.tail, ok: r.ok };
}

function read(source) {
	const lines = source.replace(/\r\n?/g, '\n').split('\n'), n = lines.length;
	const code = [], comment = [], depthAt = [];
	let depth = 0, style = null, openLine = -1;
	const opened = [];               // lines whose bracket stays open past the line's end
	for (let i = 0; i < n; i++) {
		const l = lines[i];
		depthAt.push(depth);
		if (depth === 0 && /^\s*message\b/i.test(l)) { code.push(l); comment.push(''); continue; }
		let c = '', t = '';
		for (let k = 0; k < l.length; k++) {
			const ch = l[k];
			if (depth === 0 && style !== '()' && ch === '/' && l[k + 1] === '/') { style = '//'; t += l.slice(k + 2); break; }
			if (style !== '//' && ch === '(') { style = '()'; if (!depth) openLine = i; depth++; t += ' '; continue; }
			if (style !== '//' && ch === ')' && depth) { depth--; t += ' '; continue; }
			if (depth) t += ch; else c += ch;
		}
		if (depth && openLine === i) opened.push(i);
		code.push(c); comment.push(t);
	}
	const d = { source, lines, code, comment, style, opened, unclosed: depth > 0, sections: [], section: new Array(n), objects: [], names: new Map(), legend: [], layers: [], rules: [], loops: [], wins: [], levels: [], messages: [], prelude: [], headings: [] };
	let sec = 'top';
	for (let i = 0; i < n; i++) {
		const t = code[i].trim().toLowerCase();
		if (SECTIONS.includes(t)) { sec = t; d.headings.push({ line: i, name: t }); d.section[i] = '#'; continue; }
		d.section[i] = /^=+$/.test(t) ? '=' : sec;
	}
	const inSec = s => { const out = []; for (let i = 0; i < n; i++) if (d.section[i] === s) out.push(i); return out; };
	for (const i of inSec('top')) if (code[i].trim()) d.prelude.push({ line: i, text: code[i].trim(), key: code[i].trim().split(/\s+/)[0].toLowerCase() });

	// objects: a name line, a colour line, up to 5 or more sprite rows
	let o = null, stage = 0, prevBlank = true;
	for (const i of inSec('objects')) {
		const t = code[i].trim();
		if (!t) { if (!comment[i].trim()) { prevBlank = true; if (o && stage === 1) stage = 1; else stage = 0; } continue; }
		const w = t.split(/\s+/);
		const sprite = /^[.0-9]+$/.test(t) && stage === 2 && !prevBlank;
		if (sprite) o.rows.push({ line: i, text: t });
		else if (stage === 1) { o.colours = w; o.colourLine = i; stage = 2; }
		else if (stage === 2 && !prevBlank && !/^[A-Za-z_]/.test(t)) o.rows.push({ line: i, text: t });
		else {
			o = { name: w[0], low: w[0].toLowerCase(), line: i, extra: w.slice(1), colours: [], colourLine: -1, rows: [] };
			d.objects.push(o);
			stage = 1;
		}
		prevBlank = false;
	}
	for (const x of d.objects) {
		if (!d.names.has(x.low)) d.names.set(x.low, { name: x.name, low: x.low, line: x.line, op: null, items: [], set: new Set([x.low]) });
		for (const g of x.extra) d.names.set(g.toLowerCase(), { name: g, low: g.toLowerCase(), line: x.line, op: '=', items: [x.low], set: new Set([x.low]) });
	}
	for (const i of inSec('legend')) {
		const t = code[i].trim(), k = t.indexOf('=', 1);
		if (k < 1) continue;
		const name = t.slice(0, k).trim(), body = t.slice(k + 1).trim().split(/\s+/).filter(Boolean);
		const items = body.filter(w => !/^(and|or)$/i.test(w)), ops = body.filter(w => /^(and|or)$/i.test(w)).map(w => w.toLowerCase());
		const e = { line: i, name, low: name.toLowerCase(), items, op: items.length < 2 ? '=' : ops[0] || '?', mixed: new Set(ops).size > 1 };
		d.legend.push(e);
		if (!d.names.has(e.low)) d.names.set(e.low, { name, low: e.low, line: i, op: e.op, items: items.map(w => w.toLowerCase()), set: null });
	}
	const open = new Set();
	const resolve = low => {
		const e = d.names.get(low);
		if (!e) return new Set();
		if (e.set) return e.set;
		if (open.has(low)) return new Set();
		open.add(low);
		const s = new Set();
		for (const it of e.items) for (const x of resolve(it)) s.add(x);
		open.delete(low);
		return e.set = s;
	};
	for (const k of d.names.keys()) resolve(k);
	d.setOf = name => { const e = d.names.get(name.toLowerCase()); return e ? e.set : EMPTY; };
	for (const i of inSec('collisionlayers')) {
		const t = code[i].trim();
		if (!t) continue;
		d.layers.push({ line: i, items: t.split(/[\s,]+/).filter(Boolean) });
	}
	d.layerOf = new Map();
	d.layers.forEach((l, k) => { for (const it of l.items) for (const x of d.setOf(it)) d.layerOf.set(x, k); });
	for (const i of inSec('rules')) {
		const t = code[i].trim();
		if (!t) continue;
		if (/^(startloop|endloop|\+?\s*(startloop|endloop))$/i.test(t)) { d.loops.push(i); continue; }
		const r = readRule(code[i], i, comment[i].trim() ? lines[i].slice(code[i].trimEnd().length).trim() : '');
		r.index = d.rules.length;
		d.rules.push(r);
	}
	for (const i of inSec('winconditions')) {
		const t = code[i].trim();
		if (!t) continue;
		const w = t.split(/\s+/), low = w.map(x => x.toLowerCase());
		const c = { line: i, text: t, q: low[0], a: w[1] || null, b: low[2] === 'on' ? w[3] || null : null, ok: false };
		c.ok = /^(all|some|any|no)$/.test(c.q) && !!c.a && (w.length === 2 || w.length === 4 && low[2] === 'on');
		d.wins.push(c);
	}
	let lev = null;
	for (const i of inSec('levels')) {
		const t = code[i].trim();
		if (!t) { if (!comment[i].trim()) lev = null; continue; }
		if (/^message\b/i.test(t)) { d.messages.push({ line: i, text: t.slice(7).trim() }); lev = null; continue; }
		if (/^(section|title|goto|link)\s/i.test(t)) { lev = null; continue; }
		if (!lev) d.levels.push(lev = { rows: [], from: i });
		lev.rows.push({ line: i, text: t });
		lev.to = i;
	}
	d.playerSet = d.setOf('player');
	d.backSet = d.setOf('background');
	return d;
}
const EMPTY = new Set();

// What the rest of the program asks about a game over and over again.
function study(d) {
	const use = new Map(); // object -> how it is used
	const u = x => { let e = use.get(x); if (!e) use.set(x, e = { l: 0, r: 0, no: 0, moved: 0, made: 0, gone: 0, win: 0, drawn: 0, named: 0 }); return e; };
	for (const o of d.objects) u(o.low);
	const nameUse = new Map();
	const named = w => { const k = w.toLowerCase(); nameUse.set(k, (nameUse.get(k) || 0) + 1); };
	for (const r of d.rules) {
		if (!r.ok) continue;
		const L = [], R = [];
		for (const p of r.L) for (const c of p) if (c) for (const a of c) { named(a.n); L.push(a); for (const x of d.setOf(a.n)) { if (a.m === 'no') u(x).no++; else u(x).l++; } }
		for (const p of r.R) for (const c of p) if (c) for (const a of c) { named(a.n); R.push(a); for (const x of d.setOf(a.n)) if (a.m !== 'no') { u(x).r++; if (a.m && a.m !== 'stationary') u(x).moved++; } }
		if (!r.R.length) continue;
		r.L.forEach((p, i) => p.forEach((c, k) => {
			const q = r.R[i] && r.R[i][k];
			if (!c || !q) return;
			const has = new Set(q.filter(a => a.m !== 'no').map(a => a.n.toLowerCase())), had = new Set(c.filter(a => a.m !== 'no').map(a => a.n.toLowerCase()));
			for (const h of had) if (!has.has(h)) for (const x of d.setOf(h)) u(x).gone++;
			for (const h of has) if (!had.has(h)) for (const x of d.setOf(h)) u(x).made++;
		}));
	}
	for (const w of d.wins) for (const n of [w.a, w.b]) if (n) { named(n); for (const x of d.setOf(n)) u(x).win++; }
	const glyphs = new Map();
	d.levels.forEach(l => { for (const r of l.rows) for (const ch of r.text) glyphs.set(ch.toLowerCase(), (glyphs.get(ch.toLowerCase()) || 0) + 1); });
	for (const [g, k] of glyphs) for (const x of d.setOf(g)) u(x).drawn += k;
	for (const e of d.legend) for (const it of e.items) u(it.toLowerCase()).named++;
	d.use = use; d.nameUse = nameUse; d.glyphs = glyphs;
	const playerLayer = new Set([...d.playerSet].map(x => d.layerOf.get(x)));
	d.role = new Map();
	for (const [x, e] of use) {
		let r;
		if (d.playerSet.has(x)) r = 'P';
		else if (d.backSet.has(x)) r = 'G';
		else if (playerLayer.has(d.layerOf.get(x)) && !e.moved && !e.made && !e.gone) r = 'W';
		else if (e.moved) r = 'M';
		else if (e.made && e.gone) r = 'T';
		else if (e.made) r = 'N';
		else if (e.gone) r = 'C';
		else r = 'F';
		d.role.set(x, r);
	}
	d.roleOf = name => {
		const s = d.setOf(name);
		if (!s.size) return '?';
		const rs = new Set([...s].map(x => d.role.get(x) || '?'));
		if (rs.has('P')) return 'P';
		if (rs.has('W')) return s.size > 1 ? 'S' : 'W';
		return [...rs][0];
	};
	// The comments that belong to each rule: at its end, and right above it.
	const near = d.near = new Map();
	for (const r of d.rules) {
		let t = d.comment[r.line], i = r.line - 1, passed = 0;
		while (i >= 0 && d.section[i] === 'rules') {
			if (d.code[i].trim()) { if (/\S/.test(t) || passed >= 1) break; passed++; }
			else if (d.comment[i].trim()) t = d.comment[i] + ' ' + t;
			else if (/\S/.test(t)) break;
			i--;
		}
		near.set(r.line, t.toLowerCase());
	}
	d.story = (d.messages.map(m => m.text).join(' . ') + ' . ' + d.prelude.filter(p => p.key === 'title').map(p => p.text.slice(5)).join(' ') + ' . ' + d.comment.filter((c, i) => c.trim() && !(d.section[i] === 'rules' && d.code[i].trim())).join(' . ')).toLowerCase();
	// Comments in the rules that no rule follows
	d.orphans = [];
	for (let i = 0; i < d.lines.length; i++) if (d.section[i] === 'rules' && !d.code[i].trim() && d.comment[i].trim()) {
		let j = i + 1;
		while (j < d.lines.length && !d.code[j].trim() && d.comment[j].trim()) j++;
		if (j >= d.lines.length || !d.code[j].trim() || d.section[j] !== 'rules') d.orphans.push({ line: j - 1, text: d.comment.slice(i, j).join(' ').toLowerCase() });
		i = j;
	}
	const pool = d.pool = [];
	const seen = new Set();
	for (const e of d.names.values()) if (e.name.length > 1 && e.op !== 'and' && e.set && e.set.size && !d.backSet.has(e.low) && e.low !== 'background') { if (!seen.has(e.low)) { seen.add(e.low); pool.push(e); } }
	for (const e of pool) {
		e.words = wordsOf(e.name).filter(w => w.length > 2);
		e.re = e.words.length ? new RegExp('\\b(' + e.words.map(w => esc(w.replace(/(ies|es|s|y)$/, ''))).join('|') + ')(s|es|ies|y)?\\b') : null;
		e.inRules = nameUse.get(e.low) || 0;
		e.dead = [...e.set].every(x => { const q = use.get(x); return !q || q.l + q.r + q.no === 0; });
		e.phantom = [...e.set].every(x => { const q = use.get(x); return !q || q.drawn + q.made === 0; });
	}
	d.entry = name => d.names.get(name.toLowerCase());
	return d;
}
const mentions = (e, text) => !!(e && e.re && e.re.test(text));

// ------------------------------------------------------------------ how a rule looks

const isWallish = (d, name) => { const r = d.roleOf(name); return r === 'W' || r === 'S'; };
// A rule with its names taken out. P is the player, S and W things that only stand in the way.
function shape(d, r) {
	const seen = new Map();
	const nm = n => {
		const k = n.toLowerCase();
		const ro = d.roleOf(n);
		if (ro === 'P') return d.setOf(n).size > 1 || d.setOf('player').size === 1 ? 'P' : 'P1';
		if (ro === 'S' || ro === 'W') return 'S';
		if (ro === 'G') return 'G';
		if (!seen.has(k)) seen.set(k, 'ABCDEFGH'[Math.min(7, seen.size)]);
		return seen.get(k);
	};
	const cell = c => c === null ? '...' : c.map(a => (a.m ? a.m + ' ' : '') + nm(a.n)).join(' ');
	const side = s => s.map(p => '[' + p.map(cell).join('|') + ']').join('');
	return r.prefix.join(' ') + side(r.L) + '->' + side(r.R) + r.cmds.map(c => ' ' + c.toLowerCase().replace(/^sfx\d+/, '')).join('').replace(/ +$/, '') + (r.msg !== null ? ' message' : '');
}
// The same in pieces: what each square turns into, and the words around.
function pieces(d, r) {
	const out = [], late = r.prefix.includes('late') ? 'late ' : '';
	const nm = n => { const ro = d.roleOf(n); return ro === 'P' ? 'P' : ro === 'S' || ro === 'W' ? 'S' : ro === 'G' ? 'G' : 'X'; };
	const cell = (c, names) => c === null ? '...' : c.map(a => {
		const k = a.n.toLowerCase(), ro = nm(a.n);
		if (!names.has(k)) names.set(k, ro + (ro === 'X' ? names.size : ''));
		return (a.m ? a.m + ' ' : '') + names.get(k);
	}).sort().join(' ');
	const same = r.R.length === r.L.length && r.L.every((p, i) => p.length === r.R[i].length);
	r.L.forEach((p, i) => p.forEach((c, k) => {
		const names = new Map();
		const l = cell(c, names);
		if (same) out.push(late + l + '>' + cell(r.R[i][k], names)); else out.push(late + l);
	}));
	const mods = s => s.map(p => p.map(c => c === null ? '...' : c.map(a => a.m && a.m !== 'no' ? a.m : '').filter(Boolean).join(' ') || '-').join('|')).join('/');
	out.push('=' + late + r.prefix.filter(x => x !== 'late').join(' ') + ' ' + mods(r.L) + '>' + mods(r.R) + ' ' + r.cmds.filter(c => !/^sfx/i.test(c)).join(' ').toLowerCase() + (r.msg !== null ? ' message' : ''));
	return out;
}
function winShape(d, w) { return w.q + ' ' + d.roleOf(w.a || '') + (w.b ? ' on ' + d.roleOf(w.b) : ''); }

let MODEL = null;
// In how many other games something was seen. Once is chance.
const lookup = (table, key, minus) => { const v = ((table && table[key]) || 0) - ((minus && minus[key]) || 0); return v < 2 ? 0 : v; };
function usual(d, r, ctx) {
	const M = ctx.model, own = ctx.own;
	const sh = lookup(M.shapes, shape(d, r), own && own.shapes);
	let low = 9, sum = 0;
	const ps = pieces(d, r);
	for (const p of ps) { const v = Math.log(0.6 + lookup(M.pieces, p, own && own.pieces)); sum += v; if (v < low) low = v; }
	return { sh: Math.log(1 + sh), low, avg: sum / ps.length };
}

// Things a rule can't mean.
function flaws(d, r) {
	let clash = 0, lateMove = 0, vagueRight = 0, unknown = 0, uneven = 0, gone = 0, goneP = 0, dots = 0, vagueMove = 0;
	const late = r.prefix.includes('late');
	const cellClash = c => {
		if (!c) return 0;
		let k = 0;
		const on = c.filter(a => a.m !== 'no');
		for (let i = 0; i < on.length; i++) for (let j = 0; j < i; j++) {
			const A = d.setOf(on[i].n), B = d.setOf(on[j].n);
			if (!A.size || !B.size) continue;
			const la = new Set([...A].map(x => d.layerOf.get(x))), lb = new Set([...B].map(x => d.layerOf.get(x)));
			if (la.size === 1 && lb.size === 1 && [...la][0] === [...lb][0] && [...la][0] !== undefined) k++;
		}
		return k;
	};
	for (const s of [r.L, r.R]) for (const p of s) for (let i = 0; i < p.length; i++) {
		const c = p[i];
		if (c === null) { if (i === 0 || i === p.length - 1) dots++; continue; }
		clash += cellClash(c);
		for (const a of c) {
			if (!d.names.has(a.n.toLowerCase())) unknown++;
			if (late && a.m && a.m !== 'no' && a.m !== 'random') lateMove++;
		}
	}
	const props = n => { const e = d.names.get(n.toLowerCase()); return e && e.set && e.set.size > 1 && e.op !== 'and'; };
	const count = new Map();
	for (const p of r.L) for (const c of p) if (c) for (const a of c) if (a.m !== 'no') count.set(a.n.toLowerCase(), (count.get(a.n.toLowerCase()) || 0) + 1);
	if (r.R.length) {
		if (r.R.length !== r.L.length) uneven++;
		r.R.forEach((p, i) => {
			const q = r.L[i];
			if (!q) return;
			if (q.length !== p.length || q.some((c, k) => (c === null) !== (p[k] === null))) uneven++;
			p.forEach((c, k) => {
				if (!c) return;
				const l = q[k] || [];
				for (const a of c) {
					if (props(a.n) && a.m !== 'no' && a.m !== 'random' && !l.some(x => x.m !== 'no' && x.n.toLowerCase() === a.n.toLowerCase()) && count.get(a.n.toLowerCase()) !== 1) vagueRight++;
					if ((a.m === 'moving' || a.m === 'orthogonal') && !l.some(x => x.m === a.m)) vagueMove++;
				}
			});
			q.forEach((c, k) => { if (c && p[k] !== undefined && p[k]) for (const a of c) if (a.m !== 'no' && !p[k].some(x => x.n.toLowerCase() === a.n.toLowerCase())) { gone++; if (d.roleOf(a.n) === 'P') goneP++; } });
		});
	}
	const same = !r.cmds.length && r.msg === null && r.R.length > 0 && writeSide(r.L).toLowerCase() === writeSide(r.R).toLowerCase();
	return { clash, lateMove, vagueRight, unknown, uneven, gone, goneP, dots, vagueMove, same: same ? 1 : 0, nothing: !r.R.length && !r.cmds.length && r.msg === null ? 1 : 0 };
}

// ------------------------------------------------------------------ the edits

const dirClass = m => m === '' ? 'none' : REL.has(m) ? m : ABS.has(m) ? 'abs' : m.includes(' ') ? 'two' : m;

// base: what playing the game as it stands showed, or null
function edits(d, base) {
	const out = [], seen = new Set();
	const add = (tag, changes, extra) => {
		changes = changes.filter(c => c[1] === null || c[1] !== d.lines[c[0]]);
		if (!changes.length) return null;
		const key = changes.map(c => c[0] + ':' + (c[1] === null ? '\0' : c[1].replace(/\s+/g, ' ').toLowerCase())).join('\n');
		if (seen.has(key)) return null;
		seen.add(key);
		const e = Object.assign({ tag, ch: changes, names: [], drop: [] }, extra);
		out.push(e);
		return e;
	};
	const indent = i => /^\s*/.exec(d.lines[i])[0];
	const ruleText = r => indent(r.line) + writeRule(r) + (r.tail ? ' ' + r.tail : '');
	const errorAt = d.errorAt || new Map();
	const many = d.rules.length > 25, huge = d.rules.length > 60;
	const unusedLines = new Set();

	// ---- how much another name has to do with this place in this rule
	const kin = (r, name, most) => {
		const e0 = d.entry(name), text = d.near.get(r.line) || '', list = [];
		const here = new Set();
		for (const s of [r.L, r.R]) for (const p of s) for (const c of p) if (c) for (const a of c) here.add(a.n.toLowerCase());
		for (const e of d.pool) {
			if (e0 && e.low === e0.low) continue;
			let v = 0;
			if (e0 && e0.set) {
				const la = new Set([...e0.set].map(x => d.layerOf.get(x)));
				if ([...e.set].some(x => la.has(d.layerOf.get(x)))) v += 1.5;
				if (e.words.some(w => e0.words && e0.words.includes(w))) v += 2;
				if ([...e.set].some(x => e0.set.has(x))) v += 2;
				if (e.set.size === e0.set.size && [...e.set].every(x => e0.set.has(x))) v -= 4;
			}
			if (e.dead) v += 2;
			if (e.phantom) v += 1;
			if (mentions(e, text)) v += 2.5;
			if (here.has(e.low)) v += 1.2;
			for (const k of [-1, 1]) { const q = d.rules[r.index + k]; if (q && !here.has(e.low) && new RegExp('(^|\\s)' + esc(e.low) + '(\\s|$)').test(q.text.toLowerCase())) { v += 1; break; } }
			if (v >= 1.5) list.push([v, e]);
		}
		list.sort((a, b) => b[0] - a[0]);
		return list.slice(0, huge ? 3 : many ? 5 : most).map(x => x[1]);
	};

	const lr0 = (r, m) => r.L.concat(r.R).some(p => p.some(c => c && c.some(a => a.m === m)));
	const swapName = (r, from, to) => {
		const q = copyRule(r);
		for (const s of [q.L, q.R]) for (const p of s) for (const c of p) if (c) for (const a of c) if (a.n.toLowerCase() === from.toLowerCase()) a.n = to;
		return q;
	};

	for (const r of d.rules) {
		if (!r.ok) { brokenRule(r); continue; }
		const E = (tag, q, extra) => add(tag, [[r.line, ruleText(q)]], Object.assign({ rule: r, to: q }, extra));
		const mod = (tag, fn, extra) => { const q = copyRule(r); if (fn(q) === false) return; E(tag, q, extra); };
		const late = r.prefix.includes('late');
		const text = d.near.get(r.line) || '';
		const cellsOf = side => { const o = []; r[side].forEach((p, i) => p.forEach((c, k) => { if (c) o.push([i, k]); })); return o; };
		const has = (side, i, k, name) => r[side][i] && r[side][i][k] && r[side][i][k].some(a => a.m !== 'no' && a.n.toLowerCase() === name.toLowerCase());
		const anyMove = r.L.concat(r.R).some(p => p.some(c => c && c.some(a => a.m && a.m !== 'no' && a.m !== 'random')));
		const rel = r.L.concat(r.R).some(p => p.length > 1 || p.some(c => c && c.some(a => REL.has(a.m) || a.m === 'parallel' || a.m === 'perpendicular')));
		const aligned = r.R.length === r.L.length && r.R.every((p, i) => p.length === r.L[i].length && p.every((c, k) => (c === null) === (r.L[i][k] === null)));

		// words in front and behind
		if (late) {
			mod('late-', q => { q.prefix = q.prefix.filter(x => x !== 'late'); });
			if (anyMove) mod('late-moves', q => { for (const s of [q.L, q.R]) for (const p of s) for (const c of p) if (c) for (const a of c) if (a.m !== 'no') a.m = ''; });
		} else {
			mod('late+', q => { q.prefix.unshift('late'); });
			if (anyMove) mod('late+still', q => { q.prefix.unshift('late'); for (const s of [q.L, q.R]) for (const p of s) for (const c of p) if (c) for (const a of c) if (a.m !== 'no') a.m = ''; });
		}
		const again = r.cmds.findIndex(c => /^again$/i.test(c));
		if (again < 0) mod('again+', q => { q.cmds.push('again'); }); else mod('again-', q => { q.cmds.splice(again, 1); });
		const kinLine = z => z.ok && z !== r && shape(d, z).replace(/\b(up|down|left|right)\b/g, 'D') === shape(d, r).replace(/\b(up|down|left|right)\b/g, 'D');
		if (!d.rules.slice(0, r.index).some(kinLine)) {
			const all = [r].concat(d.rules.filter(kinLine));
			if (all.length > 1 && all.length < 9) {
				const every = (tag, fn, extra) => { const qs = all.map(z => { const q = copyRule(z); fn(q); return q; }); add(tag, all.map((z, i) => [z.line, ruleText(qs[i])]), Object.assign({ rule: r, to: qs[0], all: true }, extra)); };
				if (again < 0) every('again+', q => { q.cmds.push('again'); }); else every('again-', q => { q.cmds = q.cmds.filter(c => !/^again$/i.test(c)); });
				if (late) every('late-', q => { q.prefix = q.prefix.filter(x => x !== 'late'); }); else every('late+', q => { q.prefix.unshift('late'); });
				if (!r.plus) every('plus+', q => { q.plus = q.line !== r.line; });
			}
		}
		const dir = r.prefix.findIndex(x => DIRS.has(x));
		if (dir >= 0) {
			mod('dir-', q => { q.prefix.splice(dir, 1); }, { was: r.prefix[dir] });
			for (const w of ['up', 'down', 'left', 'right', 'horizontal', 'vertical']) if (w !== r.prefix[dir]) mod('dir~', q => { q.prefix[dir] = w; }, { was: r.prefix[dir], now: w });
			for (const w of ['up', 'down', 'left', 'right']) if (w !== r.prefix[dir] && lr0(r, r.prefix[dir])) mod('dir~', q => { q.prefix[dir] = w; for (const s of [q.L, q.R]) for (const p of s) for (const c of p) if (c) for (const a of c) if (a.m === r.prefix[dir]) a.m = w; }, { was: r.prefix[dir], now: w });
		} else if (rel) for (const w of ['up', 'down', 'left', 'right', 'horizontal', 'vertical']) mod('dir+', q => { q.prefix.push(w); }, { now: w });
		if (r.prefix.includes('random')) mod('random-', q => { q.prefix = q.prefix.filter(x => x !== 'random'); });
		else if (/random|some|only one|one at|sometimes|luck/.test(text) || r.R.length && r.L.length > 1) mod('random+', q => { q.prefix.unshift('random'); if (late) { q.prefix = q.prefix.filter(x => x !== 'late'); q.prefix.unshift('late'); } });
		if (r.prefix.includes('rigid')) mod('rigid-', q => { q.prefix = q.prefix.filter(x => x !== 'rigid'); });
		if (r.plus) mod('plus-', q => { q.plus = false; }); else if (r.index) mod('plus+', q => { q.plus = true; });

		// commands
		r.cmds.forEach((c, k) => {
			const l = c.toLowerCase();
			if (l === 'again') return;
			mod('cmd-', q => { q.cmds.splice(k, 1); if (!q.R.length && !q.cmds.length && q.msg === null) q.R = copyAtoms(q.L); }, { was: l });
			if (/^(cancel|restart|win|checkpoint|undo)$/.test(l)) for (const w of ['cancel', 'restart', 'win', 'checkpoint']) if (w !== l) mod('cmd~', q => { q.cmds[k] = w; }, { was: l, now: w });
		});
		if (!r.cmds.some(c => /^(cancel|restart|win)$/i.test(c)) && /restart|start over|back to|again|die|dead|lose|win|cannot|can't|not allowed|block|stop|check/.test(text + (many ? '' : d.story)))
			for (const w of ['cancel', 'restart', 'win', 'checkpoint']) { mod('cmd+', q => { q.cmds.push(w); }, { now: w }); mod('cmd=', q => { q.R = []; q.cmds.push(w); }, { now: w }); }
		if (r.msg !== null && /\b(restart|cancel|win|again|checkpoint|sfx\d+)\b/i.test(r.msg)) mod('cmd-message', q => { const m = /\b(restart|cancel|win|again|checkpoint|sfx\d+)\b/i.exec(q.msg); q.cmds.push(m[1].toLowerCase()); q.msg = q.msg.replace(m[0], '').replace(/\s+/g, ' ').trim(); });

		// movement words
		const lr = [];
		for (const side of ['L', 'R']) for (const [i, k] of cellsOf(side)) r[side][i][k].forEach((a, x) => { if (a.m !== 'no') lr.push([side, i, k, x, a]); });
		for (const [side, i, k, x, a] of lr) {
			const words = side === 'L' ? ['', '>', '<', '^', 'v', 'action', 'stationary', 'moving', 'up', 'down', 'left', 'right', 'parallel', 'perpendicular', 'horizontal', 'vertical'] : ['', '>', '<', '^', 'v', 'moving', 'up', 'down', 'left', 'right', 'randomdir', 'action', 'stationary'];
			for (const w of words) {
				if (w === a.m) continue;
				if (many && (w === '^' || w === 'v' || w === 'parallel' || w === 'perpendicular') && a.m !== '^' && a.m !== 'v') continue;
				mod('move' + side, q => { q[side][i][k][x].m = w; }, { was: a.m, now: w, who: a.n });
				const other = side === 'L' && aligned && r.R[i][k] ? r.R[i][k].findIndex(b => b.n.toLowerCase() === a.n.toLowerCase() && b.m !== 'no') : -1;
				if (other >= 0 && r.R[i][k][other].m !== w) mod('move2', q => { q.L[i][k][x].m = w; q.R[i][k][other].m = w; }, { was: a.m, now: w, who: a.n });
			}
		}
		// every arrow of one kind turned round at once
		for (const [f, t] of [['>', '<'], ['<', '>'], ['^', 'up'], ['v', 'down'], ['^', '>'], ['v', '>'], ['moving', '>'], ['>', 'moving'], ['action', '>'], ['up', 'down'], ['down', 'up'], ['left', 'right'], ['right', 'left']]) if (lr.filter(z => z[4].m === f).length > 1) mod('moveall', q => { for (const s of [q.L, q.R]) for (const p of s) for (const c of p) if (c) for (const a of c) if (a.m === f) a.m = t; }, { was: f, now: t });
		// the right side given the arrows of its neighbours
		if (aligned) r.R.forEach((p, i) => { if (p.length > 1) for (const w of ['>', '<']) mod('moveR*', q => { q.R[i].forEach(c => { if (c) for (const a of c) if (a.m !== 'no') a.m = w; }); }, { now: w }); });

		// no
		for (const [i, k] of cellsOf('L')) {
			r.L[i][k].forEach((a, x) => {
				if (a.m === 'no') {
					mod('no-', q => { q.L[i][k].splice(x, 1); }, { drop: [a.n] });
					mod('no>yes', q => { q.L[i][k][x].m = ''; if (aligned && q.R[i][k] && !has('R', i, k, a.n)) q.R[i][k].push({ m: '', n: a.n }); }, { names: [a.n] });
					mod('no>yes1', q => { q.L[i][k][x].m = ''; }, { names: [a.n] });
					for (const e of kin(r, a.n, 6)) mod('no~', q => { q.L[i][k][x].n = e.name; }, { names: [e.name], drop: [a.n] });
				} else if (!has('R', i, k, a.n) || r.L[i][k].length > 1 || r.L.length > 1) mod('yes>no', q => {
					q.L[i][k][x].m = 'no';
					if (aligned && q.R[i][k]) q.R[i][k] = q.R[i][k].filter(b => b.n.toLowerCase() !== a.n.toLowerCase());
				}, { names: [a.n] });
			});
		}
		const noNames = new Map();
		for (const e of d.pool) {
			let v = 0;
			if ([...e.set].some(x => d.role.get(x) === 'W')) v += e.set.size > 1 ? 3 : 2;
			if (d.rules.some(q => q !== r && new RegExp('\\bno ' + esc(e.low) + '(\\s|$)').test(q.text.toLowerCase()))) v += 2;
			if (mentions(e, text)) v += 3;
			if (e.dead) v += 1.5;
			if (d.roleOf(e.name) === 'P') v += 1;
			if (r.L.some(p => p.some(c => c && c.some(a => a.n.toLowerCase() === e.low)))) v += 1.5;
			if (r.R.some(p => p.some(c => c && c.some(a => a.n.toLowerCase() === e.low)))) v += 1.5;
			if (v >= 1.5) noNames.set(e, v);
		}
		const noList = [...noNames].sort((a, b) => b[1] - a[1]).slice(0, huge ? 2 : many ? 3 : 8).map(x => x[0]);
		for (const [i, k] of cellsOf('L')) for (const e of noList) if (!r.L[i][k].some(a => a.n.toLowerCase() === e.low)) mod('no+', q => { q.L[i][k].push({ m: 'no', n: e.name }); }, { names: [e.name] });

		// dots, bars and brackets
		r.L.forEach((p, i) => {
			const both = fn => q => { fn(q.L[i]); if (aligned) fn(q.R[i]); };
			for (let k = 0; k < p.length; k++) {
				if (p[k] === null) { mod('dots-', both(s => { s.splice(k, 1); })); continue; }
				if (k + 1 < p.length && p[k + 1] !== null) {
					if (!p.includes(null)) mod('dots+', both(s => { s.splice(k + 1, 0, null); }));
					mod('cells-join', both(s => { const b = s.splice(k + 1, 1)[0] || []; for (const a of b) if (!s[k].some(z => z.n.toLowerCase() === a.n.toLowerCase() && z.m === a.m)) s[k].push(a); }));
					mod('cells-swap', both(s => { const b = s[k]; s[k] = s[k + 1]; s[k + 1] = b; }));
				}
				if (p[k].length > 1) for (let x = 1; x < p[k].length; x++) {
					const nm = p[k][x].n.toLowerCase();
					mod('cells-split', both(s => { const c = s[k], at = c.findIndex(a => a.n.toLowerCase() === nm); s.splice(k + 1, 0, at < 0 ? [] : c.splice(at, 1)); }), { names: [] });
					mod('cells-split', both(s => { const c = s[k], at = c.findIndex(a => a.n.toLowerCase() === nm); s.splice(k, 0, at < 0 ? [] : c.splice(at, 1)); }), { names: [] });
					if (!many) mod('brackets-split', q => { for (const s of aligned ? [q.L, q.R] : [q.L]) { const c = s[i][k], at = c.findIndex(a => a.n.toLowerCase() === nm); s.splice(i + 1, 0, [at < 0 ? [] : c.splice(at, 1)]); } });
				}
			}
			if (i + 1 < r.L.length) {
				const q1 = r.L[i + 1];
				if (p.length === 1 && q1.length === 1 && p[0] && q1[0]) mod('brackets-join', q => { for (const s of aligned ? [q.L, q.R] : [q.L]) { const b = s.splice(i + 1, 1)[0][0]; for (const a of b) if (!s[i][0].some(z => z.n.toLowerCase() === a.n.toLowerCase())) s[i][0].push(a); } });
				mod('brackets-next', q => { for (const s of aligned ? [q.L, q.R] : [q.L]) { const b = s.splice(i + 1, 1)[0]; s[i] = s[i].concat(b); } });
				if (!p.includes(null) && !q1.includes(null)) mod('brackets-dots', q => { for (const s of aligned ? [q.L, q.R] : [q.L]) { const b = s.splice(i + 1, 1)[0]; s[i] = s[i].concat([null], b); } });
				if (aligned) mod('right-swap', q => { const b = q.R[i]; q.R[i] = q.R[i + 1]; q.R[i + 1] = b; });
			}
		});
		if (aligned) {
			mod('sides', q => { const b = q.L; q.L = q.R; q.R = b; });
			r.R.forEach((p, i) => { for (let k = 0; k + 1 < p.length; k++) if (p[k] && p[k + 1]) mod('right-cells', q => { const b = q.R[i][k]; q.R[i][k] = q.R[i][k + 1]; q.R[i][k + 1] = b; }); });
			// moved by hand where an arrow was meant, and the other way round
			r.L.forEach((p, i) => { for (let k = 0; k + 1 < p.length; k++) if (p[k] && p[k + 1]) for (const [x, y, w] of [[k, k + 1, '>'], [k + 1, k, '<']]) for (const a of p[x]) if (a.m !== 'no') {
				const n = a.n.toLowerCase(), was = r.R[i][x].find(b => b.n.toLowerCase() === n && b.m !== 'no'), there = r.R[i][y].find(b => b.n.toLowerCase() === n && b.m !== 'no');
				if (!was && there) mod('carry>arrow', q => { q.R[i][y] = q.R[i][y].filter(b => b.n.toLowerCase() !== n); q.R[i][x].push({ m: w, n: a.n }); if (late) q.prefix = q.prefix.filter(z => z !== 'late'); }, { who: a.n });
				if (was && was.m && !there) mod('arrow>carry', q => { q.R[i][x] = q.R[i][x].filter(b => b.n.toLowerCase() !== n); q.R[i][y].push({ m: '', n: a.n }); }, { who: a.n });
			} });
			// things carried to the other square
			for (const [i, k] of cellsOf('R')) r.R[i][k].forEach((a, x) => {
				for (const [i2, k2] of cellsOf('R')) if (i2 !== i || k2 !== k) mod('right-carry', q => { q.R[i2][k2].push(q.R[i][k].splice(x, 1)[0]); }, { who: a.n });
			});
		}
		if (r.R.length && r.R.length < r.L.length) mod('right-fill', q => { q.R = q.R.concat(copyAtoms(q.L.slice(q.R.length))); });
		if (r.R.length === r.L.length) r.R.forEach((p, i) => {
			if (r.L[i].includes(null) && !p.includes(null)) mod('right-even', q => { q.R[i].splice(r.L[i].indexOf(null), 0, null); });
			if (!r.L[i].includes(null) && p.includes(null)) mod('left-even', q => { q.L[i].splice(p.indexOf(null), 0, null); });
		});
		if (r.R.length === r.L.length) r.R.forEach((p, i) => { if (p.length !== r.L[i].length) mod('right-even', q => { const l = q.L[i]; while (q.R[i].length < l.length) q.R[i].push(l[q.R[i].length] === null ? null : []); q.R[i].length = l.length; });
			// two things in one square that belong in two
			if (p.length < r.L[i].length) p.forEach((c, k) => { if (c && c.length > 1) for (let x = 1; x < c.length; x++) mod('right-apart', q => { q.R[i].splice(k + 1, 0, q.R[i][k].splice(x)); while (q.R[i].length < r.L[i].length) q.R[i].push([]); }); });
		});

		// objects on the right side
		if (r.R.length) for (const [i, k] of cellsOf('R')) {
			const l = aligned ? r.L[i][k] || [] : [];
			for (const a of l) if (a.m !== 'no' && !has('R', i, k, a.n)) {
				mod('right+back', q => { q.R[i][k].push({ m: '', n: a.n }); }, { names: [a.n] });
				if (a.m) mod('right+back', q => { q.R[i][k].push({ m: a.m, n: a.n }); }, { names: [a.n] });
			}
			const drop = l.filter(a => a.m !== 'no' && !has('R', i, k, a.n));
			r.R[i][k].forEach((a, x) => {
				mod(has('L', i, k, a.n) ? 'right-kept' : 'right-new', q => { q.R[i][k].splice(x, 1); }, { drop: [a.n] });
				for (const e of kin(r, a.n, 9)) mod('right~', q => { q.R[i][k][x].n = e.name; }, { names: [e.name], drop: [a.n] });
			});
			const plus = new Set();
			for (const e of kin(r, (r.R[i][k][0] || l[0] || { n: '' }).n, 7).concat(kin(r, '', 5))) if (!plus.has(e) && !has('R', i, k, e.name)) { plus.add(e); mod('right+', q => { q.R[i][k].push({ m: '', n: e.name }); }, { names: [e.name] }); if (drop.length === 0 && l.length > 1) continue; }
			if (r.R[i][k].length > 1) mod('right-empty', q => { q.R[i][k] = []; }, { drop: r.R[i][k].map(a => a.n) });
		}
		// objects on the left
		for (const [i, k] of cellsOf('L')) {
			r.L[i][k].forEach((a, x) => {
				if (a.m === 'no') return;
				const both = aligned && has('R', i, k, a.n);
				if (r.L[i][k].length > 1 || r.L[i].length > 1) {
					mod('left-', q => { q.L[i][k].splice(x, 1); }, { drop: [a.n] });
					if (both) mod('both-', q => { q.L[i][k].splice(x, 1); q.R[i][k] = q.R[i][k].filter(b => b.n.toLowerCase() !== a.n.toLowerCase()); }, { drop: [a.n] });
				}
				for (const e of kin(r, a.n, 9)) {
					mod('left~', q => { q.L[i][k][x].n = e.name; }, { names: [e.name], drop: [a.n] });
					if (both) mod('both~', q => { q.L[i][k][x].n = e.name; for (const b of q.R[i][k]) if (b.n.toLowerCase() === a.n.toLowerCase()) b.n = e.name; }, { names: [e.name], drop: [a.n] });
				}
			});
			const plus = new Set();
			for (const e of kin(r, '', 7).concat(kin(r, (r.L[i][k][0] || { n: '' }).n, 5))) if (!plus.has(e) && !r.L[i][k].some(a => a.n.toLowerCase() === e.low)) {
				plus.add(e);
				mod('left+', q => { q.L[i][k].push({ m: '', n: e.name }); }, { names: [e.name] });
				if (aligned && r.R[i][k] && !has('R', i, k, e.name)) mod('both+', q => { q.L[i][k].push({ m: '', n: e.name }); q.R[i][k].push({ m: '', n: e.name }); }, { names: [e.name] });
			}
		}
		if (!many) for (const e of kin(r, '', 5)) {
			if (r.L.some(p => p.some(c => c && c.some(a => a.n.toLowerCase() === e.low)))) continue;
			if (r.R.length) mod('bracket+', q => { q.L.push([[{ m: '', n: e.name }]]); q.R.push([[{ m: '', n: e.name }]]); }, { names: [e.name] });
			mod('bracket+use', q => { q.L.push([[{ m: '', n: e.name }]]); if (q.R.length) q.R.push([[]]); }, { names: [e.name] });
		}
		if (r.L.length > 1) r.L.forEach((p, i) => mod('bracket-', q => { q.L.splice(i, 1); if (aligned) q.R.splice(i, 1); }, { drop: p.flatMap(c => c || []).map(a => a.n) }));
		// one name for another in the whole rule
		const names = new Set();
		for (const s of [r.L, r.R]) for (const p of s) for (const c of p) if (c) for (const a of c) names.add(a.n);
		for (const nm of names) for (const e of kin(r, nm, 9)) {
			E('rule~', swapName(r, nm, e.name), { names: [e.name], drop: [nm] });
			if (names.has(e.name)) { const q = swapName(swapName(swapName(r, nm, '\u0001'), e.name, nm), '\u0001', e.name); E('rule-names-swap', q); }
		}
		// a row of the same thing written out: let it push itself
		if (aligned) r.L.forEach((p, i) => {
			for (let k = 1; k + 1 < p.length; k++) if (p[k] && p[k + 1] && p[k].length === 1 && p[k + 1].length === 1 && p[k][0].n.toLowerCase() === p[k + 1][0].n.toLowerCase()) {
				const X = p[k][0].n;
				mod('chain', q => { q.L[i] = [[{ m: '>', n: X }], [{ m: '', n: X }]]; q.R[i] = [[{ m: '>', n: X }], [{ m: '>', n: X }]]; });
			}
		});
		if (aligned && !many && !late) r.L.forEach((p, i) => { if (p.length === 2 && p[0] && p[1] && p[1].length && p[1][0].m !== 'no') {
			const X = p[1][0].n, m = p[0][0] && p[0][0].m;
			if (REL.has(m)) add('chain+', [[r.line, d.lines[r.line] + '\n' + indent(r.line) + `[ ${m} ${X} | ${X} ] -> [ ${m} ${X} | ${m} ${X} ]`]], { rule: r, to: readRule(`[ ${m} ${X} | ${X} ] -> [ ${m} ${X} | ${m} ${X} ]`, r.line), fresh: true });
		} });

		// a thing carried along by an arrow, put back with a late rule instead
		if (aligned && r.L.length === 1 && r.L[0].length === 1 && r.L[0][0].length === 2 && r.R[0][0].length === 2) {
			const [a, b] = r.L[0][0], P = d.roleOf(a.n) === 'P' ? a : d.roleOf(b.n) === 'P' ? b : null, M = P === a ? b : a;
			if (P && P.m !== 'no' && M.m !== 'no') { const t = `late [ ${M.n} no ${P.n} ] [ ${P.n} ] -> [ ] [ ${P.n} ${M.n} ]`; add('follow', [[r.line, indent(r.line) + t + (r.tail ? ' ' + r.tail : '')]], { rule: r, to: readRule(t, r.line) }); }
		}
		// the same bracket written several times to count
		const texts = r.L.map(p => writeSide([p]).toLowerCase()), twice = texts.findIndex((t, i) => texts.indexOf(t) < i);
		if (twice > 0 && aligned) {
			const p = r.L[twice][0], rest = r.L.findIndex((q, i) => writeSide([q]) !== writeSide([r.R[i]]));
			if (r.L[twice].length === 1 && p && p.length === 2 && rest >= 0 && r.L[rest].length === 1) {
				const g = r.L[rest][0].find(a => !has('R', rest, 0, a.n)), o = r.R[rest][0].find(a => !has('L', rest, 0, a.n)), pre = r.prefix.length ? r.prefix.join(' ') + ' ' : '';
				if (g && o) for (const x of [0, 1]) add('counting', [[r.line, `${indent(r.line)}${pre}[ ${g.n} ] -> [ ${o.n} ]\n${indent(r.line)}${pre}[ ${p[1 - x].n} no ${p[x].n} ] [ ${o.n} no Player ] -> [ ${p[1 - x].n} ] [ ${g.n} ]`]], { rule: r, to: r });
			}
		}
		// standing on it, where stepping into it was meant
		const stepIn = z => {
			const q = copyRule(z); let done = false;
			q.prefix = q.prefix.filter(x => x !== 'late');
			q.L.forEach((p, i) => { if (done || p.length !== 1 || !p[0]) return; const x = p[0].findIndex(a => d.roleOf(a.n) === 'P' && a.m === ''); if (x < 0 || p[0].length !== 2) return; const P = p[0][x], X = p[0][1 - x]; if (X.m) return; const stays = q.R[i] && q.R[i][0] && q.R[i][0].some(a => a.n.toLowerCase() === P.n.toLowerCase()); q.L[i] = [[{ m: '>', n: P.n }], [X]]; if (q.R[i]) q.R[i] = [stays ? [{ m: '>', n: P.n }] : [], (q.R[i][0] || []).filter(a => a.n.toLowerCase() !== P.n.toLowerCase())]; done = true; });
			return done ? q : null;
		};
		if (late && aligned) {
			const q = stepIn(r);
			if (q) {
				E('step-in', q);
				const n = d.rules[r.index + 1], m = n && n.ok && n.prefix.includes('late') && n.R.length === n.L.length ? stepIn(n) : null;
				if (m) add('step-in', [[r.line, ruleText(q)], [n.line, ruleText(m)]], { rule: r, to: q, main: r.line });
			}
		}

		// the rule as a whole
		add('rule-', [[r.line, null]], { rule: r, gone: true, drop: [...names] });
		const near = huge ? 2 : many ? 4 : 30;
		for (const q of d.rules) if (q.index > r.index && q.index - r.index <= near && q.ok) {
			if (q.index === r.index + 1) add('rule-order', [[r.line, d.lines[q.line]], [q.line, d.lines[r.line]]], { rule: r, other: q, order: true });
			else {
				add('rule-order', [[r.line, null], [q.line, d.lines[q.line] + '\n' + d.lines[r.line]]], { rule: r, other: q, order: true });
				add('rule-order', [[r.line, d.lines[q.line] + '\n' + d.lines[r.line]], [q.line, null]], { rule: q, other: r, order: true });
			}
		}
		// the same rule for another object
		if (!many || r.index < 40) for (const nm of names) { let c = 0; for (const e of d.pool) if (e.low !== nm.toLowerCase() && !names.has(e.name) && (e.dead || mentions(e, text) || e.set.size === 1 && d.use.get([...e.set][0]) && !d.rules.some(q => q.text.toLowerCase().includes(e.low)))) { if (++c > 5) break; const q = swapName(r, nm, e.name); add('rule-copy', [[r.line, d.lines[r.line] + '\n' + ruleText(Object.assign(q, { tail: '' }))]], { rule: r, to: q, fresh: true, names: [e.name] }); } }
		// the other half: what happens when the condition isn't met
		if (aligned && r.L.length > 1 && !anyMove && !many) r.L.forEach((p, i) => p.forEach((c, k) => { if (c && c.length === 2 && c.every(a => a.m !== 'no')) for (let x = 0; x < 2; x++) {
			const q = copyRule(r); q.tail = '';
			const wasName = q.L[i][k][x].n;
			q.L[i][k][x].m = 'no'; q.R[i][k] = q.R[i][k].filter(a => a.n.toLowerCase() !== wasName.toLowerCase());
			q.L.forEach((s, j) => { if (j !== i) { const b = q.L[j]; q.L[j] = q.R[j]; q.R[j] = b; } });
			add('else+', [[r.line, d.lines[r.line] + '\n' + ruleText(q)]], { rule: r, to: q, fresh: true });
		} }));
		// two rules that turn a thing over and straight back
		const q = d.rules[r.index + 1];
		if (q && q.ok && aligned && q.R.length === q.L.length) toggle(r, q);
	}

	function toggle(r, q) {
		const diff = z => { const o = []; z.L.forEach((p, i) => p.forEach((c, k) => { const e = z.R[i] && z.R[i][k]; if (c && e) for (const a of c) if (a.m !== 'no' && !e.some(b => b.n.toLowerCase() === a.n.toLowerCase())) { const b = e.find(b => !c.some(y => y.n.toLowerCase() === b.n.toLowerCase())); if (b) o.push([a.n, b.n, i, k]); } })); return o; };
		const x = diff(r), y = diff(q);
		for (const [a, b, i, k] of x) for (const [a2, b2] of y) if (a.toLowerCase() === b2.toLowerCase() && b.toLowerCase() === a2.toLowerCase() && d.layers.length) {
			for (const f of d.pool) if (f.set.size === 1 && f.phantom && !f.dead) {
				const both = [r, q].map(z => { const c = copyRule(z); c.R.forEach((p, u) => p.forEach((e, v) => { const l = c.L[u] && c.L[u][v]; if (!e || !l) return; e.forEach((t, w) => { if ([a, b].some(g => g.toLowerCase() === t.n.toLowerCase())) { const was = l.find(g => g.m !== 'no' && [a, b].some(h => h.toLowerCase() === g.n.toLowerCase())); if (was) e.splice(w, 1, { m: '', n: was.n }, { m: '', n: f.name }); } }); })); return c; });
				add('toggle', [[r.line, ruleText(both[0])], [q.line, ruleText(both[1])]], { rule: r, to: both[0], main: r.line, names: [f.name] });
			}
			const spare = d.pool.find(e => e.dead && e.set.size === 1 && e.low !== a.toLowerCase() && e.low !== b.toLowerCase() && e.phantom);
			const nm = spare ? spare.name : 'Changing' + a, r1 = copyRule(r);
			for (const t of r1.R[i][k]) if (t.n.toLowerCase() === b.toLowerCase()) t.n = nm;
			const late = r.prefix.includes('late') ? 'late ' : '', last = `${indent(q.line)}${late}[ ${nm} ] -> [ ${b} ]`;
			const ch = [[r.line, ruleText(r1)], [q.line, d.lines[q.line] + '\n' + last]];
			if (!spare) {
				const lay = d.layers.find(l => l.items.some(t => t.toLowerCase() === b.toLowerCase())), o = d.objects.find(t => t.low === b.toLowerCase());
				if (!lay || !o) continue;
				ch.unshift([lay.line, d.code[lay.line].trimEnd() + ', ' + nm]);
				ch.unshift([o.line, nm + '\n' + (o.colours[0] || 'Gray') + '\n\n' + d.lines[o.line]]);
			}
			add('toggle', ch, { rule: r, to: r1, main: r.line });
		}
	}

	// three or more rules that hand a thing on from one to the next, in the wrong order
	for (let i = 0; i + 2 < d.rules.length; i++) {
		let j = i;
		const step = z => { if (!z.ok) return null; if (!z.R.length) return { from: '*', L: z.L.flat().flatMap(c => c || []).map(a => a.n.toLowerCase()) }; const L = z.L.flat().flatMap(c => c || []).filter(a => a.m !== 'no').map(a => a.n.toLowerCase()), R = z.R.flat().flatMap(c => c || []).map(a => a.n.toLowerCase()); return { from: L.find(n => !R.includes(n)), to: R.find(n => !L.includes(n)) }; };
		for (; j + 1 < d.rules.length; j++) { const a = step(d.rules[j]), b = step(d.rules[j + 1]); if (!a || !b || !a.to || a.to !== b.from && !(b.from === '*' && b.L.includes(a.to))) break; }
		if (j - i >= 2) { const part = d.rules.slice(i, j + 1); add('rules-reverse', part.map((z, k) => [z.line, d.lines[part[part.length - 1 - k].line]]), { rule: d.rules[i], order: true }); i = j; }
	}

	function brokenRule(r) {
		const t = d.code[r.line].trim(), put = (tag, s) => { const q = readRule(s, r.line, r.tail); if (q.ok) add(tag, [[r.line, indent(r.line) + writeRule(q) + (r.tail ? ' ' + r.tail : '')]], { rule: null, to: q, mend: true }); };
		const arrow = t.replace(/\s*(=>|-->|==>|→|- >|~>|—>|–>|=(?=\s*\[))\s*/, ' -> ');
		if (arrow !== t) put('syntax', arrow);
		if (!t.includes('->') && /\]\s*(>|-)\s*\[/.test(t)) put('syntax', t.replace(/\]\s*(>|-)\s*\[/, '] -> ['));
		if (!t.includes('->') && /\]\s*\[/.test(t)) put('syntax', t.replace(/\]\s*\[(?!.*\]\s*\[)/, '] -> ['));
		for (const x of [arrow, t]) {
			put('syntax', x.replace(/[({]/g, '[').replace(/[)}]/g, ']'));
			put('dots-bars', x.replace(/\s*\|?\s*\.{2,}\s*\|?\s*/g, ' | ... | '));
			put('syntax', x.replace(/\]\s*\]/g, ']').replace(/\[\s*\[/g, '['));
			// a bracket left open or never opened
			const parts = x.split('->');
			if (parts.length === 2) {
				const even = s => {
					let o = '', on = false;
					for (const ch of s) { if (ch === '[') { if (on) o += '] '; on = true; } if (ch === ']') { if (!on) o = o.replace(/^\s*((?:(?:late|random|down|up|left|right|horizontal|vertical|rigid)\s+)*)/i, '$1[ '); on = false; } o += ch; }
					return o + (on ? ' ]' : '');
				};
				put('syntax', even(parts[0]) + ' -> ' + even(parts[1]));
				put('syntax', '[ ' + parts[0].trim() + ' ] -> [ ' + parts[1].trim() + ' ]');
				put('syntax', parts[0].trim() + ' -> [ ' + parts[1].trim() + ' ]');
				put('syntax', '[ ' + parts[0].trim() + ' ] -> ' + parts[1].trim());
			}
			put('syntax', x.replace(/\bthen\b/i, '->').replace(/(^|\s)(if|when|do)\b/gi, ' '));
			put('syntax', x.replace(/(^|\s)(if|when|then|and|the|a)(?=\s)/gi, ' ').replace(/\s+/g, ' '));
			put('syntax', x.replace(/,|;$|:/g, ' '));
			put('syntax', x.replace(/\s\/\s|\s&\s|\s\+\s/g, ' | '));
			const w = x.split(/(\s+)/).map(z => { const l = z.toLowerCase(); if (!/^[a-z]{3,}$/.test(l) || PREFIXES.has(l) || MODS.has(l) || d.names.has(l) || COMMANDS.test(l)) return z; for (const c of PREFIXES) if (distance(l, c, 2) <= (c.length > 5 ? 2 : 1)) return c; return z; }).join('');
			if (w !== x) put('spelling', w);
			// late after the bracket, commands inside, words in the wrong place
			const m = /^(.*?\S)\s+(late|down|up|left|right)\s*(\[.*)$/i.exec(x);
			if (m) put('syntax', m[2] + ' ' + m[1] + ' ' + m[3]);
			put('syntax', x.replace(/\s(late)\b/i, '').replace(/^/, 'late '));
			put('syntax', x.replace(/->\s*\[\s*(restart|cancel|win|again)\s*\]/i, '-> $1'));
			const cm = /\[([^\]]*)\b(again|restart|cancel|win)\b\s*\]\s*$/i.exec(x);
			if (cm) put('syntax', x.slice(0, cm.index) + '[' + cm[1] + '] ' + cm[2]);
			for (const e of d.pool) if (e.op === 'or' && /\bor\b/i.test(x)) put('or-list', x.replace(/(\S+)(\s+or\s+\S+)+/gi, e.name));
		}
		if (/\bor\b/i.test(t)) {
			const m = /(\S+)((?:\s+or\s+\S+)+)/i.exec(t), leg = d.legend[d.legend.length - 1];
			if (m && leg) { const nm = 'Either'; const fixed = t.replace(/(\S+)(\s+or\s+\S+)+/gi, nm); if (readRule(fixed, 0).ok) add('or-list', [[leg.line, d.lines[leg.line] + '\n' + nm + ' = ' + m[0]], [r.line, indent(r.line) + fixed]], { to: readRule(fixed, r.line), mend: true, main: r.line }); }
		}
		add('rule-', [[r.line, null]], { gone: true, mend: true });
	}

	missing();
	winning();
	layering();
	legending();
	drawing();
	switches();
	writing();
	return out;

	// ---- rules that ought to be there

	function missing() {
		const rules = d.rules, codeRules = rules.filter(r => r.ok);
		const head = d.headings.find(h => h.name === 'rules');
		if (!head) return;
		const firstLate = codeRules.find(r => r.prefix.includes('late')), last = rules[rules.length - 1];
		let bottom = last ? last.line : head.line + (d.section[head.line + 1] === '=' ? 1 : 0);
		if (d.loops.length) bottom = Math.max(bottom, d.loops[d.loops.length - 1]);
		const player = d.names.has('player') ? 'Player' : null;
		const put = (tag, text, names, extra) => {
			const q = readRule(text, bottom), late = q.prefix.includes('late');
			if (rules.some(r => r.ok && writeRule(r).toLowerCase() === text.toLowerCase())) return;
			for (const o of d.orphans) if (names.some(n => mentions(d.entry(n), o.text)) || d.orphans.length === 1) add('new-' + tag, [[o.line, d.lines[o.line] + '\n' + text]], Object.assign({ rule: null, to: q, names, fresh: true, orphan: o.text }, extra));
			const at = late || !firstLate || firstLate.index === 0 ? bottom : codeRules.filter(r => r.index < firstLate.index).pop();
			const line = typeof at === 'number' ? at : at ? at.line : bottom;
			add('new-' + tag, [[line, d.lines[line] + '\n' + text]], Object.assign({ rule: null, to: q, names, fresh: true }, extra));
		};
		if (!player) return;
		const solid = d.pool.filter(e => d.roleOf(e.name) === 'S' || [...e.set].some(x => d.role.get(x) === 'W') && e.set.size > 1).sort((a, b) => b.set.size - a.set.size)[0] || d.pool.find(e => d.roleOf(e.name) === 'W');
		const pLayers = new Set([...d.playerSet].map(x => d.layerOf.get(x)));
		const things = d.pool.filter(e => !['P', 'G'].includes(d.roleOf(e.name)));
		things.sort((a, b) => score(b) - score(a));
		function score(e) { let v = e.dead ? 3 : 0; if (e.set.size > 1) v -= 0.5; for (const x of e.set) { const u = d.use.get(x); if (u && u.win) v += 1; if (u && !u.moved && !u.gone && !u.made) v += 1; break; } if (mentions(e, d.story)) v += 1; return v; }
		const top = things.slice(0, many ? 5 : 10);
		for (const e of top) {
			const X = e.name, same = [...e.set].some(x => pLayers.has(d.layerOf.get(x)));
			if (same) {
				put('push', `[ > Player | ${X} ] -> [ > Player | > ${X} ]`, [X]);
				put('pull', `[ < Player | ${X} ] -> [ < Player | < ${X} ]`, [X]);
				put('open', `[ > Player | ${X} ] -> [ > Player | ]`, [X]);
				put('die', `[ > Player | ${X} ] -> restart`, [X]);
				put('chain', `[ > ${X} | ${X} ] -> [ > ${X} | > ${X} ]`, [X]);
				if (solid) put('fall', `down [ ${X} | no ${solid.name} ] -> [ > ${X} | ] again`, [X]);
				put('next', `late [ Player | ${X} ] -> restart`, [X]);
			} else {
				put('take', `late [ Player ${X} ] -> [ Player ]`, [X]);
				put('die', `late [ Player ${X} ] -> restart`, [X]);
				put('win', `late [ Player ${X} ] -> win`, [X]);
				put('follow', `late [ ${X} no Player ] [ Player ] -> [ ] [ Player ${X} ]`, [X]);
				put('block', `[ > Player | ${X} ] -> cancel`, [X]);
			}
			put('clear', `late [ ${X} ] -> [ ]`, [X]);
			if (top.indexOf(e) < 6) for (const f of top.slice(0, 7)) if (f !== e) {
				const Y = f.name, sameY = [...f.set].some(x => pLayers.has(d.layerOf.get(x)));
				if (!e.phantom && f.phantom) { put('turn', `late [ Player ${X} ] -> [ Player ${Y} ]`, [X, Y]); if (same) put('turn', `[ > Player | ${X} ] -> [ > Player | ${Y} ]`, [X, Y]); }
				if (e.phantom && f.phantom) put('turn', `late [ ${X} ] -> [ ${Y} ]`, [X, Y]);
				if (same && !sameY) for (const z of things.filter(z => z.phantom && z !== e && z !== f).slice(0, 2)) put('fill', `late [ ${X} ${Y} ] -> [ ${z.name} ]`, [X, Y, z.name]);
				if (same && !sameY) { put('fill', `late [ ${X} ${Y} ] -> [ ]`, [X, Y]); put('fill', `late [ ${X} ${Y} ] -> [ ${Y} ]`, [X, Y]); put('fill', `late [ ${X} ${Y} ] -> [ ${X} ]`, [X, Y]); }
				if (same && sameY) { put('hit', `[ > ${X} | ${Y} ] -> [ > ${X} | ]`, [X, Y]); put('hit', `[ > ${X} | ${Y} ] -> [ > ${X} | > ${Y} ]`, [X, Y]); }
				if (sameY && d.pool.length < 25) { put('door', `late [ Player ${X} ] [ ${Y} ] -> [ Player ] [ ]`, [X, Y]); put('door', `[ > Player ${X} | ${Y} ] -> [ > Player | ]`, [X, Y]); }
			}
		}
		if (d.playerSet.size > 1) for (const x of d.playerSet) for (const y of d.playerSet) if (x !== y && d.use.get(y) && d.use.get(y).made + d.use.get(y).drawn === 0) for (const e of top.slice(0, 4)) put('turn', `late [ ${d.entry(x).name} ${e.name} ] -> [ ${d.entry(y).name} ]`, [y, e.name]);
	}

	// ---- how the game is won

	function winning() {
		const head = d.headings.find(h => h.name === 'winconditions');
		const objs = d.pool.filter(e => d.roleOf(e.name) !== 'S').concat(d.pool.filter(e => d.roleOf(e.name) === 'S').slice(0, 1)).slice(0, 25);
		const say = (q, a, b) => q + ' ' + a + (b ? ' on ' + b : '');
		const cap = q => q[0].toUpperCase() + q.slice(1);
		const W = (tag, w, text, extra) => add(tag, [[w.line, indent(w.line) + text + (d.comment[w.line].trim() ? ' ' + d.lines[w.line].slice(d.code[w.line].trimEnd().length).trim() : '')]], Object.assign({ win: w, winTo: readWin(text) }, extra));
		for (const w of d.wins) {
			if (!w.ok) {
				const words = w.text.replace(/[.,;]/g, '').split(/\s+/), low = words.map(x => x.toLowerCase());
				const known = words.filter(x => d.names.has(x.toLowerCase()) && x.toLowerCase() !== 'on');
				const parts = w.text.split(/\s+and\s+/i);
				if (parts.length === 2) W('win-split', w, parts.join('\n'), { mend: true });
				for (const q of ['All', 'No', 'Some']) { if (known[0]) W('win-word', w, say(q, known[0], known[1]), { mend: true, now: q.toLowerCase() }); }
				for (const x of words) if (!d.names.has(x.toLowerCase()) && !/^(all|no|some|any|on)$/i.test(x)) for (const e of d.pool) if (distance(x.toLowerCase(), e.low, 2) <= 2) W('spelling', w, w.text.replace(x, e.name), { mend: true });
				void low;
				add('win-', [[w.line, null]], { win: w, gone: true, mend: true });
				continue;
			}
			for (const q of ['all', 'some', 'no']) if (q !== (w.q === 'any' ? 'some' : w.q)) W('win-word', w, say(cap(q), w.a, w.b), { was: w.q, now: q });
			if (w.b) {
				W('win-swap', w, say(cap(w.q), w.b, w.a));
				W('win-on-', w, say(cap(w.q), w.a), { drop: [w.b], was: w.q });
				W('win-on-', w, say('No', w.a), { drop: [w.b], was: w.q });
				W('win-on-', w, say('No', w.b), { drop: [w.a], was: w.q });
			}
			for (const e of objs) {
				if (e.low !== w.a.toLowerCase() && !(w.b && e.low === w.b.toLowerCase())) W('win-a', w, say(cap(w.q), e.name, w.b), { names: [e.name], drop: [w.a] });
				if (w.b && e.low !== w.b.toLowerCase() && e.low !== w.a.toLowerCase()) W('win-b', w, say(cap(w.q), w.a, e.name), { names: [e.name], drop: [w.b] });
				if (!w.b && e.low !== w.a.toLowerCase()) {
					W('win-on+', w, say(cap(w.q), w.a, e.name), { names: [e.name], was: w.q });
					W('win-on+', w, say('All', w.a, e.name), { names: [e.name], was: w.q });
					W('win-on+', w, say('All', e.name, w.a), { names: [e.name], was: w.q });
				}
			}
			if (d.wins.length > 1) add('win-', [[w.line, null]], { win: w, gone: true, drop: [w.a, w.b].filter(Boolean) });
		}
		for (let i = 0; i + 1 < d.wins.length; i++) {
			const a = d.wins[i], b = d.wins[i + 1];
			if (!a.ok || !b.ok || !a.b || !b.b || a.q !== b.q || a.a.toLowerCase() !== b.a.toLowerCase()) continue;
			const both = d.pool.filter(e => e.op === 'or' && [...d.setOf(a.b)].every(x => e.set.has(x)) && [...d.setOf(b.b)].every(x => e.set.has(x)));
			for (const e of both.slice(0, 2)) add('win-either', [[a.line, say(cap(a.q), a.a, e.name)], [b.line, null]], { win: a, winTo: readWin(say(a.q, a.a, e.name)), names: [e.name] });
			const leg = d.legend[d.legend.length - 1];
			if (!both.length && leg) add('win-either', [[leg.line, d.lines[leg.line] + '\nEither = ' + a.b + ' or ' + b.b], [a.line, say(cap(a.q), a.a, 'Either')], [b.line, null]], { win: a, main: a.line });
		}
		if (head) {
			const at = d.wins.length ? d.wins[d.wins.length - 1].line : head.line + (d.section[head.line + 1] === '=' ? 1 : 0);
			const plus = (text, names) => { if (!d.wins.some(w => w.text.toLowerCase() === text.toLowerCase())) add('win+', [[at, d.lines[at] + '\n' + text]], { winTo: readWin(text), fresh: true, names, first: !d.wins.length }); };
			const rest = objs.filter(e => !d.wins.some(w => [w.a, w.b].some(n => n && n.toLowerCase() === e.low))).slice(0, 10);
			for (const e of rest) {
				const ro = d.roleOf(e.name);
				if (ro === 'C' || ro === 'T' || ro === 'M') plus('No ' + e.name, [e.name]);
				if (ro === 'F' || ro === 'N') { plus('Some Player on ' + e.name, [e.name]); for (const f of objs) if (d.roleOf(f.name) === 'M') plus('All ' + e.name + ' on ' + f.name, [e.name, f.name]); }
			}
		}
	}
	function readWin(t) { const w = t.split('\n')[0].trim().split(/\s+/); return { q: w[0].toLowerCase(), a: w[1], b: w[3] || null, text: t }; }

	// ---- layers

	function layering() {
		const L = d.layers, put = lay => lay.join(', ');
		if (!L.length) return;
		const placed = new Map();
		L.forEach((l, i) => l.items.forEach((it, k) => { placed.set(it.toLowerCase() + '/' + i, [i, k]); }));
		if (L.reduce((s, l) => s + l.items.length, 0) > 60) return;
		const line = i => d.lines[L[i].line].slice(d.code[L[i].line].trimEnd().length);
		const row = (i, items) => [L[i].line, items.length ? put(items) + line(i) : null];
		L.forEach((l, i) => {
			l.items.forEach((it, k) => {
				const rest = l.items.filter((_, z) => z !== k), X = { obj: it, from: i, names: [it] };
				if (rest.length) {
					add('layer-own', [[l.line, it + '\n' + put(rest) + line(i)]], Object.assign({ to2: 'below' }, X));
					add('layer-own', [[l.line, put(rest) + line(i) + '\n' + it]], Object.assign({ to2: 'above' }, X));
				}
				if (/^background$/i.test(it)) return;
				for (let j = 0; j < L.length; j++) if (j !== i && !L[j].items.some(z => /^background$/i.test(z) && L.length > 2)) add('layer-move', [row(i, rest), [L[j].line, put(L[j].items.concat(it)) + line(j)]], Object.assign({ into: j, main: L[j].line }, X));
				if (rest.length === 0) for (let j = 0; j < L.length; j++) if (Math.abs(j - i) > 1) add('layer-order', [[l.line, null], [L[j].line, j > i ? d.lines[L[j].line] + '\n' + it : it + '\n' + d.lines[L[j].line]]], Object.assign({ into: j }, X));
				if (L.some((q, j) => q.items.some((z, y) => z.toLowerCase() === it.toLowerCase() && (j !== i || y !== k)))) add('layer-twice', [row(i, rest)], X);
			});
			if (i + 1 < L.length) add('layer-order', [[l.line, d.lines[L[i + 1].line]], [L[i + 1].line, d.lines[l.line]]], { obj: l.items[0], from: i, swap: true });
			if (i + 1 < L.length) add('layer-merge', [[l.line, put(l.items.concat(L[i + 1].items))], [L[i + 1].line, null]], { from: i });
		});
		for (const o of d.objects) if (!d.layerOf.has(o.low)) {
			for (let j = 0; j < L.length; j++) add('layer-add', [[L[j].line, put(L[j].items.concat(o.name)) + line(j)]], { obj: o.name, into: j, mend: true, names: [o.name] });
			add('layer-add', [[L[L.length - 1].line, d.lines[L[L.length - 1].line] + '\n' + o.name]], { obj: o.name, into: -1, mend: true, names: [o.name] });
		}
	}

	// ---- the legend

	function legending() {
		const lead = e => d.lines[e.line].match(/^\s*\S+\s*=\s*/);
		const write = (e, items, op) => (lead(e) ? lead(e)[0] : e.name + ' = ') + items.join(' ' + op + ' ') + d.lines[e.line].slice(d.code[e.line].trimEnd().length);
		const singles = d.objects.map(o => d.entry(o.low)).filter(e => e && e.set);
		const letters = d.legend.filter(e => e.name.length === 1), lists = d.legend.filter(e => e.name.length > 1);
		if (d.legend.length > 80) return;
		for (const e of d.legend) {
			const glyph = e.name.length === 1, G = { leg: e, glyph };
			if (e.items.length > 1) {
				const op = e.op === 'and' ? 'or' : 'and';
				add('legend-andor', [[e.line, write(e, e.items, op)]], Object.assign({ was: e.op, now: op }, G));
				if (e.items.length <= 6) e.items.forEach((it, k) => add('legend-', [[e.line, write(e, e.items.filter((_, z) => z !== k), e.op === '?' ? 'or' : e.op)]], Object.assign({ drop: [it] }, G)));
			}
			const cand = singles.concat(glyph ? [] : d.pool.filter(p => p.op && p.op !== '=')).filter(x => !e.items.some(it => it.toLowerCase() === x.low) && x.low !== e.low);
			const rank = cand.map(x => { let v = 0; const u = d.use.get([...x.set][0]); if (u && !u.named && !u.drawn) v += 2; if (x.dead) v += 1; if (x.phantom) v += 1.5; const first = d.entry(e.items[0] || ''); if (first && first.set && first.set.size && x.set.size) { if (d.layerOf.get([...first.set][0]) === d.layerOf.get([...x.set][0])) v += 1; if (first.words && x.words && x.words.some(w => first.words.includes(w))) v += 1.5; } if (glyph && x.name[0].toLowerCase() === e.low) v += 1; if (mentions(x, d.comment[e.line].toLowerCase())) v += 3; return [v, x]; }).sort((a, b) => b[0] - a[0]).slice(0, d.legend.length > 30 ? 4 : 9).map(z => z[1]);
			for (const x of rank) {
				if (glyph) { if (e.op !== 'or') add('legend+and', [[e.line, write(e, e.items.concat(x.name), 'and')]], Object.assign({ names: [x.name] }, G)); }
				else if (e.op !== 'and') add('legend+or', [[e.line, write(e, e.items.concat(x.name), 'or')]], Object.assign({ names: [x.name] }, G));
				e.items.forEach((it, k) => add('legend~', [[e.line, write(e, e.items.map((z, y) => y === k ? x.name : z), e.op === '=' ? 'or' : e.op)]], Object.assign({ names: [x.name], drop: [it] }, G)));
			}
		}
		for (let i = 0; i < letters.length; i++) for (let j = i + 1; j < letters.length; j++) {
			const a = letters[i], b = letters[j];
			if (a.op === 'or' || b.op === 'or' || letters.length > 14 && j > i + 3) continue;
			add('legend-swap', [[a.line, write(a, b.items, b.op)], [b.line, write(b, a.items, a.op)]], { leg: a, leg2: b, glyph: true });
		}
		// the same letter twice
		const by = new Map();
		for (const e of d.legend) { if (by.has(e.low)) {
			const free = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('').filter(c => !d.names.has(c) && !d.glyphs.has(c)), first = by.get(e.low);
			for (const x of [e, first]) {
				const want = wordsOf(x.items[0] || '').join('').split('').concat(free).find(c => free.includes(c));
				if (!want || x.name.length > 1) continue;
				const ch = [[x.line, d.lines[x.line].replace(x.name, want.toUpperCase())]];
				for (const l of d.levels) for (const r of l.rows) if (r.text.includes(x.name)) ch.push([r.line, d.lines[r.line].split(x.name).join(want.toUpperCase())]);
				add('legend-letter', ch, { leg: x, glyph: true, mend: true });
			}
			add('legend-twice', [[e.line, null]], { leg: e, mend: true, gone: true });
		} else by.set(e.low, e); }
		const at = d.legend.length ? d.legend[d.legend.length - 1].line : (d.headings.find(h => h.name === 'legend') || { line: -1 }).line;
		if (at >= 0) {
			// letters in the levels that mean nothing
			for (const g of d.glyphs.keys()) if (!d.names.has(g)) {
				const wanted = singles.map(x => { let v = 0; const u = d.use.get(x.low); if (!u.drawn && !u.named) v += 2; if (x.low[0] === g) v += 2; else if (x.low.includes(g)) v += 0.5; if (d.legend.some(e => e.name.length === 1 && e.items.length === 1 && e.items[0].toLowerCase() === x.low)) v -= 2; return [v, x]; }).sort((a, b) => b[0] - a[0]).slice(0, 5);
				for (const [v, x] of wanted) add('legend-key', [[at, d.lines[at] + '\n' + g.toUpperCase() + ' = ' + x.name]], { mend: true, names: [x.name], fresh: true, fit: v });
				for (const e of letters) add('level-letter', d.levels.flatMap(l => l.rows).filter(r => r.text.toLowerCase().includes(g)).map(r => [r.line, d.lines[r.line].replace(new RegExp(esc(g), 'gi'), e.name)]), { mend: true, now: e.name });
			}
			if (!d.names.has('player')) for (const x of singles) if (!d.backSet.has(x.low)) add('legend-player', [[at, d.lines[at] + '\nPlayer = ' + x.name]], { mend: true, names: [x.name], fresh: true });
			if (!d.names.has('background')) for (const x of singles.slice(0, 4)) add('legend-player', [[at, d.lines[at] + '\nBackground = ' + x.name]], { mend: true, names: [x.name], fresh: true });
			// a name nobody made, that could be a list
			for (const e of errorAt.values()) for (const nm of e.unknown || []) for (const p of d.pool.slice(0, 12)) if (p.set.size === 1) add('legend-name', [[at, d.lines[at] + '\n' + nm + ' = ' + p.name]], { mend: true, fresh: true, names: [p.name] });
		}
		void lists;
	}

	// ---- the levels

	function drawing() {
		const glyphOf = low => { for (const e of d.legend) if (e.name.length === 1 && e.op !== 'or' && e.items.length === 1 && e.items[0].toLowerCase() === low) return e.name; for (const e of d.names.values()) if (e.name.length === 1 && e.set && e.set.size === 1 && e.set.has(low)) return e.name; return null; };
		const floor = d.legend.find(e => e.name.length === 1 && e.items.length === 1 && d.backSet.has(e.items[0].toLowerCase())), F = floor ? floor.name : '.';
		const walls = d.legend.filter(e => e.name.length === 1 && e.items.length === 1 && d.roleOf(e.items[0]) === 'W');
		const count = (l, set) => { let k = 0; for (const r of l.rows) for (const ch of r.text) { const s = d.setOf(ch); for (const x of s) if (set.has(x)) { k++; break; } } return k; };
		d.levels.forEach((l, li) => {
			const lw = l.rows.map(r => r.text.length), X = { level: li };
			const players = count(l, d.playerSet);
			// blank lines
			for (let i = 1; i < l.rows.length; i++) {
				const a = l.rows[i - 1].text, b = l.rows[i].text, full = s => s.length > 2 && new Set(s).size === 1;
				if (i > 1 && i < l.rows.length - 1 && (a.length !== b.length || full(a) && full(b))) add('level-blank+', [[l.rows[i].line, '\n' + d.lines[l.rows[i].line]]], Object.assign({ mend: a.length !== b.length, players }, X));
			}
			const next = d.levels[li + 1];
			if (next && next.rows[0].text.length === lw[0] && !d.messages.some(m => m.line > l.to && m.line < next.from) && (players === 0 || count(next, d.playerSet) === 0)) {
				const ch = [];
				for (let i = l.to + 1; i < next.from; i++) ch.push([i, null]);
				if (ch.length && ch.length < 4) add('level-blank-', ch, Object.assign({ players: 0 }, X));
			}
			// rows too long or too short
			const usualW = lw.slice().sort((a, b) => a - b)[lw.length >> 1];
			l.rows.forEach(r => {
				if (r.text.length < usualW) { const s = r.text; for (let k = 0; k <= s.length; k++) if (k === s.length || s[k] !== s[k - 1]) { if (k > 0) add('level-width', [[r.line, s.slice(0, k) + s[k - 1].repeat(usualW - s.length) + s.slice(k)]], Object.assign({ mend: true }, X)); } }
				if (r.text.length > usualW) for (let k = 0; k < r.text.length; k++) if (r.text[k] !== r.text[k - 1]) add('level-width', [[r.line, r.text.slice(0, k) + r.text.slice(k + r.text.length - usualW)]], Object.assign({ mend: true }, X));
			});
			if (l.rows.length * usualW > 500) return;
			const wonNow = base && base.levels[li] ? base.levels[li].won : -1;
			// one square changed. Which glyphs could be missing here?
			const put = (tag, ri, k, ch, extra) => { const r = l.rows[ri], s = d.lines[r.line], off = s.indexOf(r.text); add(tag, [[r.line, s.slice(0, off + k) + ch + s.slice(off + k + 1)]], Object.assign({ now: ch, was: r.text[k], cell: [ri, k], wonNow }, X, extra)); };
			const want = new Map();
			for (const w of d.wins) if (w.ok) {
				const A = d.setOf(w.a), B = w.b ? d.setOf(w.b) : null, na = count(l, A), nb = B ? count(l, B) : 0;
				const wish = (s, v) => { for (const x of s) { const g = glyphOf(x); if (g) want.set(g, Math.max(v, want.get(g) || 0)); } };
				if (w.q === 'all' && B) { if (na > nb) wish(B, 3 + na - nb); if (na < nb) wish(A, 2); if (na === 0) wish(A, 3); }
				if ((w.q === 'some' || w.q === 'any') && B) { if (!na) wish(A, 3); if (!nb) wish(B, 3); }
				if (w.q === 'no' && !B && na === 0) wish(A, 3);
			}
			if (!players) for (const x of d.playerSet) { const g = glyphOf(x); if (g) want.set(g, 6); }
			for (const [g] of d.glyphs) { const e = d.names.get(g); if (e && e.op !== 'or' && !l.rows.some(r => r.text.toLowerCase().includes(g)) && !walls.some(w => w.low === g) && e.set.size) { const elsewhere = d.levels.filter(q => q !== l && q.rows.some(r => r.text.toLowerCase().includes(g))).length; if (elsewhere && !want.has(e.name)) want.set(e.name, 1); } }
			const isFloor = ch => ch === F, isWall = ch => walls.some(w => w.low === ch.toLowerCase());
			for (const [g, v] of want) {
				let done = 0;
				l.rows.forEach((r, ri) => { let best = -1, bs = -1; for (let k = 1; k + 1 < r.text.length; k++) if (isFloor(r.text[k]) && ri > 0 && ri < l.rows.length - 1) { const sc = (r.text[k - 1] === F ? 1 : 0) + (r.text[k + 1] === F ? 1 : 0) + (k % 3 === 1 ? 0.5 : 0); if (sc > bs) { bs = sc; best = k; } } if (best >= 0 && done < 5) { done++; put('level-add', ri, best, g, { want: v }); } });
				// written with the wrong letter
				for (let ri = 0; ri < l.rows.length; ri++) for (let k = 0; k < l.rows[ri].text.length; k++) { const ch = l.rows[ri].text[k]; if (!isFloor(ch) && !isWall(ch) && ch.toLowerCase() !== g.toLowerCase()) put('level-letter', ri, k, g, { want: v }); }
			}
			if (players > 1) l.rows.forEach((r, ri) => { for (let k = 0; k < r.text.length; k++) if ([...d.setOf(r.text[k])].some(x => d.playerSet.has(x))) put('level-player-', ri, k, F, { players }); });
			// a wall in the way, or a hole in the outside wall
			const W = walls.length ? walls.map(w => [l.rows.reduce((s, r) => s + r.text.toLowerCase().split(w.low).length - 1, 0), w.name]).sort((a, b) => b[0] - a[0])[0][1] : null;
			if (W) {
				const H = l.rows.length;
				l.rows.forEach((r, ri) => { for (let k = 0; k < r.text.length; k++) {
					const edge = ri === 0 || ri === H - 1 || k === 0 || k === r.text.length - 1;
					if (edge && isFloor(r.text[k])) { const wallsAround = [[ri - 1, k], [ri + 1, k], [ri, k - 1], [ri, k + 1]].filter(([a, b]) => l.rows[a] && l.rows[a].text[b] && isWall(l.rows[a].text[b])).length; if (wallsAround >= 2) put('level-hole', ri, k, W); }
					if (!edge && isWall(r.text[k]) && base && wonNow <= 0 && d.levels.length < 12) {
						const open = [[ri - 1, k], [ri + 1, k], [ri, k - 1], [ri, k + 1]].filter(([a, b]) => l.rows[a] && l.rows[a].text[b] && !isWall(l.rows[a].text[b])).length;
						if (open >= 2) put('level-wall-', ri, k, F, { open });
					}
				} });
			}
			// two letters of a level the wrong way round
			const kinds = new Map();
			l.rows.forEach((r, ri) => { for (let k = 0; k < r.text.length; k++) if (!isFloor(r.text[k]) && !isWall(r.text[k])) { const g = r.text[k].toLowerCase(); if (!kinds.has(g)) kinds.set(g, []); kinds.get(g).push([ri, k]); } });
			const ks = [...kinds.keys()];
			for (let i = 0; i < ks.length; i++) for (let j = 0; j < i; j++) if (kinds.get(ks[i]).length + kinds.get(ks[j]).length <= 6) {
				const ch = new Map(), A = ks[i], B = ks[j], Au = d.entry(A) ? d.entry(A).name : A, Bu = d.entry(B) ? d.entry(B).name : B;
				for (const r of l.rows) { const t = d.lines[r.line].split('').map(c => c.toLowerCase() === A ? Bu : c.toLowerCase() === B ? Au : c).join(''); if (t !== d.lines[r.line]) ch.set(r.line, t); }
				add('level-swap', [...ch], Object.assign({ wonNow }, X));
			}
		});
	}

	// ---- the words at the top

	function switches() {
		const at = d.prelude.filter(p => /^(title|author|homepage)$/.test(p.key)).pop() || d.prelude[d.prelude.length - 1];
		const has = k => d.prelude.some(p => p.key === k);
		for (const p of d.prelude) {
			if (/^(title|author|homepage)$/.test(p.key)) continue;
			add('switch-', [[p.line, null]], { word: p.key });
			const m = /^(again_interval|realtime_interval|key_repeat_interval)\s+([\d.]+)/i.exec(p.text);
			if (m && +m[2] >= 1) for (const div of [1000, 100, 10]) add('switch~', [[p.line, p.key + ' ' + (+m[2] / div)]], { word: p.key, big: +m[2] >= 5 });
			const known = ['run_rules_on_level_start', 'require_player_movement', 'norepeat_action', 'noaction', 'realtime_interval', 'again_interval', 'background_color', 'text_color', 'flickscreen', 'zoomscreen', 'noundo', 'norestart', 'throttle_movement', 'scanline', 'key_repeat_interval', 'author', 'title', 'homepage', 'verbose_logging', 'debug'];
			if (!known.includes(p.key)) for (const k of known) if (distance(p.key.replace(/[-]/g, '_'), k, 3) <= 3) add('spelling', [[p.line, d.lines[p.line].replace(/\S+/, k)]], { word: k, mend: true });
		}
		if (!at) return;
		const plus = (k, text) => { if (!has(k)) add('switch+', [[at.line, d.lines[at.line] + '\n' + text]], { word: k, fresh: true }); };
		plus('run_rules_on_level_start', 'run_rules_on_level_start');
		plus('require_player_movement', 'require_player_movement');
		plus('realtime_interval', 'realtime_interval 0.5');
		plus('noaction', 'noaction');
	}

	// ---- spelling, headings, comments, sprites

	function writing() {
		const n = d.lines.length;
		const missingHead = MAIN.filter(s => !d.headings.some(h => h.name === s));
		for (let i = 0; i < n; i++) {
			const t = d.code[i].trim().toLowerCase();
			if (!t || d.section[i] === '#' || d.section[i] === '=') continue;
			const bare = t.replace(/[^a-z]/g, '');
			for (const s of missingHead) if (bare !== '' && distance(bare, s, 3) <= (s.length > 8 ? 3 : 2)) add('heading', [[i, s.toUpperCase()]], { mend: true, word: s });
			if (missingHead.includes('collisionlayers') && /^(layers?|collisions?)$/.test(bare)) add('heading', [[i, 'COLLISIONLAYERS']], { mend: true });
			if (missingHead.includes('winconditions') && /^(win|winning|goals?|victory)$/.test(bare)) add('heading', [[i, 'WINCONDITIONS']], { mend: true });
		}
		const order = d.headings.filter(h => MAIN.includes(h.name));
		for (let i = 0; i + 1 < order.length; i++) if (MAIN.indexOf(order[i].name) > MAIN.indexOf(order[i + 1].name)) {
			const start = h => h.line > 0 && d.section[h.line - 1] === '=' ? h.line - 1 : h.line;
			const a = start(order[i]), b = start(order[i + 1]), c = order[i + 2] ? start(order[i + 2]) : n;
			const ch = [];
			const one = d.lines.slice(b, c).join('\n'), two = d.lines.slice(a, b).join('\n');
			ch.push([a, one + '\n' + two]);
			for (let k = a + 1; k < c; k++) ch.push([k, null]);
			add('heading-order', ch, { mend: true });
		}
		for (const i of d.opened) {
			add('comment-close', [[i, d.lines[i].trimEnd() + ')']], { mend: d.unclosed, last: d.opened[d.opened.length - 1] === i });
		}
		// words nobody knows
		const known = [...d.names.values()].filter(e => e.name.length > 1);
		const lineSpell = (i, w) => {
			const l = w.toLowerCase();
			if (d.names.has(l) || l.length < 3) return;
			const near = known.map(e => [distance(l, e.low, 3), e]).filter(z => z[0] <= Math.max(1, Math.min(3, l.length >> 2)) || z[1].low === l + 's' || l === z[1].low + 's' || l.length > 3 && (z[1].low.startsWith(l) || l.startsWith(z[1].low))).sort((a, b) => a[0] - b[0]).slice(0, 4);
			for (const [k, e] of near) add('spelling', [[i, d.lines[i].replace(new RegExp('(^|[^\\w])' + esc(w) + '(?![\\w])', 'g'), '$1' + e.name)]], { mend: true, off: k, names: [e.name] });
			for (const e of known) if (e.dead && !near.some(z => z[1] === e) || !near.length && e.set.size === 1) add('name~', [[i, d.lines[i].replace(new RegExp('(^|[^\\w])' + esc(w) + '(?![\\w])', 'g'), '$1' + e.name)]], { mend: true, names: [e.name] });
		};
		const wordsAt = new Set();
		for (const r of d.rules) for (const w of d.code[r.line].replace(/message.*$/i, '').split(/[\s[\]|]+/)) if (/^[A-Za-z_]\w+$/.test(w) && !MODS.has(w.toLowerCase()) && !PREFIXES.has(w.toLowerCase()) && !COMMANDS.test(w)) wordsAt.add(r.line + ' ' + w);
		for (const l of d.layers) for (const w of l.items) wordsAt.add(l.line + ' ' + w);
		for (const e of d.legend) for (const w of e.items) wordsAt.add(e.line + ' ' + w);
		for (const w of d.wins) for (const x of [w.a, w.b]) if (x) wordsAt.add(w.line + ' ' + x);
		const lost = new Set();
		for (const z of wordsAt) { const [i, w] = z.split(' '); if (!d.names.has(w.toLowerCase())) { lost.add(w.toLowerCase()); lineSpell(+i, w); } }
		for (const o of d.objects) {
			// "Ice Block": two words where one name was meant
			if (o.extra.length && o.extra.some(g => g.length > 1)) { add('name-space', [[o.line, d.lines[o.line].replace(/(\w)\s+(?=\w)/g, '$1')]], { mend: true }); }
			if (!d.nameUse.get(o.low)) for (const w of lost) if (distance(w, o.low, 3) <= Math.max(1, Math.min(3, w.length >> 2))) { const real = [...wordsAt].find(z => z.split(' ')[1].toLowerCase() === w).split(' ')[1]; add('spelling', [[o.line, d.lines[o.line].replace(o.name, real)]], { mend: true, off: distance(w, o.low, 3) }); }
			const S = { sprite: o };
			let top = -1;
			for (const r of o.rows) for (const ch of r.text) if (/\d/.test(ch)) top = Math.max(top, +ch);
			if (top >= o.colours.length && o.colourLine >= 0) {
				for (const r of o.rows) if (/\d/.test(r.text) && [...r.text].some(ch => +ch >= o.colours.length)) { for (let c = 0; c < o.colours.length; c++) { const ch = o.rows.filter(q => [...q.text].some(z => +z >= o.colours.length)).map(q => [q.line, d.lines[q.line].replace(/\d/g, z => +z >= o.colours.length ? String(c) : z)]); add('sprite-digit', ch, Object.assign({ mend: true, unused: !o.rows.some(q => q.text.includes(String(c))) }, S)); } break; }
				add('sprite-colour+', [[o.colourLine, d.lines[o.colourLine].trimEnd() + ' Black']], Object.assign({ mend: true }, S));
			}
			for (const c of o.colours) if (!COLOURS.includes(c.toLowerCase()) && !/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(c)) {
				const near = COLOURS.map(k => [distance(c.toLowerCase(), k, 3), k]).sort((a, b) => a[0] - b[0]).slice(0, 2);
				for (const [, k] of near) add('sprite-colour', [[o.colourLine, d.lines[o.colourLine].replace(c, k)]], Object.assign({ mend: true }, S));
			}
			const w = o.rows.length ? o.rows.map(r => r.text.length).sort((a, b) => a - b)[o.rows.length >> 1] : 5;
			for (const r of o.rows) if (r.text.length !== w || /[^.0-9]/.test(r.text)) {
				const t = r.text.replace(/[oO]/g, '0').replace(/[lI]/g, '1').replace(/[^.0-9]/g, '.');
				add('sprite-row', [[r.line, (t + '.....').slice(0, w)]], Object.assign({ mend: true }, S));
			}
			// can it be seen at all?
			const back = d.objects.find(b => d.backSet.has(b.low));
			if (back && o !== back && o.colours.length && !d.playerSet.has('')) {
				const seenColours = new Set(back.colours.map(c => c.toLowerCase())), used = new Set();
				if (o.rows.length) for (const r of o.rows) for (const ch of r.text) { if (/\d/.test(ch) && o.colours[+ch]) used.add(o.colours[+ch].toLowerCase()); } else used.add(o.colours[0].toLowerCase());
				if ([...used].every(c => seenColours.has(c))) add('sprite-hidden', [[o.colourLine, 'Orange']], S);
				else if (used.has('transparent') && used.size === 1) add('sprite-hidden', [[o.colourLine, 'Orange']], Object.assign({ clear: true }, S));
			}
			for (const p of d.objects) if (p.line < o.line && p !== back && o !== back && p.colours.length && p.colours.join().toLowerCase() === o.colours.join().toLowerCase() && p.rows.map(r => r.text).join() === o.rows.map(r => r.text).join()) add('sprite-same', [[o.colourLine, 'Orange']], Object.assign({ like: p.low }, S));
		}
	}
}

// ------------------------------------------------------------------ what is written about it

const CUES = [
	['again', /\b(again|keeps?|until|all the way|continu\w*|by itself|by themselves|on its own|slid\w*|slip\w*|spread\w*|one by one|each step|every step|animat\w*|roll\w*|straight away|without stopping)\b/],
	['down', /\b(falls?|falling|drops?|down|gravity|sinks?|below|under|lands?|floor)\b/],
	['up', /\b(up|upwards?|rises?|rising|floats?|climbs?|above|jumps?)\b/],
	['left', /\bleft\b/], ['right', /\bright\b/], ['side', /\b(sideways|side to side|horizontal\w*|left and right|left or right)\b/],
	['push', /\b(push\w*|shov\w*|bump\w*|roll\w*|slides?|heavy|kick\w*)\b/],
	['pull', /\b(pull\w*|drag\w*|tow\w*|behind|tug\w*|rope)\b/],
	['step', /\b(steps?|stepp\w*|walk\w*|touch\w*|stand\w*|pick\w*|collect\w*|eats?|grab\w*|land on|on top|takes?|gets?|same square|same place)\b/],
	['next', /\b(next to|beside|adjacent|near|neighbou?r\w*|around|close|touching)\b/],
	['far', /\b(any distance|sees?|sight|line|far|beam|across|afar|whistl\w*|shoots?|laser|look\w*|away|calls?|however)\b/],
	['press', /\b(press\w*|x key|button|action|space|x)\b/],
	['die', /\b(die\w*|dead|kill\w*|lose|start over|restart\w*|start again|back to the start|caught|hurts?|burn\w*|poison\w*|danger\w*|careful|watch out|don't)\b/],
	['win', /\b(win\w*|finish\w*|done|complete\w*|next level|reach|goal|escape)\b/],
	['only', /\b(only|unless|without|except|if you have|carrying|holding|need\w*|with a|with the|must)\b/],
	['not', /\b(can't|cannot|cant|not|never|no longer|stops?|block\w*|doesn't|won't|isn't|don't)\b/],
	['every', /\b(all|every\w*|each|both)\b/],
	['some', /\b(any|one of|either|at least|a single|just one|random\w*|sometimes)\b/],
	['turn', /\b(turns?|becomes?|chang\w*|leav\w*|left behind|into|swap\w*|switch\w*|flip\w*|toggle\w*|lights?|opens?|closes?|shuts?)\b/],
	['gone', /\b(gone|disappear\w*|vanish\w*|remov\w*|delet\w*|destroy\w*|used up|breaks?|smash\w*|melts?|goes away|uses|eat\w*|collect\w*|crush\w*)\b/],
	['opp', /\b(opposite|other way|mirror\w*|backwards?|reverse\w*|runs? away|away from|scared|afraid|shy)\b/],
	['same', /\b(same way|same direction|follow\w*|with me|together|copies|copy|too|along|with the player|with you)\b/],
	['order', /\b(first|then|before|after|once|otherwise|else|instead)\b/],
	['one', /\b(one square|one step|once|one time|only one|one at a time|single)\b/],
];
function cuesIn(text) { const o = []; if (text) for (const [k, re] of CUES) if (re.test(text)) o.push(k); return o; }

const group = tag => /^(rule|cells|brackets)/.test(tag) ? tag : tag.split(/[+\-~*]/)[0].replace(/^(layer|legend|level|win|switch|sprite|heading|new|cmd|right|left|both|rule|cells|brackets?|move|dir|late|no|dots)\b.*/, '$1');

// a short name for what an edit does, to go with the words found
function doing(e) {
	const t = e.tag;
	if (t === 'dir+' || t === 'dir~') return t + e.now;
	if (/^move/.test(t)) return t.slice(0, 5) + dirClass(e.was || '') + ':' + (ABS.has(e.now) ? e.now : e.now === '' ? 'none' : e.now);
	if (/^cmd/.test(t)) return t + (e.now || '') + (e.was && t !== 'cmd~' ? e.was : '');
	if (t === 'win-word') return t + (e.was || '') + ':' + e.now;
	if (/^switch/.test(t)) return t + e.word;
	if (t === 'legend-andor') return t + e.now;
	return t;
}

// ---- does the game do what its author says?
// What a rule does, in the words of CUES, so that a comment and a rule can be held side by side.
function does(d, r) {
	if (r.does) return r.does;
	const s = new Set(), all = [];
	const names = r.said = new Set();
	const word = w => { if (r.prefix.includes(w)) return true; for (const a of all) if (a.m === w) return true; return false; };
	for (const x of [r.L, r.R]) for (const p of x) for (const c of p) if (c) for (const a of c) { all.push(a); for (const o of d.setOf(a.n)) names.add(o); }
	const cmd = r.cmds.map(c => c.toLowerCase());
	if (cmd.includes('again')) s.add('again');
	for (const w of ['down', 'up', 'left', 'right']) if (word(w)) s.add(w);
	if (word('horizontal') || word('left') || word('right')) s.add('side');
	if (word('<')) s.add('pull');
	if (word('action')) s.add('press');
	if (r.prefix.includes('random')) s.add('some');
	if (cmd.includes('restart') || cmd.includes('checkpoint')) s.add('die');
	if (cmd.includes('win')) s.add('win');
	if (cmd.includes('cancel')) s.add('not');
	let atoms = 0, dir = null, both = false;
	r.L.forEach((p, i) => {
		if (p.includes(null)) s.add('far'); else if (p.length > 1) s.add('next');
		p.forEach((c, k) => {
			if (!c) return;
			const q = r.R[i] && r.R[i][k] || null, on = c.filter(a => a.m !== 'no');
			atoms += on.length;
			if (on.length > 1 && on.some(a => d.roleOf(a.n) === 'P')) { if (r.prefix.includes('late')) s.add('step'); }
			if (k && p[k - 1] && p[k - 1].some(a => a.m === '>')) { if (q && q.some(a => a.m === '>') && !c.some(a => a.m === '>')) s.add('push'); if (on.length && q && !on.every(a => q.some(b => b.n.toLowerCase() === a.n.toLowerCase()))) s.add('step'); }
			if (!q) return;
			const has = (l, a) => l.some(b => b.m !== 'no' && b.n.toLowerCase() === a.n.toLowerCase());
			const lost = on.filter(a => !has(q, a)), got = q.filter(a => a.m !== 'no' && !has(c, a));
			if (lost.length && !got.length) { s.add('gone'); if (lost.some(a => d.roleOf(a.n) === 'P')) s.add('die'); }
			if (got.length) s.add('turn');
			if (on.some(a => a.m === '>' && has(q, a) && q.some(b => b.n.toLowerCase() === a.n.toLowerCase() && b.m === ''))) s.add('not');
			for (const a of q) if (a.m && a.m !== 'no') { if (dir === null) dir = a.m; else if (dir === a.m) both = true; else s.add('opp'); }
		});
	});
	if (both) s.add('same');
	if (all.some(a => a.m === 'no')) { s.add('not'); s.add('only'); }
	if (atoms > 2) s.add('only');
	return r.does = s;
}
const CHECKED = new Set(['again', 'down', 'up', 'left', 'right', 'side', 'push', 'pull', 'step', 'next', 'far', 'press', 'die', 'win', 'only', 'not', 'some', 'turn', 'gone', 'opp', 'same']);
const spokenOf = (d, text) => { const o = new Set(); for (const e of d.pool) if (e.re && e.re.test(text)) for (const x of e.set) o.add(x); return o; };
// Things that go in pairs (RedDoor and BlueDoor, GuardL and GuardR): rules for one should have a twin for the other.
const TURN = { l: 'left', r: 'right', u: 'up', d: 'down', left: 'left', right: 'right', up: 'up', down: 'down' };
function pairsOf(d) {
	const maps = new Map(), L = d.pool.concat(d.objects.map(o => d.entry(o.low))).filter((e, i, a) => e && a.indexOf(e) === i).map(e => [e.low, wordsOf(e.name)]);
	if (L.length > 70) return [];
	for (const [a, wa] of L) for (const [b, wb] of L) if (a < b && wa.length === wb.length && (wa.length > 1 || TURN[wa[0]] && TURN[wb[0]])) {
		let k = -1, n = 0;
		for (let i = 0; i < wa.length; i++) if (wa[i] !== wb[i]) { k = i; n++; }
		if (n !== 1) continue;
		const key = [wa[k], wb[k]].sort().join('/');
		let m = maps.get(key);
		if (!m) { maps.set(key, m = { to: new Map(), n: 0 }); const [x, y] = key.split('/'); if (TURN[x] && TURN[y]) { m.to.set(TURN[x], TURN[y]); m.to.set(TURN[y], TURN[x]); } }
		m.n++;
		m.to.set(a, b); m.to.set(b, a);
	}
	return [...maps.values()];
}
function twins(d, maps, texts) {
	let has = 0, lacks = 0;
	const set = new Set(texts);
	for (const m of maps) for (const t of texts) {
		let hit = false;
		const u = t.split(' ').map(w => { const v = m.to.get(w); if (v) { hit = true; return v; } return w; }).join(' ');
		if (!hit || u === t) continue;
		if (set.has(u)) has++; else lacks++;
	}
	return [has, lacks];
}
function meaning(d) {
	const M = { near: new Map(), claims: [], maps: pairsOf(d), texts: d.rules.filter(r => r.ok).map(r => writeRule(r).toLowerCase()).concat(d.wins.map(w => w.text.toLowerCase())) };
	for (const r of d.rules) { const t = d.near.get(r.line) || ''; if (r.ok && t.trim()) M.near.set(r.line, { cues: cuesIn(t).filter(c => CHECKED.has(c)), said: spokenOf(d, t) }); }
	for (const t of d.story.split(/[.!?;:]+/)) if (t.trim()) { const said = spokenOf(d, t), cues = cuesIn(t).filter(c => CHECKED.has(c)); if (said.size && cues.length) for (const c of cues) M.claims.push({ said, cue: c }); }
	if (M.claims.length > 60) M.claims.length = 60;
	M.kept = M.claims.map(c => d.rules.some(r => r.ok && keeps(d, r, c)));
	M.twins = M.maps.length ? twins(d, M.maps, M.texts) : null;
	return M;
}
function keeps(d, r, c) { if (!does(d, r).has(c.cue)) return false; for (const x of c.said) if (r.said.has(x)) return true; return false; }
function meant(d, e, M, f) {
	// how much of the text changes, in words
	let n = 0;
	const toks = t => (t || '').toLowerCase().match(/[\w#]+|[^\s\w]/g) || [];
	for (const [i, t] of e.ch) { const a = toks(d.lines[i]), b = toks(t), c = new Map(); for (const w of a) c.set(w, (c.get(w) || 0) + 1); let same = 0; for (const w of b) if (c.get(w)) { c.set(w, c.get(w) - 1); same++; } n += Math.min(12, Math.max(a.length, b.length) - same); }
	f['e:size'] = Math.log(1 + n);
	const inRules = e.ch.some(c => d.section[c[0]] === 'rules'), inWins = e.ch.some(c => d.section[c[0]] === 'winconditions');
	if (!inRules && !inWins || e.ch.length > 12) return;
	const out = new Set(), put = [];
	for (const [i, t] of e.ch) { out.add(i); if (t) for (const l of t.split('\n')) { const k = l.replace(/\(.*?\)|\/\/.*$/g, '').trim(); if (k) put.push([i, k, d.section[i]]); } }
	const fresh = put.filter(p => p[2] === 'rules' && p[1].includes('->')).map(p => { const same = d.rules.find(r => r.ok && r.text.trim() === p[1]); return same || Object.assign(readRule(p[1], p[0]), { fresh: true }); }).filter(r => r.ok);
	const left = d.rules.filter(r => r.ok && !out.has(r.line)), was = d.rules.filter(r => r.ok && out.has(r.line));
	// the comment next to it
	const near = e.rule && M.near.get(e.rule.line);
	if (near && !e.order) {
		const a = was.length ? was[0] : null, bs = fresh;
		let gain = 0, lose = 0;
		if (a) { const A = does(d, a); for (const c of near.cues) { const x = A.has(c), y = bs.some(b => does(d, b).has(c)); if (y && !x) { gain++; f['u+:' + c] = 1; } if (x && !y) { lose++; f['u-:' + c] = 1; } if (!x && !y) f['u0:left'] = (f['u0:left'] || 0) + 1; }
			if (gain) f['u:gain'] = gain; if (lose) f['u:lose'] = lose;
			// things a rule newly does that nobody spoke of
			let un = 0; for (const b of bs) for (const c of does(d, b)) if (!A.has(c) && !near.cues.includes(c)) un++; if (un) f['u:unsaid'] = Math.min(3, un);
			if (near.said.size) { const miss = r => { let k = 0; for (const x of near.said) if (!r.said.has(x) && !d.playerSet.has(x)) k++; return k; }, extra = r => { let k = 0; for (const x of r.said) if (!near.said.has(x) && !d.playerSet.has(x)) k++; return k; }; const ma = miss(a), mb = bs.length ? Math.min(...bs.map(b => (does(d, b), miss(b)))) : ma + 1, xa = extra(a), xb = bs.length ? Math.min(...bs.map(extra)) : xa; f['m:miss'] = Math.max(-3, Math.min(3, mb - ma)); f['m:extra'] = Math.max(-3, Math.min(3, xb - xa)); if (ma) f['m:missBefore'] = 1; }
		}
	}
	// what the messages and the other comments say
	if (inRules && M.claims.length) {
		let gain = 0, lose = 0;
		M.claims.forEach((c, k) => { const now = fresh.some(r => keeps(d, r, c)) || (M.kept[k] && left.some(r => keeps(d, r, c))); if (now && !M.kept[k]) { gain++; f['s+:' + c.cue] = 1; } if (!now && M.kept[k]) { lose++; f['s-:' + c.cue] = 1; } });
		if (gain) f['s:gain'] = Math.min(4, gain); if (lose) f['s:lose'] = Math.min(4, lose);
	}
	if (M.twins) {
		const texts = left.concat(fresh).map(r => writeRule(r).toLowerCase()).concat(d.wins.filter(w => !out.has(w.line)).map(w => w.text.toLowerCase()), put.filter(p => p[2] === 'winconditions').map(p => p[1].toLowerCase()));
		const [h, l] = twins(d, M.maps, texts);
		if (h !== M.twins[0]) f['p:twins'] = Math.max(-3, Math.min(3, h - M.twins[0]));
		if (l !== M.twins[1]) f['p:lacks'] = Math.max(-3, Math.min(3, l - M.twins[1]));
		if (l < M.twins[1] && h > M.twins[0]) f['p:mends'] = 1;
	}
}

// Everything that can be said about an edit without playing. Names of facts -> numbers.
function facts(d, e, ctx) {
	const f = {}, set = (k, v) => { if (v) f[k] = v; };
	const act = doing(e), G = group(e.tag);
	f['t:' + e.tag] = 1;
	if (act !== e.tag) f['a:' + act] = 1;
	f['g:' + G] = 1;
	set('mend', e.mend ? 1 : 0);
	const main = e.ch[0][0];
	if (d.errorAt && d.errorAt.size) { const at = e.ch.some(c => d.errorAt.has(c[0])); set('atError', at ? 1 : 0); if (at) f['atError|' + G] = 1; set('offError', at ? 0 : 1); if (d.firstError !== null && e.ch.some(c => c[0] === d.firstError)) f.atFirstError = 1; }
	if (d.warnAt && d.warnAt.size && e.ch.some(c => d.warnAt.has(c[0]))) { f.atWarning = 1; f['atWarning|' + G] = 1; }
	const near = e.rule ? d.near.get(e.rule.line) || '' : e.orphan || (d.comment[main] || '').toLowerCase() + ' ' + (main && !d.code[main - 1].trim() ? (d.comment[main - 1] || '').toLowerCase() : '');
	const cn = ctx.cue(near), cg = ctx.storyCues;
	for (const c of cn) f['q:' + c + '|' + act] = 1;
	if (!near.trim()) set('noComment|' + G, 1);
	else if (!cn.length) set('noCue|' + G, 1);
	const special = /^(again|dir|move|cmd|win|switch|random|late|plus|dots|new|legend-andor)/.test(e.tag);
	if (special) for (const c of cg) f['Q:' + c + '|' + act] = 1;
	if (e.orphan) { f.orphan = 1; }

	const nm = (e.names || []).map(x => d.entry(x)).filter(Boolean), dr = (e.drop || []).map(x => d.entry(x)).filter(Boolean);
	const once = (k, v) => { f[k] = Math.max(f[k] || 0, v); };
	const usedElse = (x, line) => { const r = new RegExp('(^|[\\s[|])' + esc(x.low) + '($|[\\s\\]|])'); return d.rules.some(q => q.line !== line && r.test(q.text.toLowerCase())); };
	for (const x of nm) {
		if (x.dead) { once('nm:dead', 1); once('nm:dead|' + G, 1); }
		if (!x.inRules) once('nm:unused|' + G, 1);
		if (x.phantom && /^(right|both|new|rule|legend)/.test(e.tag)) once('nm:phantomMade', 1);
		else if (x.phantom) once('nm:phantomUsed', 1);
		if (near.trim()) once(mentions(x, near) ? 'nm:said|' + G : 'nm:unsaid|' + G, 1);
		if (mentions(x, d.story)) once('nm:story', 1);
		once('nm:role|' + d.roleOf(x.name) + '|' + e.tag, 1);
		if (e.rule) {
			for (const y of dr) {
				if (x.words && y.words && x.words.some(w => y.words.includes(w))) once('nm:alike', 1);
				if ([...x.set].some(z => y.set.has(z))) once(x.set.size > y.set.size ? 'nm:wider' : x.set.size < y.set.size ? 'nm:narrower' : 'nm:sameThing', 1);
				if ([...x.set].some(z => [...y.set].some(q => d.layerOf.get(z) === d.layerOf.get(q)))) once('nm:sameLayer', 1);
			}
			if (new RegExp('(^|[\\s[|])' + esc(x.low) + '($|[\\s\\]|])').test(e.rule.text.toLowerCase())) once('nm:alreadyThere', 1);
		}
	}
	for (const x of dr) {
		if (near.trim()) once(mentions(x, near) ? 'dr:said|' + G : 'dr:unsaid|' + G, 1);
		if (e.rule && !usedElse(x, e.rule.line)) once('dr:lastUse', 1);
		if (x.phantom) once('dr:phantom', 1);
		once('dr:role|' + d.roleOf(x.name) + '|' + e.tag, 1);
	}

	const U = r => { if (!r.look) { r.look = usual(d, r, ctx); r.bad = flaws(d, r); r.sh = shape(d, r); r.txt = writeRule(r).toLowerCase(); } return r.look; };
	if (e.rule && e.rule.ok && !e.order) {
		const b = U(e.rule), B = e.rule.bad;
		if (!e.fresh) { f['b:sh'] = b.sh; f['b:low'] = b.low; f['b:avg'] = b.avg; for (const k of ['clash', 'lateMove', 'vagueRight', 'uneven', 'dots', 'vagueMove', 'same', 'nothing', 'goneP']) if (B[k]) f['b:' + k] = 1; if (B.gone) f['b:gone'] = Math.min(3, B.gone); }
		const twins = d.rules.filter(q => q !== e.rule && q.ok && U(q) && q.sh === e.rule.sh).length;
		if (twins && !e.fresh) f['b:sibling'] = Math.min(2, twins);
		if (d.rules.some(q => q !== e.rule && q.ok && (U(q), q.txt === e.rule.txt))) { f['b:double'] = 1; f['b:double|' + G] = 1; }
	}
	if (e.to && e.to.ok) {
		const a = U(e.to), A = e.to.bad;
		f['c:sh'] = a.sh; f['c:low'] = a.low; f['c:avg'] = a.avg;
		for (const k of ['clash', 'lateMove', 'vagueRight', 'unknown', 'uneven', 'dots', 'vagueMove', 'same', 'nothing', 'goneP']) if (A[k]) f['c:' + k] = 1;
		if (A.gone) f['c:gone'] = Math.min(3, A.gone);
		if (a.sh === 0) f['c:strange'] = 1;
		if (e.rule && e.rule.ok && !e.fresh) {
			const b = e.rule.look, B = e.rule.bad;
			f['d:sh'] = a.sh - b.sh; f['d:low'] = a.low - b.low; f['d:avg'] = a.avg - b.avg;
			if (B.clash && !A.clash) f['mends:clash'] = 1;
			if (b.sh === 0 && a.sh > 0) f['d:nowUsual'] = 1;
			if (b.sh > 1 && a.sh === 0) f['d:nowStrange'] = 1;
			if (/^right\+back/.test(e.tag) || /^right-(kept|new)/.test(e.tag)) { let fresh = 0; e.rule.R.forEach((p, i) => p.forEach((c, k) => { const l = e.rule.L[i] && e.rule.L[i][k]; if (c && l) for (const a of c) if (!l.some(b => b.n.toLowerCase() === a.n.toLowerCase())) fresh++; })); f['r:' + (fresh ? 'swaps' : 'plain') + '|' + e.tag] = 1; }
			if (B.gone > A.gone) f['d:keeps'] = 1;
			if (B.gone < A.gone) f['d:loses'] = 1;
		}
		const twin = d.rules.filter(q => q !== e.rule && q.ok && (U(q), q.sh === e.to.sh)).length;
		if (twin) { f['c:sibling'] = Math.min(2, twin); f['c:sibling|' + G] = 1; }
		if (d.rules.some(q => q !== e.rule && q.ok && q.txt === e.to.txt)) f['c:double'] = 1;
		// a rule for a pair of things that the other rules treat the same way round
		if (e.fresh) for (const n of e.names || []) f['new:' + e.tag.replace(/^new-/, '') + '|' + d.roleOf(n)] = 1;
	}
	if (e.gone && e.rule) f['gone:only'] = d.rules.length < 4 ? 1 : 0;
	if (e.order && e.rule && e.other) {
		const a = e.rule, b = e.other, L = r => (r.text.split('->')[0] || '').toLowerCase().replace(/\s+/g, ' '), names = r => new Set((r.text.toLowerCase().match(/[a-z_]\w+/g) || []).filter(w => d.names.has(w)));
		const A = names(a), B = names(b); let c = 0; for (const x of A) if (B.has(x)) c++;
		f['ord:shared'] = Math.min(3, c);
		if (a.prefix.includes('late') !== b.prefix.includes('late')) f['ord:pointless'] = 1;
		const la = a.L.flat().flatMap(c => c || []).length, lb = b.L.flat().flatMap(c => c || []).length;
		if (lb > la) f['ord:specialFirst'] = 1; if (la > lb) f['ord:specialLast'] = 1;
		if (b.index - a.index === 1) f['ord:next'] = 1;
		if (/cancel|restart/.test(a.cmds.join()) ) f['ord:stopFirst'] = 1;
		void L;
	}
	if (e.win) {
		const w = e.win;
		if (w.ok) { const v = Math.log(1 + lookup(ctx.model.wins, winShape(d, w), ctx.own && ctx.own.wins)); f['wb:sh'] = v; if (w.b && d.layerOf.get([...d.setOf(w.a)][0]) === d.layerOf.get([...d.setOf(w.b)][0])) f['wb:sameLayer'] = 1; f['wb:' + winShape(d, w)] = 1; }
		if (w.b && w.ok && (!d.setOf(w.a).size || !d.setOf(w.b).size)) f['wb:unknown'] = 1;
	}
	if (e.winTo) {
		const w = e.winTo, v = Math.log(1 + lookup(ctx.model.wins, winShape(d, w), ctx.own && ctx.own.wins));
		f['wc:sh'] = v; f['wc:' + winShape(d, w)] = 1;
		if (w.b && d.layerOf.get([...d.setOf(w.a)][0]) === d.layerOf.get([...d.setOf(w.b)][0])) f['wc:sameLayer'] = 1;
		if (e.win && e.win.ok) f['wd:sh'] = v - f['wb:sh'];
		if (e.first) f['wc:first'] = 1;
		// numbers of things in the levels
		if (w.b && w.q === 'all') { const A = d.setOf(w.a), B = d.setOf(w.b); let eq = 0, short = 0, n = 0; for (const l of d.levels) { let a = 0, b = 0; for (const r of l.rows) for (const ch of r.text) { const s = d.setOf(ch); if ([...s].some(x => A.has(x))) a++; if ([...s].some(x => B.has(x))) b++; } n++; if (a === b && a) eq++; if (a > b) short++; } if (n) { f['wc:equal'] = eq / n; f['wc:short'] = short / n; } }
	}
	if (/^layer/.test(e.tag)) {
		const conf = ctx.conflicts(e.ch);
		if (ctx.conf0) f['l:confBefore'] = Math.min(3, ctx.conf0);
		if (conf) f['l:confAfter'] = Math.min(3, conf);
		if (conf < ctx.conf0) f['l:mends'] = 1;
		if (conf > ctx.conf0) f['l:breaks'] = 1;
		if (e.obj) { const ro = d.roleOf(e.obj); f['l:role|' + e.tag + '|' + ro] = 1; const p = [...d.playerSet][0], pl = d.layerOf.get(p); if (e.into !== undefined) { if (e.into === pl) f['l:toPlayer|' + ro] = 1; } if (e.from === pl) f['l:fromPlayer|' + ro] = 1; if (d.layers[e.from] && d.layers[e.from].items.length === 1) f['l:alone'] = 1; if (/wall|block|rock|crate|box|door|solid|tree|fence|hedge/.test(e.obj.toLowerCase())) f['l:solidName' + (e.into === pl ? '>P' : '')] = 1; if (/^background$/i.test(e.obj)) f['l:background'] = 1; if (/floor|goal|target|exit|carpet|grass|spot|plate|button|mat/.test(e.obj.toLowerCase())) f['l:floorName|' + (e.to2 || '')] = 1; }
		const bk = d.layers.findIndex(l => l.items.some(x => /^background$/i.test(x) || d.backSet.has(x.toLowerCase())));
		if (bk > 0) f['l:backNotFirst'] = 1;
	}
	if (e.leg) {
		const L = e.leg;
		f[(e.glyph ? 'k:' : 'K:') + e.tag + '|' + L.op] = 1;
		if (L.mixed || L.op === '?') f['k:mixed'] = 1;
		const layers = L.items.map(x => d.setOf(x)).map(s => d.layerOf.get([...s][0]));
		const same = new Set(layers).size < layers.length;
		if (L.items.length > 1) f['k:' + L.op + (same ? 'Same' : 'Apart') + '|' + e.tag] = 1;
		for (const x of nm) if (e.glyph && x.low[0] === L.low) f['k:initial'] = 1;
		if (e.glyph && L.items[0] && e.tag !== 'legend+and' && L.items[0][0].toLowerCase() === L.low) f['k:initialBefore'] = 1;
		if (e.glyph && L.items.length === 1 && d.legend.some(q => q !== L && q.name.length === 1 && q.items.length === 1 && q.items[0].toLowerCase() === L.items[0].toLowerCase())) { f['k:twinLetter'] = 1; f['k:twinLetter|' + e.tag] = 1; }
		if (e.leg2) { if (L.items[0] && e.leg2.items[0]) { if (L.items[0][0].toLowerCase() === e.leg2.low) f['k:initial'] = 1; if (e.leg2.items[0][0].toLowerCase() === L.low) f['k:initial2'] = 1; if (e.leg2.items[0][0].toLowerCase() === e.leg2.low) f['k:initialBefore'] = 1; } }
		if (L.name.length === 1) f['k:drawn'] = d.glyphs.has(L.low) ? 1 : 0;
		if (!e.glyph && nm.length) { const s = d.entry(L.low); if (s && s.set && nm.some(x => [...x.set].some(y => [...s.set].some(z => d.role.get(z) === d.role.get(y))))) f['k:sameRole'] = 1; if (nm.some(x => x.dead)) f['k:dead|' + e.tag] = 1; if (nm.some(x => /^W$/.test(d.roleOf(x.name))) && s && d.roleOf(s.name) === 'S') f['k:wallJoins'] = 1; }
	}
	if (e.level !== undefined) {
		if (e.want) f['v:want'] = Math.min(6, e.want);
		if (e.players !== undefined) f['v:players' + Math.min(2, e.players) + '|' + e.tag] = 1;
		if (e.wonNow === 0) f['v:cantWin|' + e.tag] = 1;
		if (e.wonNow === 1 || e.wonNow === 2) f['v:instant|' + e.tag] = 1;
		if (d.levels.length === 1) f['v:one'] = 1;
	}
	meant(d, e, ctx.meaning, f);
	if (e.off) f['s:off'] = e.off;
	if (e.fit !== undefined) f['k:fit'] = e.fit;
	if (e.unused) f['s:unused'] = 1;
	if (e.last) f['s:last'] = 1;
	if (e.big) f['w:big'] = 1;
	if (e.tag === 'switch-' && e.word === 'require_player_movement' && /\baction\b/.test(d.rules.map(r => r.text).join(' ').toLowerCase())) f['w:requireAndAction'] = 1;
	if (e.tag === 'switch-' && e.word === 'noaction' && /\baction\b/.test(d.rules.map(r => r.text).join(' ').toLowerCase())) f['w:noactionAndAction'] = 1;
	return f;
}

// ------------------------------------------------------------------ playing

const nameHash = new Map();
function hashName(s) {
	let h = nameHash.get(s);
	if (h) return h;
	let a = 0x811c9dc5, b = 0x9e3779b9;
	for (let i = 0; i < s.length; i++) { a = Math.imul(a ^ s.charCodeAt(i), 0x01000193); b = Math.imul(b ^ s.charCodeAt(i), 0x5bd1e995) ^ (b >>> 15); }
	nameHash.set(s, h = [a | 1, b | 1]);
	return h;
}

function player(FastEngine, state, work) {
	const program = FastEngine.compile(state);
	if (program.unsupported) return null;
	program.backend = 'js';
	const F = FastEngine.F, S = state.STRIDE_OBJ, n = state.objectCount;
	const H1 = new Int32Array(S * 32), H2 = new Int32Array(S * 32), names = [];
	for (let i = 0; i < n; i++) { names[i] = String(state.idDict[i]).toLowerCase(); const h = hashName(names[i]); H1[i] = h[0]; H2[i] = h[1]; }
	const players = state.playerMask.data || state.playerMask, isP = i => (players[i >> 5] >>> (i & 31)) & 1;
	const conds = state.winconditions || [];
	let seed = 1;
	const draw = () => { seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((seed ^ (seed >>> 13)) >>> 0) / 4294967296; };
	let h1 = 0, h2 = 0;
	const count = new Int32Array(S * 32);
	const scan = (o, cells) => {
		h1 = 0; h2 = 0;
		count.fill(0);
		let pc = -1;
		for (let c = 0; c < cells; c++) {
			const m = Math.imul(c + 1, 0x9e3779b1);
			for (let w = 0; w < S; w++) for (let v = o[c * S + w]; v; v &= v - 1) {
				const i = w * 32 + 31 - Math.clz32(v & -v);
				count[i]++;
				let x = Math.imul(H1[i] ^ m, 0x85ebca6b); x ^= x >>> 13; h1 = (h1 + Math.imul(x, 0xc2b2ae35)) | 0;
				let y = Math.imul(H2[i] + m, 0x5bd1e995); y ^= y >>> 15; h2 = (h2 + Math.imul(y, 0x27d4eb2f)) | 0;
				if (pc < 0 && isP(i)) pc = c;
			}
		}
		return pc;
	};
	const key = () => (h1 >>> 0) * 2097152 + (h2 & 2097151);
	const unmet = (o, cells) => {
		let k = 0;
		for (const c of conds) {
			const A = c[1].data, B = c[2].data, allA = c[4], allB = c[5];
			const has = (d, all, i) => { if (all) { for (let w = 0; w < S; w++) if ((o[i * S + w] & d[w]) !== d[w]) return false; return true; } for (let w = 0; w < S; w++) if (o[i * S + w] & d[w]) return true; return false; };
			let some = 0;
			for (let i = 0; i < cells; i++) { const a = has(A, allA, i), b = has(B, allB, i); if (c[0] === 1) { if (a && !b) k++; } else if (c[0] === -1) { if (a && b) k++; } else if (a && b) some = 1; }
			if (c[0] === 0 && !some) k++;
		}
		return k;
	};
	const inputs = program.inputs.slice();
	if (program.isRealtime) inputs.push(-1);
	if (!inputs.length) inputs.push(-1);
	const rules = (state.rules.length + state.lateRules.length);

	// Goes through the positions of a level: first in order, up to `first` moves, whose
	// outcomes make the signature; then the promising ones first, up to `most` moves.
	function explore(level, first, most, lines) {
		const cells = level.width * level.height, b = program.board(level.width, level.height), price = 2 + cells * 0.05 + rules * 0.15 + Math.max(0, cells - 120) * 0.4 + Math.max(0, rules - 12) * 1.5;
		b.setRandom(draw);
		const start = Int32Array.from(level.objects);
		const res = { won: -1, path: null, sig: 5381, loops: 0, crash: 0, restarts: 0, changed: new Set(), counts: null, cells: 0, moves: 0, positions: 0, start0: 0 };
		seed = 77;
		b.load(start);
		if (program.runsRulesOnLevelStart) { const fl = b.start(); if (fl & F.LOOPED) res.loops++; if (fl & F.CRASH) res.crash++; }
		const origin = Int32Array.from(b.objects), seenP = new Set(), changed = new Int32Array(S);
		seenP.add(scan(origin, cells));
		const first0 = Int32Array.from(count), low = Int32Array.from(count), high = Int32Array.from(count);
		const seen = new Set([key()]), nodes = [{ o: origin, up: -1, dir: 0, depth: 0 }];
		let sig = Math.imul(h1, 31) ^ h2;
		res.sigStart = sig;
		const pathOf = (i, dir) => { const p = [dir]; for (; i > 0; i = nodes[i].up) p.push(nodes[i].dir); return p.reverse(); };
		// answers that worked elsewhere. They are not counted as moves of the walk, which has to be the same for all
		let extra = 0;
		for (const p of lines || []) {
			b.load(start); seed = 77;
			if (program.runsRulesOnLevelStart) b.start();
			for (let i = 0; i < p.length; i++) { seed = 77 + i; const fl = b.move(p[i]); extra++; if (fl & F.WIN) { res.won = i + 1; res.path = p.slice(0, i + 1); break; } if (fl & (F.LOOPED | F.CRASH)) break; }
			if (res.won > 0) break;
		}
		let q = 0;
		const heap = [];
		const push = i => { const nd = nodes[i], v = nd.depth + 3 * unmet(nd.o, cells); (heap[v] = heap[v] || []).push(i); };
		let sorted = false, bestBreadth = -1;
		while (res.moves < most) {
			let at;
			if (res.moves < first || !sorted && false) { if (q >= nodes.length) { if (!sorted) { res.done = true; } break; } at = q++; }
			else {
				if (res.won > 0) break;
				if (!sorted) { sorted = true; for (let i = q; i < nodes.length; i++) push(i); }
				let v = 0; while (v < heap.length && !(heap[v] && heap[v].length)) v++;
				if (v >= heap.length) { res.done = true; break; }
				at = heap[v].shift();
			}
			const nd = nodes[at];
			for (const dir of inputs) {
				b.load(nd.o);
				seed = 77 + nd.depth;
				const fl = b.move(dir);
				res.moves++;
				let ev = fl & (F.WIN | F.CANCEL | F.RESTART | F.CHECKPOINT | F.UNDO | F.GOTO | F.LINK | F.QUIT | F.LOOPED | F.CRASH | F.MESSAGE);
				if (fl & F.LOOPED) { res.loops++; res.moves += 60; }
				if (fl & F.CRASH) { res.crash++; if (!sorted) sig = Math.imul(sig, 33) ^ ev; continue; }
				if (fl & F.RESTART) res.restarts++;
				const pc = scan(b.objects, cells);
				if (!sorted) sig = Math.imul(sig, 33) ^ Math.imul(h1, 31) ^ h2 ^ Math.imul(ev, 0x9e3779b1);
				if (fl & F.WIN) { if (!res.path || !sorted && bestBreadth < 0) { bestBreadth = nd.depth + 1; res.won = nd.depth + 1; res.path = pathOf(at, dir); } continue; }
				if (!(fl & F.CHANGED) || fl & F.RESTART) continue;
				const k = key();
				if (seen.has(k)) continue;
				seen.add(k); seenP.add(pc);
				for (let w = 0; w < S; w++) { let x = 0; for (let c = w; c < cells * S; c += S) x |= b.objects[c] ^ origin[c]; changed[w] |= x; }
				for (let i = 0; i < n; i++) { if (count[i] < low[i]) low[i] = count[i]; if (count[i] > high[i]) high[i] = count[i]; }
				if (fl & F.LOOPED) continue;
				nodes.push({ o: Int32Array.from(b.objects), up: at, dir, depth: nd.depth + 1 });
				if (sorted) push(nodes.length - 1);
			}
		}
		if (res.done && res.won < 0) res.won = 0;
		res.sig = sig;
		res.cells = seenP.size; res.positions = seen.size;
		res.made = []; res.gone = [];
		for (let i = 0; i < n; i++) { if ((changed[i >> 5] >>> (i & 31)) & 1) res.changed.add(names[i]); if (high[i] > first0[i]) res.made.push(names[i]); if (low[i] < first0[i]) res.gone.push(names[i]); }
		res.playerLost = names.some((x, i) => isP(i) && first0[i] > 0) && (() => { let l = 0; for (let i = 0; i < n; i++) if (isP(i)) l += low[i]; return l === 0 && ![...Array(n).keys()].some(i => isP(i) && high[i] > first0[i]); })();
		if (res.path) {
			// what the answer makes use of
			b.load(start); seed = 77;
			if (program.runsRulesOnLevelStart) b.start();
			const ch = new Int32Array(S);
			res.path.forEach((dir, i) => { seed = 77 + i; b.move(dir); for (let c = 0; c < cells; c++) for (let w = 0; w < S; w++) ch[w] |= b.objects[c * S + w] ^ origin[c * S + w]; });
			res.uses = names.filter((x, i) => (ch[i >> 5] >>> (i & 31)) & 1);
			extra += res.path.length;
		}
		work.spent += (res.moves + extra) * price;
		return res;
	}

	// The same little boards strewn with the game's things for every edit
	function strewn(plan) {
		const w = 7, h = 5, cells = w * h, b = program.board(w, h);
		b.setRandom(draw);
		const id = new Map(names.map((x, i) => [x, i]));
		const layer = i => state.objects[state.idDict[i]].layer;
		let sig = 17, loops = 0, moves = 0;
		for (const board of plan) {
			const o = new Int32Array(cells * S);
			for (let c = 0; c < cells; c++) {
				const used = new Set();
				for (const x of board[c]) { const i = id.get(x); if (i === undefined || used.has(layer(i))) continue; used.add(layer(i)); o[c * S + (i >> 5)] |= 1 << (i & 31); }
			}
			for (const dir of inputs) {
				b.load(o); seed = 5;
				const fl = b.move(dir);
				moves++;
				if (fl & F.LOOPED) { loops++; moves += 60; }
				if (!(fl & F.CRASH)) scan(b.objects, cells);
				sig = Math.imul(sig, 33) ^ Math.imul(h1, 31) ^ h2 ^ Math.imul(fl & (F.WIN | F.CANCEL | F.RESTART | F.CHECKPOINT | F.UNDO | F.LOOPED | F.CRASH | F.MESSAGE), 0x9e3779b1);
			}
		}
		work.spent += moves * (2 + cells * 0.05 + rules * 0.15);
		return { sig, loops };
	}
	return { explore, strewn, program };
}

function strewPlan(d) {
	const list = [...d.use.keys()].filter(x => d.objects.some(o => o.low === x) && !d.backSet.has(x) && (() => { const u = d.use.get(x); return u.l + u.r + u.no + u.win > 0 || d.playerSet.has(x); })());
	let s = 12345;
	const rnd = k => { s = Math.imul(s, 48271) + 11 | 0; return ((s >>> 8) & 0xffff) % k; };
	const back = [...d.backSet][0], P = [...d.playerSet], out = [];
	const things = list.filter(x => !d.playerSet.has(x));
	if (!P.length) return [];
	for (let k = 0; k < 12; k++) {
		const b = [];
		const some = things.length > 5 ? things.filter(() => rnd(10) < 4) : things;
		for (let c = 0; c < 35; c++) {
			const cell = back ? [back] : [];
			if (c === 17) cell.push(P[k % P.length]);
			if (some.length && rnd(100) < (k % 3 ? 45 : 25)) { cell.push(some[rnd(some.length)]); if (rnd(100) < 35) cell.push(some[rnd(some.length)]); }
			else if (rnd(100) < 4) cell.push(P[rnd(P.length)]);
			b.push(cell);
		}
		out.push(b);
	}
	return out;
}

// What can be seen without playing: colours, drawing order, messages, times.
function looks(state) {
	let h = 7;
	const eat = s => { s = String(s); for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193); };
	for (const k of Object.keys(state.objects)) { const o = state.objects[k]; eat(k + JSON.stringify(o.colors) + JSON.stringify(o.spritematrix)); }
	(state.collisionLayers || []).forEach(l => eat('/' + l.slice().sort().join()));
	const m = state.default_metadata || state.metadata || {};
	eat(m.again_interval); eat(m.realtime_interval); eat(m.noaction); eat(m.flickscreen);
	for (const l of state.levels) if (l.message !== undefined) eat(l.message);
	return h;
}

function applyTo(lines, ch) {
	const l = lines.slice();
	for (const [i, t] of ch) l[i] = t;
	return l.filter(x => x !== null).join('\n');
}

// ------------------------------------------------------------------ everything together

function pairsThatMeet(d) {
	const out = new Map();
	const put = (a, b) => { const A = d.setOf(a), B = d.setOf(b); if (!A.size || !B.size) return; for (const x of A) for (const y of B) if (x === y) return; out.set([a, b].sort().join(' ').toLowerCase(), [[...A], [...B]]); };
	for (const r of d.rules) if (r.ok) for (const s of [r.L, r.R]) for (const p of s) for (const c of p) if (c) { const on = c.filter(a => a.m !== 'no'); for (let i = 0; i < on.length; i++) for (let j = 0; j < i; j++) put(on[i].n, on[j].n); }
	for (const w of d.wins) if (w.ok && w.b && w.q !== 'no') put(w.a, w.b);
	for (const e of d.legend) if (e.op === 'and') for (let i = 0; i < e.items.length; i++) for (let j = 0; j < i; j++) put(e.items[i], e.items[j]);
	return [...out.values()];
}
function conflictCounter(d) {
	const pairs = pairsThatMeet(d);
	return ch => {
		const layerOf = new Map(), changed = new Map(ch);
		let k = 0;
		const line = t => { if (t === null) return; for (const x of t.split('\n')) { const its = x.replace(/\(.*?\)|\/\/.*/g, '').split(/[\s,]+/).filter(Boolean); if (its.length) { k++; for (const it of its) for (const o of d.setOf(it)) layerOf.set(o, k); } } };
		for (const l of d.layers) line(changed.has(l.line) ? changed.get(l.line) : d.lines[l.line]);
		let n = 0;
		for (const [A, B] of pairs) if (A.every(x => B.every(y => layerOf.get(x) !== undefined && layerOf.get(x) === layerOf.get(y)))) n++;
		return n;
	};
}

function guessErrors(d, compiled) {
	d.errorAt = new Map(); d.warnAt = new Map(); d.firstError = null;
	for (const e of compiled.errors || []) {
		if (!e.line) continue;
		const i = e.line - 1;
		if (d.firstError === null) d.firstError = i;
		const x = d.errorAt.get(i) || { unknown: [] };
		const m = /"([^"]+)"/.exec(e.text);
		if (m && /does not exist|not found|unknown|undefined|isn't defined|not been defined|never defined/i.test(e.text) && m[1].length > 2) { const real = new RegExp('(^|[^\\w])(' + esc(m[1]) + ')(?![\\w])', 'i').exec(d.code[i] || ''); x.unknown.push(real ? real[2] : m[1]); }
		d.errorAt.set(i, x);
	}
	for (const e of compiled.warnings || []) if (e.line) d.warnAt.set(e.line - 1, 1);
}

const dot = (w, f) => { let s = 0; for (const k in f) { const v = w[k]; if (v) s += v * f[k]; } return s; };

// Lists the edits and gathers what there is to say about each. The training scripts
// call this too, so that what is learned is what is used.
function gather(source, o) {
	const compile = o.compile, FastEngine = o.FastEngine, model = o.model || MODEL || HAND, budget = typeof o.budget === 'number' ? o.budget : 1000;
	const t0 = Date.now(), hard = o.noClock ? Infinity : Math.max(300, budget * 4);
	const late = () => Date.now() - t0 > hard;
	const work = { spent: 0, most: budget * 1000 };       // about a thousandth of a ms each
	const d = study(read(source));
	const first = o.compiled || compile(source);
	const errs = (first.errors || []).length;
	guessErrors(d, first);
	const words = new Map();
	const ctx = { model, own: o.own || null, cue: t => { let c = words.get(t); if (!c) words.set(t, c = cuesIn(t)); return c; }, storyCues: cuesIn(d.story) };
	ctx.conflicts = conflictCounter(d);
	ctx.conf0 = ctx.conflicts([]);
	ctx.meaning = meaning(d);

	// A shorter text with the same rules compiles faster. The line numbers stay.
	const area = d.levels.map(l => l.rows.length * l.rows[0].text.length);
	const keep = new Set();
	let sum = 0;
	const met = new Set(), bySize = area.map((_, i) => i).sort((a, b) => area[a] - area[b]);
	for (let k = 0; k < 3; k++) {              // the three that show the most, small ones first
		let best = -1, bv = 0;
		for (const i of bySize) { if (keep.has(i) || keep.size && sum + area[i] > 500) continue; const g = new Set(d.levels[i].rows.map(r => r.text.toLowerCase()).join('')); let v = 1; for (const c of g) if (!met.has(c)) v += 3; v -= area[i] / 100; if (best < 0 || v > bv) { best = i; bv = v; } }
		if (best < 0) break;
		keep.add(best); sum += area[best];
		for (const c of d.levels[best].rows.map(r => r.text.toLowerCase()).join('')) met.add(c);
	}
	const slim = d.lines.slice();
	if (!errs) {
		for (const x of d.objects) for (const r of x.rows) slim[r.line] = '';
		d.section.forEach((s, i) => { if (s === 'sounds') slim[i] = ''; });
		d.levels.forEach((l, i) => { if (!keep.has(i)) for (const r of l.rows) slim[r.line] = ''; });
		for (const m of d.messages) slim[m.line] = '';
		for (let i = 0; i < slim.length; i++) if (d.comment[i] && !/\(|\)/.test(slim[i])) slim[i] = d.code[i];
	}
	const price = 1200 + slim.join('\n').length * 1.6;
	const plan = strewPlan(d);
	const real = [...keep].sort((a, b) => a - b);
	const FIRST = 140;

	const probe = (state, most, lines, pick) => {
		if (!state || !FastEngine) return null;
		let levels = state.levels.filter(l => l.objects && l.message === undefined);
		if (pick) { if (levels.length !== d.levels.length) return null; if (!errs) levels = levels.filter((_, i) => keep.has(i)); }
		if (!levels.length) return null;
		let p;
		try { p = player(FastEngine, state, work); } catch (e) { return null; }
		if (!p) return null;
		work.spent += 700;
		const out = { levels: [], sig: levels.length, sig2: 0, loops: 0, crash: 0, changed: new Set(), made: new Set(), gone: new Set(), cells: 0, restarts: 0, uses: new Set(), lost: 0, p };
		try {
			levels.slice(0, errs ? 3 : 5).forEach((l, i) => {
				if (l.width * l.height > 1500) return;
				const r = p.explore(l, FIRST, most, lines && lines[i]);
				r.level = l;
				out.levels.push(r);
				out.sig = Math.imul(out.sig, 31) ^ r.sig;
				out.loops += r.loops; out.crash += r.crash; out.cells += r.cells; out.restarts += r.restarts; if (r.playerLost) out.lost++;
				for (const x of r.changed) out.changed.add(x);
				for (const x of r.made) out.made.add(x);
				for (const x of r.gone) out.gone.add(x);
				for (const x of r.uses || []) out.uses.add(x);
			});
			const s = p.strewn(plan);
			out.sig2 = s.sig; out.loops2 = s.loops;
		} catch (e) { return null; }
		return out;
	};

	// The game as it stands
	let base = null, baseLooks = 0, slimWarn = (first.warnings || []).length;
	if (first.state && FastEngine) {
		const c = errs ? first : compile(slim.join('\n'));
		work.spent += price;
		if (c.state && (errs || !c.errors.length)) { slimWarn = errs ? slimWarn : c.warnings.length; base = probe(c.state, Math.round(budget * 6)); }
		baseLooks = looks(first.state);
	}
	const answers = [];
	const learnAnswer = (i, path) => { const a = answers[i] = answers[i] || []; if (a.length < 3 && !a.some(p => p.join() === path.join())) a.push(path); };
	if (base) base.levels.forEach((l, i) => { if (l.path) learnAnswer(i, l.path); });
	// levels are numbered in d.levels as they are written: say what is known about each
	const byLevel = [];
	if (base) real.forEach((li, k) => { if (base.levels[k]) byLevel[li] = base.levels[k]; });
	const list = edits(d, base ? { levels: byLevel } : null);
	if (list.length > 2500) {              // a big game: the usual sorts of mistake first, and not everything
		const usualness = e => (model.w1['t:' + e.tag] || 0) + (d.errorAt.size && e.ch.some(c => d.errorAt.has(c[0])) ? 5 : 0) + (e.names && e.names.some(n => d.entry(n) && d.entry(n).dead) ? 1 : 0);
		const v = new Map(list.map(e => [e, usualness(e)]));
		list.sort((a, b) => v.get(b) - v.get(a));
		list.length = 2500;
	}
	work.spent += list.length * 40;
	// What explain.js says joins in: its corrections as edits of their own, unless they are here already
	const notes = (o.said || (o.explain ? o.explain.explain(source, first, { compile, budget: Math.max(200, budget) }) : [])).slice(0, 6);
	const keyOf = ch => ch.map(c => c[0] + ':' + (c[1] === null ? '\0' : c[1].replace(/\s+/g, ' ').trim().toLowerCase())).sort().join('\n');
	if (notes.length) {
		const have = new Map(list.map(e => [keyOf(e.ch), e]));
		notes.forEach((n, i) => {
			if (n.fix) {
				const ch = [n.fix].concat(n.fix.more || []).map(c => [c.line - 1, c.after === undefined ? null : c.after]);
				const old = have.get(keyOf(ch));
				if (old) { if (old.note === undefined) old.note = i; return; }
				const r = d.rules.find(r => r.line === ch[0][0] && r.ok), to = r && ch[0][1] && !ch[0][1].includes('\n') ? readRule(ch[0][1].replace(/\(.*?\)|\/\/.*$/g, ''), r.line) : null;
				list.push({ tag: 'x-fix', ch, names: [], drop: [], note: i, rule: r || undefined, to: to && to.ok ? to : undefined });
			} else if (n.line) list.push({ tag: 'x-line', ch: [[n.line - 1, d.lines[n.line - 1]]], names: [], drop: [], note: i, bare: true });
		});
	}
	const cands = [];
	for (const e of list) {
		const f = facts(d, e, ctx);
		if (e.note !== undefined) { const n = notes[e.note]; f['E:here'] = 1; f['E:conf'] = n.confidence; f['E:rank' + Math.min(2, e.note)] = 1; if (n.confidence >= 0.8) f['E:sure'] = 1; if (n.confidence >= 0.5) f['E:loud'] = 1; f['E:kind|' + n.kind] = 1; if (e.bare) f['E:bare'] = 1; }
		else if (notes.length) { const at = notes.findIndex(n => e.ch.some(c => c[0] === n.line - 1)); if (at >= 0) { f['E:line'] = notes[at].confidence; if (!at) f['E:line0'] = 1; if (!notes[at].fix) f['E:lineNoFix'] = 1; } else f['E:elsewhere'] = notes[0].confidence; }
		cands.push({ e, f, s1: dot(model.w1, f) + (e.note !== undefined ? 50 : 0), dyn: null });
	}
	cands.sort((a, b) => b.s1 - a.s1 || a.e.ch[0][0] - b.e.ch[0][0] || (a.e.tag < b.e.tag ? -1 : 1));

	// Which rules do nothing at all? Taking one out shows it.
	const deadRules = new Map();
	const check = (c, most) => {
		const e = c.e, plain = !errs && !/^(sprite|heading|comment|name-|spelling|name~|switch)/.test(e.tag) && e.tag !== 'toggle';
		const text = applyTo(plain ? slim : d.lines, e.ch);
		const r = compile(text);
		work.spent += plain ? price : price * 1.6;
		const g = {}, dyn = c.dyn = { g, sig: null, errors: r.errors.length };
		if (errs) {
			if (!r.errors.length) g['x:clean'] = 1; else if (r.errors.length < errs) g['x:fewer'] = 1; else g['x:noBetter'] = 1;
			if (!r.errors.length) g['x:clean|' + group(e.tag)] = 1;
		} else if (r.errors.length || !r.state) { g['x:breaks'] = 1; return; }
		const w = r.warnings.length - (errs || !plain ? (first.warnings || []).length : slimWarn);
		if (w > 0) g['x:warns'] = 1; else if (w < 0) g['x:unwarns'] = 1;
		if (r.errors.length || !r.state) return;
		const p = c.probe = probe(r.state, most, answers);
		dyn.looks = plain && !/^layer/.test(e.tag) ? baseLooks : looks(r.state);
		if (!p) return;
		p.levels.forEach((l, i) => { if (l.path) learnAnswer(i, l.path); });
		dyn.sig = p.sig; dyn.sig2 = p.sig2;
	};
	const compare = c => {
		const p = c.probe, g = c.dyn.g, e = c.e, G = group(e.tag);
		if (!p) return;
		const n = p.levels.length, won = p.levels.filter(l => l.won > 0).length, dead = p.levels.filter(l => l.won === 0).length, fast = p.levels.filter(l => l.won === 1).length;
		if (!base) { if (n) { g['y:won'] = won / n; if (won === n) g['y:allWon'] = 1; if (dead) g['y:cantWin'] = 1; if (fast) g['y:instant'] = fast / n; } if (p.loops) g['y:loops'] = 1; return; }
		const same1 = p.sig === base.sig, same2 = p.sig2 === base.sig2;
		c.dyn.nothing = same1 && same2;
		if (same1 && same2) { g['z:nothing'] = 1; g['z:nothing|' + G] = 1; if (c.dyn.looks !== baseLooks) g['z:looksOnly'] = 1; }
		else if (same1) { g['z:onlyStrewn'] = 1; g['z:onlyStrewn|' + G] = 1; }
		if (p.loops && !base.loops) g['z:startsLoop'] = 1;
		if (!p.loops && base.loops) g['z:endsLoop'] = 1;
		if (p.loops2 && !base.loops2) g['z:startsLoop2'] = 1;
		if (!p.loops2 && base.loops2) g['z:endsLoop2'] = 1;
		if (p.crash > base.crash) g['z:crash'] = 1;
		if (p.crash < base.crash) g['z:endsCrash'] = 1;
		if (p.lost > base.lost) g['z:losesPlayer'] = 1;
		if (p.lost < base.lost) g['z:keepsPlayer'] = 1;
		if (same1 && same2) return;
		const bwon = base.levels.filter(l => l.won > 0).length, bn = base.levels.length;
		let up = 0, upSure = 0, down = 0, downSure = 0, longer = 0, shorter = 0, inst = 0, uninst = 0;
		if (n === bn) p.levels.forEach((l, i) => {
			const b = base.levels[i];
			if (l.won > 0 && b.won <= 0) { up++; if (b.won === 0) upSure++; }
			if (l.won <= 0 && b.won > 0) { down++; if (l.won === 0) downSure++; }
			if (l.won > 0 && b.won > 0) { if (l.won > b.won + 1) longer += Math.min(1.5, Math.log(l.won / b.won)); else if (l.won < b.won - 1) shorter += Math.min(1.5, Math.log(b.won / l.won)); }
			if (l.won === 1 && b.won !== 1) inst++;
			if (l.won !== 1 && b.won === 1) uninst++;
		});
		const D = Math.max(1, bn);
		if (up) { g['z:winnable'] = up / D; g['z:winnableAny'] = 1; g['z:winnable|' + G] = 1; }
		if (upSure) g['z:winnableSure'] = 1;
		if (down) { g['z:unwinnable'] = down / D; g['z:unwinnableAny'] = 1; }
		if (downSure) g['z:unwinnableSure'] = 1;
		if (won === n && n && bwon < bn) { g['z:allWinnable'] = 1; }
		if (won < n && bwon < bn && !up) g['z:stillStuck'] = 1;
		if (longer) { g['z:longer'] = longer / D; g['z:longer|' + G] = 1; }
		if (shorter) g['z:shorter'] = shorter / D;
		if (inst) g['z:instant'] = inst / D;
		if (uninst) { g['z:notInstant'] = uninst / D; if (won === n) g['z:notInstantStillWon'] = 1; }
		// things that stir, and things that stop
		let wake = 0, sleep = 0, wakeUnused = 0;
		for (const x of p.changed) if (!base.changed.has(x) && !d.playerSet.has(x)) { wake++; const u = d.use.get(x); if (u && u.l + u.r > 0) wakeUnused++; }
		for (const x of base.changed) if (!p.changed.has(x) && !d.playerSet.has(x)) sleep++;
		if (wake) { g['z:wakes'] = Math.min(3, wake); g['z:wakes|' + G] = 1; }
		if (wakeUnused) g['z:wakesRuled'] = 1;
		if (sleep) g['z:sleeps'] = Math.min(3, sleep);
		for (const x of p.changed) if (!base.changed.has(x) && d.role.get(x) === 'W') { g['z:wallsMove'] = 1; break; }
		for (const x of p.gone) if (!base.gone.has(x) && d.role.get(x) === 'W') { g['z:wallsGo'] = 1; break; }
		for (const x of p.gone) if (!base.gone.has(x) && d.backSet.has(x)) { g['z:floorGoes'] = 1; break; }
		if (p.cells > base.cells * 1.15 + 1) g['z:roams'] = Math.min(2, Math.log((p.cells + 1) / (base.cells + 1)));
		if (p.cells < base.cells * 0.87 - 1) g['z:confined'] = Math.min(2, Math.log((base.cells + 1) / (p.cells + 1)));
		if (base.cells <= bn && p.cells > n * 2) g['z:freesPlayer'] = 1;
		if (p.cells <= n && base.cells > bn * 2) g['z:pinsPlayer'] = 1;
		if (p.restarts && !base.restarts) g['z:restarts'] = 1;
		if (!p.restarts && base.restarts) g['z:noRestarts'] = 1;
		// does the answer use what the game brings in?
		const things = [...d.use.keys()].filter(x => { const u = d.use.get(x); return u.l + u.r + u.win > 0 && u.drawn > 0 && !d.playerSet.has(x) && !d.backSet.has(x) && d.role.get(x) !== 'W'; });
		if (things.length && won && bwon) { const a = things.filter(x => p.uses.has(x)).length, b = things.filter(x => base.uses.has(x)).length; if (a > b) g['z:usesMore'] = Math.min(2, a - b); if (a < b) g['z:usesLess'] = Math.min(2, b - a); if (a === things.length && b < a) g['z:usesAll'] = 1; }
		const idle = e.rule && !e.fresh && !e.gone ? Math.max(deadRules.get(e.rule.line) || 0, e.other ? deadRules.get(e.other.line) || 0 : 0) : 0;
		if (idle) { const kind = idle; if (kind === 2) { g['z:revives'] = 1; g['z:revives|' + G] = 1; } else g['z:revivesHere'] = 1; }
		if (e.fresh && e.to && !same1) g['z:newRuleActs'] = 1;
	};

	const few = Math.round(FIRST + budget * 0.5), more = Math.round(budget * 3);
	if (compile && FastEngine) {
		const enough = o.probes || Infinity;
		let k = 0;
		if (base && d.rules.length <= 30) for (const c of cands) if (c.e.tag === 'rule-') {
			if (work.spent > work.most * 0.45 || late()) break;
			check(c, few);
			if (c.probe && c.dyn.nothing === undefined) { const n1 = c.probe.sig === base.sig, n2 = c.probe.sig2 === base.sig2; if (n1 && c.e.rule) deadRules.set(c.e.rule.line, n2 ? 2 : 1); }
		}
		for (const c of cands) {
			if (work.spent > work.most || k >= enough || late()) break;
			if (c.e.bare) { c.dyn = { g: {}, sig: null, errors: errs }; continue; }
			if (c.dyn) continue;
			check(c, few); k++;
		}
		for (const c of cands) if (c.dyn) compare(c);
		// both found the same thing, each in its own way
		for (const c of cands) if (c.e.note !== undefined && c.dyn) { const m = c.dyn.sig && !c.dyn.nothing ? cands.find(q => q !== c && q.dyn && q.dyn.sig === c.dyn.sig && q.dyn.sig2 === c.dyn.sig2) : null; if (m || c.e.tag !== 'x-fix') c.f['E:mineToo'] = 1; }
		// a longer look for answers for those that seem best
		const stuck = base ? base.levels.some(l => l.won === -1) || base.levels.some(l => l.won === 0) : true;
		if (stuck || cands.some(c => c.probe && c.probe.levels.some(l => l.won === -1))) {
			const w2 = model.w2 || model.w1;
			const best = cands.filter(c => c.probe && !c.dyn.nothing).sort((a, b) => dot(w2, b.f) + dot(w2, b.dyn.g) - dot(w2, a.f) - dot(w2, a.dyn.g)).slice(0, 14);
			for (const c of best) {
				if (work.spent > work.most * 1.35 || late()) break;
				let any = false;
				c.probe.levels.forEach((l, i) => { if (l.won !== -1) return; const r = c.probe.p.explore(l.level, 0, more, answers[i]); if (r.won >= 0) { l.won = r.won; l.path = r.path; any = true; for (const x of r.uses || []) c.probe.uses.add(x); if (r.path) learnAnswer(i, r.path); } });
				if (any) { const keepG = {}; for (const k in c.dyn.g) if (k[0] === 'x') keepG[k] = c.dyn.g[k]; c.dyn.g = keepG; compare(c); }
			}
		}
	}

	// "Nothing is wrong"
	const none = { none: 1 };
	if (notes.length) { none['E:top'] = notes[0].confidence; if (notes[0].confidence >= 0.5) none['E:topLoud'] = 1; if (notes[0].confidence >= 0.8) none['E:topSure'] = 1; } else none['E:silent'] = 1;
	if (errs) none['0:errors'] = 1;
	if ((first.warnings || []).length) none['0:warnings'] = 1;
	if (base) {
		const n = base.levels.length, won = base.levels.filter(l => l.won > 0).length;
		if (n) none['0:won'] = won / n;
		if (n && won === n) none['0:allWon'] = 1;
		if (base.levels.some(l => l.won === 0)) none['0:cantWin'] = 1;
		if (base.levels.some(l => l.won === 1)) none['0:instant'] = 1;
		if (base.loops) none['0:loops'] = 1;
		if (base.loops2) none['0:loops2'] = 1;
		if (base.crash) none['0:crash'] = 1;
		if (base.lost) none['0:lostPlayer'] = 1;
		const k = [...deadRules.values()].filter(v => v === 2).length, k1 = deadRules.size;
		if (k) { none['0:deadRule'] = 1; none['0:deadShare'] = k / Math.max(1, d.rules.length); }
		if (k1) none['0:idleRule'] = k1 / Math.max(1, d.rules.length);
		if (n && base.cells <= n) none['0:stuck'] = 1;
		const things = [...d.use.keys()].filter(x => { const u = d.use.get(x); return u.l + u.r + u.win > 0 && u.drawn > 0 && !d.playerSet.has(x) && !d.backSet.has(x) && d.role.get(x) !== 'W'; });
		if (things.length && won) none['0:unusedInAnswer'] = things.filter(x => !base.uses.has(x)).length / things.length;
	} else if (!errs) none['0:unplayed'] = 1;
	{
		const idle = d.objects.filter(x => { const u = d.use.get(x.low); return u.l + u.r + u.no + u.win + u.drawn + u.named === 0; }).length;
		if (idle) none['0:idleObject'] = Math.min(2, idle);
		const ghosts = d.objects.filter(x => { const u = d.use.get(x.low); return (u.l > 0 || u.win > 0) && u.drawn + u.made === 0; }).length;
		if (ghosts) none['0:ghostObject'] = Math.min(2, ghosts);
		if (d.orphans.length) none['0:orphan'] = 1;
		if (ctx.conf0) none['0:conflict'] = Math.min(2, ctx.conf0);
		none['0:size'] = Math.min(3, Math.log(1 + d.rules.length));
		let odd = 0, bad = 0;
		for (const r of d.rules) if (r.ok) { if (!r.look) { r.look = usual(d, r, ctx); r.bad = flaws(d, r); } if (r.look.sh === 0) odd++; if (r.look.low < 0) none['0:oddPiece'] = 1; if (r.bad.clash || r.bad.same || r.bad.nothing || r.bad.dots) bad++; }
		none['0:odd'] = odd / Math.max(1, d.rules.length);
		if (bad) none['0:badRule'] = 1;
		if (!d.wins.length) none['0:noWin'] = 1;
		if (d.wins.some(w => w.ok && !lookup(model.wins, winShape(d, w), ctx.own && ctx.own.wins))) none['0:oddWin'] = 1;
	}
	return { notes, d, first, base, baseLooks, cands, none, work, ms: Date.now() - t0, deadRules, answers, errs, realLevels: real,
		// how another text plays, in the same terms. For the training scripts
		sigOf: text => { const r = compile(text), p = !r.errors.length && probe(r.state, few, null, true); return p ? p.sig : null; } };
}

// Edits that make the same game are one answer. Each class keeps its likeliest member.
function classes(g) {
	const by = new Map();
	for (const c of g.cands) {
		let k;
		if (c.dyn && c.dyn.sig !== null && c.dyn.sig !== undefined && !c.dyn.nothing) k = c.dyn.sig + ':' + c.dyn.sig2 + ':' + c.dyn.looks;
		else k = 'one:' + by.size;
		let l = by.get(k);
		if (!l) by.set(k, l = []);
		l.push(c);
	}
	return [...by.values()];
}

function score(g, model) {
	const w2 = model.w2 || model.w1, un = model.unplayed || -2;
	const all = [];
	for (const c of g.cands) { c.s = c.dyn ? dot(w2, c.f) + dot(w2, c.dyn.g) : c.s1 * (model.k1 || 1) + un; all.push(c.s); }
	const s0 = g.errs ? -Infinity : dot(w2, g.none);
	let top = s0; for (const s of all) if (s > top) top = s;
	let z = Math.exp(s0 - top); for (const s of all) z += Math.exp(s - top);
	for (const c of g.cands) c.p = Math.exp(c.s - top) / z;
	return g.cands.length ? Math.exp(s0 - top) / z : 1;
}

const KIND_OF = [
	[/^(late|again|random|rigid|plus|dir|cmd)/, 'rule word'], [/^move/, 'movement'], [/^no/, 'no'], [/^(dots|cells|brackets)/, 'squares'], [/^(carry|arrow)/, 'movement'], [/^(right|sides)/, 'right side'],
	[/^(left|both|bracket[+-])/, 'left side'], [/^(rule~|rule-names)/, 'wrong object'], [/^brackets?/, 'squares'], [/^rule-order|^rules-reverse/, 'rule order'], [/^rule-copy|^new|^else|^chain/, 'missing rule'], [/^rule-$/, 'extra rule'],
	[/^toggle|^step-in/, 'undone at once'], [/^follow/, 'carrying'], [/^counting/, 'counting'], [/^win/, 'win condition'], [/^layer/, 'layers'], [/^legend/, 'legend'], [/^level/, 'level'], [/^switch/, 'switch'], [/^sprite/, 'sprite'],
	[/^heading/, 'heading'], [/^comment/, 'comment'], [/^(spelling|name)/, 'name'], [/^(syntax|or-list)/, 'writing'],
];
const kindOf = tag => { if (/^name-|^name~/.test(tag)) return 'name'; for (const [re, k] of KIND_OF) if (re.test(tag)) return k; return 'other'; };

function evidence(g, c) {
	const out = [], d = g.d, x = c.dyn && c.dyn.g || {}, f = c.f, e = c.e, base = g.base;
	const nm = d.levels.length === 1 ? () => 'the level' : i => 'level ' + (i + 1);
	if (g.errs) { if (x['x:clean']) out.push('the game compiles now'); else if (x['x:fewer']) out.push('fewer error messages'); }
	if (c.probe && base && c.probe.levels.length === base.levels.length) {
		const idx = g.realLevels || [];
		c.probe.levels.forEach((l, i) => { const b = base.levels[i], who = nm(idx[i] !== undefined ? idx[i] : i);
			if (l.won > 0 && b.won <= 0) out.push(`${who} becomes winnable in ${l.won} move${l.won === 1 ? '' : 's'}`);
			else if (l.won > 1 && b.won === 1) out.push(`${who} was won at the first key press, now it takes ${l.won} moves`);
			else if (l.won > 0 && b.won > 0 && l.won > b.won + 1) out.push(`${who} could be won in ${b.won} moves, now it takes ${l.won}`); });
	}
	if (x['z:endsLoop'] || x['z:endsLoop2']) out.push('stops an endless loop');
	if (e.rule && g.deadRules.get(e.rule.line) === 2) out.push(`the rule on line ${e.rule.line + 1} never does anything now` + (x['z:revives'] ? ', and does after this' : ''));
	else if (e.rule && g.deadRules.get(e.rule.line) === 1 && x['z:revivesHere']) out.push(`the rule on line ${e.rule.line + 1} did nothing in the levels, and does after this`);
	if (x['z:wakes'] && c.probe) { const w = [...c.probe.changed].filter(n => !base.changed.has(n) && !d.playerSet.has(n)).map(n => (d.entry(n) || { name: n }).name).slice(0, 3); if (w.length) out.push(w.join(', ') + (w.length > 1 ? ' start' : ' starts') + ' to change or move, and never did before'); }
	if (x['z:freesPlayer']) out.push('the player can move now');
	if (x['z:keepsPlayer']) out.push('the player no longer disappears');
	if (f['l:mends'] || f['mends:clash']) out.push('things that have to share a square no longer sit on the same layer');
	if (f['nm:dead']) { const w = (e.names || []).filter(n => d.entry(n) && d.entry(n).dead); if (w.length) out.push(w[0] + ' is in no rule yet'); }
	const near = e.rule ? d.near.get(e.rule.line) || '' : e.orphan || '';
	if (near.trim()) { const said = (e.names || []).filter(n => mentions(d.entry(n), near)); if (said.length) out.push('the comment there speaks of ' + said[0]); }
	if (f['c:sibling'] && !f['b:sibling'] && e.rule) out.push('another rule in the game is written this way');
	else if (f['d:nowUsual']) out.push('rules are usually written this way');
	if (c.dyn && c.dyn.nothing) out.push('changes nothing that could be seen in play');
	return out.slice(0, 5);
}

function rank(source, options) {
	const o = Object.assign({ budget: 1000 }, options), model = o.model || MODEL || HAND;
	const g = gather(source, o);
	const none = score(g, model);
	const list = classes(g).map(l => { l.sort((a, b) => b.p - a.p); return { c: l[0], p: l.reduce((s, c) => s + c.p, 0), l }; }).sort((a, b) => b.p - a.p);
	const show = e => {
		const main = e.main !== undefined ? e.ch.find(c => c[0] === e.main) : e.ch[0], rest = e.ch.filter(c => c !== main);
		const one = c => ({ line: c[0] + 1, before: g.d.lines[c[0]], after: c[1] });
		const x = one(main);
		if (rest.length) x.moreLines = rest.map(one);
		if (e.bare) delete x.after;               // only a line pointed at by explain.js, no edit
		if (e.note !== undefined) x.note = e.note;
		return x;
	};
	const edits = list.filter(x => x.p > 0.004).slice(0, o.most || 8).map(x => Object.assign({ kind: kindOf(x.c.e.tag), detail: x.c.e.tag, p: Math.round(x.p * 1000) / 1000, evidence: evidence(g, x.c), same: x.l.slice(1, 4).map(c => Object.assign({ kind: kindOf(c.e.tag), detail: c.e.tag }, show(c.e))) }, show(x.c.e)));
	const out = { none: Math.round(none * 1000) / 1000, edits };
	if (o.debug) { out.g = g; out.list = list; }
	return out;
}

// The two together: explain.js answers alone when it is sure, otherwise its findings and the
// edits found here are ranked together. options as for rank(), and explain: LiveExplain (or said: its notes).
//   -> { from: 'explain' | 'both', speak, wrong, first, others, notes }
// first and others (two at most) are edits as rank() gives them, or notes of explain.js as they are, under `note`.
// `confidence` on each is the chance that it is the answer. `wrong` is the chance that anything is wrong
// at all; speak is false when that is too low to bother anyone.
const chance = (m, p) => { const c = m.cal || [1, 0], q = Math.min(0.999, Math.max(0.001, p)); return Math.round(100 / (1 + Math.exp(-(c[0] * Math.log(q / (1 - q)) + c[1])))) / 100; };
function answer(source, options) {
	const o = Object.assign({ budget: 150 }, options), m = o.model || MODEL || HAND;
	const compiled = o.compiled || o.compile(source);
	const notes = (o.said || (o.explain ? o.explain.explain(source, compiled, { compile: o.compile, budget: o.explainBudget || 1000 }) : [])).slice(0, 6);
	const sure = m.sure || 0.5;
	if (notes.length && notes[0].confidence >= sure) return { from: 'explain', speak: true, wrong: 1, notes, first: { note: 0, line: notes[0].line, confidence: notes[0].confidence }, others: notes.slice(1, 3).map((n, i) => ({ note: i + 1, line: n.line, confidence: Math.round(Math.min(n.confidence, 1 - notes[0].confidence) * 100) / 100 })) };
	const r = rank(source, Object.assign({}, o, { compiled, said: notes, most: 3 }));
	const l = r.edits.map(e => Object.assign(e, { confidence: chance(m, e.p) })), wrong = 1 - r.none;
	return { from: 'both', speak: l.length > 0 && wrong >= (m.speak || 0.95), wrong: Math.round(wrong * 1000) / 1000, notes, first: l[0] || null, others: l.slice(1, 3), debug: o.debug ? r : undefined };
}

// Weights set by hand, for when the learned ones aren't there.
const HAND = { w1: {
	none: 3, mend: 1, 'x:clean': 6, 'x:fewer': 1, 'x:noBetter': -3, 'x:breaks': -8, 'x:warns': -1.5, 'x:unwarns': 1.5, atError: 2, atFirstError: 1.5,
	'd:sh': 0.6, 'd:avg': 0.7, 'd:low': 0.3, 'c:sh': 0.2, 'c:strange': -0.7, 'c:clash': -3, 'b:clash': 2, 'c:lateMove': -4, 'c:vagueRight': -4, 'c:uneven': -4, 'c:unknown': -4, 'c:same': -3, 'c:goneP': -2, 'b:goneP': 1.5, 'b:same': 2,
	'nm:dead': 1.5, 'dr:lastUse': -0.7, 'c:sibling': 0.7, 'b:sibling': -0.6, 'l:mends': 3, 'l:breaks': -4, 'wd:sh': 0.6, 'c:double': -2, 'b:double': 1.5,
	'z:nothing': -3, 'z:onlyStrewn': -1, 'z:winnable': 2, 'z:allWinnable': 1.5, 'z:unwinnable': -3, 'z:unwinnableAny': -1, 'z:startsLoop': -4, 'z:endsLoop': 3, 'z:endsLoop2': 1, 'z:instant': -4, 'z:notInstant': 2, 'z:notInstantStillWon': 1,
	'z:losesPlayer': -3, 'z:keepsPlayer': 1.5, 'z:revives': 2, 'z:revivesHere': 1, 'z:wakesRuled': 0.7, 'z:wallsMove': -3, 'z:wallsGo': -2, 'z:floorGoes': -4, 'z:usesMore': 0.6, 'z:usesLess': -0.6, 'z:sleeps': -0.6, 'z:pinsPlayer': -3, 'z:freesPlayer': 2,
	'0:cantWin': -4, '0:instant': -3, '0:loops': -3, '0:deadRule': -1.5, '0:conflict': -1.5, '0:badRule': -1.5, '0:allWon': 1,
	'g:new': -1, 't:rule-': -1.5, 'g:level': -1, 'g:switch': -1.5, 'g:sprite': -0.5, 'g:dir': -0.5, 'g:legend': -0.7,
	'q:again|again+': 1.5, 'q:down|dir+down': 2, 'q:down|dir~down': 2, 'q:step|late+': 1, 'q:pull|move2>:<': 1.5,
}, shapes: {}, pieces: {}, wins: {}, unplayed: -2 };

return {
	answer, rank, gather, classes, score, kindOf, applyTo, looks, HAND, read, study, shape, pieces, winShape, player, strewPlan,
	use: m => { MODEL = m; },
	get model() { return MODEL; },
};
})();

if (typeof module !== 'undefined' && module.exports) {
	module.exports = LiveRepair;
	try { LiveRepair.use(require('./repair_model.js')); } catch (e) { /* the hand-set weights do */ }
} else if (typeof LiveRepairModel !== 'undefined') LiveRepair.use(LiveRepairModel);
