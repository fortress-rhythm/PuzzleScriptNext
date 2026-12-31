// Reads the game file named on the command line, for the two text tools that
// beginners use. The drills' answers are off limits to them.
'use strict';
const fs = require('fs'), path = require('path');
const ANSWERS = path.join(__dirname, '..', '..', 'drills', 'answers');

function stop(text) { console.error(text); process.exit(1); }

function read(name) {
	let real;
	try { real = fs.realpathSync(name); } catch (e) { stop('There is no file called ' + name + '.'); }
	const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
	const file = fs.statSync(real);
	if (!file.isFile()) stop(name + ' is not a file.');
	if (fs.existsSync(ANSWERS)) {
		const inside = path.relative(fs.realpathSync(ANSWERS), real);
		if (!inside.startsWith('..') && !path.isAbsolute(inside) || fs.readdirSync(ANSWERS).some(f => same(fs.statSync(path.join(ANSWERS, f)), file)))
			stop('That is one of the drills\' answers. This tool does not open those.');
	}
	return fs.readFileSync(real, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

// { file, options }. known: option name -> 'number', 'text' or 'list'
function command(usage, known) {
	const args = process.argv.slice(2), options = {};
	let file = null;
	for (let i = 0; i < args.length; i++) {
		if (!args[i].startsWith('--')) { if (file !== null) stop(usage); file = args[i]; continue; }
		const name = args[i].slice(2), kind = known[name], value = args[++i];
		if (!kind || value === undefined) stop(usage);
		if (kind === 'number' && !/^[1-9]\d*$/.test(value)) stop('--' + name + ' needs a number from 1 up.\n' + usage);
		if (kind === 'list') (options[name] = options[name] || []).push(value);
		else options[name] = kind === 'number' ? +value : value;
	}
	if (file === null) stop(usage);
	return { file, options };
}
module.exports = { read, command, stop };
