/** Shared binary signature detection for image picking and PDF execution. */
export function detectWorkflowImageMime(bytes:Uint8Array):'image/png'|'image/jpeg'|null {
  if(bytes.length>=8&&[137,80,78,71,13,10,26,10].every((value,i)=>bytes[i]===value))return 'image/png';
  if(bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'image/jpeg';
  return null;
}

type SupportedImageMime='image/png'|'image/jpeg';
type ParsedImageSource={bytes:Uint8Array;mimeType:SupportedImageMime};
const detectImageMime=detectWorkflowImageMime;
function decodeBase64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '');

  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    throw new Error('Invalid base64 image data.');
  }

  const decoder = globalThis.atob;

  if (typeof decoder !== 'function') {
    throw new Error('Base64 decoder is unavailable in this runtime.');
  }

  const binary = decoder(clean);

  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function parseDataImageSource(source: string): ParsedImageSource {
  const value = source.trim();

  if (/^\s*javascript:/i.test(value)) {
    throw new Error('Unsafe image source blocked: javascript URL.');
  }

  if (/^\s*data:text\/html/i.test(value)) {
    throw new Error('Unsafe image source blocked: data:text/html is not allowed.');
  }

  if (/^\s*data:/i.test(value)) {
    const match = /^data:(image\/png|image\/jpeg|image\/jpg);base64,(.+)$/i.exec(value);

    if (!match) {
      throw new Error('Unsafe image source blocked: only data:image/png and data:image/jpeg are allowed.');
    }

    const declaredMime: SupportedImageMime =
      match[1].toLowerCase() === 'image/jpg'
        ? 'image/jpeg'
        : match[1].toLowerCase() as SupportedImageMime;

    const bytes = decodeBase64ToBytes(match[2]);
    const detectedMime = detectImageMime(bytes);

    if (!detectedMime) {
      throw new Error('Unsafe image source blocked: image bytes are not PNG or JPEG.');
    }

    if (declaredMime !== detectedMime) {
      throw new Error(`Unsafe image source blocked: declared ${declaredMime} but detected ${detectedMime}.`);
    }

    return {
      bytes,
      mimeType: detectedMime,
    };
  }

  const bytes = decodeBase64ToBytes(value);
  const detectedMime = detectImageMime(bytes);

  if (!detectedMime) {
    throw new Error('Unsafe image source blocked: raw base64 image is not PNG or JPEG.');
  }

  return {
    bytes,
    mimeType: detectedMime,
  };
}

