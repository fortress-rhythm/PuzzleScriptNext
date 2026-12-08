# Make Your Own Puzzle Game in Your Browser — Course Outline

Nov 6, 2026 · @Gail

## Course overview

A six-week, hands-on course where each adult student builds and shares one small puzzle game in PuzzleScript, a free browser tool.

**Description.** Learn how puzzle games work by making one. PuzzleScript is a free, browser-based tool where a whole game fits on one page of plain text. Each week adds one layer: pieces, rules, levels, playtesting, polish. No programming experience needed. You leave with a finished, playable game you can share with a link or a single file.

| Item | Plan |
| --- | --- |
| Format | 6 sessions × 90 minutes, weekly (can condense to 5) |
| Audience | Adults, no coding experience needed; comfortable typing and using a browser |
| Class size | Up to 12, so everyone gets help while debugging |
| Room | Computer lab preferred; otherwise a general classroom with students bringing laptops |
| Software | The PuzzleScript Next editor at fortress-rhythm.github.io/PuzzleScriptNext, in any modern browser; nothing to install |
| Fees | None |
| Instructor | Paid |

## Six-session outline

Every session ends with a playable game, so students always have something working to build on.

| Session | Topic | Students practice | They leave with |
| --- | --- | --- | --- |
| 1 | Play and poke | Playing short puzzle games; opening the editor; changing colours, sprites and a level in a working example | A modified example game |
| 2 | Pieces: objects, legend, layers | Drawing their own sprites; deciding what can share a square | Their own game's cast of pieces |
| 3 | Rules | Reading and writing one-line rules ("when the player moves into a crate, the crate moves too"); changing one rule to make a new mechanic | One original mechanic |
| 4 | Level design | One idea per level; a first level that teaches, then rising difficulty; win conditions and messages | 3–5 levels |
| 5 | Playtesting and revising | Swapping seats and watching someone play silently; fixing what confused them | A revised game |
| 6 | Polish and sharing | Title, messages between levels, exporting a standalone file; short showcase | A finished game to share |

Optional extras for fast students: timed animation (`again`), rules that run after movement (`late`), and mouse input.

## Timeline of a typical session

About an hour of every session is hands-on building, split into two rounds around a short fix-it lesson.

| Minutes | Activity |
| --- | --- |
| 0–10 | Play one short puzzle game together on the projector |
| 10–25 | Live demo of the day's idea in the editor |
| 25–55 | Build round 1; instructor circulates and helps debug |
| 55–65 | Common mistakes from the room, fixed on the projector |
| 65–85 | Build round 2 |
| 85–90 | Save work; one or two students show their game |

Students save by copying their game text to a file or exporting it, since browser storage can be lost. Students may email their game text for feedback between sessions.

## Materials and resources

Everything students use is free and runs in the browser; no material fee is needed.

- **Tool:** [PuzzleScript Next](https://fortress-rhythm.github.io/PuzzleScriptNext/), with its built-in example games and documentation, SOLVE for checking that a level can be won, and COPY FOR AI for help between sessions. The handouts mark where the original editor at puzzlescript.net differs, for students who use it at home.
- **Handouts:** a [rule cheat sheet](cheat-sheet.html); a level-design checklist (one idea per level, teach before testing); a playtesting sheet.
- **Instructor-written tutorial games:** a rule-engine tutorial (turn order, rule loops, direction keywords, collision layers, `again`, `late`) and a messages and level-flow tutorial, both runnable in the editor. Used in sessions 3–6 and as take-home reference.
- **Instructor reference only:** a personal library of PuzzleScriptNext technique examples, used for answering advanced questions, not handed out.
- **Recommended reading:** Boris the Brave's [explainer on PuzzleScript rules](https://www.boristhebrave.com/2024/06/10/puzzlescript-rules/).

## 2-minute sample teaching: "One rule, a new game"

Changing a single line turns a push puzzle into a pull puzzle, which shows the course's core idea: rules make the game.

| Time | Say or do |
| --- | --- |
| 0:00–0:20 | Project the game below, already running. "This is a complete puzzle game, about 50 lines of plain text." Push the crate onto the yellow target. |
| 0:20–0:50 | Point to the rule line and read it in English: "When the player moves toward a crate, the crate moves the same way." |
| 0:50–1:30 | Ask: "What if crates were sticky instead?" Change the rule to the pull version, run it, and ask a volunteer to solve it. |
| 1:30–2:00 | "One line changed, and it's a new game. The course teaches that language, then how to design levels that teach the player." |

**Rule swap:**

```
Push:  [ > Player | Crate ] -> [ > Player | > Crate ]
Pull:  [ < Player | Crate ] -> [ < Player | < Crate ]
```

**Demo game** (paste into the editor; both versions compile and are winnable):

```
title Push or Pull

========
OBJECTS
========

Background
lightgreen

Wall
brown

Player
blue

Crate
orange

Target
yellow

=======
LEGEND
=======

. = Background
# = Wall
P = Player
* = Crate
O = Target

=======
SOUNDS
=======

================
COLLISIONLAYERS
================

Background
Target
Player, Wall, Crate

======
RULES
======

[ > Player | Crate ] -> [ > Player | > Crate ]

==============
WINCONDITIONS
==============

All Crate on Target

=======
LEVELS
=======

##########
#........#
#.P*..O..#
#........#
##########
```

Backup if the room has no internet: export the push and pull versions as standalone HTML files beforehand and bring them on a USB drive.
