// The data file converter/emit.js writes. All fields are little-endian u32;
// offsets count words from the start of the file. NONE marks "absent".
#ifndef PSD_FORMAT_H
#define PSD_FORMAT_H
#include <stdint.h>
#define PSD_MAGIC 0x44505350u
#define PSD_VERSION 2u
#define NONE 0xffffffffu

typedef struct {
	uint32_t magic, version, words, strBytes;      // strings start at words*4
	uint32_t nObj, so, sm, nLayers;                // so/sm: words per cell of objects / movements
	uint32_t playerMask, layerMasks, objLayer;
	uint32_t early, late;                          // rulesets
	uint32_t rigidGroups, nRigid;
	uint32_t wins, nWins;                          // {kind, aggregate flags, mask1[so], mask2[so]}
	uint32_t events, moveSfx, cantSfx, makeSfx, killSfx;
	uint32_t levels, nLevels, sections, nSections, winLevel, links, nLinks;
	uint32_t text, sprites, cellW, cellH, groups, font, meta, hasRandom;
	uint32_t nSounds, sounds, bgWhite, paperWhite; // paperWhite: menus and borders are white
	            // sounds: {byte offset, byte length, rate}
	uint32_t afx, spriteW, spriteH;                // afx: per sound, 0 or {n, {function, nValues, values * 65536...}...}; sprite size before scaling
	uint32_t gameId;       // hash of what a saved board depends on: object names, layers and maps
	uint32_t inputs;       // moves the game plays itself on entering a level: {n, {level, count, ops...}...}
	uint32_t check;        // hash of the words; stays the last field, see usable() in engine.c
} PsdHeader;

// ruleset: {nGroups, groups, loopPoints, ends}; group: {random, nRules, rules}
// rule:    {dir | flags<<8 | rigid<<16 | nRows<<24, commands, line, rows...}
// row:     {nCells | nGaps<<8 | gap1<<16 | gap2<<24, filter, cells...}
// cell:    {nTerms | nAny<<8, replacement, {word,mask,value}..., {n,{word,mask}...}...}
// replacement: {nWords, nRandomObjs, nRandomDirs, hasLayerMask, {word,clear,set}..., objs..., layers..., layerMask[sm]}
// filter:  {n, {cellOffset|NONE, nBoards, boards...}...}
enum { RULE_ONCE = 1, RULE_REPLACES = 2, RULE_GLOBAL = 4 };
enum { C_CANCEL = 1, C_RESTART, C_WIN, C_AGAIN, C_UNDO, C_CHECKPOINT, C_QUIT, C_LINK, C_NOSAVE, C_MESSAGE, C_GOTO, C_STATUS, C_GOSUB, C_SFX, C_TWIDDLE, C_OTHER };
enum { M_NOUNDO, M_NORESTART, M_AGAIN, M_REALTIME, M_REPEAT, M_FLICK, M_ZOOM, M_SMOOTH, M_SMOOTH_BOUND, M_SMOOTH_SPEED, M_SMOOTH_FLICK,
	M_RUN_ON_START, M_REQUIRE_MOVE, M_NOACTION, M_NOREPEAT_ACTION, M_THROTTLE, M_LOCAL_RADIUS, M_ALLOW_UNDO_LEVEL, M_LEVEL_SELECT, M_SELECT_LOCK,
	M_UNLOCK_AHEAD, M_UNLOCK_ROLLOVER, M_CONTINUE_IS_SELECT, M_SKIP_TITLE, M_PAUSE, M_TWEEN, M_ANIMATE, M_ALIGN, M_STATUS_LINE, M_MIN_CELL, M_MOUSE,
	M_EASING, M_SNAP, M_TWIDDLE, M_MLEFT, M_MRIGHT, M_MDRAG, M_MRDRAG, M_MUP, M_MRUP, M_COUNT };
// M_MOUSE: 0 the game takes a mouse but keys play it, 1 it needs a cursor. M_MLEFT...: the object each one drops, or
enum { CLICK_LEFT = 0xfffffffeu, CLICK_RIGHT = 0xfffffffdu };
enum { AFX_SLIDE, AFX_ZOOM, AFX_FADE, AFX_TURN, AFX_EASE };
enum { E_TITLE, E_STARTGAME, E_CANCEL, E_ENDGAME, E_STARTLEVEL, E_UNDO, E_RESTART, E_ENDLEVEL, E_SHOWMESSAGE, E_CLOSEMESSAGE, E_SFX0 };
enum { T_TITLE, T_AUTHOR, T_CONTROLS, T_START, T_CONTINUE, T_NEWGAME, T_LEVELSELECT, T_NEXT, T_PAUSED, T_RESUME, T_REPLAY, T_TOSELECT, T_TOTITLE, T_SOLVED, T_RESTART };
#endif
