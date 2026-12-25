#!/usr/bin/env node
// Builds the try-out page into build/page: node web/build-page.js id=game.txt ...
'use strict';
const fs = require('fs'), path = require('path'), { makeEngine, convert } = require('../converter/convert.js');
const out = path.join(__dirname, '../build/page'); fs.mkdirSync(out, { recursive: true });
for (const f of ['index.html', 'player.js']) fs.copyFileSync(path.join(__dirname, f), path.join(out, f));
fs.writeFileSync(path.join(out, 'runtime.js'), 'const RUNTIME = "' + fs.readFileSync(path.join(__dirname, '../build/runtime.wasm')).toString('base64') + '";\n');
for (const a of process.argv.slice(2)) {
	const [id, file] = a.split('='), ctx = makeEngine(), r = convert(ctx, fs.readFileSync(file, 'utf8')), s = r.state, hex = ctx.run('colorToHex'), pal = s.metadata.color_palette;
	const objects = s.idDict.slice(0, s.objectCount).map(n => { const o = s.objects[n];
		return { name: n, w: r.art.cellW, h: r.art.cellH, colors: (o.colors || []).map(c => { try { return hex(pal, c); } catch (e) { return '#888'; } }), px: (o.spritematrix || []).map(row => Array.from(row, c => c >= 0 ? +c : -1)) }; });
	fs.writeFileSync(path.join(out, id + '.json'), JSON.stringify({ id, rules: r.rules, psd: r.data.toString('base64'), objects, texts: r.texts }));
}
console.log(fs.readdirSync(out).map(f => f + ' ' + fs.statSync(path.join(out, f)).size).join('\n'));
