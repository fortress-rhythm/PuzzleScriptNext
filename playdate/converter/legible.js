#!/usr/bin/env node
// Which objects of a game cannot be told apart, or seen at all, in black and
// white. Works on the stand-ins and, with an art file, on the author's sprites.
//   node converter/legible.js game.txt... [--art game.art] [--json out.json] [--brief]
// The functions make no Node calls; only the command line at the end does.
'use strict';
const { look, bitsOf, SOLID } = require('./look.js');

const SAME = 0.05, NEAR = 0.13;     // difference per inked pixel below which two sprites look alike
const HIDDEN = 0.1, FAINT = 0.22;   // the same for a sprite and the ground under it
const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 441;

// A sprite as it looks on a ground tile, with a margin for sprites larger than the cell.
function view(art, s, under, box) {
	const { x0, y0, w, h } = box, px = new Uint8Array(w * h), cw = art.cellW, ch = art.cellH;
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const cx = x + x0, cy = y + y0; let v = art.bgWhite ? 1 : 0;
		for (const t of [under, s]) { if (!t) continue; let a = cx - t.ox, b = cy - t.oy; if (t == under) { a = (a % cw + cw) % cw; b = (b % ch + ch) % ch; } if (a >= 0 && b >= 0 && a < t.w && b < t.h && t.mask[b * t.w + a]) v = t.white[b * t.w + a]; }
		px[y * w + x] = v;
	}
	const soft = new Float32Array(w * h), at = (x, y) => px[Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))];
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = 0; for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) v += at(x + i, y + j); soft[y * w + x] = v / 9; }
	return { px, soft, w, h };
}
// Grey level counts most, exact pixels a little: a dot pattern moved by one
// pixel is the same to the eye, so the best of nine shifts is what counts.
function gap(a, b, ink, still) {
	const { w, h } = a; let best = Infinity;
	for (const [dx, dy] of still ? [[0, 0]] : [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
		let d = 0; for (let y = 0; y < h && d < best; y++) for (let x = 0; x < w; x++) { const q = y * w + x, r = Math.max(0, Math.min(h - 1, y + dy)) * w + Math.max(0, Math.min(w - 1, x + dx)); d += 0.7 * Math.abs(a.soft[q] - b.soft[r]) + (a.px[q] != b.px[r] ? 0.3 : 0); }
		if (d < best) best = d;
	}
	return best / Math.max(ink, 1);
}

// The colour sprite laid over the ground's main colour, as a list of cell-sized colours.
function inColour(L, g, floor) {
	const W = L.S, H = L.CH, out = [];
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
		const f = floor && floor.px ? floor.cols[floor.px[(y % floor.h) * floor.w + x % floor.w]] : null; let c = f ? f.rgba : [0, 0, 0];
		const a = x - g.ox, b = y - g.oy, p = g.px && a >= 0 && b >= 0 && a < g.w && b < g.h ? g.cols[g.px[b * g.w + a]] : null;
		if (p) c = [0, 1, 2].map(i => p.rgba[i] * p.a + c[i] * (1 - p.a)); out.push(p ? c : null, c);
	}
	return out;
}
function colourGap(p, q) { let d = 0, n = 0; for (let i = 0; i < p.length; i += 2) if (p[i] || q[i]) { n++; d += apart(p[i + 1], q[i + 1]); } return n ? d / n : 0; }
// the outline and inner drawing without the colours
function shape(g) {
	if (g.kind == 'text') return 'text ' + g.text; if (!g.px) return null;
	const nr = new Map(); return [g.w, g.h, g.ox, g.oy, ...g.px].map((c, i) => { if (i < 4 || c < 0) return c; const k = g.cols[c].rgba.join(); if (!nr.has(k)) nr.set(k, nr.size); return nr.get(k); }).join();
}

function legible(ctx, state, art) {
	const L = look(ctx, state), show = g => L.can[g.id] && g.seen, list = L.objs.filter(show), sp = art.sprites, floor = L.objs[L.ground];
	const wins = new Set(state.winconditions.flatMap(w => [...bitsOf(w[1]), ...bitsOf(w[2])]).filter(i => i < L.n)), all = wins.size >= L.n;
	const x0 = Math.max(-art.cellW, Math.min(0, ...list.map(g => sp[g.id].ox))), y0 = Math.max(-art.cellH, Math.min(0, ...list.map(g => sp[g.id].oy)));
	const box = { x0, y0, w: Math.min(2 * art.cellW, Math.max(art.cellW, ...list.map(g => sp[g.id].ox + sp[g.id].w))) - x0, h: Math.min(2 * art.cellH, Math.max(art.cellH, ...list.map(g => sp[g.id].oy + sp[g.id].h))) - y0 };
	const bare = new Map(), bareOn = f => { if (!bare.has(f)) bare.set(f, view(art, null, f < 0 ? null : sp[f], box)); return bare.get(f); };
	const seen = new Map(), colours = new Map(), names = g => (state.objects[g.name].colors || []).filter((c, i) => g.cols[i]).join(' ');
	for (const g of list) { const v = view(art, sp[g.id], floor ? sp[floor.id] : null, box), b = bareOn(L.ground); v.ink = 0; for (let i = 0; i < v.px.length; i++) if (v.px[i] != b.px[i]) v.ink++; v.sum = 0; for (const p of v.px) v.sum += p; seen.set(g.id, v); colours.set(g.id, inColour(L, g, floor)); }
	const out = { title: String(state.metadata.title || ''), cell: [art.cellW, art.cellH], ground: floor ? floor.label : null, groundIs: art.bgWhite ? 'white' : 'black', objects: L.n, drawn: sp.filter(s => s.drawn).length, alike: [], colourOnly: [], hidden: [], seeThrough: [], noPixels: [], never: [] };

	// (c) not to be seen on the ground, or on the tile it mostly stands on
	const lost = new Set();
	for (const g of list) {
		if (g.id == L.ground) continue;
		const s = sp[g.id], floors = new Set([L.ground]); let n = 0; for (const m of s.mask) n += m; if (!s.mask.length) continue;
		for (const [f, k] of L.sits[g.id]) if (L.objs[f].full && !L.objs[f].clear && k > L.count[g.id] * 0.2) floors.add(f);
		if (L.objs[g.id].layer == state.backgroundlayer) continue; // it is ground itself; alike() compares it with the others
		for (const f of floors) {
			if (f < 0 || L.objs[f].layer >= g.layer) continue;
			const v = f == L.ground ? seen.get(g.id) : view(art, s, sp[f], box), d = n ? gap(v, bareOn(f), n, true) : 0;
			if (g.kind == 'pixels' && g.px && colourGap(inColour(L, g, L.objs[f]), inColour(L, { ox: 0, oy: 0, px: null }, L.objs[f])) < 0.03) continue; // not to be seen in colour either
			if (d < FAINT) { out.hidden.push({ object: g.label, on: L.objs[f].label, how: d < HIDDEN ? 'invisible' : 'faint', score: +d.toFixed(3) }); if (f == L.ground && d < HIDDEN) lost.add(g.id); }
		}
	}

	// (a) alike in black and white, though not in colour, and the rules care
	const placeholder = g => sp[g.id].placeholder && !sp[g.id].drawn && g.kind == 'vector', why = (a, b) => {
		const r = []; for (const g of [a, b]) if (L.player.includes(g.id)) r.push(g.label + ' is the player'); if (!all) for (const g of [a, b]) if (wins.has(g.id) && !(wins.has(a.id) && wins.has(b.id))) r.push(g.label + ' is in a win condition'); return r.length ? r : ['the rules treat them differently'];
	};
	const alike = (a, b) => { const p = seen.get(a.id), q = seen.get(b.id), ink = Math.max(p.ink, q.ink, art.cellW * art.cellH * 0.03); return Math.abs(p.ink - q.ink) > ink * 0.6 || Math.abs(p.sum - q.sum) * 0.7 > ink * NEAR * 2 ? 1 : gap(p, q, ink); };
	for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
		const a = list[i], b = list[j]; if (lost.has(a.id) || lost.has(b.id) || placeholder(a) || placeholder(b) || !L.share(a.id, b.id)) continue;
		if (a.kind == 'text' && b.kind == 'text' && a.text == b.text && names(a) == names(b)) continue;
		const d = alike(a, b); if (d >= NEAR) continue;
		if (a.kind == 'pixels' && b.kind == 'pixels' && colourGap(colours.get(a.id), colours.get(b.id)) < 0.04) continue;
		if (L.sameRole(a.id, b.id)) continue;
		out.alike.push({ a: a.label, b: b.label, how: d < SAME ? 'same' : 'nearly the same', score: +d.toFixed(3), touching: L.near(a.id, b.id), why: why(a, b) });
	}
	out.alike.sort((p, q) => (p.how == 'same' ? 0 : 1) - (q.how == 'same' ? 0 : 1) || (q.why[0][4] != 'r') - (p.why[0][4] != 'r') || q.touching - p.touching || p.score - q.score);

	// (b) one drawing in several colours
	const byShape = new Map();
	for (const g of list) if (g.id != L.ground) { const k = shape(g); if (k) { if (!byShape.has(k)) byShape.set(k, []); byShape.get(k).push(g); } }
	for (const grp of byShape.values()) {
		if (grp.length < 2) continue; let matters = false; const still = [], mates = new Set();
		for (let i = 0; i < grp.length; i++) for (let j = i + 1; j < grp.length; j++) {
			const a = grp[i], b = grp[j]; if (!L.share(a.id, b.id) || (a.kind == 'text' ? names(a) == names(b) : colourGap(colours.get(a.id), colours.get(b.id)) < 0.02)) continue;
			mates.add(a); mates.add(b); if (!L.sameRole(a.id, b.id)) { matters = true; if (!lost.has(a.id) && !lost.has(b.id) && alike(a, b) < NEAR) still.push([a.label, b.label]); }
		}
		if (mates.size) out.colourOnly.push({ objects: grp.filter(g => mates.has(g)).map(g => ({ name: g.label, colours: names(g) })), plainSquare: grp[0].full && new Set(grp[0].px).size == 1, matters, stillAlike: still, drawn: [...mates].every(g => sp[g.id].drawn) });
	}
	out.colourOnly.sort((p, q) => q.matters - p.matters || q.objects.length - p.objects.length);

	// (d) one bit has no see-through
	for (const g of list) if (g.clear) { const part = [...g.px].filter(c => c >= 0 && g.cols[c].rgba[3] < SOLID); out.seeThrough.push({ object: g.label, strength: Math.round(100 * part.reduce((t, c) => t + g.cols[c].a, 0) / part.length), share: Math.round(100 * part.length / (L.S * L.CH)), drawn: !!sp[g.id].drawn }); }
	for (const g of L.objs) { if (!L.can[g.id]) out.never.push(g.label); else if (g.seen && g.kind != 'pixels') out.noPixels.push({ object: g.label, kind: g.kind == 'text' ? 'text' : 'drawn by code', drawn: !!sp[g.id].drawn }); }
	const needs = out.colourOnly.filter(c => c.matters && !(c.drawn && !c.stillAlike.length));
	out.summary = { alike: out.alike.length, colourOnly: needs.length, colourOnlyObjects: needs.reduce((n, c) => n + c.objects.length, 0), invisible: out.hidden.filter(x => x.how == 'invisible').length, faint: out.hidden.filter(x => x.how == 'faint').length, seeThrough: out.seeThrough.length };
	return out;
}

// The same in short plain sentences. max: how many lines a list may take.
function plain(r, max = 12) {
	const t = [], some = (l, f) => { l.slice(0, max).forEach(x => t.push('  - ' + f(x))); if (l.length > max) t.push(`  - and ${l.length - max} more`); };
	t.push(`${r.title || 'Untitled'}: ${r.objects} objects, ${r.drawn} drawn, the rest stand-ins. Checked at ${r.cell.join('x')} pixels a cell on ${r.groundIs} ground${r.ground ? ' (' + r.ground + ')' : ''}.`);
	if (r.alike.length) { t.push(`Look alike in black and white, but not in colour (${r.alike.length}):`); some(r.alike, x => `${x.a} and ${x.b}: ${x.how}; ${x.why.join(', ')}`); }
	else t.push('No two objects that matter look alike in black and white.');
	const must = r.colourOnly.filter(c => c.matters), rest = r.colourOnly.filter(c => !c.matters);
	if (must.length) { t.push('Told apart by colour alone in the original; give each its own shape:'); some(must, c => `${c.objects.slice(0, max).map(o => `${o.name} (${o.colours})`).join(', ')}${c.objects.length > max ? ` and ${c.objects.length - max} more` : ''}${c.plainSquare ? ': all plain squares' : ''}${c.drawn ? c.stillAlike.length ? '. Drawn, but still alike: ' + c.stillAlike.map(p => p.join(' and ')).join('; ') : '. Drawn, and different now' : ''}`); }
	else t.push('No object that matters depends on colour alone.');
	if (rest.length) t.push(`Colour variants the rules treat alike, which may stay alike: ${rest.slice(0, max).map(c => c.objects.map(o => o.name).join(', ')).join('; ')}${rest.length > max ? '; and more' : ''}.`);
	if (r.hidden.length) { t.push('Hard to see on the ground:'); some(r.hidden, x => `${x.object}: ${x.how} on ${x.on}`); } else t.push('Every object shows on the ground.');
	if (r.seeThrough.length) { t.push('See-through in colour, which one bit cannot do; use sparse dots, or show the idea another way:'); some(r.seeThrough, x => `${x.object}: ${x.strength}% strong over ${x.share}% of the cell${x.drawn ? ' (drawn)' : ''}`); }
	if (r.noPixels.length) t.push(`Made of text or drawn by code, so the stand-in is only a guess: ${r.noPixels.slice(0, 2 * max).map(x => x.object).join(', ')}${r.noPixels.length > 2 * max ? ', and more' : ''}.`);
	if (r.never.length) t.push(`Cannot turn up in any level: ${r.never.slice(0, 2 * max).join(', ')}${r.never.length > 2 * max ? ', and more' : ''}.`);
	return t.join('\n') + '\n';
}
module.exports = { legible, plain };

if (typeof process != 'undefined' && require.main === module) {
	const fs = require('fs'), path = require('path'), { makeEngine, compile } = require('./engine.js'), { build } = require('./art.js');
	const a = process.argv.slice(2), files = [], all = {}; let art, json, brief, bad = 0;
	while (a.length) { const x = a.shift(); if (x == '--art') art = fs.readFileSync(a.shift(), 'utf8'); else if (x == '--json') json = a.shift(); else if (x == '--brief') brief = true; else files.push(x); }
	if (!files.length || art && files.length > 1) { console.error('usage: legible.js game.txt... [--art game.art] [--json out.json] [--brief]'); process.exit(2); }
	for (const f of files) {
		const ctx = makeEngine(), { state, errors } = compile(ctx, fs.readFileSync(f, 'utf8'));
		if (!state || !state.objectCount) { console.log(`${path.basename(f)}: does not compile: ${errors[0] || 'no objects'}`); bad++; continue; }
		const r = all[f] = legible(ctx, state, build(ctx, state, art)), s = r.summary;
		console.log(brief ? `${path.basename(f)}: ${s.alike} alike, ${s.colourOnlyObjects} objects by colour alone, ${s.invisible} invisible, ${s.faint} faint, ${s.seeThrough} see-through` : plain(r));
	}
	if (json) fs.writeFileSync(json, JSON.stringify(files.length > 1 ? all : all[files[0]], null, 1));
	process.exit(bad ? 1 : 0);
}
