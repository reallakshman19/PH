import {describe,it,expect} from 'vitest';
import {sourceCropImage} from './sourceCropImage';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kv1sAAAAASUVORK5CYII=';
const bytes=Uint8Array.from(atob(png),c=>c.charCodeAt(0));
describe('exact source crop review',()=>{
 it('CF: preserves original PNG bytes exactly',()=>{expect(sourceCropImage(bytes)).toBe('data:image/png;base64,'+png);});
 it('GF: unsupported and truncated input remain absent, not a placeholder',()=>{expect(sourceCropImage(new Uint8Array([1,2,3]))).toBeUndefined();expect(sourceCropImage(bytes.slice(0,8))).toBeUndefined();});
});
