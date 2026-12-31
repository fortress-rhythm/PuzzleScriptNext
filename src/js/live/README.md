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
| `exercises.js` | The course drills' cases, tried on the player's rules. Made by `tools/live/build-exercises.js` | `LiveExercises` |
| `coach.js` | Where to look when an exercise's check fails, found by trying small changes | `LiveCoach` |
| `history.js` | Which changed lines broke a game that worked, found by trying | `LiveHistory` |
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

More than the basics, for callers that need all of a game:

    b.turn(dir, coord, object)                     // object: what the mouse drops on the cell, with dir 5. dir 6 and 7 are the left and
                                                   // right click, which move things only in games that use mouse_clicks or click rules
    b.start()                                      // play the rules that run_rules_on_level_start runs. Call it after load, and after a restart,
                                                   // when program.runsRulesOnLevelStart. A win here doesn't count, as in the engine
    b.after                                        // the board before it was put back. The engine keeps this one for an undo with nothing
                                                   // to undo and for a LINK with nowhere to go
    b.gotoTarget                                   // the level that GOTO asks for
    b.width, b.height, b.backend                   // backend: 'wasm', or 'js' where the page may not use WebAssembly
    program.backend                                // 'wasm' or 'js', the one to try first. program.tables and program.wide force how
                                                   // rules are written. All three only for tests; set them before board()

- CRASH 4096: `engine.js` would throw here (a piece pushed two ways at once, or
  endless gosubs). Nothing after it means anything until the next `load`.
- NOSAVE 8192: the turn asked not to be kept for undo.
- MESSAGE and WIN may come together: in real play the win waits until the message is closed.
- AGAIN and UNDO together: the engine tries out the next tick to see if anything would
  happen, and that try really undoes.
- A few games let a late rule push in a random direction. That push carries over to the
  next turn, so there the board alone doesn't say what comes next. `usesRandom` is true.
- `setRandom` holds until it is set again. One `program` keeps its boards, so
  two searches at once need a `program` each.

The code runs as WebAssembly, or as plain JS where that is missing.
`node tools/live/match-dev.js` compares it with `engine.js`, on the examples or on made-up games (`--fuzz`).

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

'impossible' is only said when the solver has a proof. The proofs rest on reasoning
about the rules that has been wrong before, so they are tested (below), not guaranteed.
A won answer is only given after replaying it from the start. With the mouse,
'impossible' is said only when there is no win condition, and `shortest` is never true.

`level.objects` is the level as drawn: the solver plays a `run_rules_on_level_start`
turn itself. The solver reads the rules, so it needs the compiled game:
`program.state`, or `options.state` when the program doesn't carry it.
Other options:

- `engine`: FastEngine, when it isn't a global. With it the solver plays a smaller
  game, without the rules that can't matter in this level.
- `maxMB`: memory, default 256.
- `part: {index, of}`: for several workers on one level, a different search in each.
  With `of: 3` they divide the work so that nothing is done twice; the first answer
  counts. The worker with index 1 is the one that goes through every position, so wait
  for that one before giving up on an 'impossible'.
- `strategy`: a name or a list, for tests: 'breadth', 'novel', 'greedy', 'spread',
  'star', 'push', 'keys'. Left out, one worker takes turns between the best four.

`result().status` can be 'won' before `step` returns true: the rest of the time goes
into finding a shorter answer or proving there is none.

In `moves`, `.` is a wait (a realtime tick), `*` a mouse click or press, `-` a drag
and `^` a release. `movesDetail` has one `{dir, seed}` or `{x, y, button, kind, dir,
seed}` a move, where `seed` repeats the luck of random rules. Also:

    LiveSolver.replay(program, level, movesDetail, state)   // {boards, won, S}: the board before the first move and after each
    LiveSolver.setClock(f)                                  // for tests: f() gives the time in ms

How it stays right: an answer is played again from the start with every rule before
it is given. For 'impossible' only a search that tried every input in every position
counts, in a game made smaller in ways that are proven from its rules: rules whose
effect nothing reads are left out, and objects nothing tells apart count as one.
`node tools/live/check-reduce.js` compares that smaller game with the original engine
move by move. `node tools/live/check-impossible.js` makes small games, tries everything in
them on the original engine and looks for a wrong 'impossible', 'won' or `shortest`. It
starts with `tools/live/impossible-cases/`, games that some version got wrong. Run it with
several seeds, also with `--kind used`, after any change to what is proven or left out: short
runs have missed real mistakes. `--one-key` tests the rule that one key is enough while no
player is on the board. `node tools/live/bench-solve.js` measures the solver; `--check` replays
every answer on the original engine, and `--lessons` must always pass.

## LiveInsight

    LiveInsight.hints(program, level, result)     // [{text, cells}] from vague to exact
    LiveInsight.shortcuts(source, compileFn, levelIndex, result)  // [{kind, text, moves, cells, mild, title}]
    LiveInsight.shortcutSteps(source, compileFn, levelIndex, result, {slice: 8})  // the same as a generator: yields
                                                  // between stretches of searching of slice ms, returns the list

One question is asked of every level: what does it have that it can be won without? A
thing is taken off the level, or a rule out of the game, an answer is looked for, and
what what is found is played on the real level. on the real level. Only what wins there counts. At most one
warning is given for a level, or, when there is nothing to warn of, a remark (`mild`),
which gets no mark above the level.

| `kind` | When |
| --- | --- |
| `won-at-start` | Won before the first move, or by any first move. `title` replaces "Winnable in 1 move" |
| `first-move` | One move wins |
| `some-not-all` | `Some A on B` with as many A as B, two or more, and one is enough |
| `piece-not-needed` | A kind of thing that does something (a key, a switch, a portal, a crate that fills holes) is not needed. The way round may be longer than the shortest answer |
| `not-asked-for` | The message says to collect something, and no win condition asks for it |
| `spare` | More of a kind than are needed. A warning only when the message says both, all, each or a number of them; else a remark |
| `rule-not-needed` | The message names something to do (pull, jump, dig, fill...) and the rule for it is not needed |
| `mixed-pair` | A rule or win condition takes any key with any door, though their names go in pairs (RedKey, RedDoor), and the level can be won with two that don't match |
| `goes-through-walls` | A plain wall is got rid of by a rule that never names it, through a group it is in |
| `fewer-pieces` | `All A on B`, and some A are got rid of on the way |
| `from-the-side` | A one-way floor stops one direction only, and is stepped onto from the side |
| `said-not-done` | A note or message says something can't go somewhere, no rule stops it, and it does. The notes are read by `LiveExplain.readPromises`; without `explain.js` this one is not looked for |
| `way-round` | Something named in a message is dealt with in the answer, and a longer way leaves it alone |
| `much-shorter` | 6 moves at most, a quarter or less of the level before |

What gets no warning: walls, decoration, doors and holes that are left alone, things to
keep away from, bonuses that only disappear, and things that a rule touches only by
writing on their layer. Something that can be pushed and does nothing else gets a remark,
unless the message names it. Words in a message, or in a comment that names the thing,
such as spare, bonus, fake, "which way" or "one will do", turn a warning into a remark.
A verb counts as a whole word with its usual endings: a digger is no call to dig.

The five kinds from `mixed-pair` to `said-not-done` are about rules that allow more than
was meant. For these the game is made stricter in a copy. There is a warning only when
the level can still be won there, but not in the way that was found: if the strict game
can't be won, the loose way is the level. The names of a pair have to match in all but
one part, so a red key and a round door are not noticed.

A `piece-not-needed` or `spare` warning says why where it is known: what does the
piece's job instead, or that the door is still there and where the way goes round it
(found by closing gaps one at a time).

`node tools/live/check-insight.js` checks that the workshop and drill levels give no
warnings, that the leaks made on purpose in `insight-leaks.json` do, and that the small
games in `insight-cases.js`, one idea each, get what they should (`--all` prints them).

## LiveExplain

    LiveExplain.explain(source, compiled, options)
    // compiled: { errors: [{line, text}], warnings: [{line, text}], state (may be null) }
    // options, all optional:
    //   compile(source)   gives the same as `compiled`. Needed to try corrections out; without it no `fix` is offered
    //   budget            real ms after which it stops, default 1000. Only a limit: the work itself is counted in moves
    //                     and compiles, so the answer is the same on a slow machine unless the limit cuts it off.
    //                     Most beginners' games take under 200 ms; give it 1500 to leave slow machines room
    //   debug: true       let errors through instead of leaving that part out
    // -> [{ line, kind, title, text, fix, confidence, related }] most likely cause first, 6 at most (options.most changes that); [] when nothing looks wrong
    // line is 1-based as the editor shows it. text is for someone who has never programmed.
    // confidence: 0 to 1. Below 0.5 is a doubt, not a finding: show it folded or not at all
    // related, when present: [{ line, text }] other lines that have to do with it

    fix, when present: { line, before, after, more }
    // after replaces the line `before`. It may hold several lines (newlines in it). '' leaves an empty line, null deletes the line
    // more, when present: [{ line, before, after }] further parts of the same correction, to be made together
    // All line numbers are those of the text as it is now, so make the changes from the bottom up

With `compile`, every correction was made and compiled before it is offered: it
must not bring new errors or warnings, must not make a level that could be won
unwinnable, and must make the complaint go away. A note whose correction fails that
comes without `fix` and without the advice in words, is trusted less, and may sink
below 0.5. Notes about things only the author can decide have no `fix` either. It
also reads comments, names and messages, and says so when a rule does something else.

It reads what notes, messages and titles promise (`readPromises`), plays small scenes to
see which promises fail, and looks for the smallest change that keeps them. A promise
that fails now and holds after the correction makes a note sure; a correction that breaks
another promise is dropped. The same slip on several lines gets one correction.

Time is counted as work done, not read off the clock, so the answer is the same on a slow
computer. The clock is only a brake, at 1.8 times the budget. Games with more than 200
rules only have the compiler's complaints explained.

Notes below 0.5 are guesses, meant to stay folded away: on working games they are often wrong.

`tools/live/check-explain.js` scores it: `--tuned` for the cases in
`tools/live/explain-cases`, `--alarms` for games with nothing wrong, `--part 3/10` for a
tenth of everything (about half a minute). It asks the real `worker.js`, run inside node by
`tools/live/worker-path.js`, and says when that answers differently from `explain.js` called
directly, or when a sentence has pieces of code in it.

## LiveHistory

    LiveHistory.align(before, after)      // the two texts side by side, or null when too much is different
    LiveHistory.without(parts, undone)    // the text there is now, with some of the changes undone
    LiveHistory.steps(job)                // a generator: the fewest changed lines that have to go back for it to work again
                                          // -> {changes: [{line, before, after}], tested, others} or null

`ui.js` remembers, only while the page is open, the last text of the game that compiled
and had answers, and for each level the last text it could be won in. When the game
stops compiling, or a level that could be won can't be any more, and nothing has been
typed for 2.5 s, the lines changed since are undone in a copy, one at a time and then in
smaller and smaller sets, for 4 s of work at most. The panel then says what worked
before, with Go to line, Put it back (one undo step, only those lines) and That's on
purpose. When the lines can't be put back cleanly it only shows them. Another game, or
one with under half its lines the same, starts afresh.

`node tools/live/check-history.js` tries it on small slips.

Remarks by `LiveExplain` on a game that runs are shown from a confidence of 0.5.

## Worker messages

`ui.js` decides what to work on and keeps every answer; a worker only does what
it is told, one thing at a time. Any message to it ends a search that is running.

To the worker:

    {type:'game', id, source, rules}               // read a game. It keeps the last 3 by id. rules: a hash of everything
                                                   // a level's answer depends on besides the level; it starts each level's key
    {type:'solve', id, key, ms, first, part, room, levelIndex | level}   // first: stop soon after an answer is found, without proving it the shortest.
                                                   // part: {index, of}, as LiveSolver takes it. It comes back in found, progress and result
                                                   // room: how many times the usual memory. Search for about ms. level: {width, height, objects}, for a board being
                                                   // painted. The same key again carries on where that search stopped
    {type:'insight', id, key, what, levelIndex | level, result}   // what: 'hints', 'shortcuts', 'why' (why it can't be won), 'explain' (what is wrong with
                                                   // the game), 'exercise' (how much of a course drill works) 'coach' (where to look in it: list is one object, or [] when it can't tell) or 'undo' (what broke it; `about` holds the job for `LiveHistory.steps`); key: any for these.
                                                   // budget: ms, for 'explain'
    {type:'stop'}

From it:

    {type:'ready', engine, canBuild, missing}      // canBuild: false when the page may not use new Function
    {type:'compiled', id, ok, errors, warnings, problem, unsupported, usesRandom, usesMouse, isRealtime,
     levels:[{index, lineNumber, width, height, message, title, section, key}]}   // message: true for a line that isn't a level
    {type:'progress', id, key, positions, ms}      // about four times a second during a search
    {type:'found', id, key, result}                // the first answer, as soon as there is one. The search goes on
    {type:'result', id, key, result, spent, finished, stopped}
    {type:'insight', id, key, what, list}          // list: [{text, cells, moves}]. stopped: true when it was cut short

The order of work: a first look at every level (the one being edited first), more
time for levels without an answer, then whether each answer is the shortest. The level
being edited is checked for shortcuts before other levels get more time; other levels
are checked last, once the typing has stopped for a while.

The level being edited, as long as it has no answer, is searched by all the workers at once, each
with its own part. The first answer shows; then only part 1 goes on, to prove it the shortest. With
one worker, or in the hidden frame, there are no parts.

`why` goes through every position of a level that can't be won, notes what never
moves and what is never reached, and says so. It says nothing unless it saw them all.
It leaves nothing out: every rule, every key. When it got through them all and none wins, its
answer has `proved: true` and the panel says "Can't be won". Otherwise (too many positions,
the mouse, luck, a clock, a checkpoint, another level) the verdict rests on the solver's reasoning, and the
panel says "Can't be won (seemingly)". If it finds a win after all, the answer has `won`,
a result that takes the place of the solver's. `check-impossible.js --certain` tests this.

## Where the worker runs

`ui.js` tries these in turn, and says so in the panel when none works:

1. an ordinary Worker from `worker.js`;
2. a Worker made from text (`LIVE_SOURCES`, when the page carries the files as text; see `tools/live/build-page.js`);
3. a hidden frame on the main thread, working 8 ms at a time. Chrome needs this one when `editor.html` is
   opened straight off a disk, where it refuses Workers.

A worker that is silent for too long (6 s searching, 12 s reading a game) is
replaced, and the level it was on is marked as given up. An explanation gets 3 s, so that
one that overruns holds nothing up.

`node tools/live/ui-test.js` checks the panel in a real browser. `--part panel|exercises|searching|history` does one part
of it, in a minute or two each.

## Course drills

A game whose title is exactly a drill's ("Drill 04: One-way tiles") gets an exercise check: the cases of
`drills/04-*/checks.json`, run on `engine.js` with the code of `drills/check.js`. After changing a drill
or its checker:

    node tools/live/build-exercises.js            // write exercises.js again
    node tools/live/build-exercises.js --check    // is it up to date, and does it agree with drills/check.js on every starter and answer

When all of the drill's own checks pass but one of the extra ones doesn't (`more`), the panel says "Nearly there" and shows it in
the same way. No total is given, as "6 of 7" sounds as if one thing were left. An exercise that comes without a win condition
(`noWin` in `compiled`) hears nothing about that. With `verbose_logging` on, the console with the rule trace gets half of the
room. While something fails, "Where should I look?" runs `LiveCoach.steps` in the worker, only when pressed. It
shows one step at a time (kind 'trace' has only the two hints: what the rules do, step by step): where, then why, then the change, which is only shown when it makes every check pass
(`all`), and only to read. `say` (lead, steps, marks) is drawn in place of `hints[0]` when it is there: the lead, the small boards
with the marked squares, then the steps. `afterKind` 'line' shows it as code; anything else is advice, shown as a sentence.
The explainer and the shortcut warnings say nothing about an exercise that compiles, so that there is one voice; about one that doesn't, the
explainer speaks as always. An exercise is only called done when none of its levels is proved unwinnable; while a level is
still looked at, the panel says so. A level without an answer, or a drill without a win condition, is no objection. Until the exercise is done, the level's own line is quiet and has no tick. `COACH = false` in `ui.js` puts both back as they were without the coach.

## Text tools

For working without a screen. Both refuse to open `drills/answers`.

    node tools/live/panel-text.js game.txt [--level N] [--hint K] [--press "Next"]   // what the panel and the notes beside the levels say
    node tools/live/play-text.js game.txt --level N --keys "rrdl"                     // the board after each key, from the real engine
