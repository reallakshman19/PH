export interface ScriptGlyph {
 text?:string;
 bbox?:{x0?:number;y0?:number;x1?:number;y1?:number};
}
export interface EngineeringScriptAlternative {
 originalText:string;
 text:string;
 /** Indices into the recognizer's original word characters. */
 raised:number[];
 lowered:number[];
}
/** The Tesseract symbol boxes are measured in its raster reading orientation.
 * Small, displaced digits can support a script hypothesis, not a new glyph
 * identity. Keep the original reading until the user explicitly corrects it. */
export function inferEngineeringScripts(text:string,glyphs:readonly ScriptGlyph[]|undefined):EngineeringScriptAlternative|undefined{
 if(!glyphs||glyphs.length<3||glyphs.map(g=>g.text??'').join('').normalize('NFC')!==text)return;
 const chars=glyphs.map(g=>{
  const {x0,y0,x1,y1}=g.bbox??{};
  if(x0===undefined||y0===undefined||x1===undefined||y1===undefined||![x0,y0,x1,y1].every(Number.isFinite)||x1<=x0||y1<=y0||[...g.text??''].length!==1)return;
  return {text:g.text!,x0,y0,x1,y1,h:y1-y0};
 });
 if(chars.some(g=>!g))return;
 const c=chars.flatMap(g=>g?[g]:[]);
 if(c.some((g,i)=>i>0&&g.x0<c[i-1].x0))return;
 const bases=c.filter(g=>/^[A-Za-z0-9]$/u.test(g.text));
 const max=Math.max(...bases.map(g=>g.h));
 if(!Number.isFinite(max))return;
 const full=bases.filter(g=>g.h>=.8*max);
 if(full.length<2)return;
 const median=(v:number[])=>v.slice().sort((a,b)=>a-b)[Math.floor(v.length/2)];
 const h=median(full.map(g=>g.h)),top=median(full.map(g=>g.y0)),bottom=median(full.map(g=>g.y1));
 if(full.some(g=>Math.abs(g.y0-top)>.2*h||Math.abs(g.y1-bottom)>.2*h))return;
 const raised:number[]=[],lowered:number[]=[];
 const result=c.map((g,i)=>{
  const prior=c[i-1];
  if(!prior||!/^\d$/u.test(g.text)||!/[A-Za-z0-9]/u.test(prior.text)||g.h<.35*h||g.h>.78*h||g.x0<prior.x1-.12*h||g.x0-prior.x1>.65*h)return g.text;
  if(g.y1<=bottom-.20*h&&g.y0<=top+.12*h){raised.push(i);return '⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(g.text)];}
  if(g.y0>=top+.20*h&&g.y1>=bottom-.12*h){lowered.push(i);return '₀₁₂₃₄₅₆₇₈₉'[Number(g.text)];}
  return g.text;
 }).join('');
 return result===text?undefined:{originalText:text,text:result,raised,lowered};
}
