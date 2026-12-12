import type {OcrPageResult,OcrAnyBlock} from '../types';
import type {WriterPageSetupV2} from '../../writer-v2/types';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
type Evidence={ids:Set<string>;setup:Partial<WriterPageSetupV2>};
export function projectSourceFlowFooter(page:OcrPageResult,evidence:Evidence|undefined):OcrPageResult{
 const footer=evidence?.setup.sourceDocxFooter,transform=page.viewportTransform;
 if(page.geometryProvenance!=='pdf-user-space-v2'||!footer||!transform||!evidence?.setup.runningFooter||!evidence.setup.footerPageNumbers||footer.textLeft===undefined||footer.numberRight===undefined)return page;
 const options=page.blocks.filter(b=>evidence.ids.has(b.id)&&b.type==='paragraph'&&b.source==='native-pdf');
 const labels=options.filter(b=>b.text===evidence.setup.runningFooter);
 const numbers=options.filter(b=>footer.numberFormat==='slash'?/^\d+\s*\/\s*\d+$/.test(b.text??''):/^Page\s+\d+\s+of\s+\d+$/i.test(b.text??''));
 if(labels.length!==1||numbers.length!==1||labels[0]===numbers[0])return page;
 const [label]=labels,[number]=numbers;
 const a=projectRectWithAffineTransform(label.rect,transform),b=projectRectWithAffineTransform(number.rect,transform);
 if(a.x+a.width>b.x||Math.max(a.y,b.y)>=Math.min(a.y+a.height,b.y+b.height)||!label.nativeTextRuns?.length||!number.nativeTextRuns?.length||label.nativeTextRuns.map(r=>r.text).join('')!==label.text||number.nativeTextRuns.map(r=>r.text).join('')!==number.text)return page;
 // Do not reorder across an intervening semantic block.
 const i=page.blocks.indexOf(label),j=page.blocks.indexOf(number);
 if(j!==i+1)return page;
 const x=Math.min(label.rect.x,number.rect.x),y=Math.min(label.rect.y,number.rect.y);
 const rect={x,y,width:Math.max(label.rect.x+label.rect.width,number.rect.x+number.rect.width)-x,height:Math.max(label.rect.y+label.rect.height,number.rect.y+number.rect.height)-y};
 const text=label.text+'\t'+number.text;
 const merged:OcrAnyBlock={...label,rect,bbox:rect,text,nativeTextRuns:[...label.nativeTextRuns,{...label.nativeTextRuns.at(-1),text:'\t'},...number.nativeTextRuns],wordIds:[...(label.wordIds??[]),...(number.wordIds??[])],lineIds:[...(label.lineIds??[]),...(number.lineIds??[])]};
 return {...page,blocks:page.blocks.flatMap(block=>block===label?[merged]:block===number?[]:[block])};
}
