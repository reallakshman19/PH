/** Bounded LRU for native render resources. Cost is an estimate, not browser VRAM. */
export class WeightedCache<K,V>{
  private readonly entries=new Map<K,{value:V;weight:number}>();
  private used=0;
  private readonly maxEntries:number;
  private readonly maxWeight:number;
  constructor(maxEntries:number,maxWeight:number){this.maxEntries=maxEntries;this.maxWeight=maxWeight;}
  get(key:K):V|undefined{
    const entry=this.entries.get(key);
    if(!entry)return undefined;
    this.entries.delete(key);this.entries.set(key,entry);
    return entry.value;
  }
  set(key:K,value:V,weight:number):void{
    this.delete(key);
    if(!Number.isFinite(weight)||weight<=0||weight>this.maxWeight)return;
    this.entries.set(key,{value,weight});this.used+=weight;
    while(this.entries.size>this.maxEntries||this.used>this.maxWeight){
      const first=this.entries.keys().next();
      if(first.done)break;
      this.delete(first.value);
    }
  }
  delete(key:K):void{
    const old=this.entries.get(key);
    if(old){this.entries.delete(key);this.used-=old.weight;}
  }
  get size(){return this.entries.size;}
  get weight(){return this.used;}
}
