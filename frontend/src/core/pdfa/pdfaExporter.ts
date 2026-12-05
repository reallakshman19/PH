/**
 * ISO 19005 (PDF/A-1b, 2b, 2u, 3b) Candidate Exporter and Internal Preflight.
 *
 * Performs genuine PDF/A remediation using `pdf-lib` + `@pdf-lib/fontkit`:
 * - Embeds missing Standard-14 fonts (OFL Liberation Sans TTF + BSD-3 Foxit PFB)
 *   with `/Length1`/`2`/`3` & `/ToUnicode` CMaps.
 * - Flattens markup appearances and normalizes surviving annotations (`/F 4`).
 * - Strips forbidden JavaScript / interactive actions / `/NeedAppearances`.
 * - Preserves embedded files; supplies association metadata for named files in PDF/A-3b.
 * - Embeds valid IEC 61966-2-1 sRGB v2.1.0 `/OutputIntents` ICC profile.
 * - Writes uncompressed XMP `/Metadata` synchronized with `/Info` and deterministic Trailer `/ID`.
 * - Disables object streams + rewrites `%PDF-1.4` header in-place for `PDF/A-1b`.
 * - Runs closed-loop `runPdfAPreflight` self-audit on final exported bytes.
 */

import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import { flattenNativePdfAnnotations } from '@/core/pdf-annotations/flattenNativePdfAnnotations';
import { computeSha256Hex } from '@/core/redaction/redactionAudit';
import { buildSrgbIccProfile } from './srgbIccProfile';
import {
  createFontRemediatorContext,
  remediateFontDictionaryInPlace,
} from './standard14Remediator';
import {
  buildPdfAXmpPacket,
  formatPdfInfoDate,
} from './xmpMetadata';
import { encodeSameRealmUtf8 } from './pfbParser';
import { runPdfAPreflight } from './pdfaPreflight';
import {
  PDFA_PROFILES,
  normalizeXmpTimestamp,
  type ExportPdfAInput,
  type ExportPdfAResult,
  type PdfAInternalPreflightReport,
} from './types';

type PdfLibNs = Awaited<ReturnType<typeof pdfLib>>;
type PDFDocumentT = import('pdf-lib').PDFDocument;
type PDFDictT = import('pdf-lib').PDFDict;
type PDFObjectT = import('pdf-lib').PDFObject;

const FORBIDDEN_ACTION_NAMES = new Set([
  'JavaScript',
  'Launch',
  'Sound',
  'Movie',
  'RichMedia',
  'ResetForm',
  'ImportData',
  'Hide',
  'SetOCGState',
  'Trans',
  'Rendition',
  'GoTo3DView',
]);

const FORBIDDEN_ANNOT_SUBTYPES = new Set([
  'Movie',
  'Sound',
  'Screen',
  '3D',
  'RichMedia',
]);

export class PdfABlockerError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'PdfABlockerError';
    this.code = code;
  }
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

async function computeDeterministicTrailerIdPair(seed: string): Promise<[string, string]> {
  const encoded = new TextEncoder().encode(seed);
  const hashHex = await computeSha256Hex(encoded);
  const firstHalf = hashHex.slice(0, 32).toUpperCase().padEnd(32, '0');
  const secondSeed = new TextEncoder().encode(`${seed}:id2`);
  const secondHash = (await computeSha256Hex(secondSeed)).slice(0, 32).toUpperCase().padEnd(32, '0');
  return [firstHalf, secondHash];
}

function patchHeaderToPdf14(bytes: Uint8Array): Uint8Array {
  // Replaces `%PDF-1.x` (first 8 bytes) with `%PDF-1.4` keeping byte offsets identical.
  if (bytes.length < 8) return bytes;
  const headerPrefix = String.fromCharCode(...bytes.subarray(0, 5));
  if (headerPrefix !== '%PDF-') return bytes;
  const patched = new Uint8Array(bytes);
  const target = '%PDF-1.4';
  for (let i = 0; i < 8; i += 1) {
    patched[i] = target.charCodeAt(i);
  }
  return patched;
}

function isActionSafe(
  actionObj: PDFObjectT | undefined,
  lib: PdfLibNs,
  lookup: (obj: PDFObjectT | undefined) => PDFObjectT | undefined,
): boolean {
  const dict = lookup(actionObj);
  if (!(dict instanceof lib.PDFDict)) return false;
  const sName = dict.lookupMaybe(lib.PDFName.of('S'), lib.PDFName)?.decodeText() ?? '';
  if (FORBIDDEN_ACTION_NAMES.has(sName) || dict.get(lib.PDFName.of('JS'))) {
    return false;
  }
  return sName === 'URI' || sName === 'GoTo' || sName === 'GoToR';
}

function stripForbiddenActionsAndForms(
  doc: PDFDocumentT,
  lib: PdfLibNs,
  remediations: string[],
): void {
  const lookup = (obj: PDFObjectT | undefined) => doc.context.lookup(obj);
  let strippedActions = 0;

  if (doc.catalog.get(lib.PDFName.of('OpenAction'))) {
    if (!isActionSafe(doc.catalog.get(lib.PDFName.of('OpenAction')), lib, lookup)) {
      doc.catalog.delete(lib.PDFName.of('OpenAction'));
      strippedActions += 1;
    }
  }
  if (doc.catalog.get(lib.PDFName.of('AA'))) {
    doc.catalog.delete(lib.PDFName.of('AA'));
    strippedActions += 1;
  }

  const names = doc.catalog.lookupMaybe(lib.PDFName.of('Names'), lib.PDFDict);
  if (names?.get(lib.PDFName.of('JavaScript'))) {
    names.delete(lib.PDFName.of('JavaScript'));
    strippedActions += 1;
  }

  const acroForm = doc.catalog.lookupMaybe(lib.PDFName.of('AcroForm'), lib.PDFDict);
  if (acroForm?.get(lib.PDFName.of('NeedAppearances'))) {
    acroForm.delete(lib.PDFName.of('NeedAppearances'));
    remediations.push('Removed AcroForm /NeedAppearances for static archival rendering.');
  }
  if (acroForm?.get(lib.PDFName.of('XFA'))) {
    acroForm.delete(lib.PDFName.of('XFA'));
    remediations.push('Removed unsupported AcroForm /XFA payload.');
  }

  for (const page of doc.getPages()) {
    if (page.node.get(lib.PDFName.of('AA'))) {
      page.node.delete(lib.PDFName.of('AA'));
      strippedActions += 1;
    }
  }

  if (strippedActions > 0) {
    remediations.push(`Removed ${strippedActions} JavaScript/additional action trigger(s).`);
  }
}

function normalizePageAnnotations(
  doc: PDFDocumentT,
  lib: PdfLibNs,
  dropApLessMarkup: boolean,
  remediations: string[],
): void {
  const lookup = (obj: PDFObjectT | undefined) => doc.context.lookup(obj);
  let removedAnnots = 0;
  let fixedFlags = 0;

  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(lib.PDFName.of('Annots'), lib.PDFArray);
    if (!annots) continue;

    const keptRefs: PDFObjectT[] = [];
    for (let i = 0; i < annots.size(); i += 1) {
      const raw = annots.get(i);
      const annot = annots.lookupMaybe(i, lib.PDFDict);
      if (!annot) continue;

      const subtype = annot.lookupMaybe(lib.PDFName.of('Subtype'), lib.PDFName)?.decodeText() ?? '';
      if (FORBIDDEN_ANNOT_SUBTYPES.has(subtype)) {
        removedAnnots += 1;
        continue;
      }

      if (annot.get(lib.PDFName.of('AA'))) {
        annot.delete(lib.PDFName.of('AA'));
      }
      if (annot.get(lib.PDFName.of('A')) && !isActionSafe(annot.get(lib.PDFName.of('A')), lib, lookup)) {
        annot.delete(lib.PDFName.of('A'));
      }

      const ap = annot.lookupMaybe(lib.PDFName.of('AP'), lib.PDFDict);
      const hasAp = Boolean(ap?.get(lib.PDFName.of('N')));
      if (!hasAp && subtype !== 'Link' && subtype !== 'Popup' && subtype !== 'FileAttachment' && dropApLessMarkup) {
        removedAnnots += 1;
        continue;
      }

      if (subtype !== 'Popup') {
        const existingF = annot.lookupMaybe(lib.PDFName.of('F'), lib.PDFNumber)?.asNumber() ?? 0;
        // Clear Invisible(1), Hidden(2), NoView(32), ToggleNoView(256) and set Print(4).
        const normalizedF = (existingF & ~(1 | 2 | 32 | 256)) | 4;
        if (normalizedF !== existingF || !annot.get(lib.PDFName.of('F'))) {
          annot.set(lib.PDFName.of('F'), lib.PDFNumber.of(normalizedF));
          fixedFlags += 1;
        }
      }

      keptRefs.push(raw);
    }

    if (keptRefs.length === 0) {
      page.node.delete(lib.PDFName.of('Annots'));
    } else if (keptRefs.length !== annots.size()) {
      page.node.set(lib.PDFName.of('Annots'), doc.context.obj(keptRefs));
    }
  }

  if (removedAnnots > 0) {
    remediations.push(`Removed ${removedAnnots} non-archival or appearance-less annotation(s).`);
  }
  if (fixedFlags > 0) {
    remediations.push(`Normalized Print flag (/F) on ${fixedFlags} annotation(s).`);
  }
}

async function remediateAllFonts(
  doc: PDFDocumentT,
  lib: PdfLibNs,
  options: ExportPdfAInput['options'],
  remediations: string[],
): Promise<void> {
  const ctx = await createFontRemediatorContext(doc, lib);
  const visitedFonts = new Set<string>();
  const visitedForms = new Set<string>();
  const lookup = (obj: PDFObjectT | undefined) => doc.context.lookup(obj);
  const ensureToUnicode = PDFA_PROFILES[options.targetConformance].requiresToUnicode;

  const processResources = async (resources: PDFDictT) => {
    const fontsDict = resources.lookupMaybe(lib.PDFName.of('Font'), lib.PDFDict);
    if (fontsDict) {
      for (const key of fontsDict.keys()) {
        const raw = fontsDict.get(key);
        const fontDict = fontsDict.lookupMaybe(key, lib.PDFDict);
        if (!fontDict) continue;
        const visitKey = raw instanceof lib.PDFRef ? raw.tag : `inline-${visitedFonts.size}`;
        if (visitedFonts.has(visitKey)) continue;
        visitedFonts.add(visitKey);

        const summary = await remediateFontDictionaryInPlace(fontDict, ctx, {
          embedStandard14Fonts: options.embedStandard14Fonts,
          substituteExternalUnembeddedFonts: options.substituteExternalUnembeddedFonts,
          ensureToUnicode,
        });
        if (summary) {
          remediations.push(summary);
        }
      }
    }

    const xobjects = resources.lookupMaybe(lib.PDFName.of('XObject'), lib.PDFDict);
    if (xobjects) {
      for (const key of xobjects.keys()) {
        const raw = xobjects.get(key);
        const formKey = raw instanceof lib.PDFRef ? raw.tag : `form-${visitedForms.size}`;
        if (visitedForms.has(formKey)) continue;
        visitedForms.add(formKey);
        const xobj = lookup(raw);
        if (xobj instanceof lib.PDFStream) {
          const subtype = xobj.dict.lookupMaybe(lib.PDFName.of('Subtype'), lib.PDFName)?.decodeText();
          if (subtype === 'Form') {
            const nestedRes = xobj.dict.lookupMaybe(lib.PDFName.of('Resources'), lib.PDFDict);
            if (nestedRes) {
              await processResources(nestedRes);
            }
          }
        }
      }
    }
  };

  for (const page of doc.getPages()) {
    const res = page.node.Resources();
    if (res) {
      await processResources(res);
    }
  }
}

function associateNamedEmbeddedFiles(
  doc: PDFDocumentT,
  lib: PdfLibNs,
  remediations: string[],
): void {
  const names = doc.catalog.lookupMaybe(lib.PDFName.of('Names'), lib.PDFDict);
  const embeddedFiles = names?.lookupMaybe(lib.PDFName.of('EmbeddedFiles'), lib.PDFDict);

  if (!embeddedFiles) return;

  // For PDF/A-3b: ensure Catalog /AF links all Filespec entries with AFRelationship & Subtype
  const collectedSpecRefs: PDFObjectT[] = [];
  const walkNode = (node: PDFDictT, visited = new Set<string>()) => {
    const arr = node.lookupMaybe(lib.PDFName.of('Names'), lib.PDFArray);
    if (arr) {
      for (let i = 0; i + 1 < arr.size(); i += 2) {
        const rawSpec = arr.get(i + 1);
        const specDict = arr.lookupMaybe(i + 1, lib.PDFDict);
        if (!specDict) continue;
        if (!specDict.get(lib.PDFName.of('AFRelationship'))) {
          specDict.set(lib.PDFName.of('AFRelationship'), lib.PDFName.of('Data'));
        }
        const ef = specDict.lookupMaybe(lib.PDFName.of('EF'), lib.PDFDict);
        const fStream = ef?.lookup(lib.PDFName.of('F'));
        if (fStream instanceof lib.PDFStream && !fStream.dict.get(lib.PDFName.of('Subtype'))) {
          fStream.dict.set(lib.PDFName.of('Subtype'), lib.PDFName.of('application/octet-stream'));
        }
        if (rawSpec instanceof lib.PDFRef) {
          collectedSpecRefs.push(rawSpec);
        } else {
          const registeredSpecRef = doc.context.register(specDict);
          arr.set(i + 1, registeredSpecRef);
          collectedSpecRefs.push(registeredSpecRef);
        }
      }
    }
    const kids = node.lookupMaybe(lib.PDFName.of('Kids'), lib.PDFArray);
    if (kids) {
      for (let i = 0; i < kids.size(); i += 1) {
        const raw = kids.get(i);
        const tag = raw instanceof lib.PDFRef ? raw.tag : `k-${i}`;
        if (visited.has(tag)) continue;
        visited.add(tag);
        const k = kids.lookupMaybe(i, lib.PDFDict);
        if (k) walkNode(k, visited);
      }
    }
  };
  walkNode(embeddedFiles);

  if (collectedSpecRefs.length > 0) {
    const afKey = lib.PDFName.of('AF');
    const existing = doc.catalog.lookupMaybe(afKey, lib.PDFArray);
    const associations = existing ?? doc.context.obj([]);
    const known = new Set(associations.asArray());
    for (const ref of collectedSpecRefs) {
      if (!known.has(ref)) {
        associations.push(ref);
        known.add(ref);
      }
    }
    if (!existing) doc.catalog.set(afKey, associations);
    remediations.push(`Registered ${collectedSpecRefs.length} attachment(s) in PDF/A-3b /AF catalog array.`);
  }
}

// ISO 19005-2/3 §6.9: a supplied /Order shall enumerate all OCGs.
// Preserve existing order and nesting and append previously unlisted groups;
// do not manufacture /Order when absent, or change visibility/radio groups.
function normalizeOptionalContentConfigurations(
  doc: PDFDocumentT,
  lib: PdfLibNs,
  remediations: string[],
): void {
  const properties = doc.catalog.lookupMaybe(lib.PDFName.of('OCProperties'), lib.PDFDict);
  if (!properties) return;
  const configurations = properties.lookupMaybe(lib.PDFName.of('Configs'), lib.PDFArray);
  const defaults = properties.lookupMaybe(lib.PDFName.of('D'), lib.PDFDict);
  const dicts = new Map<PDFDictT, string>();
  if (defaults) dicts.set(defaults, 'Default layer configuration');
  for (let index = 0; configurations && index < configurations.size(); index += 1) {
    const dict = configurations.lookupMaybe(index, lib.PDFDict);
    if (dict && !dicts.has(dict)) dicts.set(dict, `Layer configuration ${index + 1}`);
  }
  const groups = properties.lookupMaybe(lib.PDFName.of('OCGs'), lib.PDFArray);
  const key = lib.PDFName.of('Name');
  let named = 0;
  let completedOrders = 0;
  for (const [dict, label] of dicts) {
    const name = dict.lookup(key);
    if (name == null || (
      (name instanceof lib.PDFString || name instanceof lib.PDFHexString) && name.decodeText().length === 0
    )) {
      dict.set(key, lib.PDFString.of(label));
      named += 1;
    }
    const order = dict.lookup(lib.PDFName.of('Order'));
    if (!(order instanceof lib.PDFArray) || !groups) continue;

    const listed = new Set<string>();
    const seen = new Set<import('pdf-lib').PDFArray>();
    const visit = (array: import('pdf-lib').PDFArray) => {
      if (seen.has(array)) return;
      seen.add(array);
      for (const entry of array.asArray()) {
        if (entry instanceof lib.PDFRef) listed.add(entry.tag);
        const nested = doc.context.lookup(entry);
        if (nested instanceof lib.PDFArray) visit(nested);
      }
    };
    visit(order);
    let appended = false;
    for (const entry of groups.asArray()) {
      if (!(entry instanceof lib.PDFRef) || listed.has(entry.tag)) continue;
      const group = doc.context.lookup(entry);
      if (!(group instanceof lib.PDFDict) || group.lookup(lib.PDFName.of('Type')) !== lib.PDFName.of('OCG')) continue;
      order.push(entry);
      listed.add(entry.tag);
      appended = true;
    }
    if (appended) completedOrders += 1;
  }
  if (named) remediations.push(`Named ${named} unnamed layer configuration(s) without changing layer visibility.`);
  if (completedOrders) remediations.push(`Completed ${completedOrders} layer order list(s) without changing existing hierarchy or visibility.`);
}

/** Normalize rendering-neutral CID metadata for PDF/A parts 2 and 3. */
function normalizeCidFontMetadata(
  doc: PDFDocumentT,
  lib: PdfLibNs,
  remediations: string[],
): void {
  const descriptorKey = lib.PDFName.of('FontDescriptor');
  const mappingKey = lib.PDFName.of('CIDToGIDMap');
  const cidSetKey = lib.PDFName.of('CIDSet');
  const subtypeKey = lib.PDFName.of('Subtype');
  let maps = 0;
  let cidSets = 0;
  const fonts = new Set<PDFDictT>();
  const collect = (value: PDFObjectT | undefined) => {
    if (!(value instanceof lib.PDFDict)) return;
    const subtype = value.lookup(subtypeKey);
    if (subtype === lib.PDFName.of('CIDFontType2') || subtype === lib.PDFName.of('CIDFontType0')) {
      fonts.add(value);
    } else if (subtype === lib.PDFName.of('Type0')) {
      const descendants = value.lookup(lib.PDFName.of('DescendantFonts'));
      if (!(descendants instanceof lib.PDFArray)) return;
      for (const entry of descendants.asArray()) {
        const descendant = doc.context.lookup(entry);
        if (descendant instanceof lib.PDFDict) fonts.add(descendant);
      }
    }
  };
  for (const [, object] of doc.context.enumerateIndirectObjects()) collect(object);
  for (const object of fonts) {
    const subtype = object.lookup(subtypeKey);
    const type2 = subtype === lib.PDFName.of('CIDFontType2');
    if (!type2 && subtype !== lib.PDFName.of('CIDFontType0')) continue;
    const descriptor = object.lookup(descriptorKey);
    if (!(descriptor instanceof lib.PDFDict)) continue;
    const trueTypeProgram = type2 && descriptor.lookup(lib.PDFName.of('FontFile2')) instanceof lib.PDFStream;
    const embeddedProgram = trueTypeProgram || descriptor.lookup(lib.PDFName.of('FontFile3')) instanceof lib.PDFStream;
    if (!embeddedProgram) continue;

    // ISO 32000-1 Table 117: Identity is the default for omitted mappings.
    // Never replace an explicit mapping or guess an external font's mapping.
    if (trueTypeProgram && !object.has(mappingKey)) {
      object.set(mappingKey, lib.PDFName.of('Identity'));
      maps += 1;
    }

    // For parts 2/3 the CIDSet coverage hint is optional; the embedded font,
    // glyph selection (CIDToGIDMap), widths and ToUnicode data remain intact.
    if (descriptor.delete(cidSetKey)) cidSets += 1;
  }
  if (maps) remediations.push(`Made the existing default Identity glyph map explicit on ${maps} embedded CID font(s).`);
  if (cidSets) remediations.push(`Omitted ${cidSets} optional CIDSet coverage hint(s) without changing font programs or glyph mappings.`);
}

function attachSrgbOutputIntent(
  doc: PDFDocumentT,
  lib: PdfLibNs,
  remediations: string[],
): void {
  const iccBytes = buildSrgbIccProfile();
  const iccStream = doc.context.flateStream(iccBytes, {
    N: 3,
    Alternate: 'DeviceRGB',
  });
  const iccRef = doc.context.register(iccStream);

  const intentDict = doc.context.obj({
    Type: 'OutputIntent',
    S: 'GTS_PDFA1',
    OutputConditionIdentifier: lib.PDFString.of('sRGB IEC61966-2.1'),
    RegistryName: lib.PDFString.of('http://www.color.org'),
    Info: lib.PDFString.of('sRGB IEC61966-2.1'),
    DestOutputProfile: iccRef,
  });
  const intentRef = doc.context.register(intentDict);
  doc.catalog.set(lib.PDFName.of('OutputIntents'), doc.context.obj([intentRef]));
  remediations.push('Embedded IEC 61966-2-1 sRGB ICC v2.1.0 OutputIntent (/S /GTS_PDFA1).');
}

function synchronizeInfoAndXmp(
  doc: PDFDocumentT,
  lib: PdfLibNs,
  conformance: ExportPdfAInput['options']['targetConformance'],
  metadata: ExportPdfAInput['options']['metadata'],
  remediations: string[],
): void {
  const normalizedMeta = {
    ...metadata,
    createDateIso: normalizeXmpTimestamp(metadata.createDateIso),
    modifyDateIso: normalizeXmpTimestamp(metadata.modifyDateIso),
  };

  doc.setTitle(normalizedMeta.title, { showInWindowTitleBar: true });
  if (normalizedMeta.author) {
    doc.setAuthor(normalizedMeta.author);
  }
  if (normalizedMeta.subject) {
    doc.setSubject(normalizedMeta.subject);
  }
  if (normalizedMeta.keywords) {
    doc.setKeywords([normalizedMeta.keywords]);
  }
  doc.setCreator(normalizedMeta.creatorTool);
  doc.setProducer(normalizedMeta.producer);

  // Access Info dict directly to synchronize exact UTC timestamps and purge stale mismatching keys
  const infoRef = doc.context.trailerInfo.Info;
  const infoObj = infoRef ? doc.context.lookup(infoRef) : undefined;
  if (infoObj instanceof lib.PDFDict) {
    if (!normalizedMeta.author) infoObj.delete(lib.PDFName.of('Author'));
    if (!normalizedMeta.subject) infoObj.delete(lib.PDFName.of('Subject'));
    if (!normalizedMeta.keywords) infoObj.delete(lib.PDFName.of('Keywords'));
    infoObj.delete(lib.PDFName.of('Trapped'));
    infoObj.set(lib.PDFName.of('CreationDate'), lib.PDFString.of(formatPdfInfoDate(normalizedMeta.createDateIso)));
    infoObj.set(lib.PDFName.of('ModDate'), lib.PDFString.of(formatPdfInfoDate(normalizedMeta.modifyDateIso)));
  }

  if (normalizedMeta.language.trim().length > 0) {
    doc.catalog.set(lib.PDFName.of('Lang'), lib.PDFString.of(normalizedMeta.language.trim()));
  }

  // Only keep /MarkInfo when an actual /StructTreeRoot exists
  if (!doc.catalog.get(lib.PDFName.of('StructTreeRoot')) && doc.catalog.get(lib.PDFName.of('MarkInfo'))) {
    doc.catalog.delete(lib.PDFName.of('MarkInfo'));
  }

  const xmpBytes = buildPdfAXmpPacket(conformance, normalizedMeta);
  const xmpStream = doc.context.stream(xmpBytes, {
    Type: 'Metadata',
    Subtype: 'XML',
  });
  const xmpRef = doc.context.register(xmpStream);
  doc.catalog.set(lib.PDFName.of('Metadata'), xmpRef);

  remediations.push(`Synchronized XMP packet (pdfaid:${PDFA_PROFILES[conformance].part}${PDFA_PROFILES[conformance].conformance}) with Document Info.`);
}

/**
 * Exports a PDF/A candidate and reports the internal checks run on its exact
 * bytes. The requested XMP profile identifies the validation target; neither
 * that declaration nor this report establishes ISO conformance.
 */
export async function exportPdfA(
  input: ExportPdfAInput,
  executionOptions?: { signal?: AbortSignal },
): Promise<ExportPdfAResult> {
  throwIfAborted(executionOptions?.signal, 'start PDF/A archival export');
  if (!input.pdfBytes || input.pdfBytes.length === 0) {
    throw new PdfABlockerError('EMPTY_INPUT', 'Cannot export an empty PDF buffer to PDF/A.');
  }

  const { options } = input;
  const profile = PDFA_PROFILES[options.targetConformance];
  const lib = await pdfLib();

  // Preliminary inspection before mutation to fail closed on hard blockers
  const initialPreflight = await runPdfAPreflight(input.pdfBytes, options.targetConformance, {
    signal: executionOptions?.signal,
    fileName: input.fileName,
  });

  if (initialPreflight.isEncrypted) {
    throw new PdfABlockerError(
      'PDFA_ENCRYPTED_FORBIDDEN',
      'Encrypted PDFs cannot be exported to PDF/A without first removing encryption.',
    );
  }

  if (!profile.supportsTransparency && initialPreflight.hasTransparency) {
    throw new PdfABlockerError(
      'PDFA_1B_TRANSPARENCY_FORBIDDEN',
      `Transparency detected on page(s) ${initialPreflight.transparencyPages.join(', ')}, which is forbidden in PDF/A-1b. Choose PDF/A-2b or flatten transparency first.`,
    );
  }

  const unembeddedExternal = initialPreflight.fonts.filter(
    (f) => f.classification === 'unembedded-external',
  );
  if (unembeddedExternal.length > 0 && !options.substituteExternalUnembeddedFonts) {
    throw new PdfABlockerError(
      'PDFA_UNEMBEDDED_EXTERNAL_FONTS',
      `Unembedded external font(s) (${unembeddedExternal.map((f) => f.baseFont).join(', ')}) cannot be preserved without fallback font substitution enabled.`,
    );
  }

  const unembeddedStd14 = initialPreflight.fonts.filter(
    (f) => f.classification === 'unembedded-standard14-remediable',
  );
  if (unembeddedStd14.length > 0 && !options.embedStandard14Fonts) {
    throw new PdfABlockerError(
      'PDFA_UNEMBEDDED_STANDARD14_FONTS',
      `Unembedded Standard-14 font(s) (${unembeddedStd14.map((f) => f.baseFont).join(', ')}) violate PDF/A; enable Standard-14 font embedding.`,
    );
  }

  const remediationsApplied: string[] = [];
  const sourceSha256 = await computeSha256Hex(input.pdfBytes);

  let workingBytes = new Uint8Array(input.pdfBytes);
  if (options.flattenAnnotations) {
    const beforeAnnots = initialPreflight.annotationIssuesCount;
    const flattened = await flattenNativePdfAnnotations(workingBytes, undefined, { preserveFileAttachments: true });
    workingBytes = new Uint8Array(flattened);
    if (beforeAnnots > 0 || flattened.length !== input.pdfBytes.length) {
      remediationsApplied.push('Flattened native annotation appearances into page content streams.');
    }
  }

  throwIfAborted(executionOptions?.signal, 'load archival PDFDocument');
  const doc = await lib.PDFDocument.load(workingBytes, {
    throwOnInvalidObject: false,
    updateMetadata: false,
  });

  if (options.stripUnsafeActionsAndJs) {
    stripForbiddenActionsAndForms(doc, lib, remediationsApplied);
  }

  normalizePageAnnotations(doc, lib, options.flattenAnnotations, remediationsApplied);

  await remediateAllFonts(doc, lib, options, remediationsApplied);

  if (
    options.targetConformance === 'PDFA_3B' &&
    options.attachAuditSummaryInPdfA3b
  ) {
    const manifestPayload = encodeSameRealmUtf8(
      JSON.stringify(
        {
          schemaVersion: 1,
          targetConformance: options.targetConformance,
          sourceSha256,
          metadata: options.metadata,
          generatedAt: normalizeXmpTimestamp(new Date()),
        },
        null,
        2,
      ),
    );
    const now = new Date();
    await doc.attach(manifestPayload, 'pdfhub-archival-summary.json', {
      mimeType: 'application/json',
      description: 'DocSpace archival metadata and source digest summary',
      creationDate: now,
      modificationDate: now,
      afRelationship: lib.AFRelationship.Supplement,
    });
    await doc.flush();
    remediationsApplied.push('Attached archival audit summary JSON for PDF/A-3b.');
  }

  if (profile.supportsAssociatedFiles) {
    associateNamedEmbeddedFiles(doc, lib, remediationsApplied);
  }
  if (profile.part >= 2) {
    normalizeOptionalContentConfigurations(doc, lib, remediationsApplied);
    normalizeCidFontMetadata(doc, lib, remediationsApplied);
  }

  attachSrgbOutputIntent(doc, lib, remediationsApplied);

  synchronizeInfoAndXmp(
    doc,
    lib,
    options.targetConformance,
    options.metadata,
    remediationsApplied,
  );

  // Set deterministic trailer /ID array (2 byte strings required by ISO 19005)
  const [id1, id2] = await computeDeterministicTrailerIdPair(
    `${sourceSha256}:${options.targetConformance}:${options.metadata.modifyDateIso}`,
  );
  doc.context.trailerInfo.ID = doc.context.obj([
    lib.PDFHexString.of(id1),
    lib.PDFHexString.of(id2),
  ]);
  remediationsApplied.push(`Assigned deterministic two-part trailer /ID (${id1.slice(0, 8)}...).`);

  throwIfAborted(executionOptions?.signal, 'serialize archival PDF');

  const rawSaved = await doc.save({
    useObjectStreams: profile.supportsObjectStreams,
  });
  const finalBytes =
    options.targetConformance === 'PDFA_1B'
      ? patchHeaderToPdf14(rawSaved)
      : new Uint8Array(rawSaved);

  if (options.targetConformance === 'PDFA_1B') {
    remediationsApplied.push('Formatted header as %PDF-1.4 with classic uncompressed xref table.');
  }

  const exportedSha256 = await computeSha256Hex(finalBytes);
  const postExportReport = await runPdfAPreflight(finalBytes, options.targetConformance, {
    signal: executionOptions?.signal,
    fileName: input.fileName,
  });

  const remainingBlockers = postExportReport.checks.filter((c) => c.severity === 'blocker');
  const remainingWarnings = postExportReport.checks.filter(
    (c) => c.severity === 'warning' && c.id !== 'PDFA-SIG',
  );
  const internalPreflightReport: PdfAInternalPreflightReport = {
    schemaVersion: 2,
    validationStatus: 'independent-validation-required',
    validationScope: 'pdf-hub-internal-preflight-only',
    generator: 'DocSpace PDF/A Candidate Exporter',
    generatedAt: normalizeXmpTimestamp(new Date()),
    targetConformance: options.targetConformance,
    isoStandard: profile.isoStandard,
    internalChecksPassed: remainingBlockers.length === 0 && remainingWarnings.length === 0,
    sourceSha256,
    exportedSha256,
    pageCount: postExportReport.pageCount,
    metadata: postExportReport.metadata,
    remediationsApplied,
    remainingBlockers,
    remainingWarnings,
    fontAudit: postExportReport.fonts,
  };

  return {
    bytes: finalBytes,
    internalPreflightReport,
    postExportReport,
    pageCount: postExportReport.pageCount,
  };
}

export { bytesToHex };
