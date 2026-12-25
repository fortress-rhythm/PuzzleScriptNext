// Does a game that takes a mouse need one? Tried on the real engine: in its
// first levels, do the keys change anything besides where the player stands?
'use strict';
const usesMouse = md => ['mouse_left', 'mouse_right', 'mouse_up', 'mouse_drag'].some(k => k in md) || !!md.mouse_clicks;
function keysPlay(ctx, state) { // ctx is thrown away afterwards
	ctx.__state = state;
	return ctx.run(`(function(){
		unitTesting=false; muted=1; playSound=function(){}; backups=[]; winning=false; againing=false; solvedSections=[]; linkStack=[];
		const tries=state.levels.map((l,i)=>i).filter(i=>state.levels[i].objects).slice(0,6), pm=state.playerMask.data;
		const settle=()=>{ for(let n=0;againing&&n<50;n++) processInput(-1); };
		const run=(i,keys)=>{ winning=againing=textMode=titleScreen=false; messagetext=''; loadLevelFromState(state,i,'s'); settle(); RandomGen=new RNG('t');
			for(const k of keys){ processInput(k); settle(); if(winning||textMode||curLevelNo!=i) break; }
			return winning+' '+textMode+' '+curLevelNo+' '+Array.from(curLevel.objects,(v,j)=>v&~pm[j%STRIDE_OBJ]).join(); };
		const n='noaction' in state.metadata?4:5, walks=[[0],[1],[2],[3],[4],[1,1,1,1,1,1],[3,3,3,3,3,3],[0,0,0,0,0,0],[2,2,2,2,2,2],[0,1,2,3,4,3,2,1]].map(w=>w.filter(k=>k<n));
		return tries.some(i=>walks.some(w=>run(i,w)!=run(i,w.map(()=>-1))));
	})()`);
}
module.exports = { usesMouse, keysPlay };
