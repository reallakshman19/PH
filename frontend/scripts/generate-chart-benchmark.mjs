import { PDFDocument,StandardFonts,rgb } from 'pdf-lib';
import { mkdir,writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const out=resolve(process.argv[2]??'artifacts/chart-benchmark');
await mkdir(out,{recursive:true});
const pdf=await PDFDocument.create();
const font=await pdf.embedFont(StandardFonts.Helvetica);
const blue=rgb(.08,.32,.8),red=rgb(.8,.15,.12),black=rgb(0,0,0),gray=rgb(.82,.82,.82);
const refs=[];
function chart(title,labels={x:'X',y:'Y'}){
 const p=pdf.addPage([600,440]);p.drawText(title,{x:50,y:405,size:15,font});
 const x0=80,y0=70,w=440,h=300;
 for(let i=0;i<=10;i++){
  const x=x0+w*i/10,y=y0+h*i/10;
  p.drawLine({start:{x,y:y0},end:{x,y:y0+h},thickness:.45,color:gray});
  p.drawLine({start:{x:x0,y},end:{x:x0+w,y},thickness:.45,color:gray});
  if(i%2===0){p.drawText(String(i*10),{x:x-8,y:y0-17,size:9,font});p.drawText(String(i*10),{x:x0-25,y:y-3,size:9,font});}
 }
 p.drawLine({start:{x:x0,y:y0},end:{x:x0+w,y:y0},thickness:1.5,color:black});
 p.drawLine({start:{x:x0,y:y0},end:{x:x0,y:y0+h},thickness:1.5,color:black});
 p.drawText(labels.x,{x:280,y:32,size:11,font});p.drawText(labels.y,{x:26,y:383,size:11,font});
 return {p,x0,y0,w,h,pt:(x,y)=>({x:x0+w*x/100,y:y0+h*y/100})};
}
function curve(c,fn,color,options={}){
 for(let x=0;x<100;x+=.5)c.p.drawLine({start:c.pt(x,fn(x)),end:c.pt(x+.5,fn(x+.5)),thickness:1.8,color,...options});
}
let c=chart('CT-B01 | Linear and intersecting curves');
curve(c,x=>x,blue);curve(c,x=>100-x,red);
for(let x=0;x<=100;x+=10){refs.push({page:1,series:'Blue',x,y:x},{page:1,series:'Red',x,y:100-x});}
c=chart('CT-B02 | Native cubic Bezier: y = x squared / 100');
c.p.drawSvgPath('M 0 0 C 146.6666666667 0 293.3333333333 -100 440 -300',{x:c.x0,y:c.y0,borderColor:blue,borderWidth:1.8});
for(let x=0;x<=100;x+=10)refs.push({page:2,series:'Blue',x,y:x*x/100});
c=chart('CT-B03 | Scatter markers');
for(const [x,y] of [[10,25],[30,60],[50,45],[70,80],[90,55]]){c.p.drawCircle({...c.pt(x,y),size:4,color:blue});refs.push({page:3,series:'Blue',x,y});}
c=chart('CT-B04 | Filled and stacked bars');
for(const [x,a,b] of [[20,30,20],[50,45,15],[80,25,45]]){
 const p=c.pt(x-6,0),mid=c.pt(x-6,a);
 c.p.drawRectangle({...p,width:c.w*.12,height:c.h*a/100,color:blue});
 c.p.drawRectangle({...mid,width:c.w*.12,height:c.h*b/100,color:red});
 refs.push({page:4,series:'Blue',x,y:a},{page:4,series:'Red',x,y:b});
}
c=chart('CT-B05 | Filled area boundary');
const coords=Array.from({length:101},(_,i)=>[c.w*i/100,-c.h*(20+.6*i)/100]);
c.p.drawSvgPath('M 0 0 L '+coords.map(([x,y])=>x+' '+y).join(' L ')+' L 440 0 Z',{x:c.x0,y:c.y0,color:blue});
for(let x=0;x<=100;x+=10)refs.push({page:5,series:'Blue',x,y:20+.6*x});
const p=pdf.addPage([600,440]);p.drawText('CT-B06 | Circular pie 50 / 25 / 25',{x:50,y:405,size:15,font});
for(const [start,end,color,name] of [[0,Math.PI,blue,'Blue'],[Math.PI,1.5*Math.PI,red,'Red'],[1.5*Math.PI,2*Math.PI,rgb(.1,.65,.25),'Green']]){
 const pts=Array.from({length:181},(_,i)=>{const a=start+(end-start)*i/180;return [130*Math.cos(a),-130*Math.sin(a)];});
 p.drawSvgPath('M 0 0 L '+pts.map(([x,y])=>x+' '+y).join(' L ')+' Z',{x:300,y:220,color});
 refs.push({page:6,series:name,percentage:100*(end-start)/(2*Math.PI)});
}
await writeFile(resolve(out,'chart-benchmark.pdf'),await pdf.save());
await writeFile(resolve(out,'reference.json'),JSON.stringify({description:'Independent analytic reference values; no extraction results.',cases:refs},null,2));
await writeFile(resolve(out,'reference.csv'),'page,series,x,y,percentage\n'+refs.map(r=>[r.page,r.series,r.x??'',r.y??'',r.percentage??''].join(',')).join('\n')+'\n');
console.log('Created six chart benchmark pages and '+refs.length+' reference rows in '+out);
