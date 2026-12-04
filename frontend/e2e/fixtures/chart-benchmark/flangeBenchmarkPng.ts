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
export async function flangeBenchmarkPng(tonalMargins=false):Promise<Buffer>{
 if(process.env.CT_B09_SOURCE_PNG)return readFile(process.env.CT_B09_SOURCE_PNG);
 const bits=inflateSync(Buffer.from(flangeNeutralMask,'base64'));
 if(bits.length!==width*height/8)throw Error('Invalid CT-B09 mask');
 const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=0;
 const raw=Buffer.alloc(height*(width+1));
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=y*width+x;raw[y*(width+1)+1+x]=(bits[i>>3]&(128>>(i%8)))?0:255;}
 // Separate OCR fixture: same geometry mask, but restore quantized luma
 // of actual source margins (not redrawn labels). Original 438x272 WebP SHA256
 // 4a665a8ff5b7c41e93b38f1adbb6ac0b23a491e5c859aabfd8f85b278c72f441.
 if(tonalMargins){
  const margins=[{x:0,y:55,w:65,h:169,packed:'eNrtl2tMU2cYx8tHY6ZjukxQ4xTnMlhksaQDg5fNEhBBMRbwhssMWwhKTBA8DY41WpUOTfuBOGq81BgiKsMTkSUsgI0XvETxJFyWaKpNhqIQxgm1COVcnr1wQDkN73Oy9MNmYr+0zXv6e5/b/3meArzTr37sUDwmFa3l6efDevbQH3MRwN3IbkcbCw7qA921W6Tl4KOeyyXPHV0sxFIfeOn9tXc7DNABtbJ1G8AqjTAMaMVpwf8e8EoLEKtx7tcCbMCP5QyN31+fiZ8PfqhxQWPILnyncT4YahB9WoBVoQI2hBqDWI1+gFkgF6XwWCXK1oYYtJSHV95g0Rjc0qWjLryIOctiFkib5eWoBYH4Ig61oK/Jqy2mULOQoSFnP68ByNGqZBXgzsbF+UEPxE3WQu5p+V5usFwnpw14kB8iHam8ep8Za2mCp6akGW1p1V1mNIgDDT9Fo1lITPmLxXriSNjNFShg+DcL2g9GsnLPoIDp/efcmAuvOTkS7Uh7TZ8mcYgFfaZ92acRwEkvSA0IQEz6xWnk4O/WJpoFj23NPAipP24f13MlN1VP3Pvsol1R26ZvpxJT4LP0bcqnw09rgwDyWCjXHfcqctbPCWooL5NPgfzE06icy983RqrT6L9bvhRaFsZ9ozzwfE9H0H7wAUM2hkAOlCtf68vS1FkQv/rYBVC3++p4oDyt4J/sgvywd1Q7N3X2t5lPVFngGnPdybyRmLhV5eIBxsyDtCYz/e2dEaoeZdpMViLr5ESNqGZjZebXRDKGEyylkCTPbWLx1bg1PHW0dREje837KVoQbMXzATp0YRxlMlUZSQKHo7eUUgCSJY9cUHHrgoUyWFKr6twg5jEFNDl32L8gcWkqp1Xilekmck128VJaU22tJ95bOy/+TAFUXJ9FKjEqbTfFBd+9HQkAPanneUoMouPrOJJmm52iRvGHTpLG2yU7aVnwRYxWAA9OfmpAwLmfZKHHdsBLAcwwkzSKTsZF60hH8teRIB1MpXWkFiOxQDReSKN1pLGbK7iAg2JB4dpKL4iGxi8nFna7GiAwZa5RCxImXJrtVQFkgRl9e8SMB1EoXB8Ug4+iSAI7ohYpMZKyTWoAzINXRM4TApQ3VcWoAa93VX/u7rNuvaR87WEWuoPqQL/M0H9IHzehxqGcKVran65+dLxL8Rp7Yl2B5wGtlHuPNoMQHh4+nwIYMplzoL3gARUwz9bOivl0C4byjiUqjZUCaAubhg7XIYnD98QszxMeHa7JTCk62gLMZR4brtKSQgcKWAFtLgzgfypGotP597IjqAVwZw665rUkGxKw/cBXmtQXjbkww+94hrkw4E2WIjCAvtAQ5UYAQs3JE9y/3VQ1//KE8p9J2vgJjwKs9yNQgMi1O3AL6gtwC7KuoS7I1lPX0G29U6dz/7dBfA94D3hHAJKRQwHCkoMsCiiGFBTQbRm0wOp/ABFSML8='},{x:55,y:223,w:366,h:35,packed:'eNrtmG1MU1cYxzHZJJMhIS4ZlW1kbnG4L07XQsd8yTbAhmV84KVsmUCAQpkM2LSARqQyB0XAVp3IaoDGFyK0SIOQMClYEkEwvNSMN8G+ZFvACbQXoYz29t77rNSyZHM9ZTMLN5n/L+f2nv957u88fe45PeVDHJifCw0NC/2TPtr0uq9THuvWeTwp+72oqBj7uNgYx4CwvLy8w3klIpG9OSmVP1abs1W0qRRylUo1MDGgW5FRB0DCv1URFodZ0+py045IpdIL8r9KoW2wP0Cn1+n1jmZZepNDRhOFrUShMJPbJ2HwtOoDWyPcES9fXukIcdzSDsJ/LAIDLdpRWUOJGl13U1xoflOTErg8/5GdCfZEuMnEclpNbhyUyU2QHfG4byTKYGLw8MAQ1/1Dz5OcEbn4J43DDGDNcJOoZmZWF1ONcjQl3sqJR8ZYkNQ/MsSiHPOS6w/UFa4nT7AIf0txtlnp/CxIVqOxAx9u4I4KEQYyKVGgR2P/wpe0QA7KYdvHfYCd1bg2sGz+eEXWohObYiy9hsaWWf224SiqSUEiHzKRMYbKBIdAgHKYMy7/gJ0wuC5Elm3zUp143olNehNebqqksMqfyEf1J+9Kd4P9s+b0MBp7TtY5rhQhDCwiuKvhwHfOiZGvusPuyie24SiquoPvpxnRRbJ4NHa+jI0sEg4fD9qPeO1LqfMcrGclfSTDGoDG9gJj7CSqtmE4uzsajU29k0h+oEFaetUwblj9isrpcvNKMmO+bA5CBiTUhPTp95N/ptlyNwaTDgP9aiJp+/sHsb/baOityuj0+ie/uSUNzbFNF02jXDGeKmyF+kWu8ty+aV4IRDH7fPfTm7sJJrfGjfD9ToCgqSgiOLnn7RZL5KXe6nR6Y1+EKUltKXY8CQRnSm/Kv2rdPScQWu6wr9E922PKiqNwxr4hmr5meV7uyZozC5cGySCaZxubUtaeqw462/9S7rhvZuHVPY+sH1/qrTpMb+xpmDXcn2m/NtOvmO7raG8zqglKpTC234RneqZVCwPKQAMMnW6FgtIbUKe6urveEiDZLCB3rT01Hpe713lpZUiAcpzQKSMYgDTYj5c6sFXDQIPlE4Ddp4tfAJITKjd8TwNsoW2jrUR9u6SxkrdBKMptvJ1WA+dT+WkmbnoPn1sh5uXcCCoaZQCedVy0jP1hkWxBvfbYW3Zkd2vLr9+L4Py4fuO7fX7s0Ug42PHikDSzJbwgepTt/Vuel1VVAIuSTsKnuIMThh+bl6099mc3vL4peuMkHpxvfXl7KLV+s60GUgw+CyVg3SrjjQf7eogCphskYJZ0zvpcreKEE6fogF0A5YXhGeM4O9/iacf2DLHYs23wMR8RDofLUsY4mURrwK+KLFgS3yW87UUSe0+5oFx77M/vv9KtPTaBv/fpLU8fJsU4dCUBvsW2m2veSh2T5UzEM6Pq9840BIJtz5BpJ5BfJG1SP1z7YwPBC1XbwmSzxKmpiGrJBRgY25IAWsxAwLSasq8qmE0Nj//TOvDHmDIabie1MRJXP1dWFvFGGmLP9tP95PhM/xP9DrDTY4w='}];
  for(const m of margins){
   const data=inflateSync(Buffer.from(m.packed,'base64'));
   if(data.length!==Math.ceil(m.w*m.h/2))throw Error('Invalid CT-B09 tonal margin');
   for(let i=0;i<m.w*m.h;i++){
    const nibble=i%2?data[i>>1]&15:data[i>>1]>>4;
    raw[(m.y+Math.floor(i/m.w))*(width+1)+1+m.x+i%m.w]=nibble*17;
   }
  }
 }
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
