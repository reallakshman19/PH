import {describe,it,expect} from 'vitest';
import {tableReviewSourceIssue,type TableReviewSourceIdentity} from '../tableReviewSourceIdentity';
const key='sha256:source';
const source:TableReviewSourceIdentity={documentFingerprint:key,sourceFingerprintMismatch:false,result:{documentFingerprint:key,coverage:{documentFingerprint:key,revisionId:key}},session:{documentKey:key,activeRevisionId:key}};
describe('source review revision identity across archive reopen',()=>{
 it('CF1 accepts a normal matching active revision',()=>expect(tableReviewSourceIssue(source)).toBeUndefined());
 it('CF2 accepts identical document key after standalone project reopen without revision store',()=>expect(tableReviewSourceIssue({...source,session:{documentKey:key,activeRevisionId:null}})).toBeUndefined());
 it('CF3 rejects foreign or absent current document',()=>{for(const documentKey of ['foreign',null])expect(tableReviewSourceIssue({...source,session:{documentKey,activeRevisionId:null}})).toBeTruthy();});
 it('CF4 rejects old coverage revision in both session paths',()=>{const result={documentFingerprint:key,coverage:{documentFingerprint:key,revisionId:'prior'}};for(const activeRevisionId of [key,null])expect(tableReviewSourceIssue({...source,result,session:{documentKey:key,activeRevisionId}})).toBeTruthy();});
 it('CF5 rejects mismatch, foreign coverage and inconsistent active revision',()=>{expect(tableReviewSourceIssue({...source,sourceFingerprintMismatch:true})).toBeTruthy();expect(tableReviewSourceIssue({...source,result:{documentFingerprint:key,coverage:{documentFingerprint:'foreign',revisionId:key}}})).toBeTruthy();expect(tableReviewSourceIssue({...source,session:{documentKey:key,activeRevisionId:'foreign'}})).toBeTruthy();});
 it('GF1 legacy reading with no revision stays reviewable for matching current identity only',()=>{const result={documentFingerprint:key};expect(tableReviewSourceIssue({...source,result,session:{documentKey:key,activeRevisionId:null}})).toBeUndefined();expect(tableReviewSourceIssue({...source,result,session:{documentKey:null,activeRevisionId:null}})).toBeTruthy();});
 it('GF2 no metadata mutation or invented revision',()=>{const before=JSON.stringify(source);tableReviewSourceIssue(source);expect(JSON.stringify(source)).toBe(before);});
});
