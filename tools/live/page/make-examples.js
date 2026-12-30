// Writes examples.js for the cover page: one small game, and the ways it can go wrong.
'use strict';
const fs = require('fs'), path = require('path');
const game = (title, push, win, levels, more = { objects: '', legend: '', floor: '', solid: '' }) => `title ${title}
author Live level checker

========
OBJECTS
========

Background
lightgreen green
11111
01111
11101
11111
10111

Wall
brown darkbrown
00010
11111
01000
11111
00010

Player
black orange white blue
.000.
.111.
22222
.333.
.3.3.

Crate
orange yellow
00000
0...0
0...0
0...0
00000

Target
darkblue
.....
.000.
.0.0.
.000.
.....
${more.objects}
=======
LEGEND
=======

. = Background
# = Wall
P = Player
* = Crate
O = Target
@ = Crate and Target
${more.legend}
=======
SOUNDS
=======

================
COLLISIONLAYERS
================

Background
Target${more.floor}
Player, Wall, Crate${more.solid}

======
RULES
======

${push}

==============
WINCONDITIONS
==============

${win}

=======
LEVELS
=======

${levels}
`;
const push = '[ > Player | Crate ] -> [ > Player | > Crate ]', win = 'All Target on Crate';
const A = '#########\n#.......#\n#.P.*.O.#\n#.......#\n#########';
const B = '##########\n#...#....#\n#.*...O..#\n#.P.#.*O.#\n#...#....#\n##########';
// The door is meant to be the only way through, but the wall has a gap in its bottom row.
const door = {
	objects: `
Key
yellow
.....
.00..
.0000
.00.0
.....

Door
red darkred
00000
01110
01110
01110
00000
`, legend: 'K = Key\nD = Door\n', floor: ', Key', solid: ', Door' };
const C = '#########\n#..K#...#\n#P*.D...#\n#...#...#\n#......O#\n#########';
// the line to show: the row of the last level's crate, or the rule
const at = (e, find) => ({ ...e, line: e.source.split('\n').findIndex(l => l.includes(find)) + 1 });
const list = [
	{ name: 'Draw a level', say: 'Move the letters of a level around, or add a wall with #, and watch the note beside the level change.',
		source: game('Warehouse', push, win, `${A}\n\n${B}`), find: '#.P.*.O.#' },
	{ name: "A level that can't be won", say: 'The crate in level 2 starts in a corner, so nobody can push it out. Move the * away from the walls to fix it.',
		source: game('Stuck in a corner', push, win, `${A}\n\n#########\n#*......#\n#.P...O.#\n#.......#\n#########`), find: '#*......#' },
	{ name: 'A misspelt word', say: 'One word in the rules is misspelt. See whether the explanation takes you to it.',
		source: game('Spelling', push.replace('| Crate', '| Craet'), win, `${A}\n\n${B}`), find: 'Craet' },
	{ name: 'A rule that does nothing', say: 'This one starts without any error, but the crate will not move. An arrow is missing from the rule.',
		source: game('Heavy crates', '[ > Player | Crate ] -> [ > Player | Crate ]', win, `${A}\n\n${B}`), find: '| Crate ] ->' },
	{ name: 'An easy way out', say: 'In level 2 the key should open the door. There is a way to win without the key: see if you can spot it, then close it with a #.',
		source: game('Locked room', push + '\nlate [ Player Key ] [ Door ] -> [ Player ] [ ]', win, `${A}\n\n${C}`, door), find: '#......O#' },
	{ name: 'A course exercise', say: 'This is drill 02 from the course. Write the pull rule under RULES, and the panel says how much of the exercise works. Get it wrong on purpose, then press Where should I look?',
		source: fs.readFileSync(path.join(__dirname, '../../../drills/02-pull/starter.txt'), 'utf8').replace(/\r\n?/g, '\n'), find: 'RULES' },
].map(({ find, ...e }) => at(e, find));
fs.writeFileSync(path.join(process.argv[2] || __dirname, 'examples.js'), 'window.EXAMPLES = ' + JSON.stringify(list, null, 1) + ';\n');
