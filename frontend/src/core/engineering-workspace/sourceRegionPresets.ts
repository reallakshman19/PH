import { isOcrRegionImageCleanup } from '@/core/ocr/ocrRegionModel';
import {
  REGION_LINES, REGION_OCR_PROFILES, REGION_SCALES, REGION_VIEWS,
  sanitizeRegionRecognition, type RegionRecognition, type SourceRegion,
} from './sourceRegions';

export type PresetRecognitionSettings = Omit<RegionRecognition, 'groupId' | 'relatedRegionIds' | 'parentRegionId' | 'symbolTemplate'>;
type RegionPresetFields=Pick<SourceRegion,'view'|'scale'|'lines'|'ocrProfile'|'imageCleanup'|'recognition'>;
export type PresetSettings=Required<Pick<RegionPresetFields,'view'|'scale'|'lines'|'ocrProfile'>>
  & Pick<RegionPresetFields,'imageCleanup'>
  & { recognition?: PresetRecognitionSettings };
export type SourceRegionPreset={ id:string; name:string; settings:PresetSettings };
export type RegionPresetOption={ id:string; name:string; settings:Partial<PresetSettings> };
export const REGION_PRESET_STORAGE_KEY='pdfhub.source-region-presets.v1';
export const MAX_REGION_PRESETS=24;

export const BUILTIN_REGION_PRESETS:readonly RegionPresetOption[]=[
  {id:'builtin-nts',name:'NTS centerlines',settings:{view:'plan',scale:'nts',lines:'centerline'}},
  {id:'builtin-scaled',name:'Scaled plan',settings:{view:'plan',scale:'scaled',lines:'unknown'}},
  {id:'builtin-piping-iso',name:'Piping isometric',settings:{view:'isometric',scale:'nts',lines:'unknown',recognition:{purpose:'piping',discipline:'piping',representation:'auto',scaleBasis:'nts',targets:['pipe-routes','fittings','dimensions','coordinates']}}},
  {id:'builtin-pid',name:'P&ID / PEFS schematic',settings:{view:'schematic',scale:'nts',lines:'centerline',recognition:{purpose:'schematic',discipline:'process',representation:'centerline',scaleBasis:'nts',targets:['process-links','signal-links','equipment','instruments','off-page-connectors']}}},
  {id:'builtin-clean',name:'Clean text',settings:{ocrProfile:'clean-text'}},
  {id:'builtin-contrast',name:'Low-contrast text',settings:{ocrProfile:'low-contrast'}},
  {id:'builtin-table',name:'Ruled table',settings:{ocrProfile:'ruled-table'}},
  {id:'builtin-equation',name:'Equation',settings:{ocrProfile:'equation'}},
];

const record=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);
const member=<T extends string>(values:readonly T[],value:unknown):value is T=>values.some(item=>item===value);
const normalizeName=(name:string)=>name.trim().replace(/\s+/gu,' ');
const nameKey=(name:string)=>name.toLowerCase();

function reusableRecognition(recognition: RegionRecognition | undefined): PresetRecognitionSettings | undefined {
  if (!recognition) return undefined;
  const { groupId: _g, relatedRegionIds: _r, parentRegionId: _p, symbolTemplate: _s, sectionCutConfirmed: _cut, ...rest } = recognition;
  void _g; void _r; void _p; void _s; void _cut;
  return Object.keys(rest).length ? rest : undefined;
}

export function captureRegionPresetSettings(region:RegionPresetFields):PresetSettings {
  const recognition=reusableRecognition(region.recognition);
  return {view:region.view,scale:region.scale,lines:region.lines,ocrProfile:region.ocrProfile??'clean-text',
    ...(region.imageCleanup!==undefined?{imageCleanup:region.imageCleanup}:{}),
    ...(recognition!==undefined?{recognition}:{})};
}

export function applyRegionPreset<D extends RegionPresetFields>(draft:D, preset:RegionPresetOption):D {
  // Explicit keyed assignment is intentional: caller-supplied settings may
  // never overwrite page identity, geometry, source labels or review evidence.
  const s=preset.settings;
  const next={...draft,
    ...(member(REGION_VIEWS,s.view)?{view:s.view}:{}),
    ...(member(REGION_SCALES,s.scale)?{scale:s.scale}:{}),
    ...(member(REGION_LINES,s.lines)?{lines:s.lines}:{}),
    ...(member(REGION_OCR_PROFILES,s.ocrProfile)?{ocrProfile:s.ocrProfile}:{}),
  };
  if(isOcrRegionImageCleanup(s.imageCleanup)) next.imageCleanup=s.imageCleanup;
  else if(member(REGION_OCR_PROFILES,s.ocrProfile)) delete next.imageCleanup;
  const sanitized=reusableRecognition(sanitizeRegionRecognition(s.recognition));
  if(sanitized) {
    const existing=draft.recognition;
    next.recognition={
      ...sanitized,
      ...(existing?.groupId?{groupId:existing.groupId}:{}),
      ...(existing?.relatedRegionIds?.length?{relatedRegionIds:existing.relatedRegionIds}:{}),
      ...(existing?.parentRegionId?{parentRegionId:existing.parentRegionId}:{}),
      ...(existing?.symbolTemplate?{symbolTemplate:existing.symbolTemplate}:{}),
    };
  }
  return next;
}

function parsePreset(value:unknown):SourceRegionPreset {
  if(!record(value)||typeof value.id!=='string'||!/^region-preset-[a-f0-9-]{36}$/.test(value.id)
    ||typeof value.name!=='string'||!record(value.settings)) throw new Error('Invalid saved preset.');
  const name=normalizeName(value.name), {view,scale,lines,ocrProfile,imageCleanup,recognition}=value.settings;
  if(!name||name.length>50||/[\p{Cc}\p{Cf}]/u.test(name)||!member(REGION_VIEWS,view)||!member(REGION_SCALES,scale)
    ||!member(REGION_LINES,lines)||!member(REGION_OCR_PROFILES,ocrProfile)) throw new Error('Invalid saved preset.');
  if(imageCleanup!==undefined&&!isOcrRegionImageCleanup(imageCleanup)) throw new Error('Invalid saved preset image cleanup.');
  const parsedRecognition=recognition!==undefined ? reusableRecognition(sanitizeRegionRecognition(recognition)) : undefined;
  return {id:value.id,name,settings:{view,scale,lines,ocrProfile,
    ...(imageCleanup!==undefined?{imageCleanup}:{}),
    ...(parsedRecognition!==undefined?{recognition:parsedRecognition}:{})}};
}

type PresetStorage=Pick<Storage,'getItem'|'setItem'>;
export function loadRegionPresets(storage:PresetStorage):SourceRegionPreset[] {
  const raw=storage.getItem(REGION_PRESET_STORAGE_KEY);
  if(raw===null)return [];
  if(raw.length>20_000) throw new Error('Saved preset list is too large.');
  const value:unknown=JSON.parse(raw);
  if(!record(value)||value.version!==1||!Array.isArray(value.presets)||value.presets.length>MAX_REGION_PRESETS) throw new Error('Invalid saved preset list.');
  const presets=value.presets.map(parsePreset);
  const names=new Set(BUILTIN_REGION_PRESETS.map(p=>nameKey(p.name))), ids=new Set<string>();
  for(const p of presets){
    if(names.has(nameKey(p.name))||ids.has(p.id)) throw new Error('Duplicate saved preset.');
    ids.add(p.id);names.add(nameKey(p.name));
  }
  return presets;
}
export function saveRegionPreset(storage:PresetStorage,id:string,name:string,settings:PresetSettings):SourceRegionPreset {
  const current=loadRegionPresets(storage);
  if(current.length>=MAX_REGION_PRESETS) throw new Error('Preset limit reached. Remove a custom preset first.');
  const newPreset=parsePreset({id,name,settings});
  if([...BUILTIN_REGION_PRESETS,...current].some(p=>nameKey(p.name)===nameKey(newPreset.name))) {
    throw new Error('A preset already uses that name. Choose another name.');
  }
  if(current.some(p=>p.id===id)) throw new Error('This preset ID already exists.');
  storage.setItem(REGION_PRESET_STORAGE_KEY,JSON.stringify({version:1,presets:[...current,newPreset]}));
  return newPreset;
}
export function deleteRegionPreset(storage:PresetStorage,id:string) {
  const current=loadRegionPresets(storage);
  if(!current.some(p=>p.id===id)) return;
  storage.setItem(REGION_PRESET_STORAGE_KEY,JSON.stringify({version:1,presets:current.filter(p=>p.id!==id)}));
}
