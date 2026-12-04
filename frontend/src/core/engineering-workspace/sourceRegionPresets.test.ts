import { describe,expect,it } from 'vitest';
import { applyRegionPreset, BUILTIN_REGION_PRESETS, captureRegionPresetSettings, deleteRegionPreset, loadRegionPresets,
  REGION_PRESET_STORAGE_KEY, saveRegionPreset } from './sourceRegionPresets';
import type { SourceRegion } from './sourceRegions';

const region:SourceRegion={id:'region-12345678-1234-1234-1234-123456789abc',name:'Private drawing A',pageNumber:139,
  rect:{x:2,y:10,width:90,height:80},view:'plan',scale:'scaled',lines:'paired-outlines',ocrProfile:'ruled-table'};
const id='region-preset-12345678-1234-1234-1234-123456789abc';
function storage(){
  const items=new Map<string,string>();
  return {getItem:(key:string)=>items.get(key)??null,setItem:(key:string,value:string)=>{items.set(key,value);}};
}

describe('source region presets',()=>{
  it('changes only the settings owned by a built-in preset',()=>{
    const ocr=applyRegionPreset(region,BUILTIN_REGION_PRESETS.find(x=>x.id==='builtin-contrast')!);
    expect(ocr).toEqual({...region,ocrProfile:'low-contrast'});
    const drawing=applyRegionPreset(region,BUILTIN_REGION_PRESETS.find(x=>x.id==='builtin-nts')!);
    expect(drawing).toEqual({...region,view:'plan',scale:'nts',lines:'centerline'});
  });
  it('copies settings, never source identity or region geometry, through browser storage',()=>{
    const local=storage();
    const settings={...captureRegionPresetSettings(region),rect:region.rect,calibration:{approval:'not copied'},approvedJoin:'not copied'};
    const preset=saveRegionPreset(local,id,'  Reuse  my settings ',settings);
    expect(preset.name).toBe('Reuse my settings');
    expect(loadRegionPresets(local)).toEqual([preset]);
    expect(preset.settings).toEqual({view:'plan',scale:'scaled',lines:'paired-outlines',ocrProfile:'ruled-table'});
    expect(local.getItem(REGION_PRESET_STORAGE_KEY)).not.toMatch(/Private drawing|139|calibration|approvedJoin|rect/);
    const target={...region,id:'other',pageNumber:2,rect:{...region.rect,x:8}};
    const tampered={...preset,settings:{...preset.settings,rect:region.rect}};
    expect(applyRegionPreset(target,tampered)).toEqual(target);
    deleteRegionPreset(local,preset.id);expect(loadRegionPresets(local)).toEqual([]);
  });
  it('round trips the cleanup override and restores the automatic choice from a built-in OCR preset',()=>{
    const local=storage();
    const equation:SourceRegion={...region,ocrProfile:'equation',imageCleanup:'none'};
    const saved=saveRegionPreset(local,id,'Symbols',captureRegionPresetSettings(equation));
    expect(loadRegionPresets(local)).toEqual([saved]);
    expect(applyRegionPreset(region,saved)).toEqual(equation);
    expect(applyRegionPreset(equation,BUILTIN_REGION_PRESETS.find(x=>x.id==='builtin-table')!)).toEqual(region);
  });
  it('does not replace duplicates or silently overwrite a corrupt preset store',()=>{
    const local=storage(), settings=captureRegionPresetSettings(region);
    expect(()=>saveRegionPreset(local,id,'Low-contrast text',settings)).toThrow(/already/);
    saveRegionPreset(local,id,'My notes',settings);
    expect(()=>saveRegionPreset(local,'region-preset-22345678-1234-1234-1234-123456789abc','my   NOTES',settings)).toThrow(/already/);
    local.setItem(REGION_PRESET_STORAGE_KEY,'not json');
    expect(()=>saveRegionPreset(local,id,'Another preset',settings)).toThrow();
    expect(local.getItem(REGION_PRESET_STORAGE_KEY)).toBe('not json');
  });
});
