# PuzzleScript to Playdate

Turns a PuzzleScript or PuzzleScript Next game into a Playdate game that plays the same, with crank undo, saves and sound. You need Node, the PuzzleScript Next source, and, once only, the Playdate SDK.

## Make a game

    node converter/convert.js game.txt -o game.psd

    PLAYDATE_SDK_PATH=/path/to/PlaydateSDK sh build-playdate.sh     # once: builds the program all games share; needs arm-none-eabi-gcc
    node converter/package.js game.txt --id com.you.game --art game.art --words game.words --images launcher/ -o game.pdx.zip

Upload the zip at play.date under Sideload. For the Simulator, use `-o game.pdx` and add `--simulator build/pdx-runtime/pdex.so` on Linux.

`launcher/` holds your `card.png` (350x155), `icon.png` (32x32) and `launchImage.png` (400x240). `--warning` adds a content warning, and `--build` must go up with each release.

## Your art and words

Until you draw, sprites are stand-ins made from the colour ones. The Playdate store does not accept AI-made art, sound, music or text, and wants AI help with code to be declared. This converter's code was written with AI help.

An art file (`.` see-through, `0` black, `1` white):

    cell 20x20

    sprite player
    ....0000....
    (20 rows of 20)

A words file, one line each; `\n` starts a new line:

    title: My Game
    message 3: Look behind\nthe door.

The page in `web/` has tools to draw sprites, bring in a sprite sheet and edit the words, and it saves both files. Build it with `sh web/build.sh; node web/build-page.js id=game.txt ...`

## Controls

D-pad moves, A is action, B or turning the crank back undoes. Restart, level select and title are in the system menu. Games made for a mouse get a cursor when keys alone cannot play them (`--cursor on|off` decides it yourself).

## What does not carry over

Custom fonts, web pictures, sprites drawn by code, colours changed by rules, `mouse_obstacle` and `text_controls`. Undo steps are not kept after quitting; the board is. Boards too big to read follow the player.

## How it works

`converter/` runs the real PuzzleScript Next compiler and writes the compiled game as one data file. `runtime/engine.c` is that engine's rule machine in C, `runtime/ui.c` the screens, input and drawing, `runtime/main_playdate.c` the device, `runtime/main_web.c` the web page.

## Tests

    node tests/check.js --open --moves 20000    # same random moves in the original and here, boards compared after each
    node tests/saves.js; node tests/ui.js; node tests/art.js; node tests/page.js

`tests/holdout.txt` lists 30 example games that were kept back for one final test (`--holdout`). All 30 passed it on 30 December 2026, at commit ed777c2. They have been used now, so a later blind test needs new games.
