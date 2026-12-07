# The six-session course and the one-session workshop

Two ways in to making puzzle games, meant to work as a pair:

- **[The course](outline.md):** six weekly sessions of 90 minutes. Each adult
  student builds and shares a small game of their own, from pieces to rules
  to levels to a finished, exported file. The outline is a draft.
- **[The workshop](../workshop/README.md):** one free session of 60 to 90
  minutes for libraries and ward activities, bring your own laptop. People
  change a finished game (levels, word lists, rule switches) and write no
  code. It is the course's taster.

This page compares them, and lists what still needs deciding so a workshop
graduate can walk into the course without relearning anything.

## Side by side

| | Course | Workshop |
|---|---|---|
| Length | 6 × 90 minutes, weekly (or condensed to 5) | One session: 60 or 90 minutes, with a 45-minute cut |
| Audience | Adults, no coding experience | About 10 to adult; children with a grown-up; families in pairs |
| Group | Up to 12 | 4 to 20 per facilitator, plus a helper per extra 8 or so |
| Room | Computer lab preferred, or students' laptops | Students' laptops |
| Editor | puzzlescript.net | This fork's editor, from the [workshop page](../workshop/index.html) |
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

## Not lined up yet

These are decisions, not fixes; each has a recommendation.

**1. The two use different editors.** The course uses puzzlescript.net; the
workshop uses this fork's editor. The workshop games don't run on
puzzlescript.net as they stand: they switch rules on and off with `//`
comments, which only PuzzleScript Next understands (puzzlescript.net only
knows `( )` comments). Their palette tip uses this fork's palette names, and
the SOLVE button and PALETTES panel the workshop page mentions aren't on
puzzlescript.net either. A workshop graduate who opens puzzlescript.net at
the course would find the comment style different and some buttons missing.

- *Recommended:* run the course on this fork's editor too. Everything in the
  outline works there. The outline's Push or Pull demo, for one, compiles and
  is won both ways on this fork's engine (push in 3 moves, pull in 7;
  `node workshop/check.js` will check any game this way). The course also
  gains the [rule-writing drills](../drills/README.md), SOLVE for checking
  levels, and COPY FOR AI for help between sessions.
- *Or* keep puzzlescript.net for the course and rewrite the workshop games
  with `( )` comments. Switching on then means deleting a bracket at each end
  of the line, which is fiddlier for beginners, and the palette tip would
  need puzzlescript.net's own palette names.

**2. Saving advice.** The course tells students to copy their game text to a
file or export it, because browser storage can be lost. The workshop page
leads with SAVE (which keeps the game in the browser) and only gets to copying
and EXPORT at the end. For one session on your own laptop that's fine, but
the course's habit is the better one to start early. *Recommended:* keep both,
but say on the workshop page that SAVE is a safety net and copying or EXPORT
is how you keep it.

**3. Ages.** The workshop invites children from about 10 with a grown-up and
families; the course is for adults. *Decide* whether teenagers who enjoyed
the workshop can join the course, and say so on the workshop flyer either way.

**4. Session shape.** Every course session runs play, demo, build, "common
mistakes from the room", build, show. The workshop is a string of shorter
segments with no fix-it break. *Recommended:* borrow the course's fix-it break
for the 90-minute workshop: three minutes halfway through "Make three levels",
fixing on the projector a mistake you've seen twice.

**5. Handouts.** The course plans a rule cheat sheet, a level-design checklist
and a playtesting sheet. The last two exist in effect on the workshop page
(see above). The rule cheat sheet doesn't exist yet; the table in
[`drills/README.md`](../drills/README.md), one idea per drill, is a starting
point.

## What this repository already has for the course

| Course need | Here |
|---|---|
| A working example to poke at (session 1) | The three [workshop games](../workshop/games/): small, commented, and built to be changed. |
| Reading and writing rules (session 3) | [`drills/`](../drills/README.md): twelve rule-writing exercises with an engine-backed checker, from pushing a crate to a small game from a blank RULES section. The starters can be pasted into any editor; the checker needs Node. |
| Optional extras: `late`, `again` | Drill 05 (holes, `late`) and drill 10 (falling boulders, `again`, `stationary`). Ice Rink's sliding rules are a worked `again` example. |
| Level design (session 4) | The workshop's "What the switches do" tables: each switch, and which levels it breaks. A ready-made exercise in why rules and levels belong together. |
| Checking a student's levels can be won (sessions 4 to 5) | SOLVE in the editor, or `node workshop/check.js their-game.txt`, which searches every level and reports the shortest solution. |
| Exporting and sharing (session 6) | EXPORT in the editor; the front page's [Exporting and sharing a game](../index.html#export) section. |

Not here: the instructor-written tutorial games the outline mentions (the
rule-engine and the messages-and-level-flow tutorials).
