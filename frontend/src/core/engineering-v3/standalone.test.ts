import {describe,it,expect} from 'vitest';
import {standaloneV3Session,convertStandaloneSelection} from './standalone';
import {projectUnifiedCad} from './unifiedCad';
import {draftNativePath} from '../engineering-canvas/nativePaths';
import {editedModel,undoEngineering} from './editing';
import type {CadSheet} from '../engineering-canvas/standaloneDocument';
import type {CadPathEdit} from '../cad-geometry/cadProjectCodec';
describe('V3 standalone migration',()=>{
 it('retains imported native drawing and scale, and converts selected geometry without erasing the source',()=>{
  const sheet:CadSheet={id:'sheet',title:'Drawing',width:600,height:400,grid:true,snap:true,calibration:{unit:'mm',scaleRatio:100,precision:2}};
  const native=draftNativePath('line',[{x:10,y:20},{x:110,y:20}]);
  const edit:CadPathEdit={pageNumber:1,pathId:'cad-local-path-1-12345678901234567890123456789012',pathSha256:'sha256:'+'0'.repeat(64),x:0,y:0,hidden:false,native,nativeOrder:0};
  const s=standaloneV3Session(sheet,[edit]);
  expect(projectUnifiedCad(s.present).edits).toHaveLength(1);
  expect(s.present.options.spatial?.mmPerPt).toBeCloseTo(100*25.4/72);
  const next=convertStandaloneSelection(s,[edit.pathId]);
  expect(editedModel(next.present).result.routes).toHaveLength(1);
  expect(projectUnifiedCad(next.present).edits).toHaveLength(2);
  expect(undoEngineering(next).present).toBe(s.present);
 });
});
