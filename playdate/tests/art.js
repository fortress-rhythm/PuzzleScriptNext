#!/usr/bin/env node
// Tests the stand-in sprites, the legibility report and the drawing sheets.
//   node tests/art.js [game.txt ...]     (without games: a sample of tests/open.txt; --all: every one)
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { makeEngine, compile } = require('../converter/engine.js'), art = require('../converter/art.js'), png = require('../converter/png.js');
const { legible, plain } = require('../converter/legible.js'), { cellSizes, exportSheet, importSheet } = require('../converter/sheet.js');
const demo = path.join(process.env.PSNEXT || path.join(__dirname, '../..'), 'src/demo'), args = process.argv.slice(2);
let done = 0, failed = 0; const ok = (v, what) => { done++; if (!v) { failed++; console.log('BAD  ' + what); } };
const throws = (f, re, what) => { try { f(); ok(false, what + ': no error'); } catch (e) { ok(re.test(e.message), `${what}: ${e.message}`); } };

// --- pictures as other programs write them ---
const RGBA = { type: 6, depth: 8 };
function save(pic, { type, depth, lace, pal }) {
	const { w, h, rgba } = pic, chunk = (t, d) => { const o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length); o.write(t, 4); Buffer.from(d).copy(o, 8); return o; }; // the checksum is not looked at
	const colours = []; const at = (x, y) => rgba.subarray((y * w + x) * 4, (y * w + x) * 4 + 4), index = c => { const k = c.join(); let i = colours.indexOf(k); if (i < 0) i = colours.push(k) - 1; return i; };
	const hd = Buffer.alloc(13); hd.writeUInt32BE(w); hd.writeUInt32BE(h, 4); hd[8] = depth; hd[9] = type; hd[12] = lace ? 1 : 0;
	const rows = []; let f = 0, bpp = Math.max(1, { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type] * depth >> 3);
	for (const [x0, y0, dx, dy] of lace ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]]) {
		if (x0 >= w) continue; let prev = null;
		for (let y = y0; y < h; y += dy) {
			const v = []; for (let x = x0; x < w; x += dx) { const c = at(x, y); v.push(...(type == 3 ? [index(c)] : type == 0 ? [c[0]] : type == 4 ? [c[0], c[3]] : type == 2 ? c.subarray(0, 3) : c)); }
			let r; if (depth == 16) r = Buffer.from(v.flatMap(q => [q, q])); else if (depth == 8) r = Buffer.from(v); else { const top = type == 0 ? 255 / ((1 << depth) - 1) : 1; r = Buffer.alloc(Math.ceil(v.length * depth / 8)); v.forEach((q, i) => { r[i * depth >> 3] |= Math.round(q / top) << 8 - depth - (i * depth & 7); }); }
			prev = prev || Buffer.alloc(r.length); const e = Buffer.alloc(r.length + 1); e[0] = f % 5; // every filter in turn
			for (let i = 0; i < r.length; i++) { const a = i >= bpp ? r[i - bpp] : 0, u = prev[i], c = i >= bpp ? prev[i - bpp] : 0, q = a + u - c, pa = Math.abs(q - a), pb = Math.abs(q - u), pc = Math.abs(q - c); e[i + 1] = r[i] - [0, a, u, a + u >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? u : c][f % 5]; }
			f++; rows.push(e); prev = r;
		}
	}
	const cs = colours.map(c => c.split(',').map(Number)), z = zlib.deflateSync(Buffer.concat(rows), { level: pal || 6 }), mid = z.length >> 1;
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', hd), ...(type == 3 ? [chunk('PLTE', cs.flatMap(c => c.slice(0, 3))), chunk('tRNS', cs.map(c => c[3]))] : []), chunk('IDAT', z.subarray(0, mid)), chunk('IDAT', z.subarray(mid)), chunk('IEND', [])]);
}
const same = (a, b) => a.length == b.length && a.every((v, i) => v === b[i]);
{ // our own writer against zlib, and the reader on every kind of file
	const w = 37, h = 23, rgba = new Uint8Array(w * h * 4), tones = [[0, 0, 0, 255], [255, 255, 255, 255], [0, 0, 0, 0], [85, 85, 85, 255]]; for (let i = 0; i < w * h; i++) rgba.set(tones[(i * 7 + (i >> 3)) % 4], i * 4);
	const pic = { w, h, rgba }, mine = png.encode(w, h, rgba), at = Buffer.from(mine).indexOf('IDAT'), n = Buffer.from(mine).readUInt32BE(at - 4), raw = zlib.inflateSync(Buffer.from(mine).subarray(at + 4, at + 4 + n));
	ok(raw.length == (w * 4 + 1) * h, 'zlib reads the written picture'); ok(same(png.decode(mine).rgba, rgba), 'reads its own picture');
	for (const o of [RGBA, { type: 6, depth: 16 }, { type: 6, depth: 8, lace: true }, { type: 3, depth: 8 }, { type: 3, depth: 4 }, { type: 3, depth: 2, lace: true }, { type: 4, depth: 8 }, { type: 4, depth: 16 }]) ok(same(png.decode(save(pic, o)).rgba, rgba), 'reads ' + JSON.stringify(o));
	const solid = { w, h, rgba: rgba.map((v, i) => i % 4 == 3 ? 255 : v) }; for (const o of [{ type: 2, depth: 8 }, { type: 0, depth: 8 }, { type: 0, depth: 2 }, { type: 2, depth: 16, lace: true }]) ok(same(png.decode(save(solid, o)).rgba, solid.rgba), 'reads ' + JSON.stringify(o));
	throws(() => png.decode(Buffer.from('GIF89a, not a picture we know, long enough')), /not a PNG/, 'other files'); throws(() => png.decode(save(pic, RGBA).subarray(0, 120)), /cut short|damaged/, 'half a file');
}

const sameSprites = (a, b) => a.sprites.every((s, i) => { // a sheet trims empty edges, so compare what lands on the screen
	const at = (t, x, y) => { x -= t.ox; y -= t.oy; return x < 0 || y < 0 || x >= t.w || y >= t.h || !t.mask[y * t.w + x] ? 2 : t.white[y * t.w + x]; }, t = b.sprites[i];
	if (!s.mask.some(v => v)) return true;
	for (let y = -40; y < 120; y++) for (let x = -40; x < 120; x++) if (at(s, x, y) != at(t, x, y)) return false; return true; });

function game(file) {
	const name = path.basename(file, '.txt'), src = fs.readFileSync(file, 'utf8'), ctx = makeEngine(), { state } = compile(ctx, src);
	if (!state || !state.objectCount) return;
	let t = Date.now(); const a = art.build(ctx, state), ms = Date.now() - t; ok(ms < 6000, `${name}: stand-ins took ${ms} ms`);
	ok(a.sprites.length == state.objectCount && a.sprites.every(s => s.mask.length == s.w * s.h && s.white.length == s.w * s.h && Number.isInteger(s.ox) && Number.isInteger(s.oy)), name + ': sprite sizes');
	const ctx2 = makeEngine(), again = art.build(ctx2, compile(ctx2, src).state); ok(art.formatArt(a) == art.formatArt(again), name + ': the same every time');
	const r = legible(ctx, state, a); ok(JSON.parse(JSON.stringify(r)).objects == state.objectCount && plain(r).length > 40, name + ': report');
	const z = cellSizes(ctx, state); ok(z.best.w >= 8 && z.sizes.length && z.sizes.every(s => s.same + s.larger + s.squeezed == z.levels), name + ': cell sizes');

	// out as a sheet with every sprite filled in, back again, and nothing has changed
	const full = art.auto(ctx, state, z.best.w, z.best.h), text = art.formatArt({ ...full, sprites: full.sprites.filter(s => s.mask.some(v => v)) });
	const empty = exportSheet(ctx, state, { cellW: z.best.w, cellH: z.best.h }), filled = exportSheet(ctx, state, { art: text }), none = importSheet(ctx, state, empty.sheet);
	ok(none.drawn == 0 && none.cellW == z.best.w && none.cellH == z.best.h, name + ': an empty sheet is empty');
	const back = importSheet(ctx, state, filled.sheet), built = art.build(ctx, state, back.text); if (!filled.cut.length) ok(sameSprites(full, built), name + ': sheet and back');
	return { ctx, state, a, r, empty, filled, back, name };
}
let list = args.filter(a => a != '--all').map(f => path.resolve(f));
if (!list.length) { const open = fs.readFileSync(path.join(__dirname, 'open.txt'), 'utf8').trim().split('\n').map(f => path.join(demo, f)); list = args.includes('--all') ? open : open.filter((f, i) => i % 8 == 0 || /microban\.txt|naughty|2048|heroes/.test(f)); }
for (const f of list) { try { game(f); } catch (e) { ok(false, path.basename(f) + ': ' + e.stack.split('\n').slice(0, 3).join(' ')); } }

{ // sheets saved in other ways, and mistakes; on a small game of our own
	const src = `title Test\n\n========\nOBJECTS\n========\n\nBackground\ngray\n\nWall\nred\n\nCrate\ngreen\n\nGoal\nyellow\n.....\n.000.\n.0.0.\n.000.\n.....\n\nPlayer\nblue\n.000.\n.000.\n00000\n.000.\n.0.0.\n\nMark\ntransparent\n\nMist\n#00000080\n\nGhost\ngray\n\n=======\nLEGEND\n=======\n\n. = Background\n# = Wall\nP = Player\n* = Crate\nO = Goal\nM = Mist\nG = Ghost\n\n=======\nSOUNDS\n=======\n\n================\nCOLLISIONLAYERS\n================\n\nBackground\nMark\nGoal\nPlayer, Wall, Crate, Ghost\nMist\n\n======\nRULES\n======\n\n[ > Player | Crate ] -> [ > Player | > Crate ]\n\n==============\nWINCONDITIONS\n==============\n\nAll Goal on Crate\n\n=======\nLEVELS\n=======\n\n########\n#P.*.OG#\n#..M...#\n########\n`;
	const ctx = makeEngine(), { state } = compile(ctx, src), a = art.build(ctx, state), by = n => a.sprites.find(s => s.name == n), r = legible(ctx, state, a);
	ok(r.alike.length == 0 && !r.hidden.length, 'stand-ins of the test game can be told apart: ' + JSON.stringify([r.alike, r.hidden]));
	ok(r.colourOnly.length == 1 && r.colourOnly[0].plainSquare && ['wall', 'crate'].every(n => r.colourOnly[0].objects.some(o => o.name.toLowerCase() == n)), 'colour alone: ' + JSON.stringify(r.colourOnly));
	ok(r.seeThrough.length == 1 && r.seeThrough[0].strength == 50, 'see-through'); ok(by('mist').mask.some(v => v) && by('mist').mask.some(v => !v), 'mist lets things through');
	const S = 20, sheetOf = f => { const e = exportSheet(ctx, state, { cellW: S, art: `cell ${S}x${S}\n` + f }), p = png.decode(e.sheet); return p; }, rows = c => Array(S).fill(c.repeat(S)).join('\n');
	const drawn = `sprite wall\n${rows('0')}\nsprite crate\n${rows('0')}\nsprite player\n${rows('1')}\n`, p = sheetOf(drawn), imp = (q, o, opt) => importSheet(ctx, state, save(q, o || RGBA), opt);
	const good = imp(p); ok(good.drawn == 3 && good.missing.length == 4 && good.cellW == S, 'three cells drawn: ' + JSON.stringify(good.missing));
	const rep = legible(ctx, state, art.build(ctx, state, good.text)); ok(rep.alike.some(x => x.how == 'same' && [x.a, x.b].map(s => s.toLowerCase()).sort().join() == 'crate,wall'), 'the report sees two drawn squares alike'); ok(rep.colourOnly[0].stillAlike.length == 1, 'and says they still are');
	const paper = art.build(ctx, state, good.text).bgWhite ? '1' : '0', gone = legible(ctx, state, art.build(ctx, state, `cell 20x20\nsprite goal\n${rows(paper)}\n`)); ok(gone.hidden.some(x => x.object.toLowerCase() == 'goal' && x.how == 'invisible'), 'the report sees a drawn sprite that cannot be seen');
	for (const o of [{ type: 3, depth: 8 }, { type: 3, depth: 4 }, { type: 4, depth: 8 }, { type: 6, depth: 16, lace: true }]) ok(imp(p, o).text == good.text, 'sheet as ' + JSON.stringify(o));
	const over = c => ({ ...p, rgba: Uint8Array.from(p.rgba, (v, i) => p.rgba[i | 3] ? v : [...c, 255][i & 3]) });
	ok(imp(over([255, 0, 255]), { type: 2, depth: 8 }).text == good.text, 'pink for see-through'); ok(imp(over([128, 128, 128]), { type: 0, depth: 8 }).text == good.text, 'greyscale, grey for see-through');
	throws(() => imp(over([255, 255, 255]), { type: 2, depth: 8 }), /lost its see-through pixels.*white/, 'white for see-through'); ok(imp(over([255, 255, 255]), { type: 2, depth: 8 }, { clear: 'white' }).drawn == 2, '--clear white');
	const spot = (x, y, c) => { const q = { ...p, rgba: p.rgba.slice() }; q.rgba.set(c, (y * p.w + x) * 4); return q; }, ids = n => state.idDict.indexOf(n), cell = n => [13 + ids(n) % 4 * (S + 1), 13 + (ids(n) >> 2) * (S + 1)], [x, y] = cell('wall');
	throws(() => imp(spot(x + 4, y + 6, [128, 128, 128, 255])), new RegExp(`"wall" \\(row ${(ids('wall') >> 2) + 1}, column ${ids('wall') % 4 + 1}\\): 1 pixel, the first 5 across and 7 down, grey \\(128`, 'i'), 'grey is refused by name');
	throws(() => imp(spot(x, y, [0, 0, 0, 100])), /half see-through/, 'half see-through'); throws(() => imp(spot(x, y, [200, 30, 30, 255])), /coloured \(#c81e1e\)/, 'colour');
	const [mx, my] = cell('mark'); ok(imp(spot(mx + 1, my + 1, [0, 0, 0, 255])).notes.length == 1, 'drawing in a cell that is never seen');
	const big = { w: p.w * 3, h: p.h * 3, rgba: new Uint8Array(p.w * p.h * 36) }; for (let j = 0; j < big.h; j++) for (let i = 0; i < big.w; i++) { const o = (Math.floor(j / 3) * p.w + Math.floor(i / 3)) * 4; big.rgba.set(p.rgba.subarray(o, o + 4), (j * big.w + i) * 4); } ok(imp(big).text == good.text, 'three times as large');
	const cut = { w: p.w - 5, h: p.h, rgba: new Uint8Array((p.w - 5) * p.h * 4) }; throws(() => imp(cut), /does not match a sheet/, 'cropped');
}
console.log(`${done - failed} of ${done} checks pass, ${list.length} games`); process.exit(failed ? 1 : 0);
