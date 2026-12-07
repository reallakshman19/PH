import { FIND_AND_TAG_NAME } from './labels';
import type { PDFPageProxy } from 'pdfjs-dist';
import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { PdfRendererAdapter, type TextLayerItem } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import type { MacroRecipe, PageSelector } from '@/core/macro/types';
import {
  readIsoNoteContentSpans,
  computePsIsonoteMappingHash,
  computePsIsonoteOccurrenceId,
  hasLegacyPsIsonoteMarker,
  parseVersionedPsIsonoteMarkers,
  psIsonoteMarkerSubject,
} from './psIsonoteIdentity';
import { extractPipeLineStem, normalizePsNumber, type PsIsonoteMapping } from './psIsonoteTable';
import { solvePageLayout, buildVectorCalloutPlan, type ProfessionalCalloutModel, type Obstacle } from './professional';
import type { PageScene } from '../../annotation-core/page-scene';
import { buildPageSceneFromTextLayer } from '../../pdf-analysis/page-scene-builder';
import { PIPING_ISO_PLACEMENT_POLICY } from '../../annotation-core/placement-policy';
import type {FindTagRecognitionMode,FindTagOcrOptions} from './workflowFindTag';
import type {WorkflowFindOcrCache} from './workflowOcrText';

function pageSceneToObstacles(scene: PageScene): Obstacle[] {
  return scene.obstacles
    .filter(o => o.penaltyWeight !== Infinity && o.bounds.width > 0 && o.bounds.height > 0)
    .map((o) => ({
      id: o.id,
      type: (o.penaltyWeight ?? 0) > 500 ? 'hard' : 'soft',
      source: o.kind === 'text' ? 'existing-text' : o.kind,
      rect: o.bounds,
      weight: o.kind === 'text' ? 2 : o.penaltyWeight,
    } as unknown as Obstacle));
}

export type PsIsonotePlacement = 'auto' | 'right' | 'left';
export type PsIsonoteMatchMethod = 'exact' | 'normalized' | 'joined-text-items' | 'stem' | 'pipe-line-stem';
export type PsIsonoteExistingMarkerState = 'none' | 'current' | 'stale' | 'legacy';

export interface PsIsonoteTextReference {
  psNo: string;
  pageNumber: number;
  rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  mapping: PsIsonoteMapping;
  mappingHash: string;
  occurrenceId: string;
  existingMarkerState: PsIsonoteExistingMarkerState;
  foundMappingHash?: string;
  rawMatchedText: string;
  matchMethod: PsIsonoteMatchMethod;
  textItemCount: number;
}

export interface PsIsonoteExistingAnnotation {
  psNo: string;
  pageNumber: number;
  occurrenceId: string;
  expectedMappingHash: string;
  foundMappingHash?: string;
}

export interface PsIsonoteScanResult {
  inputSha256: string;
  references: PsIsonoteTextReference[];
  detectedReferences: PsIsonoteTextReference[];
  missingPsNumbers: string[];
  skippedExisting: PsIsonoteExistingAnnotation[];
  staleExisting: PsIsonoteExistingAnnotation[];
  legacyExisting: PsIsonoteExistingAnnotation[];
  scannedPages: number[];
  warnings?: string[];
  pageDimensions: Record<number, { width: number; height: number }>;
  pageObstacles?: Record<number, Obstacle[]>;
  pageScenes?: Record<number, PageScene>;
}

export interface PsIsonoteScanOptions {
  selector: PageSelector;
  currentPage?: number;
  selectedPages?: number[];
  skipExisting?: boolean;
  signal?: AbortSignal;
  recognition?: FindTagRecognitionMode;
  ocr?:FindTagOcrOptions;
  ocrCache?:WorkflowFindOcrCache;
  continueOnPageError?: boolean;
  /** Deliver bounded page-local layout data before scanning subsequent pages. */
  scanBatchPages?:number;
  onScanBatch?:(batch:PsIsonoteScanResult)=>Promise<void>;
  tolerance?: 'stem' | 'exact' | boolean;
  pipeLineStemLength?: [number, number];
}

export interface PsIsonoteRecipeOptions {
  placement?: PsIsonotePlacement;
  noteWidth?: number;
  fontSize?: number;
  gap?: number;
  pageMargin?: number;
  includeFamily?: boolean;
  backgroundColor?: string;
  borderColor?: string;
  textColor?: string;
  tolerance?: 'stem' | 'exact' | boolean;
  pipeLineStemLength?: [number, number];
}

export interface PlannedPsIsonoteCallout extends PsIsonoteTextReference {
  box: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  professionalModel?: ProfessionalCalloutModel;
  layoutStatus?: 'placed' | 'unplaceable';
}

const PS_REFERENCE_PATTERN = /\bP\s*S\s*[-‐‑‒–—−]\s*[0-9]{2,12}(?:\s*(?:\.|\/)\s*[A-Z0-9]{1,12})*\b/gi;

function normalizeReferenceText(text: string): string {
  return text
    .toUpperCase()
    .replace(/[‐‑‒–—−]/g, '-')
    .replace(/\s+/g, '');
}

function normalizeLiteralDashes(text: string): string {
  return text.replace(/[‐‑‒–—−]/g, '-');
}

function classifyMatch(
  rawMatchedText: string,
  psNo: string,
  textItemCount: number,
  isStemMatch?: boolean,
  isPipeLineMatch?: boolean,
): PsIsonoteMatchMethod {
  if (isPipeLineMatch) return 'pipe-line-stem';
  if (isStemMatch) return 'stem';
  if (textItemCount > 1) return 'joined-text-items';
  return rawMatchedText.trim().toUpperCase() === psNo ? 'exact' : 'normalized';
}

function unionRects(items: TextLayerItem[]): PsIsonoteTextReference['rect'] | null {
  if (items.length === 0) return null;
  const left = Math.min(...items.map((item) => item.x));
  const top = Math.min(...items.map((item) => item.y));
  const right = Math.max(...items.map((item) => item.x + item.width));
  const bottom = Math.max(...items.map((item) => item.y + item.height));
  return {
    x: left,
    y: top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };
}

interface LiteralFindNode {
  ends?: PsIsonoteMapping;
  next: Map<string, LiteralFindNode>;
}

function indexLiteralFindMappings(mappings: PsIsonoteMapping[]): LiteralFindNode {
  const root: LiteralFindNode = { next: new Map() };
  for (const mapping of mappings) {
    if (!mapping.literalFind) continue;
    const key = normalizeLiteralDashes(mapping.psNo).replace(/\s+/g, ' ').trim().toUpperCase();
    let node = root;
    for (const char of key) {
      let next = node.next.get(char);
      if (!next) node.next.set(char, next = { next: new Map() });
      node = next;
    }
    node.ends = mapping;
  }
  return root;
}

const FIND_WORD = /[\p{L}\p{N}_]/u;
const FIND_IDENTIFIER_SEPARATOR = /[./-]/;
const STRUCTURED_FIND_IDENTIFIER = /^[\p{L}\p{N}_]+(?:[./-][\p{L}\p{N}_]+)+$/u;

interface ProjectedItem {
  item: TextLayerItem;
  ux: number;
  uy: number;
  perp: number;
  along: number;
  advance: number;
  fontSize: number;
}

function projectItem(item: TextLayerItem): ProjectedItem {
  const ux = item.dirX ?? 1;
  const uy = item.dirY ?? 0;
  const fontSize = Math.max(6, item.fontSize || item.height || 10);
  if (item.baseX !== undefined && item.baseY !== undefined && (Math.abs(uy) > 1e-3 || ux < 0)) {
    const perp = -item.baseX * uy + item.baseY * ux;
    const along = item.baseX * ux + item.baseY * uy;
    const advance = item.advance ?? Math.max(item.width, item.height);
    return { item, ux, uy, perp, along, advance, fontSize };
  }
  return {
    item,
    ux: 1,
    uy: 0,
    perp: item.y + item.height,
    along: item.x,
    advance: item.advance ?? item.width,
    fontSize,
  };
}

function deduplicateOverlappingTextItems(items: TextLayerItem[]): TextLayerItem[] {
  const buckets = new Map<string, TextLayerItem[]>();
  const deduped: TextLayerItem[] = [];
  for (const item of items) {
    const trimmed = item.text.trim();
    if (!trimmed) {
      deduped.push(item);
      continue;
    }
    const key = `${trimmed.toUpperCase()}:${Math.round(item.x)}:${Math.round(item.y)}`;
    const nearby = buckets.get(key) ?? [];
    const duplicate = nearby.some((existing) =>
      Math.abs(existing.x - item.x) <= 0.6
      && Math.abs(existing.y - item.y) <= 0.6
      && Math.abs(existing.width - item.width) <= 1.5
      && Math.abs(existing.height - item.height) <= 1.5,
    );
    if (duplicate) continue;
    nearby.push(item);
    buckets.set(key, nearby);
    deduped.push(item);
  }
  return deduped;
}

function scanLiteralSequence(
  root: LiteralFindNode,
  line: ProjectedItem[],
  pageNumber: number,
  mappingHashes: ReadonlyMap<string, string>,
  joinHyphenWrapped = false,
): PsIsonoteTextReference[] {
  const references: PsIsonoteTextReference[] = [];
  const chars: string[] = [];
  const positions: Array<{ projected: ProjectedItem; offset: number; length: number }> = [];
  for (const [index, entry] of line.entries()) {
    const { item } = entry;
    const clean = normalizeLiteralDashes(item.text.trim().replace(/\s+/g, ' '));
    const parts = Array.from(clean);
    const previous = line[index - 1];
    const gap = previous ? entry.along - (previous.along + previous.advance) : 0;
    const sameAxis = previous
      ? previous.ux * entry.ux + previous.uy * entry.uy > 0.96
        && Math.abs(previous.perp - entry.perp) <= Math.max(3, 0.35 * Math.min(previous.fontSize, entry.fontSize))
      : true;
    const wrappedJoin = joinHyphenWrapped && previous && !sameAxis && /[-/]$/.test(previous.item.text.trim());
    const noGap = Boolean(
      previous && !/\s$/.test(previous.item.text) && !/^\s/.test(item.text)
      && ((sameAxis && gap < Math.max(1.2, Math.min(previous.fontSize, entry.fontSize) * 0.16)) || wrappedJoin),
    );
    if (index > 0 && !noGap) {
      chars.push(' ');
      positions.push({ projected: entry, offset: 0, length: parts.length });
    }
    parts.forEach((char, offset) => {
      for (const upper of char.toUpperCase()) {
        chars.push(upper);
        positions.push({ projected: entry, offset, length: parts.length });
      }
    });
  }
  for (let start = 0; start < chars.length; start++) {
    if (FIND_WORD.test(chars[start - 1] ?? '')) continue;
    let node = root;
    // If both "Valve" and "Valve 1" are listed, keep the longer literal at
    // this exact position rather than attaching two callouts to the same text.
    let match: { mapping: PsIsonoteMapping; end: number } | undefined;
    for (let end = start; end < chars.length; end++) {
      const next = node.next.get(chars[end]);
      if (!next) break;
      node = next;
      if (!node.ends || FIND_WORD.test(chars[end + 1] ?? '')) continue;
      // Bare tokens may intentionally target a field in a compound pipe label.
      // A structured identifier already names the full tag; do not match a
      // different tag that has another joined prefix or suffix.
      if (STRUCTURED_FIND_IDENTIFIER.test(node.ends.psNo) && (
        (FIND_IDENTIFIER_SEPARATOR.test(chars[start - 1] ?? '') && FIND_WORD.test(chars[start - 2] ?? ''))
        || (FIND_IDENTIFIER_SEPARATOR.test(chars[end + 1] ?? '') && FIND_WORD.test(chars[end + 2] ?? ''))
      )) continue;
      match = { mapping: node.ends, end };
    }
    if (!match) continue;
    const { mapping, end } = match;
    const first = positions[start];
    const last = positions[end];
    const matchedItems = [...new Set(positions.slice(start, end + 1).map(({ projected }) => projected.item))];
    const rect = unionRects(matchedItems);
    if (!rect) continue;
    if (matchedItems.length === 1) {
      // PDF.js supplies item, not character bounds. Distinguish multiple
      // matches in one item using proportional offsets on that text run.
      const proj = first.projected;
      const startRatio = first.offset / first.length;
      const spanRatio = (last.offset - first.offset + 1) / first.length;
      if (Math.abs(proj.uy) <= 1e-3) {
        const totalWidth = rect.width;
        rect.x += totalWidth * (proj.ux < 0 ? 1 - startRatio - spanRatio : startRatio);
        rect.width = Math.max(1, totalWidth * spanRatio);
      } else if (Math.abs(proj.ux) <= 1e-3) {
        const totalHeight = rect.height;
        rect.y = proj.uy < 0
          ? rect.y + totalHeight * (1 - startRatio - spanRatio)
          : rect.y + totalHeight * startRatio;
        rect.height = Math.max(1, totalHeight * spanRatio);
      }
    }
    references.push({
      psNo: mapping.psNo,
      pageNumber,
      rect,
      mapping: { ...mapping },
      mappingHash: mappingHashes.get(mapping.psNo) ?? '',
      occurrenceId: '',
      existingMarkerState: 'none',
      rawMatchedText: chars.slice(start, end + 1).join(''),
      matchMethod: matchedItems.length > 1 ? 'joined-text-items' : 'exact',
      textItemCount: matchedItems.length,
    });
    start = end;
  }
  return references;
}

function rectsNearlySame(
  left: PsIsonoteTextReference['rect'],
  right: PsIsonoteTextReference['rect'],
): boolean {
  return (
    Math.abs(left.x - right.x) <= 2
    && Math.abs(left.y - right.y) <= 2
    && Math.abs(left.width - right.width) <= 3
    && Math.abs(left.height - right.height) <= 3
  );
}

function findLiteralReferences(
  root: LiteralFindNode,
  sourceItems: TextLayerItem[],
  pageNumber: number,
  mappingHashes: ReadonlyMap<string, string>,
): PsIsonoteTextReference[] {
  if (!root.next.size) return [];
  const items = deduplicateOverlappingTextItems(sourceItems)
    .filter((item) => item.text.trim())
    .map(projectItem);

  const baselineGroups: Array<{ ux: number; uy: number; perp: number; fontSize: number; entries: ProjectedItem[] }> = [];
  for (const entry of items) {
    const match = baselineGroups.find((group) =>
      group.ux * entry.ux + group.uy * entry.uy > 0.96
      && Math.abs(group.perp - entry.perp) <= Math.max(3, 0.35 * Math.min(group.fontSize, entry.fontSize)),
    );
    if (match) {
      match.entries.push(entry);
    } else {
      baselineGroups.push({
        ux: entry.ux,
        uy: entry.uy,
        perp: entry.perp,
        fontSize: entry.fontSize,
        entries: [entry],
      });
    }
  }

  const runs: ProjectedItem[][] = [];
  for (const group of baselineGroups) {
    group.entries.sort((left, right) => left.along - right.along);
    let currentRun: ProjectedItem[] = [];
    for (const entry of group.entries) {
      const previous = currentRun.at(-1);
      if (!previous) {
        currentRun.push(entry);
        continue;
      }
      const gap = entry.along - (previous.along + previous.advance);
      const minFs = Math.min(previous.fontSize, entry.fontSize);
      if (gap >= -Math.max(4, minFs * 0.45) && gap <= Math.max(8, minFs * 1.1)) {
        currentRun.push(entry);
      } else {
        runs.push(currentRun);
        currentRun = [entry];
      }
    }
    if (currentRun.length > 0) runs.push(currentRun);
  }

  const references: PsIsonoteTextReference[] = [];
  for (const run of runs) {
    references.push(...scanLiteralSequence(root, run, pageNumber, mappingHashes, false));
  }

  // Secondary stacked-label pass: bridges wrapped tags ("11-VBL-" + "20106") and tight
  // vertically stacked multi-line identifiers/labels ("PT" + "NO").
  const singleHorizRuns = runs
    .filter((run) => run.length === 1 && Math.abs(run[0].uy) <= 1e-3 && run[0].ux >= 0)
    .map((run) => run[0])
    .sort((a, b) => a.item.y - b.item.y || a.item.x - b.item.x);

  for (let i = 0; i < singleHorizRuns.length; i += 1) {
    const topEntry = singleHorizRuns[i];
    if (topEntry.item.text.trim().length > 48) continue;
    const stackedChain: ProjectedItem[] = [topEntry];
    let tail = topEntry;
    for (let k = 0; k < 2; k += 1) {
      const tailBottom = tail.item.y + tail.item.height;
      const tailCenterX = tail.item.x + tail.item.width / 2;
      // Sorted by Y: binary-search the first plausible following row, then
      // stop once vertical separation exceeds the existing matching rule.
      const lowerY=tail.item.y+tail.fontSize*0.5;
      const upperY=tailBottom+tail.fontSize*0.9;
      let lo=i+1,hi=singleHorizRuns.length;
      while(lo<hi){const mid=(lo+hi)>>>1;if(singleHorizRuns[mid].item.y<=lowerY)lo=mid+1;else hi=mid;}
      let next:ProjectedItem|undefined;
      for(let candidateIdx=lo;candidateIdx<singleHorizRuns.length;candidateIdx++){
        const candidate=singleHorizRuns[candidateIdx];
        if(candidate.item.y>upperY)break;
        if(stackedChain.includes(candidate))continue;
        if (Math.abs(candidate.fontSize - tail.fontSize) > 1.5) continue;
        const dyTop = candidate.item.y - tail.item.y;
        const gapY = candidate.item.y - tailBottom;
        if (dyTop <= tail.fontSize * 0.5 || gapY > tail.fontSize * 0.9) continue;
        const candCenterX = candidate.item.x + candidate.item.width / 2;
        if (Math.abs(candCenterX - tailCenterX) <= Math.max(12, tail.fontSize * 1.2)
          || Math.abs(candidate.item.x - tail.item.x) <= Math.max(8, tail.fontSize)){next=candidate;break;}
      }
      if (!next) break;
      stackedChain.push(next);
      tail = next;
    }
    if (stackedChain.length < 2) continue;
    const stackedRefs = scanLiteralSequence(root, stackedChain, pageNumber, mappingHashes, true)
      .filter((ref) => ref.textItemCount >= 2);
    for (const ref of stackedRefs) {
      const duplicate = references.some((existing) =>
        existing.psNo === ref.psNo && rectsNearlySame(existing.rect, ref.rect),
      );
      if (!duplicate) references.push(ref);
    }
  }

  return references;
}

function omitGeneratedCalloutText(items: TextLayerItem[]): TextLayerItem[] {
  const spans = readIsoNoteContentSpans(items);
  if (spans.length === 0) return items;
  const sourceItems: TextLayerItem[] = [];
  let previousEnd = 0;
  for (const { start, end } of spans) {
    for (let index = previousEnd; index < start; index++) sourceItems.push(items[index]);
    previousEnd = end + 1;
  }
  for (let index = previousEnd; index < items.length; index++) sourceItems.push(items[index]);
  return sourceItems;
}

export function findPsIsonoteReferencesInTextItems(
  items: TextLayerItem[],
  mappings: PsIsonoteMapping[],
  pageNumber = 1,
  mappingHashes: ReadonlyMap<string, string> = new Map(),
  options: { tolerance?: 'stem' | 'exact' | boolean, pipeLineStemLength?: [number, number] } = {},
  literalIndex = indexLiteralFindMappings(mappings),
): PsIsonoteTextReference[] {
  const uniqueItems = deduplicateOverlappingTextItems(items);
  const legacyMappings = mappings.filter((mapping) => !mapping.literalFind);
  const mappingByPs = new Map(legacyMappings.map((mapping) => [mapping.psNo, mapping]));
  let fullText = '';
  const itemSpans: Array<{ start: number; end: number; item: TextLayerItem }> = [];

  for (const item of uniqueItems) {
    const start = fullText.length;
    fullText += item.text;
    const end = fullText.length;
    itemSpans.push({ start, end, item });
    fullText += ' ';
  }

  const references = findLiteralReferences(literalIndex, uniqueItems, pageNumber, mappingHashes);
  PS_REFERENCE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = PS_REFERENCE_PATTERN.exec(fullText)) !== null) {
    const psNo = normalizePsNumber(normalizeReferenceText(match[0]));
    if (!psNo) continue;
    let mapping = mappingByPs.get(psNo);
    let isStemMatch = false;
    if (!mapping && options.tolerance !== 'exact' && options.tolerance !== false) {
      const stem = psNo.split(/[./]/)[0];
      mapping = legacyMappings.find((m) => {
        const mStem = m.psNo.split(/[./]/)[0];
        return mStem === stem;
      });
      if (mapping) isStemMatch = true;
    }
    if (!mapping) continue;

    const matchStart = match.index;
    const matchEnd = match.index + match[0].length;
    const matchedItems = itemSpans
      .filter((span) => span.start < matchEnd && span.end > matchStart)
      .map((span) => span.item);
    const rect = unionRects(matchedItems);
    if (!rect) continue;

    const rawMatchedText = match[0];
    references.push({
      psNo,
      pageNumber,
      rect,
      mapping: { ...mapping },
      mappingHash: mappingHashes.get(mapping.psNo) ?? mappingHashes.get(psNo) ?? '',
      occurrenceId: '',
      existingMarkerState: 'none',
      rawMatchedText,
      matchMethod: classifyMatch(rawMatchedText, psNo, matchedItems.length, isStemMatch, false),
      textItemCount: matchedItems.length,
    });
  }

  if (options.tolerance !== 'exact' && options.tolerance !== false) {
    const matchedMappingRows = new Set(references.map((r) => r.mapping.sourceRow));
    const unmatchedMappingsWithPipe = legacyMappings.filter(
      (m) => !matchedMappingRows.has(m.sourceRow) && Boolean(m.pipeLineStem),
    );

    if (unmatchedMappingsWithPipe.length > 0) {
      const [min, max] = options.pipeLineStemLength || [6, 9];
      const PIPE_LINE_PATTERN = new RegExp(`\\b(?:[A-Z0-9/.\\-"′']+-)*[A-Z]([0-9]{${min},${max}})(?:-[A-Z0-9/.\\-"′']+)*\\b`, 'gi');
      PIPE_LINE_PATTERN.lastIndex = 0;

      while ((match = PIPE_LINE_PATTERN.exec(fullText)) !== null) {
        const pldStem = extractPipeLineStem(match[0], { pipeLineStemLength: options.pipeLineStemLength });
        if (!pldStem) continue;

        const candidateMappings = unmatchedMappingsWithPipe.filter((m) => m.pipeLineStem === pldStem);
        if (candidateMappings.length === 0) continue;

        const matchStart = match.index;
        const matchEnd = match.index + match[0].length;
        const matchedItems = itemSpans
          .filter((span) => span.start < matchEnd && span.end > matchStart)
          .map((span) => span.item);
        const rect = unionRects(matchedItems);
        if (!rect) continue;

        const rawMatchedText = match[0];
        for (const mapping of candidateMappings) {
          references.push({
            psNo: mapping.psNo,
            pageNumber,
            rect: { ...rect },
            mapping: { ...mapping },
            mappingHash: mappingHashes.get(mapping.psNo) ?? '',
            occurrenceId: '',
            existingMarkerState: 'none',
            rawMatchedText,
            matchMethod: classifyMatch(rawMatchedText, mapping.psNo, matchedItems.length, false, true),
            textItemCount: matchedItems.length,
          });
          matchedMappingRows.add(mapping.sourceRow);
        }
        for (let idx = unmatchedMappingsWithPipe.length - 1; idx >= 0; idx--) {
          if (matchedMappingRows.has(unmatchedMappingsWithPipe[idx].sourceRow)) {
            unmatchedMappingsWithPipe.splice(idx, 1);
          }
        }
        if (unmatchedMappingsWithPipe.length === 0) break;
      }
    }
  }

  return references;
}

function resolvePageNumbers(
  selector: PageSelector,
  pageCount: number,
  currentPage: number | undefined,
  selectedPages: number[],
): number[] {
  const allPages = Array.from({ length: pageCount }, (_, index) => index + 1);
  switch (selector.mode) {
    case 'all':
      return allPages;
    case 'current':
      return currentPage && currentPage >= 1 && currentPage <= pageCount ? [currentPage] : [];
    case 'selected':
      return Array.from(new Set(selectedPages))
        .filter((page) => page >= 1 && page <= pageCount)
        .sort((a, b) => a - b);
    case 'range': {
      const from = Math.max(1, Math.min(selector.from, selector.to));
      const to = Math.min(pageCount, Math.max(selector.from, selector.to));
      return allPages.filter((page) => page >= from && page <= to);
    }
    case 'list':
      return Array.from(new Set(selector.pages))
        .filter((page) => page >= 1 && page <= pageCount)
        .sort((a, b) => a - b);
    case 'odd':
      return allPages.filter((page) => page % 2 === 1);
    case 'even':
      return allPages.filter((page) => page % 2 === 0);
  }
}

function existingAnnotation(
  reference: PsIsonoteTextReference,
): PsIsonoteExistingAnnotation {
  return {
    psNo: reference.psNo,
    pageNumber: reference.pageNumber,
    occurrenceId: reference.occurrenceId,
    expectedMappingHash: reference.mappingHash,
    ...(reference.foundMappingHash
      ? { foundMappingHash: reference.foundMappingHash }
      : {}),
  };
}

export async function scanPsIsonoteReferences(
  bytes: Uint8Array,
  mappings: PsIsonoteMapping[],
  options: PsIsonoteScanOptions,
): Promise<PsIsonoteScanResult> {
  const lease = await PdfRendererAdapter.acquireDocument(bytes);
  try {
    const [inputSha256, mappingHashEntries] = await Promise.all([
      FileAdapter.hashBytes(bytes),
      Promise.all(
        mappings.map(async (mapping) => [
          mapping.psNo,
          await computePsIsonoteMappingHash(mapping),
        ] as const),
      ),
    ]);
    const doc = lease.doc;
    const mappingHashes = new Map(mappingHashEntries);
    const literalIndex = indexLiteralFindMappings(mappings);
    const scannedPages = resolvePageNumbers(
      options.selector,
      doc.numPages,
      options.currentPage,
      options.selectedPages ?? [],
    );
    const references: PsIsonoteTextReference[] = [];
    const detectedReferences: PsIsonoteTextReference[] = [];
    const skippedExisting: PsIsonoteExistingAnnotation[] = [];
    const staleExisting: PsIsonoteExistingAnnotation[] = [];
    const legacyExisting: PsIsonoteExistingAnnotation[] = [];
    const pageDimensions: Record<number, { width: number; height: number }> = {};
    const pageObstacles: Record<number, Obstacle[]> = {};
    const pageScenes: Record<number, PageScene> = {};
    const foundPsNumbers = new Set<string>();
    const warnings: string[] = [];

    const batchPages:number[]=[];
    const requested=options.scanBatchPages;
    const size=typeof requested==='number'&&Number.isFinite(requested)&&requested>0?Math.max(1,Math.floor(requested)):Math.max(1,scannedPages.length);
    async function flushBatch(){
      if(!options.onScanBatch||!batchPages.length)return;
      throwIfAborted(options.signal,'Find and Tag scan batch');
      await options.onScanBatch({inputSha256,references:[...references],detectedReferences:[...detectedReferences],missingPsNumbers:[],skippedExisting:[...skippedExisting],staleExisting:[...staleExisting],legacyExisting:[...legacyExisting],scannedPages:[...batchPages],warnings:[...warnings],pageDimensions:{...pageDimensions},pageObstacles:{...pageObstacles},pageScenes:{...pageScenes}});
      references.length=detectedReferences.length=skippedExisting.length=staleExisting.length=legacyExisting.length=warnings.length=batchPages.length=0;
      for(const key of Object.keys(pageDimensions))delete pageDimensions[Number(key)];
      for(const key of Object.keys(pageObstacles))delete pageObstacles[Number(key)];
      for(const key of Object.keys(pageScenes))delete pageScenes[Number(key)];
    }
    for (const pageNumber of scannedPages) {
      throwIfAborted(options.signal,'scan Find and Tag page');
      let page: PDFPageProxy | undefined;
      try {
        page = await doc.getPage(pageNumber);
        let nativeItems:TextLayerItem[]=[];
        try{nativeItems=await PdfRendererAdapter.getPageTextItems(page,1);}
        catch(error){throwIfAborted(options.signal,'Find native text');if(!options.continueOnPageError)throw error;warnings.push('Page '+pageNumber+': native text unavailable: '+String(error));}
        const hasNative=nativeItems.some(item=>item.text.trim());
        const mode=options.recognition??'native';
        let items=nativeItems;
        // Auto inspects page image operators too, not just native text presence.
        // The shared rasterizer skips proven text-only pages without rendering.
        if(mode==='ocr'||mode==='mixed'||mode==='auto'){
          try{
            const {recognizeWorkflowFindPage,mergeWorkflowFindText}=await import('./workflowOcrText');
            const result=await recognizeWorkflowFindPage(doc,page,inputSha256,options.signal,mode,options.ocr,options.ocrCache);
            warnings.push(...result.warnings.map(w=>'Page '+pageNumber+': '+w));
            if(result.usedOcr){
              if(result.items.length){items=mergeWorkflowFindText(nativeItems,result.items);warnings.push('Page '+pageNumber+': OCR supplemented native text; review recognition accuracy.');}
              else if(!hasNative)warnings.push('Page '+pageNumber+': no usable OCR words.');
              if(!result.complete)warnings.push('Page '+pageNumber+': OCR incomplete; retained available text.');
            }
          }catch(error){throwIfAborted(options.signal,'Find OCR');warnings.push('Page '+pageNumber+': OCR unavailable; retained native text. '+String(error));}
        }else if(!hasNative&&options.continueOnPageError)warnings.push('Page '+pageNumber+': no native text; enable OCR if needed.');
        // Hidden generated markers must be read from native text, not OCR.
        const pageText = nativeItems.map((item) => item.text).join(' ');
        const pageMarkers = parseVersionedPsIsonoteMarkers(pageText);
        const dims = PdfRendererAdapter.getPageDimensions(page);
        pageDimensions[pageNumber] = dims;
        const unresolvedReferences = findPsIsonoteReferencesInTextItems(
          omitGeneratedCalloutText(items),
          mappings,
          pageNumber,
          mappingHashes,
          options,
          literalIndex,
        );
        // Pages without matches do not need retained dense layout scenes.
        if(unresolvedReferences.length){const scene=buildPageSceneFromTextLayer(pageNumber,dims.width,dims.height,items);pageScenes[pageNumber]=scene;pageObstacles[pageNumber]=pageSceneToObstacles(scene);}
        const pageReferences = await Promise.all(
          unresolvedReferences.map(async (reference) => ({
            ...reference,
            occurrenceId: await computePsIsonoteOccurrenceId({
              inputSha256,
              pageNumber,
              psNo: reference.psNo,
              rect: reference.rect,
            }),
          })),
        );

        const seenOccurrenceIds = new Set<string>();
        for (const reference of pageReferences) {
          if (seenOccurrenceIds.has(reference.occurrenceId)) continue;
          seenOccurrenceIds.add(reference.occurrenceId);
          const subject = psIsonoteMarkerSubject(reference.psNo);
          const currentMarker = pageMarkers.find((marker) =>
            marker.psNo === subject &&
            marker.mappingHash === reference.mappingHash &&
            marker.occurrenceId === reference.occurrenceId,
          );
          const staleMarker = pageMarkers.find((marker) =>
            marker.psNo === subject &&
            marker.occurrenceId === reference.occurrenceId &&
            marker.mappingHash !== reference.mappingHash,
          );
          const markerState: PsIsonoteExistingMarkerState = currentMarker
            ? 'current'
            : staleMarker
              ? 'stale'
              : !reference.mapping.literalFind && hasLegacyPsIsonoteMarker(pageText, reference.psNo)
                ? 'legacy'
                : 'none';
          const resolvedReference: PsIsonoteTextReference = {
            ...reference,
            existingMarkerState: markerState,
            ...(staleMarker ? { foundMappingHash: staleMarker.mappingHash } : {}),
          };

          detectedReferences.push(resolvedReference);
          foundPsNumbers.add(reference.psNo);

          if (options.skipExisting !== false && markerState !== 'none') {
            const existing = existingAnnotation(resolvedReference);
            if (markerState === 'current') skippedExisting.push(existing);
            if (markerState === 'stale') staleExisting.push(existing);
            if (markerState === 'legacy') legacyExisting.push(existing);
            continue;
          }

          references.push(resolvedReference);
        }
      } catch(error) {
        throwIfAborted(options.signal,'Find and Tag scan');
        if(!options.continueOnPageError)throw error;
        warnings.push('Page '+pageNumber+': scan incomplete: '+String(error));
      } finally {
        page?.cleanup();
      }
      if(options.onScanBatch){batchPages.push(pageNumber);if(batchPages.length>=size)await flushBatch();}
    }
    await flushBatch();

    const missingPsNumbers = mappings
      .map((mapping) => mapping.psNo)
      .filter((psNo) => !foundPsNumbers.has(psNo));

    return {
      inputSha256,
      references,
      detectedReferences,
      missingPsNumbers,
      skippedExisting,
      staleExisting,
      legacyExisting,
      scannedPages,
      warnings,
      pageDimensions,
      pageObstacles,
      pageScenes,
    };
  } finally {
    await lease.release();
  }
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(value, maximum));
}

function boxesOverlap(
  left: PlannedPsIsonoteCallout['box'],
  right: PlannedPsIsonoteCallout['box'],
  clearance: number,
): boolean {
  return !(
    left.x + left.width + clearance <= right.x ||
    right.x + right.width + clearance <= left.x ||
    left.y + left.height + clearance <= right.y ||
    right.y + right.height + clearance <= left.y
  );
}

export function formatCalloutTag(mapping: PsIsonoteMapping, includeFamily = true): string {
  const familyText = includeFamily && mapping.family ? mapping.family : mapping.psNo;
  if (mapping.tagNo && mapping.tagNo.trim()) {
    const cleanTagNo = mapping.tagNo.trim().replace(/^Tag\s*(No\.?)?\s*/i, '');
    if (includeFamily && mapping.family) {
      return `Tag No. ${cleanTagNo}, ${mapping.family}`;
    }
    return `Tag No. ${cleanTagNo}, ${mapping.psNo}`;
  }
  return `Tag: ${familyText}`;
}

function estimateCalloutHeight(
  mapping: PsIsonoteMapping,
  width: number,
  fontSize: number,
  includeFamily = true,
): number {
  const padding = 8;
  const usableWidth = Math.max(40, width - padding * 2);
  const charactersPerLine = Math.max(12, Math.floor(usableWidth / Math.max(4, fontSize * 0.55)));
  const tagHeader = formatCalloutTag(mapping, includeFamily);
  const tagLines = Math.max(1, Math.ceil(tagHeader.length / charactersPerLine));
  const noteText = formatIsonoteWithConfidence(mapping);
  const noteLines = Math.max(1, Math.ceil((noteText.length + 10) / charactersPerLine));
  const totalLines = tagLines + noteLines;
  return Math.max(52, Math.ceil(padding * 2 + totalLines * fontSize * 1.35 + 4));
}

function chooseInitialBox(
  reference: PsIsonoteTextReference,
  dimensions: { width: number; height: number },
  width: number,
  height: number,
  placement: PsIsonotePlacement,
  gap: number,
  margin: number,
): PlannedPsIsonoteCallout['box'] {
  const rightX = reference.rect.x + reference.rect.width + gap;
  const leftX = reference.rect.x - gap - width;
  const canUseRight = rightX + width <= dimensions.width - margin;
  const canUseLeft = leftX >= margin;

  let x: number;
  if (placement === 'right') {
    x = canUseRight ? rightX : canUseLeft ? leftX : dimensions.width - margin - width;
  } else if (placement === 'left') {
    x = canUseLeft ? leftX : canUseRight ? rightX : margin;
  } else {
    x = canUseRight
      ? rightX
      : canUseLeft
        ? leftX
        : clamp(reference.rect.x, margin, dimensions.width - margin - width);
  }

  const y = clamp(
    reference.rect.y + reference.rect.height / 2 - height / 2,
    margin,
    Math.max(margin, dimensions.height - margin - height),
  );

  return { x, y, width, height };
}

export function planPsIsonoteCallouts(
  scan: PsIsonoteScanResult,
  options: PsIsonoteRecipeOptions = {},
  // AD-09: Callers MUST pass a PageScene map — not a raw obstacle list.
  // Pass scan.pageScenes from scanPsIsonoteReferences, or an empty record for tests.
  pageScenes: Record<number, PageScene> = scan.pageScenes ?? {},
): PlannedPsIsonoteCallout[] {
  const placement = options.placement ?? 'auto';
  const configuredWidth = options.noteWidth ?? 220;
  const fontSize = options.fontSize ?? 10;
  const gap = options.gap ?? 8;
  const margin = options.pageMargin ?? 12;
  const includeFamily = options.includeFamily ?? true;
  const backgroundColor = options.backgroundColor;
  const borderColor = options.borderColor;
  const textColor = options.textColor;
  const planned: PlannedPsIsonoteCallout[] = [];
  const byPage = new Map<number, PlannedPsIsonoteCallout[]>();

  const sorted = [...scan.references].sort((left, right) =>
    left.pageNumber - right.pageNumber ||
    left.rect.y - right.rect.y ||
    left.rect.x - right.rect.x,
  );

  for (const reference of sorted) {
    const dimensions = scan.pageDimensions[reference.pageNumber];
    if (!dimensions) continue;
    const width = clamp(configuredWidth, 120, Math.max(120, dimensions.width - margin * 2));
    const height = estimateCalloutHeight(reference.mapping, width, fontSize, includeFamily);
    const box = chooseInitialBox(reference, dimensions, width, height, placement, gap, margin);
    const pageBoxes = byPage.get(reference.pageNumber) ?? [];

    let attempts = 0;
    while (pageBoxes.some((existing) => boxesOverlap(box, existing.box, 4)) && attempts < 80) {
      box.y += 8;
      if (box.y + box.height > dimensions.height - margin) {
        box.y = margin + (attempts % 4) * 4;
        box.x = clamp(box.x - width - gap, margin, dimensions.width - margin - width);
      }
      attempts += 1;
    }

    const callout: PlannedPsIsonoteCallout = { ...reference, box };
    pageBoxes.push(callout);
    byPage.set(reference.pageNumber, pageBoxes);
    planned.push(callout);
  }

  // Integrate Professional Vector Callout & Obstacle-Aware Layout Engine
  for (const [pageNumber, pageCallouts] of byPage.entries()) {
    const dimensions = scan.pageDimensions[pageNumber];
    if (!dimensions || pageCallouts.length === 0) continue;

    const occurrenceInputs = pageCallouts.map((c, idx) => {
      const tagString = formatCalloutTag(c.mapping, includeFamily);
      const noteText = formatIsonoteWithConfidence(c.mapping);
      const targetPoint = {
        x: Math.round((c.rect.x + c.rect.width / 2) * 10) / 10,
        y: Math.round((c.rect.y + c.rect.height / 2) * 10) / 10,
      };
      return {
        id: c.occurrenceId || `${c.psNo}-${idx}`,
        psNo: c.psNo,
        tag: tagString,
        note: `ISO Note: ${noteText}`,
        confidence: c.mapping.confidence || 'HIGH',
        targetPoint,
        pageNumber,
        preferredWidth: c.box.width,
        fontSize,
        preferredPlacement: (placement !== 'auto' ? placement : undefined) as 'left' | 'right' | undefined,
        backgroundColor,
        borderColor,
        textColor,
      };
    });

    const pageScene = pageScenes[pageNumber];
    const obstacles = pageScene ? pageSceneToObstacles(pageScene) : (scan.pageObstacles?.[pageNumber] || []);
    const titleBlockRect = pageScene?.protectedRegions.find(r => r.kind === 'title-block')?.bounds;
    const solution = solvePageLayout(occurrenceInputs, {
      pageWidth: dimensions.width,
      pageHeight: dimensions.height,
      pageMargin: margin,
      titleBlockRect,
      obstacles,
      policy: PIPING_ISO_PLACEMENT_POLICY,
    });

    const resultsByOccurrence=new Map(solution.results.map(result=>[result.occurrenceId,result]));
    for (let i = 0; i < pageCallouts.length; i++) {
      const callout = pageCallouts[i];
      const input = occurrenceInputs[i];
      const result = resultsByOccurrence.get(input.id);

      if (result?.status === 'placed' && result.callout) {
        callout.box = result.callout.box;
        callout.professionalModel = result.callout;
        callout.layoutStatus = 'placed';
      } else {
        callout.professionalModel = buildVectorCalloutPlan(
          input.id,
          input.psNo,
          input.tag,
          input.note,
          input.confidence,
          input.targetPoint,
          callout.box,
          { fontSize, backgroundColor, borderColor, textColor },
        );
        callout.layoutStatus = result?.status ?? 'unplaceable';
      }
    }
  }

  return planned;
}

export function formatIsonoteWithConfidence(mapping: PsIsonoteMapping): string {
  return mapping.isonote;
}

export function buildPsIsonoteAnnotationRecipe(
  scan: PsIsonoteScanResult,
  options: PsIsonoteRecipeOptions = {},
): { recipe: MacroRecipe; callouts: PlannedPsIsonoteCallout[] } {
  const callouts = planPsIsonoteCallouts(scan, options, scan.pageScenes ?? {});
  const placements = callouts.map((callout) => {
    if (!callout.professionalModel || !callout.mappingHash || !callout.occurrenceId) {
      throw new Error(`Missing placement or marker identity for ${callout.psNo} on page ${callout.pageNumber}.`);
    }
    return {
      pageNumber: callout.pageNumber,
      callout: structuredClone(callout.professionalModel),
      mappingHash: callout.mappingHash,
    };
  });
  return {
    recipe: {
      id: `ps_isonote_annotation_${Date.now()}`,
      name: FIND_AND_TAG_NAME,
      steps: placements.length ? [{ op: 'place_isonote_batch', placements }] : [],
    },
    callouts,
  };
}
