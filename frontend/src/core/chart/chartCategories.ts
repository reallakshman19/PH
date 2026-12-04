import type { Point } from './manualChart';
import type { Plot } from './rasterChart';
import type { Label } from './autoCalibration';
/** Suggest a nearby bottom-axis category; numeric labels and distant
 * labels are ignored, and user edits are always retained. */
export function categoryForMark(point:Point,plot:Plot,labels:Label[]):string{
 const choices=labels.filter(l=>l.y>plot.bottom&&l.y<plot.bottom+.15&&l.x>=plot.left-.03&&l.x<=plot.right+.03&&/\p{L}/u.test(l.text)&&Math.abs(l.x-point.x)<.09)
  .sort((a,b)=>Math.abs(a.x-point.x)-Math.abs(b.x-point.x));
 if(!choices.length)return '';
 if(choices[1]&&Math.abs(Math.abs(choices[1].x-point.x)-Math.abs(choices[0].x-point.x))<.012)return '';
 return choices[0].text;
}
