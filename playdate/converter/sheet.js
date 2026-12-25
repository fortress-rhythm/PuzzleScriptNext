#!/usr/bin/env node
// Drawing sheets: one empty picture with a cell for every object of a game, for
// the author to fill in, and the way back from the finished picture to an art file.
//   node converter/sheet.js sizes  game.txt                  which cell sizes suit the levels
//   node converter/sheet.js export game.txt [--cell 26] [--art game.art] [-o name]
//        name-sheet.png  empty cells to draw in; --art puts in what is already drawn
//        name-colour.png the game's own sprites in the same places, to lay underneath
//        name-names.png  the same sprites large, with their names; name-list.txt as text
//   node converter/sheet.js import game.txt sheet.png [--clear white|black] [-o game.art]
// The functions make no Node calls; only the command line at the end does.
'use strict';
const { look, fits } = require('./look.js'), { auto, parseArt, formatArt } = require('./art.js'), png = require('./png.js');

const EDGE = 12, LINE = [0, 150, 215, 255], TICK = [235, 0, 120, 255], HATCH = [150, 205, 230, 255]; // colours nobody draws with
const DIGIT = [[7, 5, 5, 5, 7], [2, 6, 2, 2, 7], [7, 1, 7, 4, 7], [7, 1, 7, 1, 7], [5, 5, 7, 1, 1], [7, 4, 7, 1, 7], [7, 4, 7, 5, 7], [7, 1, 1, 1, 1], [7, 5, 7, 5, 7], [7, 5, 7, 1, 7]]; // 3x5, a number a row

// --- cell sizes ---
function shown(f, w, h) { const k = Math.floor(Math.min(f.w / w, f.h / h)); return { k, part: k ? w * k / Math.min(f.w, f.h * w / h) : 0.45 * Math.min(1, f.w / w, f.h / h) }; }
function cellSizes(ctx, state) {
	const L = look(ctx, state), fs = fits(state, L), high = w => Math.max(1, Math.round(w * L.CH / L.S)), size = w => {
		const h = high(w), r = { w, h, same: 0, larger: 0, squeezed: 0, score: 0 }; for (const f of fs) { const s = shown(f, w, h); s.k == 0 ? r.squeezed++ : s.k == 1 ? r.same++ : r.larger++; r.score += s.part; } r.score /= fs.length || 1; return r; };
	// below 8 pixels there is nothing to draw with, above 64 only a tiny level fits
	let best = size(Math.max(8, 2 * L.S)); if (fs.length) { best = null; for (let w = 8; w <= 64; w++) { const s = size(w); if (!best || s.score > best.score + 1e-9 || s.score > best.score - 1e-9 && s.w > best.w) best = s; } }
	const widths = fs.map(f => Math.min(f.w, Math.floor(f.h * L.S / L.CH))).sort((a, b) => a - b), pick = new Set([best.w, ...[0, 0.25, 0.5, 0.75].map(q => widths[Math.floor(q * widths.length)]), ...[2, 3, 4].map(k => k * L.S)].filter(w => w >= 8 && w <= 64));
	return { best, sizes: [...pick].sort((a, b) => a - b).map(size), levels: fs.length, smallest: widths[0] || 0, sprite: [L.S, L.CH] };
}
function sizesText(z) {
	const lv = n => n == 1 ? '1 level' : n + ' levels';
	return `The game's own sprites are ${z.sprite.join('x')}. The screen is 400x240; it has ${lv(z.levels)} to show.\n` + z.sizes.map(s => `  ${s.w}x${s.h}${s.w == z.best.w ? ' (suggested)' : ''}: ` + [s.same && lv(s.same) + ' at the size you draw', s.larger && lv(s.larger) + ' enlarged by whole steps', s.squeezed && lv(s.squeezed) + ' squeezed, which spoils fine detail'].filter(Boolean).join(', ')).join('\n')
		+ (z.smallest < 8 ? `\n  The largest level only leaves ${z.smallest} pixels a cell. zoomscreen or flickscreen in the game would show it in parts.` : '') + '\n';
}

// --- where everything is ---
function layout(L, cellW, cellH) {
	const px = cellW / L.S, py = cellH / L.CH; let x0 = 0, y0 = 0, x1 = cellW, y1 = cellH;
	// some sprites are larger than their cell or moved off it: every cell gets that room
	for (const g of L.objs) if (g.seen && g.px) { x0 = Math.min(x0, Math.floor(g.ox * px)); y0 = Math.min(y0, Math.floor(g.oy * py)); x1 = Math.max(x1, Math.ceil((g.ox + g.w) * px)); y1 = Math.max(y1, Math.ceil((g.oy + g.h) * py)); }
	const cols = Math.max(4, Math.min(16, Math.ceil(Math.sqrt(L.n)))), rows = Math.ceil(L.n / cols), bw = x1 - x0, bh = y1 - y0;
	return { cellW, cellH, x0, y0, bw, bh, cols, rows, w: EDGE + cols * (bw + 1) + 1, h: EDGE + rows * (bh + 1) + 1, at: i => ({ row: Math.floor(i / cols) + 1, col: i % cols + 1, x: EDGE + 1 + i % cols * (bw + 1), y: EDGE + 1 + Math.floor(i / cols) * (bh + 1) }) };
}
function picture(w, h) {
	const p = { w, h, rgba: new Uint8Array(w * h * 4) };
	p.set = (x, y, c) => { if (x >= 0 && y >= 0 && x < w && y < h) p.rgba.set(c, (y * w + x) * 4); };
	p.number = (n, cx, y) => { const s = String(n); [...s].forEach((d, i) => DIGIT[d].forEach((r, j) => { for (let b = 0; b < 3; b++) if (r >> (2 - b) & 1) p.set(cx - s.length * 2 + 1 + i * 4 + b, y + j, LINE); })); };
	return p;
}
const hatched = (x, y) => (x + y) % 4 == 0;
function grid(L, lay) {
	const p = picture(lay.w, lay.h), tx = [-lay.x0, -lay.x0 + lay.cellW - 1], ty = [-lay.y0, -lay.y0 + lay.cellH - 1], roomy = lay.bw > lay.cellW || lay.bh > lay.cellH;
	for (let c = 0; c <= lay.cols; c++) for (let y = EDGE; y < lay.h; y++) p.set(EDGE + c * (lay.bw + 1), y, roomy && ty.includes((y - EDGE - 1) % (lay.bh + 1)) ? TICK : LINE);
	for (let r = 0; r <= lay.rows; r++) for (let x = EDGE; x < lay.w; x++) p.set(x, EDGE + r * (lay.bh + 1), roomy && tx.includes((x - EDGE - 1) % (lay.bw + 1)) ? TICK : LINE);
	for (let c = 0; c < lay.cols; c++) p.number(c + 1, EDGE + 1 + c * (lay.bw + 1) + (lay.bw >> 1), 4);
	for (let r = 0; r < lay.rows; r++) p.number(r + 1, 6, EDGE + 1 + r * (lay.bh + 1) + (lay.bh >> 1) - 2);
	for (let i = 0; i < lay.cols * lay.rows; i++) if (i >= L.n || !L.objs[i].seen) { const a = lay.at(i); for (let y = 0; y < lay.bh; y++) for (let x = 0; x < lay.bw; x++) if (hatched(x, y)) p.set(a.x + x, a.y + y, HATCH); }
	return p;
}
// one colour sprite, k pixels a cell pixel, top left corner of its cell at x, y
function paint(p, L, g, stand, x, y, cellW, cellH, k) {
	const px = cellW / L.S, py = cellH / L.CH, dot = (a, b, c) => { for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) p.set(x + a * k + i, y + b * k + j, c); };
	if (!g.seen) return;
	if (g.px) { const w = Math.round(g.w * px), h = Math.round(g.h * py), ox = Math.round(g.ox * px), oy = Math.round(g.oy * py); for (let b = 0; b < h; b++) for (let a = 0; a < w; a++) { const c = g.px[Math.floor((b + 0.5) * g.h / h) * g.w + Math.floor((a + 0.5) * g.w / w)]; if (c >= 0) dot(ox + a, oy + b, g.cols[c].rgba); } }
	else for (let b = 0; b < stand.h; b++) for (let a = 0; a < stand.w; a++) { const q = b * stand.w + a, on = stand.mask[q] && (g.kind != 'text' || (stand.white[q] ? 1 : 0) == (g.cols[0].t > 0.55 ? 1 : 0)), X = stand.ox + a, Y = stand.oy + b; if (on && X >= 0 && Y >= 0 && X < cellW && Y < cellH) dot(X, Y, g.kind == 'text' ? g.cols[0].rgba : [128, 128, 128, 255]); }
}

function exportSheet(ctx, state, opt = {}) {
	const L = look(ctx, state), old = opt.art ? parseArt(opt.art) : null, best = old ? { w: old.cellW, h: old.cellH } : cellSizes(ctx, state).best;
	const cellW = opt.cellW || best.w, cellH = opt.cellH || (opt.cellW ? Math.round(opt.cellW * L.CH / L.S) : best.h), lay = layout(L, cellW, cellH), stand = auto(ctx, state, cellW, cellH).sprites;
	if (old && (old.cellW != cellW || old.cellH != cellH)) throw new Error(`the art file is drawn at ${old.cellW}x${old.cellH}, so the sheet must be too`);
	const sheet = grid(L, lay), colour = grid(L, lay), left = [];
	if (old) L.objs.forEach((g, i) => { const d = old.sprites.get(g.name.toLowerCase()), a = lay.at(i); if (d) d.rows.forEach((r, y) => [...r].forEach((c, x) => { const X = d.ox - lay.x0 + x, Y = d.oy - lay.y0 + y; if (c == '.') return; if (X < 0 || Y < 0 || X >= lay.bw || Y >= lay.bh) { if (!left.includes(g.label)) left.push(g.label); } else sheet.set(a.x + X, a.y + Y, c == '1' ? [255, 255, 255, 255] : [0, 0, 0, 255]); })); });
	L.objs.forEach((g, i) => { const a = lay.at(i); paint(colour, L, g, stand[i], a.x - lay.x0, a.y - lay.y0, cellW, cellH, 1); });
	return { cellW, cellH, sheet: png.encode(sheet.w, sheet.h, sheet.rgba), colour: png.encode(colour.w, colour.h, colour.rgba), names: names(ctx, L, lay, stand), list: list(L, lay), cut: left };
}
// The sprites large, each with its place on the sheet and its name.
function names(ctx, L, lay, stand) {
	const font = ctx.run('font'), k = Math.max(1, Math.floor(60 / Math.max(lay.bw, lay.bh))), CW = Math.max(110, lay.bw * k + 10), CH = lay.bh * k + 38, cols = Math.max(3, Math.min(8, lay.cols)), p = picture(cols * CW, Math.ceil(L.n / cols) * CH);
	for (let i = 0; i < p.rgba.length; i += 4) p.rgba.set([214, 214, 214, 255], i);
	const say = (s, x, y) => [...s].forEach((c, n) => { const g = font[c] || font[c.toLowerCase()]; if (g) g.split('\n').slice(1).forEach((r, j) => [...r.trim()].forEach((b, i) => { if (b == '1') p.set(x + n * 6 + i, y + j - 2, [0, 0, 0, 255]); })); });
	L.objs.forEach((g, i) => {
		const x = i % cols * CW, y = Math.floor(i / cols) * CH, a = lay.at(i), wide = Math.floor((CW - 8) / 6);
		for (let j = 0; j < CH; j++) p.set(x, y + j, [170, 170, 170, 255]); for (let j = 0; j < CW; j++) p.set(x + j, y, [170, 170, 170, 255]);
		paint(p, L, g, stand[i], x + 5 - lay.x0 * k, y + 4 - lay.y0 * k, lay.cellW, lay.cellH, k);
		const t = y + lay.bh * k + 7; say(`${a.row},${a.col}${g.seen ? '' : ' not drawn'}`, x + 5, t); say(g.label.slice(0, wide), x + 5, t + 10); say(g.label.slice(wide, 2 * wide), x + 5, t + 20);
	});
	return png.encode(p.w, p.h, p.rgba);
}
function list(L, lay) {
	const t = [`${L.n} objects, ${lay.cellW}x${lay.cellH} pixels a cell. Draw in black and white; leave everything else see-through.`, 'Leave the blue lines, the numbers and the margin as they are. Striped cells need no drawing.'];
	if (lay.bw > lay.cellW || lay.bh > lay.cellH) t.push(`Some sprites are larger than a cell, so each space is ${lay.bw}x${lay.bh}; the pink marks on the lines show the cell itself.`);
	t.push('An empty cell keeps the stand-in sprite.', '', 'row column object');
	L.objs.forEach((g, i) => { const a = lay.at(i); t.push(`${String(a.row).padStart(3)} ${String(a.col).padStart(6)} ${g.label}${g.twin ? '  - listed in two collision layers; draw it in its other cell' : !g.seen ? '  - no visible sprite, nothing to draw' : !L.can[i] ? '  - cannot turn up in any level' : g.kind == 'text' ? `  - the text "${g.text}"` : g.kind == 'vector' ? '  - drawn by code in the original' : g.clear ? '  - see-through in colour' : ''}`); });
	return t.join('\n') + '\n';
}

// --- the way back ---
// The cell size follows from the size of the picture, and the lines prove it.
function findLayout(L, pic, opt) {
	const lines = (lay, k) => { // are most of the pixels where the lines should be of one colour, or gone altogether?
		const seen = new Map(); let n = 0; for (let r = 0; r <= lay.rows; r++) for (let x = EDGE; x < lay.w; x += 2) { const o = ((EDGE + r * (lay.bh + 1)) * k * pic.w + x * k) * 4, c = pic.rgba[o + 3] < 8 ? 'none' : pic.rgba.subarray(o, o + 3).join(); seen.set(c, (seen.get(c) || 0) + 1); n++; }
		return Math.max(...seen.values()) > n * 0.7; };
	let guess = null; // the size is right but the lines are not: smoothed or drawn over, and the cells will tell
	const solve = (size, along) => { for (let c = 1; c <= 240; c++) { const v = along(c); if (v == size) return c; if (v > size) return 0; } return 0; };
	for (let k = 1; k <= 16; k++) {
		if (pic.w % k || pic.h % k) continue;
		const cw = opt.cellW || solve(pic.w / k, c => layout(L, c, 8).w), ch = opt.cellH || solve(pic.h / k, c => layout(L, 8, c).h); if (!cw || !ch) continue;
		const lay = layout(L, cw, ch); if (lay.w * k == pic.w && lay.h * k == pic.h) { if (lines(lay, k)) return { lay, k }; if (k == 1) guess = { lay, k }; }
	}
	return guess;
}
function importSheet(ctx, state, file, opt = {}) {
	const L = look(ctx, state), pic = png.decode(file), found = findLayout(L, pic, opt);
	if (!found) { const s = opt.cellW ? layout(L, opt.cellW, opt.cellH || Math.round(opt.cellW * L.CH / L.S)) : null; throw new Error(`the picture is ${pic.w}x${pic.h}, which does not match a sheet for this game${s ? ` (${s.w}x${s.h} for that cell size)` : ''}. Was it cropped or resized, or were objects added to the game or taken out since? Export a new sheet with --art to keep what is drawn.`); }
	const { lay, k } = found, get = (x, y) => { const o = (y * pic.w + x) * 4; return pic.rgba.subarray(o, o + 4); };
	const kind = c => c[0] <= 24 && c[1] <= 24 && c[2] <= 24 ? 0 : c[0] >= 231 && c[1] >= 231 && c[2] >= 231 ? 1 : 2;
	// The margin is never drawn on, so it shows what became of see-through pixels.
	const m = get(0, 0); let blank = c => c[3] < 8;
	if (m[3] >= 8) {
		const t = kind(m), name = ['black', 'white'][t];
		if (t < 2 && opt.clear != name) throw new Error(`the picture has lost its see-through pixels: the margin is ${name} now, so ${name} and see-through cannot be told apart. Save it as a PNG with transparency, or fill the see-through parts with a colour such as pink, margin included, or, if nothing in it is drawn in ${name}, import it with --clear ${name}.`);
		const r = m.slice(); blank = c => c[3] < 8 || Math.abs(c[0] - r[0]) + Math.abs(c[1] - r[1]) + Math.abs(c[2] - r[2]) <= 24;
	}
	const sprites = [], missing = [], notes = [], bad = [];
	L.objs.forEach((g, i) => {
		const a = lay.at(i), w = lay.bw, h = lay.bh, mask = new Uint8Array(w * h), white = new Uint8Array(w * h); let n = 0, wrong = 0, first = null, x0 = w, y0 = h, x1 = -1, y1 = -1;
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const c = get((a.x + x) * k, (a.y + y) * k); let v = blank(c) ? 3 : c[3] < 248 ? 2 : kind(c);
			// an enlarged picture must still be made of whole squares
			if (k > 1) for (const [p, q] of [[k - 1, 0], [0, k - 1], [k - 1, k - 1], [k >> 1, k >> 1]]) { const d = get((a.x + x) * k + p, (a.y + y) * k + q); if ((blank(d) ? 3 : d[3] < 248 ? 2 : kind(d)) != v) v = 2; }
			if (v == 3) continue;
			if (!g.seen) { if (v < 2 && !hatched(x, y)) n++; continue; }
			if (v == 2) { if (!wrong++) first = { x: x + 1, y: y + 1, c: [...c] }; continue; }
			n++; mask[y * w + x] = 1; white[y * w + x] = v; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
		}
		if (!g.seen) { if (n) notes.push(`"${g.label}" (row ${a.row}, column ${a.col}) is never visible in the game; the drawing in its cell is left out`); return; }
		if (wrong) { const [r, gr, b, al] = first.c, what = al < 248 ? 'half see-through' : Math.max(r, gr, b) - Math.min(r, gr, b) < 12 ? `grey (${r} of 255)` : `coloured (#${[r, gr, b].map(v => v.toString(16).padStart(2, '0')).join('')})`; bad.push(`"${g.label}" (row ${a.row}, column ${a.col}): ${wrong} pixel${wrong > 1 ? 's' : ''}, the first ${first.x} across and ${first.y} down, ${what}`); return; }
		if (!n) { missing.push(g.label); return; }
		const cw = x1 - x0 + 1, ch = y1 - y0 + 1, s = { name: g.name, w: cw, h: ch, ox: x0 + lay.x0, oy: y0 + lay.y0, mask: new Uint8Array(cw * ch), white: new Uint8Array(cw * ch) };
		for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const q = (y + y0) * w + x + x0; s.mask[y * cw + x] = mask[q]; s.white[y * cw + x] = white[q]; }
		sprites.push(s);
	});
	if (bad.length) { const e = new Error(`only pure black, pure white and see-through can be used. Other pixels are in ${bad.length} cell${bad.length > 1 ? 's' : ''}:\n${bad.slice(0, 12).map(b => '  ' + b).join('\n')}${bad.length > 12 ? `\n  and ${bad.length - 12} more` : ''}\nSoft brushes and smoothing make such pixels; use a hard pencil.`); e.cells = bad; throw e; }
	if (k > 1) notes.push(`the picture was enlarged ${k} times; it is read at its own size`);
	return { text: formatArt({ cellW: lay.cellW, cellH: lay.cellH, sprites }), cellW: lay.cellW, cellH: lay.cellH, drawn: sprites.length, missing, notes };
}
module.exports = { cellSizes, sizesText, exportSheet, importSheet };

if (typeof process != 'undefined' && require.main === module) {
	const fs = require('fs'), path = require('path'), { makeEngine, compile } = require('./engine.js'), a = process.argv.slice(2), opt = {}, files = []; let out;
	const usage = () => { console.error('usage: sheet.js sizes game.txt\n       sheet.js export game.txt [--cell 26 or 26x24] [--art game.art] [-o name]\n       sheet.js import game.txt sheet.png [--cell ...] [--clear white|black] [-o game.art]'); process.exit(2); };
	while (a.length) { const x = a.shift(); if (x == '-o') out = a.shift(); else if (x == '--art') opt.art = fs.readFileSync(a.shift(), 'utf8'); else if (x == '--clear') opt.clear = a.shift(); else if (x == '--cell') { const m = /^(\d+)(?:x(\d+))?$/.exec(a.shift()); if (!m || +m[1] < 4 || +m[1] > 240 || m[2] && (+m[2] < 4 || +m[2] > 240)) usage(); opt.cellW = +m[1]; if (m[2]) opt.cellH = +m[2]; } else files.push(x); }
	const [cmd, game, pic] = files; if (!['sizes', 'export', 'import'].includes(cmd) || !game || cmd == 'import' && !pic) usage();
	try {
		const ctx = makeEngine(), { state, errors } = compile(ctx, fs.readFileSync(game, 'utf8')); if (!state || !state.objectCount) throw new Error('the game does not compile: ' + (errors[0] || 'no objects'));
		const name = out || path.basename(game).replace(/\.txt$/i, '');
		if (cmd == 'import') { const r = importSheet(ctx, state, fs.readFileSync(pic), opt), f = out || name + '.art'; fs.writeFileSync(f, r.text); console.log(`${f}: ${r.drawn} sprites at ${r.cellW}x${r.cellH}`); for (const n of r.notes) console.log('note: ' + n); if (r.missing.length) console.log(`still empty (${r.missing.length}): ${r.missing.join(', ')}`); }
		else {
			console.log(sizesText(cellSizes(ctx, state)));
			if (cmd == 'export') { const r = exportSheet(ctx, state, opt); for (const [k, v] of [['sheet.png', r.sheet], ['colour.png', r.colour], ['names.png', r.names], ['list.txt', r.list]]) { fs.writeFileSync(`${name}-${k}`, v); console.log(`${name}-${k}`); } console.log(`drawn at ${r.cellW}x${r.cellH}`); if (r.cut.length) console.log('note: parts of these did not fit their cell: ' + r.cut.join(', ')); }
		}
	} catch (e) { console.error('sheet: ' + e.message); process.exit(1); }
}
