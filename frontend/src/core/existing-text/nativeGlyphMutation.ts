/** Source-owned horizontal text-show planning. No resource mutation or UI identity guesses. */
export type GlyphPiece = {
  kind: 'glyph'; code: number; text: string; width: number;
  /** Position within the decoded string operand (not a raw lexical byte offset). */
  operandIndex: number; byteStart: number; byteEnd: number;
};
export type ShowPiece = GlyphPiece | { kind: 'adjust'; value: number };
export interface GlyphTextState {
  fontToken: string; codeBytes: 1 | 2; fontSize: number; horizontalScale: number;
  charSpacing: number; wordSpacing: number; rise: number;
}
export interface GlyphRange { start: number; end: number }
export interface OwnedGlyph extends GlyphPiece, GlyphRange {
  pieceIndex: number; codeIndex: number; origin: number; advance: number;
}
export interface OwnedCluster extends GlyphRange { glyphs: readonly OwnedGlyph[] }
export type GlyphMutation =
  | { kind: 'move'; dx: number; dy: number }
  | { kind: 'resize'; scaleX: number; scaleY: number }
  | { kind: 'delete' }
  | { kind: 'replace'; replacement: readonly GlyphPiece[] };
const finite = (values: readonly number[]) => values.every(Number.isFinite);
function validState(s: GlyphTextState) {
  return (s.codeBytes === 1 || s.codeBytes === 2) && /^\/[^\s()<>\[\]{}\/%]+$/.test(s.fontToken) &&
    finite([s.fontSize,s.horizontalScale,s.charSpacing,s.wordSpacing,s.rise]) && s.fontSize > 0 && s.horizontalScale > 0;
}
function validGlyph(p: GlyphPiece, s: GlyphTextState) {
  return Number.isSafeInteger(p.code) && p.code >= 0 && p.code < 256 ** s.codeBytes &&
    p.text.length > 0 && Number.isFinite(p.width) && p.width >= 0 &&
    Number.isSafeInteger(p.operandIndex) && p.operandIndex >= 0 &&
    Number.isSafeInteger(p.byteStart) && p.byteStart >= 0 && p.byteEnd === p.byteStart + s.codeBytes;
}
function pieceAdvance(p: ShowPiece, s: GlyphTextState): number {
  return p.kind === 'adjust' ? -p.value * s.fontSize * s.horizontalScale / 1000 :
    (p.width*s.fontSize + s.charSpacing + (s.codeBytes === 1 && p.code === 32 ? s.wordSpacing : 0))*s.horizontalScale;
}
function total(pieces: readonly ShowPiece[], s: GlyphTextState) {
  return pieces.reduce((v,p) => v + pieceAdvance(p,s),0);
}
/** A boundary must be both a complete physical character code and a Unicode grapheme boundary.
 * A multi-character ToUnicode code remains indivisible. Graphemes spanning several codes are grouped. */
export function buildGlyphOwnership(pieces: readonly ShowPiece[], state: GlyphTextState) {
  if (!validState(state)) throw Error('Invalid source text state.');
  let text = '', cursor = 0;
  const glyphs: OwnedGlyph[] = [];
  const sites = new Set<string>();
  for (const [pieceIndex,p] of pieces.entries()) {
    if (p.kind === 'adjust') {
      if (!Number.isFinite(p.value)) throw Error('Invalid source TJ adjustment.');
    } else {
      if (!validGlyph(p,state)) throw Error('Invalid source glyph encoding or width.');
      const site = p.operandIndex+':'+p.byteStart;
      if (sites.has(site)) throw Error('Duplicate physical glyph site.');
      sites.add(site);
      const start = text.length; text += p.text;
      glyphs.push({...p, start, end:text.length, pieceIndex, codeIndex:glyphs.length,
        origin:cursor, advance:pieceAdvance(p,state)});
    }
    cursor += pieceAdvance(p,state);
    if (!Number.isFinite(cursor)) throw Error('Invalid source text advance.');
  }
  const boundaries = new Set(Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(text),x=>x.index));
  boundaries.add(text.length);
  const clusters: OwnedCluster[] = [];
  let pending: OwnedGlyph[] = [];
  for (const g of glyphs) {
    pending.push(g);
    if (boundaries.has(g.end)) { clusters.push({start:pending[0].start,end:g.end,glyphs:pending}); pending=[]; }
  }
  if (pending.length) throw Error('Incomplete physical cluster.');
  return {text, glyphs, clusters, advance:cursor};
}
/** Invert the source text-space basis, not just the CTM or rotation. */
export function pageDeltaToText(delta: readonly [number,number], matrix: readonly number[]): [number,number] {
  if (matrix.length !== 6 || !finite([...delta,...matrix])) throw Error('Invalid source transform.');
  const [a,b,c,d] = matrix, det = a*d-b*c;
  const x = (d*delta[0]-c*delta[1])/det, y = (a*delta[1]-b*delta[0])/det;
  if (!finite([x,y]) || det === 0) throw Error('Singular source transform.');
  return [x,y];
}
/** No exponent notation in PDF number tokens. */
export function pdfDecimal(value: number): string {
  if (!Number.isFinite(value)) throw Error('Nonfinite PDF number.');
  const s = value.toString();
  if (!/[eE]/.test(s)) return s;
  const [mantissa,exp] = s.toLowerCase().split('e');
  const negative = mantissa.startsWith('-');
  const unsigned = negative ? mantissa.slice(1) : mantissa;
  const parts = unsigned.split('.');
  const digits = parts.join(''), point = parts[0].length + Number(exp);
  return (negative?'-':'') + (point <= 0 ? '0.'+'0'.repeat(-point)+digits : point >= digits.length ? digits+'0'.repeat(point-digits.length) : digits.slice(0,point)+'.'+digits.slice(point));
}
function emit(pieces: readonly ShowPiece[], s: GlyphTextState): string {
  if (!pieces.length) return '';
  const tokens: string[] = [];
  let hex = '';
  const flush = () => { if (hex) { tokens.push('<'+hex+'>'); hex=''; } };
  for (const p of pieces) {
    if (p.kind === 'glyph') hex += p.code.toString(16).padStart(s.codeBytes*2,'0');
    else { flush(); tokens.push(pdfDecimal(p.value)); }
  }
  flush();
  const show = '['+tokens.join(' ')+'] TJ\n';
  // Existing PH cursor convention: a number-only TJ must not accidentally apply Tc.
  return pieces.every(p=>p.kind==='adjust') && s.charSpacing !== 0 ? '0 Tc\n'+show+pdfDecimal(s.charSpacing)+' Tc\n' : show;
}
function shift(delta: number,s: GlyphTextState) {
  return delta === 0 ? '' : emit([{kind:'adjust',value:-1000*delta/(s.fontSize*s.horizontalScale)}],s);
}
function stateChange(s: GlyphTextState): string {
  return s.fontToken+' '+pdfDecimal(s.fontSize)+' Tf\n'+pdfDecimal(s.horizontalScale*100)+' Tz\n'+pdfDecimal(s.charSpacing)+' Tc\n'+pdfDecimal(s.wordSpacing)+' Tw\n'+pdfDecimal(s.rise)+' Ts\n';
}
/** Preserve prefix/suffix codes and original total cursor advance. The range is logical UTF-16,
 * but validated against the physical cluster inventory. No Tm, T*, BT/ET or graphics-state insertion. */
export function planGlyphMutation(pieces: readonly ShowPiece[], state: GlyphTextState, range: GlyphRange,
  expectedText: string, mutation: GlyphMutation) {
  const owned = buildGlyphOwnership(pieces,state);
  if (owned.text !== expectedText) throw Error('The source show changed.');
  if (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start >= range.end ||
      !owned.clusters.some(x=>x.start===range.start) || !owned.clusters.some(x=>x.end===range.end))
    throw Error('Select complete physical text clusters.');
  const selected = owned.glyphs.filter(g=>g.start>=range.start && g.end<=range.end);
  const first = selected[0].pieceIndex, end = selected.at(-1)!.pieceIndex+1;
  const head = pieces.slice(0,first), middle = pieces.slice(first,end), tail = pieces.slice(end);
  const advance = total(middle,state);
  let body: string, paintedText = owned.text.slice(range.start,range.end);
  switch (mutation.kind) {
    case 'delete':
      body=shift(advance,state); paintedText=''; break;
    case 'move':
      if (!finite([mutation.dx,mutation.dy])) throw Error('Invalid text movement.');
      body=shift(mutation.dx,state)+pdfDecimal(state.rise+mutation.dy)+' Ts\n'+emit(middle,state)+
        pdfDecimal(state.rise)+' Ts\n'+shift(-mutation.dx,state); break;
    case 'resize': {
      const {scaleX,scaleY}=mutation;
      if (!finite([scaleX,scaleY]) || scaleX<=0 || scaleY<=0) throw Error('Invalid text resize.');
      const changed={...state,fontSize:state.fontSize*scaleY,horizontalScale:state.horizontalScale*scaleX/scaleY,
        charSpacing:state.charSpacing*scaleY,wordSpacing:state.wordSpacing*scaleY};
      if (!validState(changed)) throw Error('Invalid scaled text state.');
      body=stateChange(changed)+emit(middle,changed)+stateChange(state)+shift(advance-total(middle,changed),state); break;
    }
    case 'replace': {
      if (!mutation.replacement.every(p=>validGlyph(p,state))) throw Error('Unmapped replacement code.');
      paintedText=mutation.replacement.map(p=>p.text).join('');
      body=emit(mutation.replacement,state)+shift(advance-total(mutation.replacement,state),state); break;
    }
  }
  return {payload:'\n'+emit(head,state)+body+emit(tail,state), sourceAdvance:owned.advance, selectedAdvance:advance,
    selected, expectedAfter:owned.text.slice(0,range.start)+paintedText+owned.text.slice(range.end)};
}
