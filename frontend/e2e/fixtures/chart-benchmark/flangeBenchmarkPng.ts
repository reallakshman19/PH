import { deflateSync,inflateSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { flangeNeutralMask } from '../../../src/core/chart/fixtures/flangeNeutralMask';
const width=438,height=272;
function crc32(bytes:Buffer):number{
 let c=0xffffffff;
 for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}
 return (c^0xffffffff)>>>0;
}
function chunk(type:string,data:Buffer):Buffer{
 const name=Buffer.from(type),len=Buffer.alloc(4),crc=Buffer.alloc(4);
 len.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([name,data])));
 return Buffer.concat([len,name,data,crc]);
}
/** Exact neutral mask from original pixels. For an end-to-end color-source
 * run, provide the original decoded PNG from the owner's benchmark bundle. */
export async function flangeBenchmarkPng():Promise<Buffer>{
 if(process.env.CT_B09_SOURCE_PNG)return readFile(process.env.CT_B09_SOURCE_PNG);
 const bits=inflateSync(Buffer.from(flangeNeutralMask,'base64'));
 if(bits.length!==width*height/8)throw Error('Invalid CT-B09 mask');
 const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=0;
 const raw=Buffer.alloc(height*(width+1));
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=y*width+x;raw[y*(width+1)+1+x]=(bits[i>>3]&(128>>(i%8)))?0:255;}
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
