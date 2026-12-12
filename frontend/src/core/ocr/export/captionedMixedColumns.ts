import type {OcrPageResult} from '../types';
import type {SourceColumnPlan} from './sourceColumnProjection';
import {measureBodyColumnGroups} from '../layout/readingOrderSorter';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';

/** A full-width caption/figure followed by one measured native body lane
 * pair needs continuous Word sections, not page-wide two-column formatting.
 * Require a unique source figure and a measured terminal page-number lane. */
export function projectCaptionedMixedColumns(page:OcrPageResult):SourceColumnPlan|undefined{
 const w=page.width,h=page.height,t=page.viewportTransform;
 if(page.pageType!=='mixed'||page.geometryProvenance!=='pdf-user-space-v2'||!w||!h||!t||page.sourceImageRegions?.length!==1)return;
 const figures=page.blocks.filter(b=>b.type==='figure'&&b.source==='native-image-placement');
 if(figures.length!==1||!page.blocks.some(b=>b.type==='caption'&&/^\s*fig(?:ure)?\.?\s+\d/iu.test(b.text??'')))return;
 const display=page.blocks.map(b=>({b,r:projectRectWithAffineTransform(b.rect,t)}));
 const figure=display.find(i=>i.b===figures[0])!.r;
 const tail=display.filter(i=>i.r.y>=figure.y+figure.height-.1);
 const footers=tail.filter(i=>i.b.source==='native-pdf'&&/^\s*\d+\s*$/u.test(i.b.text??'')&&i.r.y>=h*.9&&
  Math.abs(i.r.x+i.r.width/2-w/2)<=w*.05&&i.r.width<=w*.1);
 if(footers.length!==1)return;
 const footer=footers[0],body=tail.filter(i=>i!==footer);
 if(body.some(i=>i.r.y+i.r.height>footer.r.y||i.b.source!=='native-pdf'))return;
 const lanes=measureBodyColumnGroups({...page,blocks:body.map(i=>i.b)});
 if(!lanes||lanes.after.length||!lanes.left.length||!lanes.right.length)return;
 const left=Math.min(...lanes.left.map(i=>i.x)),right=Math.min(...lanes.right.map(i=>i.x));
 const width=Math.max(...lanes.left.map(i=>i.right-left)),rightWidth=Math.max(...lanes.right.map(i=>i.right-right));
 const gap=right-left-width,bandTop=Math.min(...lanes.left.map(i=>i.y),...lanes.right.map(i=>i.y));
 const marginRight=w-right-rightWidth;
 if(![left,right,width,rightWidth,gap,bandTop,marginRight].every(Number.isFinite)||width<=0||rightWidth<=0||gap<12||left<0||marginRight<0)return;
 const columns=new Map<string,0|1>();
 for(const i of lanes.left)columns.set(i.block.id,0);
 for(const i of lanes.right)columns.set(i.block.id,1);
 if(columns.size+lanes.before.length!==body.length)return;
 const size=footer.b.nativeFontSizePt??footer.r.height;
 const runs=footer.b.nativeTextRuns??[];
 return {ids:new Set([footer.b.id]),duplicateIds:new Set(),columns,setup:{
  marginLeft:left,marginRight,
  runningFooter:footer.b.text,runningFooterAlignment:'center',footerPageNumbers:false,
  sourceDocxFooter:{top:footer.r.y,bottom:footer.r.y+footer.r.height,fontSize:size,
   ...(runs.length&&runs.every(r=>r.fontFamily===runs[0].fontFamily)?{fontFamily:runs[0].fontFamily}:{})},
  sourceDocxColumns:{left,right,width,rightWidth,gap,bandTop},
 }};
}
