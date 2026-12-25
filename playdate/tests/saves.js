#!/usr/bin/env node
// Which edits of a game's source keep the saves made with it, and which must not.
// (Saves themselves are tested by "check.js --saves", with tests/saves.c.)
'use strict';
const fs = require('fs'), path = require('path');
const { convert, makeEngine } = require('../converter/convert.js');
const src = fs.readFileSync(path.join(__dirname, 'games/save.txt'), 'utf8'), make = s => convert(makeEngine(), s, { silent: true }).gameId, was = make(src); let bad = 0;
const E = [['nothing', x => x, 1], ['title', x => x.replace('Save test', 'Another name'), 1], ['message', x => x.replace('Hello there', 'Bye'), 1], ['sprite', x => x.replace('01110', '10001'), 1], ['colour', x => x.replace('Orange', 'Red'), 1], ['rule', x => x.replace('[ > Player | Crate ] -> [ > Player | > Crate ]', '[ > Player | Crate ] -> [ > Player | Crate ]'), 1],
	['map', x => x.replace('#P*O#', '#PO*#'), 0], ['new level', x => x + '\n\n#####\n#P*O#\n#####\n', 0], ['order of objects', x => x.replace('Player, Wall, Crate', 'Crate, Player, Wall'), 0], ['order of layers', x => x.replace('Target\nPlayer, Wall, Crate', 'Player, Wall, Crate\nTarget'), 0], ['object renamed', x => x.replace(/Crate/g, 'Boxes'), 0], ['message removed', x => x.replace(/message Hello.*\n/, ''), 0]];
for (const [n, f, keep] of E) { const s = f(src); if (n != 'nothing' && s == src) { console.log('BAD  edit does nothing:', n); bad++; } else if ((make(s) == was) != !!keep) { console.log('BAD  ' + n + ': saves should ' + (keep ? 'be kept' : 'be refused')); bad++; } }
console.log(`${E.length - bad} of ${E.length} kinds of edit keep or drop the saves as they should`); process.exit(bad ? 1 : 0);
