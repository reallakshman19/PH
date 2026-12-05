import {parseStandaloneCad,type CadSheet} from '../engineering-canvas/standaloneDocument';
import type {CadPathEdit} from '../cad-geometry/cadProjectCodec';
import {createEditSession,dispatchEngineering,type EditSession} from './editing';
import {profileForRegion,type RegionResult} from './contracts';
import {nativeEditsToRoutes} from './nativeInterop';
export function standaloneV3Session(sheet:CadSheet,entries:readonly CadPathEdit[]):EditSession{
 const region={id:'standalone-'+sheet.id,name:sheet.title,pageNumber:1,rect:{x:0,y:0,width:sheet.width,height:sheet.height},view:'plan' as const,scale:'scaled' as const,lines:'centerline' as const};
 const base:RegionResult={acquired:{input:{documentId:sheet.id,revision:sheet.id,region},paths:[],text:[],ocr:[],raster:[],notes:[]},profile:profileForRegion(region),routes:[],remainingPathIds:[],notes:[]};
 const session=createEditSession(base,{spatial:{mmPerPt:sheet.calibration.scaleRatio*25.4/72}});
 const imported=dispatchEngineering(session,{type:'native-transaction',commands:entries.map(after=>({id:after.pathId,after}))});
 return {...imported,past:[],future:[]};
}
export function convertStandaloneSelection(session:EditSession,ids:readonly string[]){
 const edits=Object.values(session.present.cadEdits??{}).filter(e=>ids.includes(e.pathId));
 const routes=nativeEditsToRoutes(edits,1,session.present.base.acquired.input.region.rect);
 return dispatchEngineering(session,{type:'import-native',routes});
}
/** Migrates a legacy standalone `.pdfhub.cad.json` payload into an immutable V3 session. */
export function migrateLegacyStandaloneCad(targetSheet:CadSheet,raw:unknown):{
  compatible:boolean;
  session?:EditSession;
  parsed:ReturnType<typeof parseStandaloneCad>;
}{
  const parsed=parseStandaloneCad(raw);
  if(parsed.sheet.width!==targetSheet.width||parsed.sheet.height!==targetSheet.height){
    return {compatible:false,parsed};
  }
  return {compatible:true,parsed,session:standaloneV3Session(parsed.sheet,parsed.entities)};
}
