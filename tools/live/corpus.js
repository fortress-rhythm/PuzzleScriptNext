// The example games every live-editor measurement uses: everything under src/demo
// except test/ and bugs/, keeping the games that compile without errors. 155 games.
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const DEMO = path.join(ROOT, 'src', 'demo');
const SKIP = new Set(['test', 'bugs']);
// These don't compile cleanly in the original engine, or need a browser to load.
const BROKEN = new Set(['old/no-left-turn-maze.txt', 'other/jcGyo_random.txt', 'other/van-gogh-slide.txt', 'palette-refs.txt', 'patt/pentaglyph.txt']);

function walk(dir, rel = '') {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
		e.isDirectory() ? (rel === '' && SKIP.has(e.name) ? [] : walk(path.join(dir, e.name), rel + e.name + '/'))
			: e.name.endsWith('.txt') ? [rel + e.name] : []);
}
const allGames = () => walk(DEMO).filter(f => !BROKEN.has(f)).sort();
const devGames = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'dev-games.json'), 'utf8'));
const read = name => fs.readFileSync(path.join(DEMO, name), 'utf8').replace(/\r\n?/g, '\n');
module.exports = { allGames, devGames, read, DEMO };
