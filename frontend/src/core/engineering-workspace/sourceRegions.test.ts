import { describe, expect, it } from 'vitest';
import { parseEngineeringProject } from './projectCodec';
import { fitsSourcePage, parseSourceRegion, rectFromDrag, type SourceRegion } from './sourceRegions';

const region: SourceRegion = { id:'region-12345678-1234-1234-1234-123456789abc', pageNumber:2, name:'Piping',
  rect:{x:20,y:25,width:100,height:50}, view:'plan',scale:'nts',lines:'centerline' };
const sha='sha256:'+ 'a'.repeat(64);
const empty={version:1,sourcePdfSha256:sha,objects:[],calibrations:{}};

describe('source regions are bounded, explicit workspace data', ()=>{
  it('canonicalizes reverse drags and refuses an out-of-page rectangle',()=>{
    expect(rectFromDrag({x:120,y:75},{x:20,y:25})).toEqual(region.rect);
    expect(fitsSourcePage(region.rect,120,75)).toBe(true);
    expect(fitsSourcePage(region.rect,119,75)).toBe(false);
  });
  it('rejects malformed rectangles, empty names, and unrecognized routing hints',()=>{
    expect(()=>parseSourceRegion({...region,name:'  '})).toThrow();
    expect(()=>parseSourceRegion({...region,rect:{...region.rect,width:Infinity}})).toThrow();
    expect(()=>parseSourceRegion({...region,scale:'implicit-1:100'})).toThrow();
  });
  it('preserves an equation cleanup on only its saved rectangle',()=>{
    const equation:SourceRegion={...region,ocrProfile:'equation',imageCleanup:'none'};
    const neighbor:SourceRegion={...region,id:'region-22345678-1234-1234-1234-123456789abc',ocrProfile:'low-contrast'};
    expect(parseEngineeringProject({...empty,regions:[equation,neighbor]},sha).regions).toEqual([equation,neighbor]);
    expect(()=>parseSourceRegion({...equation,imageCleanup:'unknown'})).toThrow(/image cleanup/i);
  });
  it('keeps older engineering projects readable and refuses duplicate IDs and mismatched sources',()=>{
    expect(parseEngineeringProject(empty,sha)).toEqual(empty);
    expect(parseEngineeringProject({...empty,regions:[region]},sha).regions).toEqual([region]);
    expect(()=>parseEngineeringProject({...empty,regions:[region,region]},sha)).toThrow(/duplicate/i);
    expect(()=>parseEngineeringProject({...empty,regions:[region]},'sha256:'+'b'.repeat(64))).toThrow(/match/i);
  });
});
