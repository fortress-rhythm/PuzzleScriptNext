# Live level checking

Shows, while a level is being drawn, whether it can be won; gives hints; points
out shortcuts; and explains a broken rule in plain words. Everything here is
separate from the upstream PuzzleScript files so that updates from them still
merge. It is plain scripts: no build step, no install.

| File | Job | Global |
|---|---|---|
| `fast_engine.js` | Turns a compiled game (`state`) into fast code with the same behaviour as `engine.js` | `FastEngine` |
| `solver.js` | Searches a level: winnable, can't be won, or not known yet | `LiveSolver` |
| `insight.js` | Hints and unintended-shortcut warnings, from search results | `LiveInsight` |
| `explain.js` | Plain-words explanations of broken games | `LiveExplain` |
| `worker.js` | Runs all of the above off the main thread, with its own copy of the engine files | |
| `ui.js`, `../../css/live.css` | The panel in the editor | `LiveUI` |

Every file but `worker.js` and `ui.js` also loads in node: it ends with
`if (typeof module !== 'undefined' && module.exports) module.exports = X;` and
uses no DOM. Any engine value it needs arrives as an argument, never as a global.

## FastEngine

    const program = FastEngine.compile(state)      // state: what compiler.js produced. Pure data in, no globals.
    program.unsupported                            // null, or a sentence saying what it can't do. It never guesses.
    program.inputs                                 // directions the game accepts: 0 up 1 left 2 down 3 right 4 action (mouse separately)
    program.usesRandom, program.usesMouse, program.isRealtime
    const b = program.board(width, height)         // reusable; cheap to call again for the same size
    b.objects                                      // Int32Array, same layout as curLevel.objects (column-major, STRIDE_OBJ words a cell)
    b.load(int32array)                             // copy a position in
    b.setRandom(fn)                                // fn() = same contract as RandomGen.uniform(). Drawn in the same order and number as the engine draws
    b.turn(dir, coord)                             // exactly one processInput(dir, , , , coord). dir -1 is a tick. Returns flags
    b.move(dir, coord)                             // turn, then ticks while AGAIN (up to 500). Returns the flags of all of them OR-ed, AGAIN cleared
    b.won()                                        // are the win conditions met right now

Flags (`FastEngine.F`): CHANGED 1 (the board differs from before), WIN 2, AGAIN 4
(the engine would set `againing`), CANCEL 8, RESTART 16, CHECKPOINT 32, UNDO 64,
GOTO 128, LINK 256, QUIT 512, MESSAGE 1024, LOOPED 2048 (the engine gave up on an
endless loop). `turn` leaves the board as the engine leaves it for CANCEL and
require_player_movement (put back). For RESTART, UNDO, GOTO, LINK and QUIT the
board is put back to the start of the turn and the caller acts on the flag.

## LiveSolver

    const s = LiveSolver.start(program, level, options)   // level: {width, height, objects}
    s.step(ms)            // work for about ms; returns true when finished
    s.result()            // may be called at any time

    { status: 'won' | 'impossible' | 'unknown',
      moves: 'rrdl',             // letters u l d r x; mouse moves are {x,y,button} in movesDetail
      shortest: true|false,      // is it proven that no shorter answer exists
      positions, ms,
      reason,                    // for impossible: 'no-win-condition', 'all-positions-tried', 'no-player', ... ; for unknown: 'time', 'memory', 'random', ...
      luck: true|false }         // the answer depends on random rules

'impossible' is only ever said when it is proven. A won answer is only given
after replaying it from the start.

`level.objects` is the level as drawn: the solver plays a `run_rules_on_level_start`
turn itself. The solver reads the rules, so it needs the compiled game:
`program.state`, or `options.state` when the program doesn't carry it.
Other options: `strategy` (a name or a list: 'breadth', 'push', 'novel', 'greedy', 'star'; leave out
for all of them in turns, or give each worker its own) and `maxMB` (memory, default 256).
`result().status` can be 'won' before `step` returns true: the rest of the time goes
into finding a shorter answer. In `moves`, `.` is a wait (a realtime tick) and `*` a
mouse click; `movesDetail` has one `{dir, seed}` or `{x, y, button, dir, seed}` a move,
where `seed` repeats the luck of random rules.

## LiveInsight

    LiveInsight.hints(program, level, result)     // [{text, cells}] from vague to exact
    LiveInsight.shortcuts(source, compileFn, levelIndex, ...)  // [{kind, text, moves}]

## LiveExplain

    LiveExplain.explain(source, compiled)
    // compiled: { errors: [{line, text}], warnings: [{line, text}], state (may be null) }
    // -> [{ line, kind, title, text, fix, confidence }] most likely cause first; [] when nothing looks wrong
    // line is 1-based as the editor shows it. text is for someone who has never programmed.
    // fix, when present: { line, before, after } a replacement for that line

## Worker messages

`ui.js` decides what to work on and keeps every answer; a worker only does what
it is told, one thing at a time. Any message to it ends a search that is running.

To the worker:

    {type:'game', id, source, rules, explain}      // read a game. It keeps the last 3 by id. rules: a hash of everything
                                                   // a level's answer depends on besides the level; it starts each level's key
    {type:'solve', id, key, ms, room, levelIndex | level}   // room: how many times the usual memory. Search for about ms. level: {width, height, objects}, for a board being
                                                   // painted. The same key again carries on where that search stopped
    {type:'insight', id, key, what, levelIndex | level, result}   // what: 'hints', 'shortcuts', or 'why' (why it can't be won)
    {type:'stop'}

From it:

    {type:'ready', engine, canBuild, missing}      // canBuild: false when the page may not use new Function
    {type:'compiled', id, ok, errors, warnings, explanations, problem, unsupported, usesRandom, usesMouse, isRealtime,
     levels:[{index, lineNumber, width, height, message, title, section, key}]}   // message: true for a line that isn't a level
    {type:'progress', id, key, positions, ms}      // about four times a second during a search
    {type:'result', id, key, result, spent, finished, stopped}
    {type:'insight', id, key, what, list}          // list: [{text, cells, moves}]

`why` goes through every position of a level that can't be won, notes what never
moves and what is never reached, and says so. It says nothing unless it saw them all.

## Where the worker runs

`ui.js` tries these in turn, and says so in the panel when none works:

1. an ordinary Worker from `worker.js`;
2. a Worker made from text (`LIVE_SOURCES`, when the page carries the files as text; see `tools/live/build-page.js`);
3. a hidden frame on the main thread, working 8 ms at a time. Chrome needs this one when `editor.html` is
   opened straight off a disk, where it refuses Workers.

A worker that is silent for too long (6 s searching, 12 s reading a game) is
replaced, and the level it was on is marked as given up.

`node tools/live/ui-test.js` checks the panel in a real browser.
