import type {OcrLine} from '../types';
/** Bind the actual recognition line ordinal, not a global literal lookup.
 * Canonical whitespace changes between recognizer and converter do not
 * lose ownership; changed words or missing/duplicate identities do. */
export function fractionLineOwner(lines:readonly OcrLine[],pageIndex:number,sourceIndex:number|undefined,sourceText:string,normalize:(s:string)=>string):OcrLine|undefined{
 if(sourceIndex===undefined||!Number.isSafeInteger(sourceIndex)||sourceIndex<0||!Number.isSafeInteger(pageIndex)||pageIndex<0)return;
 const id=`tess-line-${pageIndex}-${sourceIndex+1}`,matches=lines.filter(l=>l.id===id);
 if(matches.length!==1)return;const line=matches[0];
 if(line.pageIndex!==pageIndex||line.source==='native-pdf'||normalize(line.text)!==normalize(sourceText)||!line.wordIds.length||new Set(line.wordIds).size!==line.wordIds.length)return;
 return line;
}
