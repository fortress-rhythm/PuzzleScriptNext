// Plays random moves on the real PuzzleScript Next engine and records what
// happened, for tests/replay.c to repeat on the Playdate runtime.
// Trace: u32 count, then {op, board+state hash, sounds hash} per step. Ops: 0-4
// move, 5 tick, 6 undo, 7 restart, 8 close message, 9 next level after a win,
// 16+n jump to level n. Bit 16 marks a step on which the original engine itself
// crashed: it is repeated but not compared, and the next step is a jump.
'use strict';
const HOOKS = `
	var __n=0,__snd=[],__steps=[],__crash=[],__dead=false,__shown='';
	{ const load=loadLevelFromLevelDat; loadLevelFromLevelDat=function(s,l,seed,c){ if(seed==null) seed='s'+(++__n); return load(s,l,seed,c); }; }
	{ const show=showTempMessage; showTempMessage=function(m){ __shown=m; show(m); }; } // a cancelled turn clears messagetext, but its message stays on the screen
	playSound=function(seed){ __snd.push(__soundIds.indexOf(String(seed))); };
	function __hash(){ let h=0x811c9dc5|0; const mix=v=>{ h=Math.imul(h^v,0x01000193); h^=h>>>15; };
		mix(curLevelNo); mix((textMode?1:0)|(titleScreen?2:0)|(winning?4:0)|(againing?8:0));
		if(!titleScreen&&curLevel&&state.levels[curLevelNo].message===undefined){ mix(curLevel.width<<16|curLevel.height); for(const v of curLevel.objects) mix(v); }
		if(textMode&&!titleScreen&&state.levels[curLevelNo].message===undefined) mix(__textAt.get(__shown)|0);
		if(!titleScreen) mix(__textAt.get(statusText)|0);
		if(!titleScreen&&!textMode&&state.metadata.smoothscreen&&cameraPositionTarget){ mix(cameraPositionTarget.x); mix(cameraPositionTarget.y); }
		return h>>>0; }
	function __rec(op){ let s=7; for(const x of __snd) s=Math.imul(s^(x+1),0x01000193)|0; __snd=[]; __steps.push(op,__hash(),s>>>0); }
	// Loading a MESSAGE level that has no text throws in loadLevelFromLevelDat: the
	// original takes the empty string for "not a message" and then clones it as a map.
	// Only that known crash is let through; anything else still fails the game.
	function __do(op){
		try { __go(op); __rec(op); } catch(e) {
			const l=state.levels[curLevelNo]; if(!(l&&l.message===''&&/clone is not a function/.test(e.message))) throw e;
			__crash.push(curLevelNo); __snd=[]; __steps.push(op|0x10000,0,0); __dead=true; } }
	function __go(op){
		errorCount=0; errorStrings=[]; errorStringsOnly=[]; // it stops for good after 100 "looping lots" warnings: a limit for authors, not a rule of play
		if(op<=4) processInput(op); else if(op==5) processInput(-1); else if(op==6) DoUndo(false,true); else if(op==7) DoRestart();
		else if(op==8){ quittingMessageScreen=false; if(state.levels[curLevelNo].message) nextLevel(); else { messagetext="";textMode=false;titleScreen=false;titleMode=(curLevelNo>0||curlevelTarget!==null)?1:0;titleSelected=false;titleSelection=0;checkWin(); } }
		else if(op==9){ winning=false; nextLevel(); }
		else { againing=false;winning=false;messagetext="";statusText="";titleScreen=false;textMode=false;titleMode=0;linkStack=[];__dead=false;hasUsedCheckpoint=false;curlevelTarget=null;titleSelected=false; loadLevelFromState(state,op-16); } }
	function __settle(){ for(let k=0;k<60;k++){ if(titleScreen||__dead) return; if(winning) __do(9); else if(textMode) __do(8); else if(againing) __do(5); else return; } }
	function __play(moves,ms,seed,perLevel){
		const maps=[]; state.levels.forEach((l,i)=>{ if(l.objects) maps.push(i); }); if(!maps.length) return {moves:0,maps:0};
		let r=seed>>>0||1; const rnd=n=>{ r^=r<<13; r^=r>>>17; r^=r<<5; return (r>>>0)%n; };
		const acts='noaction' in state.metadata?4:5, t0=Date.now(); let done=0,lv=seed%maps.length,left=0,wins=0,hot=0;
		while(done<moves&&Date.now()-t0<ms){
			if(left<=0||titleScreen||__dead||curLevel.n_tiles===0){ __do(16+maps[lv++%maps.length]); left=perLevel; __settle(); continue; }
			const q=rnd(1000); left--;
			if(q<25){ __do(6); __settle(); continue; }
			if(q<30){ __do(7); __settle(); continue; }
			// runs of the same key get further into a level than pure noise
			const a=q<400&&hot<acts?hot:rnd(acts); hot=a; const w=__steps.length; __do(a); done++; __settle();
			for(let i=w;i<__steps.length;i+=3) if(__steps[i]==9) wins++;
		}
		return {moves:done,maps:maps.length,wins,crashes:__crash.length,crashLevels:[...new Set(__crash)].join(),ms:Date.now()-t0}; }
`;
function trace(ctx, soundIds, texts, { moves = 20000, ms = 1e9, seed = 1, perLevel = 120 } = {}) {
	ctx.__soundIds = soundIds; ctx.__textAt = new Map([['', 0], ...texts.filter(t => /^(message|status)/.test(t.id)).map(t => [t.text, t.at])]);
	ctx.run('unitTesting=false;muted=0;' + (ctx.__hooked ? '__steps=[];__n=0;__snd=[];__crash=[];__dead=false;' : HOOKS)); ctx.__hooked = true;
	ctx.run('backups=[];winning=false;againing=false;solvedSections=[];linkStack=[];gosubTarget=-1;curLevelNo=0;curlevelTarget=null;hasUsedCheckpoint=false;state.metadata=deepClone(state.default_metadata);state.levels.forEach(l=>{ if(l.input0===undefined) l.input0=l.input||null; l.input=l.input0; });');
	const info = ctx.run(`__play(${moves},${ms},${seed},${perLevel})`), s = ctx.__steps, b = Buffer.alloc(4 + s.length * 4);
	b.writeUInt32LE(s.length / 3, 0); for (let i = 0; i < s.length; i++) b.writeUInt32LE(s[i] >>> 0, 4 + i * 4);
	return { info, data: b };
}
module.exports = { trace };
