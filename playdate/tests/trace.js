// Plays random moves on the real PuzzleScript Next engine and records what
// happened, for tests/replay.c to repeat on the Playdate runtime.
// Trace: u32 count, then {op, board+state hash, sounds hash} per step. Ops: 0-4
// move, 5 tick, 6 undo, 7 restart, 8 close message, 9 next level after a win,
// 16+n jump to level n.
'use strict';
const HOOKS = `
	var __n=0,__snd=[],__steps=[];
	{ const load=loadLevelFromLevelDat; loadLevelFromLevelDat=function(s,l,seed,c){ if(seed==null) seed='s'+(++__n); return load(s,l,seed,c); }; }
	playSound=function(seed){ __snd.push(__soundIds.indexOf(String(seed))); };
	function __hash(){ let h=0x811c9dc5|0; const mix=v=>{ h=Math.imul(h^v,0x01000193); h^=h>>>15; };
		mix(curLevelNo); mix((textMode?1:0)|(titleScreen?2:0)|(winning?4:0)|(againing?8:0));
		if(!titleScreen&&curLevel&&state.levels[curLevelNo].message===undefined){ mix(curLevel.width<<16|curLevel.height); for(const v of curLevel.objects) mix(v); }
		return h>>>0; }
	function __rec(op){ let s=7; for(const x of __snd) s=Math.imul(s^(x+1),0x01000193)|0; __snd=[]; __steps.push(op,__hash(),s>>>0); }
	function __do(op){
		if(op<=4) processInput(op); else if(op==5) processInput(-1); else if(op==6) DoUndo(false,true); else if(op==7) DoRestart();
		else if(op==8){ quittingMessageScreen=false; if(state.levels[curLevelNo].message) nextLevel(); else { messagetext="";textMode=false;titleScreen=false;titleMode=(curLevelNo>0||curlevelTarget!==null)?1:0;titleSelected=false;titleSelection=0;checkWin(); } }
		else if(op==9){ winning=false; nextLevel(); }
		else { againing=false;winning=false;messagetext="";statusText="";titleScreen=false;textMode=false;titleMode=0;linkStack=[];hasUsedCheckpoint=false;curlevelTarget=null;titleSelected=false; loadLevelFromState(state,op-16); }
		__rec(op); }
	function __settle(){ for(let k=0;k<60;k++){ if(titleScreen) return; if(winning) __do(9); else if(textMode) __do(8); else if(againing) __do(5); else return; } }
	function __play(moves,ms,seed,perLevel){
		const maps=[]; state.levels.forEach((l,i)=>{ if(l.objects) maps.push(i); }); if(!maps.length) return {moves:0,maps:0};
		let r=seed>>>0||1; const rnd=n=>{ r^=r<<13; r^=r>>>17; r^=r<<5; return (r>>>0)%n; };
		const acts='noaction' in state.metadata?4:5, t0=Date.now(); let done=0,lv=seed%maps.length,left=0,wins=0,hot=0;
		while(done<moves&&Date.now()-t0<ms){
			if(left<=0||titleScreen||curLevel.n_tiles===0){ __do(16+maps[lv++%maps.length]); left=perLevel; __settle(); continue; }
			const q=rnd(1000); left--;
			if(q<25){ __do(6); __settle(); continue; }
			if(q<30){ __do(7); __settle(); continue; }
			// runs of the same key get further into a level than pure noise
			const a=q<400&&hot<acts?hot:rnd(acts); hot=a; const w=__steps.length; __do(a); done++; __settle();
			for(let i=w;i<__steps.length;i+=3) if(__steps[i]==9) wins++;
		}
		return {moves:done,maps:maps.length,wins,ms:Date.now()-t0}; }
`;
function trace(ctx, soundIds, { moves = 20000, ms = 1e9, seed = 1, perLevel = 120 } = {}) {
	ctx.__soundIds = soundIds;
	ctx.run('unitTesting=false;muted=0;' + (ctx.__hooked ? '__steps=[];__n=0;__snd=[];' : HOOKS)); ctx.__hooked = true;
	ctx.run('backups=[];winning=false;againing=false;solvedSections=[];linkStack=[];gosubTarget=-1;curLevelNo=0;curlevelTarget=null;hasUsedCheckpoint=false;state.metadata=deepClone(state.default_metadata);');
	const info = ctx.run(`__play(${moves},${ms},${seed},${perLevel})`), s = ctx.__steps, b = Buffer.alloc(4 + s.length * 4);
	b.writeUInt32LE(s.length / 3, 0); for (let i = 0; i < s.length; i++) b.writeUInt32LE(s[i] >>> 0, 4 + i * 4);
	return { info, data: b };
}
module.exports = { trace };
