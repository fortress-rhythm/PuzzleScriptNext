# Make a puzzle game: a one-session workshop

A free, drop-in taster of 60 to 90 minutes. People bring their own laptops,
like at a library or a ward activity. Everyone gets a small, finished puzzle
game and changes it: new levels, different rules picked from a menu, their own
art. **Nobody writes code.** The session is about the designer's half of the
job: deciding what goes into a game and what each level asks of the player.

People who want to write rules of their own go on to the
[six-session course](../course/outline.md); this is the door into it.
[`course/README.md`](../course/README.md) compares the two session by session.

| | |
|---|---|
| **Participant page** | [`workshop/index.html`](index.html), published at `https://fortress-rhythm.github.io/PuzzleScriptNext/workshop/` once it is on `master`. Doubles as the printed handout. |
| **Games** | Three, in [`games/`](games/): Crate Yard (pushing), Ice Rink (sliding), Crumble (route planning). Original to this fork, MIT licensed like the rest of it. |
| **Who** | Anyone who can read the page and use a keyboard; families can share a laptop. 4 to 20 people per facilitator, plus a helper for every extra 8 or so. |
| **Bring** | A laptop with a keyboard and an up-to-date browser: Windows, Mac, Chromebook or Linux. Tablets and phones don't work: the game needs arrow keys and the editor needs typing. |
| **Install** | Nothing. No accounts. |
| **Editor** | This fork's (PuzzleScript Next), opened from the participant page. The games use its `//` comments, so they don't run on puzzlescript.net as they are: see [On puzzlescript.net](#on-puzzlescriptnet). |
| **They leave with** | A game they changed, exported as one HTML file they can play anywhere. |

## What it teaches

Four ideas, each said out loud in under a minute, at the point in the session
where people have just run into it:

1. **A level is a question.** Its solution is the answer. A good level asks
   one thing. *"What was level 2 of Crate Yard asking you?"* (Don't push a
   crate into a corner.)
2. **Rules decide what can happen; levels choose what does.** Switch on
   pulling in Crate Yard and level 2's corner stops being a trap. The level
   didn't change. The question did.
3. **Teach, twist, test.** Three levels per idea: one that shows it safely,
   one that uses it in an unexpected way, one that combines it with something
   else.
4. **Playtest with your mouth shut.** Where someone gets stuck without your
   help is what to fix. Explaining it to them only fixes it for them.

## How people change a game

Every game is built the same way, and the page explains it, so you only demo
it once:

- **Levels** are pictures made of letters at the bottom of the text; the
  LEGEND says which letter is which thing.
- **Lists** in the LEGEND say who can do what: `Pushable = Crate` becomes
  `Pushable = Crate or Boulder`. This is the "X can push Y" kind of rule
  change, made by editing a word list rather than a rule.
- **Switches** are whole rules, win conditions or settings, written out but
  switched off with `//`. Each is labelled `// SWITCH:` with a plain-English
  line saying what it does. Deleting the `//` switches it on. (Not
  <kbd>Ctrl</kbd>+<kbd>/</kbd>: in this editor that wraps the line in
  `( )` instead, which leaves it off.)

The other rules are visible, commented, and labelled "leave these alone".
Curious people will read them anyway, which is fine. That's the full course
calling.

## Before the day

- [ ] **Test the page on the venue's own network**, on a laptop that is on
      their guest wifi, not on your phone. Some filters block `github.io`.
      Open a game, press RUN, play a move.
- [ ] **Print the participant page**, one per laptop. The browser's Print
      lays it out as a handout (about two pages), with the web address at the
      top instead of buttons.
- [ ] **A projector or a big screen** for the demos. Without one, gather
      people round your laptop for the two short demos.
- [ ] **A backup for no internet:** put this repository on a USB stick
      (GitHub's *Code → Download ZIP*). Off a disk the editor still opens
      (`src/editor.html`), but it can't load a game from a link. Open the game
      from `workshop/games/` in any text editor, copy everything, paste it into
      the editor over what's there, and press RUN.
- [ ] **Play all three games yourself**, and switch on each switch once. The
      table in [What the switches do](#what-the-switches-do) says which levels
      each one breaks, which is where the best conversations start.
- [ ] Sticky notes in two colours for the playtest ("liked it" and "stuck
      here"), and name tags.
- [ ] Open the doors 15 minutes early. Getting twelve laptops onto wifi takes
      longer than any part of the session.

## The 60-minute session

Everyone uses **Crate Yard** in the 60-minute version: one game means you
demo once, neighbours can help each other, and levels can be swapped in the
playtest. Anyone who finishes early can open a second game.

| Time | Segment | Participants | You |
|---|---|---|---|
| before | **Get online** | Open the page, open Crate Yard. | Help with wifi. Point at the printed page. |
| 0:00 | **Hook** (5 min) | Watch, then call out answers. | Project level 2 of Crate Yard. *"How would you solve this? What happens if I push this crate down?"* Then: *"Today you're not players, you're designers. No code: you decide what goes in the game."* |
| 0:05 | **Play like a designer** (7 min) | Play levels 1 to 4. For each: what is this level teaching me? | After 5 minutes, ask for a few answers. **Idea 1:** a level is a question. |
| 0:12 | **Change one thing** (8 min) | Make one level harder by moving *one* thing, or adding one wall. RUN, play it. Is it harder, easier or impossible? | Demo first, on the projector: in level 1, move the target, press RUN, play it. Show <kbd>Ctrl</kbd>+click on a level, and the SOLVE button. |
| 0:20 | **Flip a switch** (12 min) | Pick one switch or list. Replay levels 1 to 6. Which broke? Which got too easy? | Demo: `Pullable = Crate`, then replay level 2. The corner isn't a trap any more. **Idea 2:** rules decide what can happen, levels choose what does. Take two or three "what broke?" reports from the room. |
| 0:32 | **Make three levels** (15 min) | Keep the switch on. Make three levels that need it: teach, twist, test. Put a `message` line before each. | **Idea 3:** teach, twist, test. Then walk the room. Ask "what's this level asking?", not "is it done?". |
| 0:47 | **Playtest swap** (10 min) | Everyone moves one seat to the left and plays the levels on that laptop. The designer watches and says nothing. Sticky notes: one "liked", one "stuck". Then 2 minutes back at your own laptop to fix one thing. | **Idea 4:** playtest with your mouth shut. Keep time; call the move back. |
| 0:57 | **Take it home** (3 min) | Copy the text into an email to yourself. Press EXPORT. | Say it plainly: SAVE was a safety net; the copied text *is* the game. Show EXPORT. Mention the full course, and where to find this page again. |

## The 90-minute session

The same arc with room to breathe, a choice of game, and a block for the
"You can also" cards on the page.

| Time | Segment | Notes |
|---|---|---|
| 0:00 | **Hook** (5 min) | As above. |
| 0:05 | **Play like a designer** (10 min) | Pick any of the three games. Play its levels; peek at one other game. **Idea 1.** |
| 0:15 | **Change one thing** (10 min) | As above, plus the SOLVE button. |
| 0:25 | **Flip a switch** (15 min) | Try two or three switches, one at a time. Share-out: "which switch broke the most levels, and why?" **Idea 2.** |
| 0:40 | **Make three levels** (20 min) | Teach, twist, test. **Idea 3.** At about 0:50, a **3-minute fix-it break**: everyone looks up, and you fix on the projector a mistake you've seen on two laptops (the usual ones are in [Common snags](#common-snags)). Ask before you show whose it was. |
| 1:00 | **Make it yours** (15 min) | Each person picks a "You can also" card from the page: draw sprites, try a palette, make sounds, title and story messages, paint levels with the mouse, try a second game. Demo one card in 1 minute (colour palette is the most striking), then let them choose. |
| 1:15 | **Playtest swap** (10 min) | Two rounds: move one seat, then two. **Idea 4.** |
| 1:25 | **Show and take home** (5 min) | Two or three volunteers project a level for the room to solve. Copy the text into an email; EXPORT. |

### If you have 45 minutes

Hook (3), play (5), flip a switch (10), make *one* level (15), one playtest
swap (7), take home (5). Skip "change one thing": the switch segment covers it.

## The "You can also" cards

Not everyone wants to design levels. Someone who would rather draw, or make
noises, isn't off-task: they're doing a different part of the same job. The
cards on the participant page are there so they can switch whenever they like.
A few notes for when you get asked:

- **Paint levels with the mouse.** <kbd>E</kbd> (or LEVEL EDITOR) while the
  game runs, click a thing in the strip at the top, click to place it. Press
  <kbd>E</kbd> again (or <kbd>P</kbd>) and the level is printed in the console
  under the game, in lower case. It only lasts if it's copied into LEVELS.
- **Draw sprites.** Each object is a 5×5 grid of digits under a line of
  colours. Named colours (`red`, `lightblue`) are easiest. The games use only
  named colours on purpose, so the next card works.
- **Change every colour at once.** `color_palette famicom` under `author`,
  or PALETTES to preview them all on the running game. The page suggests
  famicom because it is one of the fourteen palettes puzzlescript.net has
  too (the others there: `mastersystem`, `gameboycolour`, `amiga`,
  `arnecolors`, the default, `atari`, `pastel`, `ega`, `amstrad`,
  `proteus_mellow`, `proteus_rich`, `proteus_night`, `c64`, `whitingjp`).
  This fork's own palettes, listed in
  [`doc/palette-set.md`](../doc/palette-set.md), only work here.
- **Sounds.** The buttons under the game each make a new random sound and
  print its number; `Crate move 12345678` in SOUNDS uses it.
- **Story.** `title`, `author`, and `message` lines between levels.
- **Swap games.** Levels can move between games if the letters mean the same
  thing. `#`, `.` and `P` do in all three; `*` is a crate in Crate Yard and
  Ice Rink but a gem in Crumble.

## What the switches do

What each change does to the existing levels, measured by solving every level
with the change made (`node workshop/check.js --report`). "Shorter" and
"longer" are the shortest solutions, a rough measure of difficulty. This is
what you want people to notice in the "flip a switch" segment, and the
surprises are the best conversations: a rule that sounds like a help can make
a level harder, and the other way round.

### Crate Yard

| Change | What happens to the six levels |
|---|---|
| `Pushers = Player or Crate` | Crates push crates in a row. No level changes, because every one was built for one crate at a time. Prompt: "make a level that needs it." |
| `Pushable = Crate or Boulder` | Boulders move, but no level gets shorter: the boulders were never on the best route. Prompt: "make a level where moving a boulder is the trick." |
| `Pullable = Crate` | You can pull. A crate in a corner is no longer stuck, because you can drag it out. Levels 5 and 6 get 2 moves shorter, but **level 2 gets 2 moves longer**: stepping away from a crate now drags it along, so you have to walk round. |
| SWITCH crates smash if pushed into a wall | A crate pushed into a wall is gone, so one wrong push can make a level impossible. The shortest solutions don't change. |
| SWITCH a crate on a target is stuck there | Once placed, a crate can't move again, so the order you place them starts to matter. The shortest solutions don't change. |
| SWITCH you must also fill every hole | **Level 6 can't be won**: it has a hole you aren't meant to fill. The others are fine. |
| SWITCH you must also stand on a flag | **No level can be won**: none has a flag. The fix is to put an `F` in a level, which is exactly the lesson. |
| SWITCH no undo | Same levels, much harsher to play. Is that harder, or just more annoying? |

### Ice Rink

| Change | What happens to the six levels |
|---|---|
| `Slides = Player or Crate` | A pushed crate slides until it hits something. No level's shortest solution changes, but crates go a lot further when nudged. Prompt: "make a level where you slide a crate into place to stop on." |
| `Slippery = Ice or Background` | All floor is ice, so plain floor stops stopping you. Level 2 gets 1 move shorter; the rest are the same. |
| `Pushers = Player or Crate` | Crates shove crates. Changes nothing until crates slide too. |
| `Pushable = Nothing` | Crates are walls. **Level 4 can't be won**, because it needs a pushed crate. **Level 6 gets 5 moves shorter**: there the crate was in the way, not the answer. |
| SWITCH you can't push a crate while sliding | Level 4 gets 3 moves longer and level 6 gets 5 moves shorter, for the same reasons as above. |
| SWITCH a crate on a target is stuck there | Changes nothing until someone adds targets (`O`). |
| SWITCH also push every crate onto a target | No level has a target, so nothing changes until someone adds an `O`. |

### Crumble

| Change | What happens to the six levels |
|---|---|
| `Breaks = Cracked or Background` | Every floor falls away behind you, including the "safe" grey floor. **Level 2 can't be won**: its loop only works because the grey tile you start on is still there when you come back. Level 6 gets 2 moves longer; the rest are the same. |
| `Pushable = Boulder` | Boulders can be pushed, and a boulder pushed into a hole fills it. No level's shortest solution changes: the boulders were only ever in the way. Prompt: "make a level where a boulder is your bridge." |
| SWITCH you can jump over one hole | Holes stop being walls. Level 4, the one that starts with holes, gets 1 move shorter. Level 6 opens up so much the search gives up, though its usual solution still works. |
| SWITCH each gem mends all the holes | You can cross your own path again after each gem. Levels 1 to 5 keep the same shortest solution: they never needed you to cross your path. Level 6 opens up so much the search gives up, though its usual solution still works. A good "is this too generous?" conversation, and a prompt: "make a level that needs it." |
| SWITCH no undo | Same levels; one wrong step and you start again. |

## Common snags

| What they see | What happened |
|---|---|
| Red writing: `Key "X" not found` | A letter in a level isn't in the LEGEND. Add it to the LEGEND or use a letter that's there. Letters are not case sensitive, so `p` is the player too. |
| Red writing: `Unrecognised stuff in the prelude: "/"` | Only one of the two slashes of a switch was deleted. |
| Arrow keys scroll the page or type in the text | Click on the game first. |
| "My game's gone" | They reloaded the page or clicked the game's link again, which opens the original. If they pressed SAVE, it's in the drop-down next to SAVE. Then get them to copy the text into an email, so it can't happen twice. |
| Red writing on every `//` line, on puzzlescript.net | The game was pasted into puzzlescript.net, which only knows `( )` comments. See [On puzzlescript.net](#on-puzzlescriptnet). |
| A level's right-hand edge looks odd | Its rows aren't all the same length. The editor doesn't complain; it just fills in. |
| Two players move at once | There are two `P`s in the level. That's allowed, and it's a fun idea to keep. |
| On a Mac, <kbd>Ctrl</kbd>+click does nothing | It's <kbd>Cmd</kbd>+click there. |
| SOLVE asks "Use the solver?" | Say OK. It solves the level on screen and prints the moves in the console. On a big, open level it can take a long time; the STOP SOLVER link appears next to it. |

## On puzzlescript.net

The session is built for this fork's editor. If a venue or a participant
ends up on puzzlescript.net (the original editor) instead, nearly everything
on the participant page works the same: RUN, the arrow keys, undo and
restart, <kbd>Ctrl</kbd>+click on a level, SAVE and its drop-down, the level
editor (<kbd>E</kbd>, printed when it closes), the sound buttons, EXPORT and
DOCS. The page marks the rest, and has a box at the end saying the same
thing to participants. What differs:

| On this fork | On puzzlescript.net |
|---|---|
| `// note` is a comment, and the games use it for every switch and note. | Only `( note )` is a comment. A game with `//` lines shows red writing straight away, so the workshop games need converting first: every `// text` line becomes `( text )`. A switch is then off while its line is in brackets and on once *both* brackets are deleted, which is fiddlier: deleting one bracket comments out the rest of the file. |
| The participant page's buttons open a game. | Open the game's file from `workshop/games/`, copy all of it, and paste it into the editor. |
| SOLVE checks whether a level can be won. | No SOLVE. Use `node workshop/check.js their-game.txt` afterwards, or play it. |
| PALETTES previews every palette; this fork has extra palettes. | No PALETTES. `color_palette` with one of the fourteen built-in names (the page suggests `famicom`). |

An exported game carries its own engine, so it plays in any browser whichever
editor made it.

## Variations

- **Families and ward activities.** Pairs at one laptop work well: one
  drives, the other navigates, and they swap every level. A parent and child
  can be each other's playtester.
- **Drop-in, people arriving late.** Put the page on the big screen and let
  latecomers start at "Play like a designer" with a helper; they'll catch up
  at "Make three levels".
- **Not enough laptops.** Two or three to a laptop is fine; rotate the
  keyboard at each segment.
- **Someone wants to write their own rules.** Point them at the editor's
  DOCS for now, and at the full course. The commented rules in their game are
  a fine first thing to read.

## For maintainers

| File | What it is |
|---|---|
| `index.html` | The participant page and printed handout. Links open the editor with `../src/editor.html?url=../workshop/games/<name>.txt`, which needs the site to be served (GitHub Pages, or `npm start` locally); off disk the editor can't fetch the game. |
| `games/*.txt` | The three games. |
| `check.js` | Runs the games on the real engine, using the engine loader from `drills/check.js`. |
| `solutions.json` | A shortest solution to every level, written by `--record`. |

```bash
node workshop/check.js
```

checks that every game compiles, every level is won by its stored solution,
and every switch and list suggestion compiles on its own. CI runs it as
`npm run check:workshop`. After changing a level:

```bash
node workshop/check.js --record
```

searches for a fresh shortest solution to every level (Crumble's take a
minute or two: its state space is the set of broken tiles). To see what
every switch does to every level, which is where the tables above come from
(Crumble's part takes well over an hour; for one change, save a copy of the
game with that change made and check the copy, which is faster):

```bash
node workshop/check.js --report
```

To check a game a participant made, which has no stored solutions:

```bash
node workshop/check.js path/to/their-game.txt
```

When editing a game, keep the `// SWITCH:` and `// LIST: ... Try: X` markers:
`check.js` reads them to know what to test. A switch's line must stay a single
line, switched off with `//`. Keep the games to named colours so
`color_palette` works on them, and keep `Nothing` (an object that is never
placed) so a list can start empty. Apart from the `//` comments the games use
only features puzzlescript.net has too; keep it that way, so converting the
comments is all it takes to run them there.
