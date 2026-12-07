# The six-session course and the one-session workshop

Two ways in to making puzzle games, meant to work as a pair:

- **[The course](outline.md):** six weekly sessions of 90 minutes. Each adult
  student builds and shares a small game of their own, from pieces to rules
  to levels to a finished, exported file. The outline is a draft.
- **[The workshop](../workshop/README.md):** one free session of 60 to 90
  minutes for libraries and ward activities, bring your own laptop. People
  change a finished game (levels, word lists, rule switches) and write no
  code. It is the course's taster.

This page compares them, and records what was decided so a workshop
graduate can walk into the course without relearning anything.

## Side by side

| | Course | Workshop |
|---|---|---|
| Length | 6 × 90 minutes, weekly (or condensed to 5) | One session: 60 or 90 minutes, with a 45-minute cut |
| Audience | Adults, no coding experience | Anyone; families can share a laptop |
| Group | Up to 12 | 4 to 20 per facilitator, plus a helper per extra 8 or so |
| Room | Computer lab preferred, or students' laptops | Students' laptops |
| Editor | This fork's editor (the outline still says puzzlescript.net) | This fork's editor, from the [workshop page](../workshop/index.html) |
| Cost | Free to students; instructor paid | Free |
| Students start from | An example game, then their own | A finished game built to be changed |
| Rules | Read and write one-line rules (session 3) | Chosen, not written: switches and word lists |
| They leave with | Their own finished game, shared by link or file | A changed game, exported as a file |

## The workshop is the course turned upside down

The course builds from the bottom up: pieces, then rules, then levels, then
playtesting and polish. The workshop starts from a finished game and works
from the top down: levels first, rules as a menu of choices. That is why it
fits in an hour, and it is also the pitch for the course: *in the workshop
you chose rules from a list; in the course you write them.*

| Course session | In the workshop |
|---|---|
| 1. Play and poke | **Covered.** "Play like a designer" and "Change one thing". Changing colours and sprites is a "You can also" card. |
| 2. Pieces: objects, legend, layers | **Only a glimpse.** People read the LEGEND to draw levels and can redraw sprites, but nobody adds an object or touches the layers. |
| 3. Rules | **Previewed, not taught.** Switches are whole rules switched on and off; lists are the "X can push Y" kind of rule written as a word list. The workshop's pull demo (`Pullable = Crate`) is the course's "One rule, a new game" sample with the rule edit replaced by a list edit. |
| 4. Level design | **The heart of it.** One idea per level; teach, twist, test; `message` lines; win conditions as switches. |
| 5. Playtesting and revising | **Covered, shorter.** One seat-swap round of silent playtesting (two in the 90-minute version) and a two-minute fix. |
| 6. Polish and sharing | **The take-home part.** EXPORT and copying the text; titles and messages as a "You can also" card; a short show in the 90-minute version. |

So the workshop is roughly sessions 1, 4 and 5 in miniature, with session 3
glimpsed. Someone who did the workshop arrives at the course already able to
read a game file, draw levels and run a playtest, and with a reason to come:
writing the rules they only got to pick from.

The two also teach level design the same way. The course's planned
level-design checklist (one idea per level, teach before testing) and
playtesting sheet are the workshop page's "Make levels people enjoy" list and
its seat-swap instructions, so one set of wording can serve both.

## Decided

**Editor: this fork's, for both.** The workshop games switch rules on and off
with `//` comments, which only PuzzleScript Next understands, and the
workshop page uses SOLVE and PALETTES, which puzzlescript.net doesn't have.
Rather than rewrite the games for the original editor, both the workshop and
the course run on this fork, and every handout marks where puzzlescript.net
differs, so anyone who uses it at home isn't caught out:

- the participant page ends with a "Using puzzlescript.net instead?" box, and
  tags SOLVE and PALETTES "this editor only";
- the facilitator guide has an [On puzzlescript.net](../workshop/README.md#on-puzzlescriptnet)
  section, including how to convert a game's comments;
- the palette tip uses `famicom`, which both editors have;
- the [cheat sheet](cheat-sheet.html) teaches `( )` comments first, since
  they work everywhere, then `//`.

Apart from their `//` comments, the workshop games use only features
puzzlescript.net has. That was checked by reading its source; they haven't
been run on its engine. The outline still names puzzlescript.net and needs
that line changing. Everything else in it works on this fork: its Push or Pull
demo, for one, compiles and is won both ways here (push in 3 moves, pull in
7). The course also gains the [rule-writing drills](../drills/README.md),
SOLVE for checking levels, and COPY FOR AI for help between sessions.

**Saving.** Both say the same thing now: SAVE (browser storage) is a safety
net; copying the game's text somewhere, or EXPORT, is how you keep it. The
workshop page says it in "Find your way around" and again in step 6, and the
games' own instructions say it too.

**Ages.** Not specified, for either.

**Fix-it break.** The 90-minute workshop borrows the course's "common
mistakes from the room": three minutes halfway through "Make three levels",
fixing on the projector a mistake seen on two laptops.

**Handouts.** The level-design checklist and playtesting sheet are the
workshop page's, as above. The rule cheat sheet is
[`cheat-sheet.html`](cheat-sheet.html): how to read a rule, fourteen recipes,
the order rules run in, win conditions, prelude settings, comments, and what
the common red-writing errors mean. It prints on two pages, and every recipe
and error message on it was checked on this fork's engine.

## What this repository already has for the course

| Course need | Here |
|---|---|
| A working example to poke at (session 1) | The three [workshop games](../workshop/games/): small, commented, and built to be changed. |
| Reading and writing rules (session 3) | [`drills/`](../drills/README.md): twelve rule-writing exercises with an engine-backed checker, from pushing a crate to a small game from a blank RULES section. The starters can be pasted into any editor; the checker needs Node. |
| A rule cheat sheet (session 3 on) | [`cheat-sheet.html`](cheat-sheet.html). |
| Optional extras: `late`, `again` | Drill 05 (holes, `late`) and drill 10 (falling boulders, `again`, `stationary`). Ice Rink's sliding rules are a worked `again` example. |
| Level design (session 4) | The workshop's "What the switches do" tables: each switch, and which levels it breaks. A ready-made exercise in why rules and levels belong together. |
| Checking a student's levels can be won (sessions 4 to 5) | SOLVE in the editor, or `node workshop/check.js their-game.txt`, which searches every level and reports the shortest solution. |
| Exporting and sharing (session 6) | EXPORT in the editor; the front page's [Exporting and sharing a game](../index.html#export) section. |

Not here: the instructor-written tutorial games the outline mentions (the
rule-engine and the messages-and-level-flow tutorials).
