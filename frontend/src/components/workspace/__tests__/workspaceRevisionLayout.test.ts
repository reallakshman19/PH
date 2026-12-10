import { describe, expect, it } from 'vitest';
import type { PageNode } from '@/core/pages/types';
import { canRetainWorkspaceHost, sameWorkspacePageLayout, workspacePageSize, sameWorkspaceSpread } from '../workspaceRevisionLayout';
const page=(id:string,width=612,height=792,rotation:PageNode['rotation']=0):PageNode=>({pageId:id,documentKey:'doc',originalPageNumber:1,currentIndex:0,width,height,rotation});
const graph=(...pages:PageNode[])=>({pages});
describe('same-layout PDF revision continuity',()=>{
  it('keeps identical layout across new immutable page descriptors',()=>{
    expect(sameWorkspacePageLayout(graph(page('A'),page('B',800,1200,90)),graph(page('A'),page('B',800,1200,90)))).toBe(true);
  });
  it('never preserves a layout after physical page reorder or replacement',()=>{
    expect(sameWorkspacePageLayout(graph(page('A'),page('B')),graph(page('B'),page('A')))).toBe(false);
    expect(sameWorkspacePageLayout(graph(page('A')),graph(page('C')))).toBe(false);
  });
  it('detects page insertion, crop/size changes and rotation changes',()=>{
    const before=graph(page('A'));
    for(const after of [graph(page('A'),page('B')),graph(page('A',600)),graph(page('A',612,790)),graph(page('A',612,792,180))]) expect(sameWorkspacePageLayout(before,after)).toBe(false);
  });
  it('matches real PDF viewport dimensions for all supported rotations and zoom',()=>{
    for(const rotation of [0,90,180,270] as const) expect(workspacePageSize(page('A',612,792,rotation),1.25)).toEqual(rotation===90||rotation===270?{width:990,height:765}:{width:765,height:990});
  });
  it('does not invent geometry for missing or nonfinite dimensions',()=>{
    expect(workspacePageSize(null,1)).toBeUndefined();expect(workspacePageSize(page('A',NaN),1)).toBeUndefined();expect(workspacePageSize(page('A'),0)).toBeUndefined();
    expect(sameWorkspacePageLayout(null,graph(page('A')))).toBe(false);expect(sameWorkspacePageLayout(graph(),graph())).toBe(false);
  });
});

describe('two-page spread continuity',()=>{
  it('treats both physical pages of the same spread as one scroll surface',()=>{
    for(let first=2;first<=100;first+=2){
      expect(sameWorkspaceSpread(first,first+1)).toBe(true);
      expect(sameWorkspaceSpread(first+1,first)).toBe(true);
      expect(sameWorkspaceSpread(first-1,first)).toBe(false);
    }
  });
  it('does not retain cover, invalid or distinct spread positions',()=>{
    expect(sameWorkspaceSpread(1,1)).toBe(true);
    for(const [a,b] of [[1,2],[2,4],[0,1],[-1,-1],[1.5,1.5],[NaN,NaN]])expect(sameWorkspaceSpread(a,b)).toBe(false);
  });
});

describe('same-session structural scroll host',()=>{
  const before=graph(page('A'),page('B'),page('C'));
  it('retains the host for reorders, insertions, deletions and changed geometry without claiming equal layout',()=>{
    for(const next of [graph(page('C'),page('A'),page('B')),graph(page('A'),page('X'),page('B'),page('C')),
      graph(page('B'),page('C')),graph(page('A',400,500,90),page('B'),page('C'))]){
      expect(canRetainWorkspaceHost(before,next,1,1)).toBe(true);
      expect(sameWorkspacePageLayout(before,next)).toBe(false);
    }
  });
  it('does not carry the old file shell into a different session',()=>{
    expect(canRetainWorkspaceHost(before,before,1,2)).toBe(false);
    expect(canRetainWorkspaceHost(before,before,undefined,2)).toBe(false);
  });
  it('does not construct an invented layout from missing, invalid or duplicate page geometry',()=>{
    for(const next of [null,graph(),graph(page('A',NaN)),graph(page('A'),page('A'))])
      expect(canRetainWorkspaceHost(before,next,1,1)).toBe(false);
  });
});
