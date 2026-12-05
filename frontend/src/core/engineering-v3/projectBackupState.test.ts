import {describe,expect,it} from 'vitest';
import type {EditDocument} from './editing';
import {noteV3ScopeChanged,noteV3ScopeOpened,noteV3ZipHandoff,v3BackupChanges,v3BackupState} from './projectBackupState';
function doc(revision:string,serial:number):EditDocument{
  return {serial,base:{acquired:{input:{revision}}}} as EditDocument;
}

describe('Canvas V3 project archive coverage',()=>{
  it('preserves changes made during export and clears them on exact newer handoff',()=>{
    const a=doc('r1',1),b=doc('r1',2),c=doc('r1',3);
    noteV3ScopeChanged('d1','scope',a,b);
    noteV3ScopeChanged('d1','scope',b,c);
    noteV3ZipHandoff({version:1,documentId:'d1',regions:[{key:'scope',document:b}]});
    expect(v3BackupChanges(v3BackupState('d1'),'r1')).toEqual({total:1,current:1});
    noteV3ZipHandoff({version:1,documentId:'d1',regions:[{key:'scope',document:c}]});
    expect(v3BackupChanges(v3BackupState('d1'),'r1')).toEqual({total:0,current:0});
  });
  it('keeps older revision changes and treats undo to opened document as clean',()=>{
    const a=doc('old',1),b=doc('old',2);
    noteV3ScopeOpened('d2','scope',a);
    noteV3ScopeChanged('d2','scope',a,b);
    expect(v3BackupChanges(v3BackupState('d2'),'new')).toEqual({total:1,current:0});
    noteV3ScopeChanged('d2','scope',b,a);
    expect(v3BackupChanges(v3BackupState('d2'),'old')).toEqual({total:0,current:0});
  });
});
