#!/usr/bin/env node
// PuzzleScript game in, Playdate game data out.
//   node converter/convert.js game.txt [-o game.psd] [--art game.art] [--words game.words] [--cursor on|off]
'use strict';
const fs = require('fs'), path = require('path');
const { makeEngine, compile } = require('./engine.js');
const { emit, pack } = require('./emit.js');
const art = require('./art.js'), sound = require('./sound.js'), mouse = require('./mouse.js');

// words file: one "name: text" per line, such as "title: ..." or "message 3: ..."; \n starts a new line
function parseWords(t) { const w = {}; for (const l of (t || '').replace(/\r/g, '').split('\n')) { const m = l.match(/^\s*([a-z]+(?: \d+)?)\s*:\s?(.*)$/i); if (m && m[2].trim() && !/^\s*#/.test(l)) w[m[1].toLowerCase()] = m[2].trimEnd(); } return w; }

function convert(ctx, src, opt = {}) {
	const { state, errors } = compile(ctx, src);
	if (!state) throw new Error('does not compile: ' + (errors[0] || ctx.run('String(errorStrings[errorStrings.length-1])')));
	const a = art.build(ctx, state, opt.art);
	let pointer = null; // null, 'keys' (it takes a mouse, but keys play it) or 'cursor'
	if (mouse.usesMouse(state.default_metadata)) { const spare = makeEngine(); pointer = opt.cursor === undefined ? mouse.keysPlay(spare, compile(spare, src).state) ? 'keys' : 'cursor' : opt.cursor ? 'cursor' : 'keys'; }
	const e = emit(ctx, state, a, parseWords(opt.words), { keysPlay: pointer == 'keys' });
	const data = pack(e, opt.silent ? e.sounds.map(() => ({ data: Buffer.alloc(0), rate: 11025 })) : sound.render(ctx, e.sounds));
	return { data, gameId: e.gameId, state, art: a, sounds: e.sounds, texts: e.texts, errors, mouse: pointer, rules: [...state.rules, ...state.lateRules].reduce((n, g) => n + g.length, 0) };
}
module.exports = { convert, makeEngine, parseWords };

if (require.main === module) {
	const a = process.argv.slice(2), opt = {}; let file, out;
	while (a.length) { const x = a.shift(); if (x == '-o') out = a.shift(); else if (x == '--art') opt.art = fs.readFileSync(a.shift(), 'utf8'); else if (x == '--cursor') opt.cursor = a.shift() == 'on'; else if (x == '--words') opt.words = fs.readFileSync(a.shift(), 'utf8'); else file = x; }
	if (!file) { console.error('usage: convert.js game.txt [-o game.psd] [--art game.art] [--words game.words] [--cursor on|off]'); process.exit(2); }
	const r = convert(makeEngine(), fs.readFileSync(file, 'utf8'), opt);
	out = out || path.basename(file).replace(/\.txt$/i, '') + '.psd';
	fs.writeFileSync(out, r.data);
	for (const e of r.errors) console.error('warning: ' + e);
	if (r.mouse == 'cursor') console.error('note: this game needs a mouse. The d-pad moves a cursor and A clicks' + (r.state.metadata.mouse_right || r.state.metadata.mouse_clicks ? '; B is the right button, and only the crank takes moves back' : '') + '. (--cursor off: buttons act as keys)');
	if (r.mouse == 'keys') console.error('note: this game also takes a mouse. Its keys do something, so the buttons act as keys. (--cursor on: the d-pad moves a cursor instead)');
	console.log(`${out}: ${r.data.length} bytes, ${r.rules} rules, ${r.state.levels.length} levels, ${r.sounds.length} sounds, ${r.art.drawn}/${r.art.sprites.length} sprites drawn`);
}
