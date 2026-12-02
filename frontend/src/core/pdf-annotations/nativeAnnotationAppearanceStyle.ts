type PdfLib = typeof import('pdf-lib');
type PDFArray = import('pdf-lib').PDFArray;
type PDFDict = import('pdf-lib').PDFDict;

export function readNumbers(array: PDFArray, key: string, lib: PdfLib): number[] {
  const values: number[] = [];
  for (let index = 0; index < array.size(); index += 1) {
    const item = array.lookup(index);
    if (!(item instanceof lib.PDFNumber) || !Number.isFinite(item.asNumber())) {
      throw new Error('invalid /' + key);
    }
    values.push(item.asNumber());
  }
  return values;
}

export function readStroke(annotation: PDFDict, lib: PdfLib): { width: number; dash: number[] } {
  const bs = annotation.lookupMaybe(lib.PDFName.of('BS'), lib.PDFDict);
  const border = bs ? undefined : annotation.lookupMaybe(lib.PDFName.of('Border'), lib.PDFArray);
  const style = bs?.lookupMaybe(lib.PDFName.of('S'), lib.PDFName)?.decodeText() ?? 'S';
  if (style !== 'S' && style !== 'D') throw new Error('unsupported /BS border style /' + style);
  if (border && border.size() < 3) throw new Error('invalid /Border');
  const width = (bs
    ? bs.lookupMaybe(lib.PDFName.of('W'), lib.PDFNumber)?.asNumber()
    : border?.lookupMaybe(2, lib.PDFNumber)?.asNumber()) ?? 1;
  const pattern = bs && style === 'D'
    ? bs.lookupMaybe(lib.PDFName.of('D'), lib.PDFArray)
    : border?.lookupMaybe(3, lib.PDFArray);
  const defaultDash = style === 'D' ? [3] : [];
  const dash = pattern ? readNumbers(pattern, bs ? 'BS/D' : 'Border', lib) : defaultDash;
  if (!Number.isFinite(width) || width < 0) throw new Error('invalid border width');
  if (dash.some((value) => value < 0) || (dash.length && dash.every((value) => value === 0))) {
    throw new Error('invalid border dash pattern');
  }
  return { width, dash };
}

export function colorCommand(annotation: PDFDict, key: 'C' | 'IC', lib: PdfLib): string | null {
  const raw = annotation.lookupMaybe(lib.PDFName.of(key), lib.PDFArray);
  if (!raw) return key === 'C' ? '0 G' : null;
  const channels = readNumbers(raw, key, lib);
  if (channels.length === 0) return null;
  const operators = { 1: ['G', 'g'], 3: ['RG', 'rg'], 4: ['K', 'k'] } as const;
  const count = channels.length;
  if ((count !== 1 && count !== 3 && count !== 4) || channels.some((channel) => channel < 0 || channel > 1)) {
    throw new Error('invalid /' + key + ' color');
  }
  return channels.map(lib.numberToString).join(' ') + ' ' + operators[count][key === 'C' ? 0 : 1];
}
