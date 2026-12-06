import {describe,it,expect} from 'vitest';
import {boundGroupTranslation,translateCalloutLeaderData} from './geometryTransform';

describe('rigid group translation',()=>{
  it('limits the entire group by its furthest rectangle and leader without distortion',()=>{
    const items=[{rect:{x:10,y:20,width:30,height:40},data:{anchor:{x:5,y:10},leaders:[
      {id:'branch',anchor:{x:90,y:94},knee:{x:80,y:80}},
    ]}},{rect:{x:60,y:70,width:20,height:20}}];
    expect(boundGroupTranslation(items,30,30,100,100)).toEqual({x:10,y:6});
    expect(boundGroupTranslation(items,-30,-30,100,100)).toEqual({x:-5,y:-10});
    const translated=translateCalloutLeaderData(items[0].data!,10,6);
    expect(translated.leaders?.[0]).toEqual({id:'branch',anchor:{x:100,y:100},knee:{x:90,y:86}});
    expect(items[0].data?.leaders?.[0].anchor).toEqual({x:90,y:94});
  });
  it('does not resize or move an oversized group merely because it is outside the page',()=>{
    const items=[{rect:{x:-10,y:10,width:120,height:30}}];
    expect(boundGroupTranslation(items,10,5,100,100)).toEqual({x:0,y:5});
    expect(boundGroupTranslation(items,-10,-5,100,100)).toEqual({x:0,y:-5});
  });
});
