/** Exact upper median, identical to sorted[Math.floor(n/2)].
 * Each physical interval enters once; no repeated full-band sort. */
class Heap{
 private values:number[]=[];
 private readonly less:(a:number,b:number)=>boolean;
 constructor(less:(a:number,b:number)=>boolean){this.less=less;}
 get size(){return this.values.length;}
 peek(){return this.values[0];}
 push(value:number){
  const a=this.values;a.push(value);let i=a.length-1;
  while(i>0){const p=(i-1)>>1;if(!this.less(a[i],a[p]))break;[a[i],a[p]]=[a[p],a[i]];i=p;}
 }
 pop(){
  const a=this.values,top=a[0],last=a.pop();
  if(a.length&&last!==undefined){a[0]=last;let i=0;
   while(true){const l=2*i+1,r=l+1;let best=i;
    if(l<a.length&&this.less(a[l],a[best]))best=l;
    if(r<a.length&&this.less(a[r],a[best]))best=r;
    if(best===i)break;[a[i],a[best]]=[a[best],a[i]];i=best;
   }
  }
  return top;
 }
}
export class RowPitchMedian{
 private lower=new Heap((a,b)=>a>b);
 private upper=new Heap((a,b)=>a<b);
 get size(){return this.lower.size+this.upper.size;}
 get value(){return this.upper.peek();}
 add(pitch:number){
  if(!this.upper.size||pitch>=this.upper.peek())this.upper.push(pitch);else this.lower.push(pitch);
  if(this.upper.size>this.lower.size+1)this.lower.push(this.upper.pop());
  else if(this.lower.size>this.upper.size)this.upper.push(this.lower.pop());
 }
}
