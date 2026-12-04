import type { CadHarvestedPath, CadTextAnchor } from '../cad-geometry/types';
import type { CadContent } from '../engineering-canvas/cadContent';
import type {
  EngineeringDiscipline,
  RecognitionSource,
  RecognitionTarget,
  RegionPurpose,
  SourceRegion,
  SourceRegionOcrProfile,
} from '../engineering-workspace/sourceRegions';
import { profileForRegion, type RegionProfile } from './contracts';

export type RecognitionEngineId =
  | 'native-cad'
  | 'piping-v3'
  | 'schematic-v3'
  | 'structural-v3'
  | 'equipment-v3'
  | 'ocr-table'
  | 'dimensions-v3'
  | 'coordinates-v3'
  | 'symbol-legend'
  | 'symbol-template'
  | 'ocr-text'
  | 'metadata-v3'
  | 'mixed-v3'
  | 'exclusion';

export interface ResolvedRegionProfile {
  regionId: string;
  purpose: RegionPurpose;
  discipline: EngineeringDiscipline;
  primaryEngine: RecognitionEngineId;
  secondaryEngines: RecognitionEngineId[];
  source: RecognitionSource;
  targets: RecognitionTarget[];
  engineeringProfile?: RegionProfile;
  ocrProfile?: SourceRegionOcrProfile;
  advisories?: string[];
}

const DEFAULT_TARGETS_BY_PURPOSE: Readonly<Record<RegionPurpose, readonly RecognitionTarget[]>> = {
  unknown: ['native-geometry'],
  'general-cad': ['native-geometry'],
  piping: ['pipe-routes', 'fittings', 'dimensions', 'coordinates'],
  schematic: ['process-links', 'signal-links', 'equipment', 'instruments', 'off-page-connectors'],
  structural: ['native-geometry', 'supports', 'dimensions'],
  equipment: ['equipment', 'native-geometry', 'symbols', 'dimensions'],
  'material-table': ['material-items', 'tables'],
  dimensions: ['dimensions', 'text'],
  coordinates: ['coordinates', 'text'],
  'symbol-legend': ['symbols', 'text', 'tables'],
  'symbol-example': ['symbols', 'native-geometry'],
  'text-notes': ['text'],
  'drawing-metadata': ['text'],
  mixed: ['native-geometry', 'pipe-routes', 'fittings', 'dimensions', 'coordinates', 'text', 'tables'],
  exclusion: [],
};

const DEFAULT_DISCIPLINE_BY_PURPOSE: Readonly<Record<RegionPurpose, EngineeringDiscipline>> = {
  unknown: 'unknown',
  'general-cad': 'general',
  piping: 'piping',
  schematic: 'process',
  structural: 'structural',
  equipment: 'mechanical',
  'material-table': 'piping',
  dimensions: 'general',
  coordinates: 'general',
  'symbol-legend': 'general',
  'symbol-example': 'general',
  'text-notes': 'general',
  'drawing-metadata': 'general',
  mixed: 'general',
  exclusion: 'unknown',
};

const PRIMARY_ENGINE_BY_PURPOSE: Readonly<Record<RegionPurpose, RecognitionEngineId>> = {
  'general-cad': 'native-cad',
  piping: 'piping-v3',
  schematic: 'schematic-v3',
  structural: 'structural-v3',
  equipment: 'equipment-v3',
  'material-table': 'ocr-table',
  dimensions: 'dimensions-v3',
  coordinates: 'coordinates-v3',
  'symbol-legend': 'symbol-legend',
  'symbol-example': 'symbol-template',
  'text-notes': 'ocr-text',
  'drawing-metadata': 'metadata-v3',
  mixed: 'mixed-v3',
  exclusion: 'exclusion',
  unknown: 'native-cad',
};

function inferLegacyPurpose(region: SourceRegion): RegionPurpose {
  if (region.ocrProfile === 'ruled-table') return 'material-table';
  if (region.ocrProfile) return 'text-notes';
  if (region.view === 'schematic') return 'schematic';
  if (
    (region.view === 'plan' || region.view === 'elevation' || region.view === 'isometric') &&
    (region.lines === 'centerline' || region.lines === 'paired-outlines')
  ) {
    return 'piping';
  }
  return 'unknown';
}

function defaultOcrProfileForPurpose(purpose: RegionPurpose, region: SourceRegion): SourceRegionOcrProfile | undefined {
  if (region.ocrProfile) return region.ocrProfile;
  if (purpose === 'material-table') return 'ruled-table';
  if (purpose === 'text-notes' || purpose === 'drawing-metadata' || purpose === 'dimensions' || purpose === 'coordinates' || purpose === 'symbol-legend') {
    return 'clean-text';
  }
  return undefined;
}

function secondaryEnginesFor(
  purpose: RegionPurpose,
  primary: RecognitionEngineId,
  targets: readonly RecognitionTarget[],
  region: SourceRegion,
): RecognitionEngineId[] {
  if (purpose === 'exclusion') return [];
  const engines = new Set<RecognitionEngineId>();
  const targetSet = new Set(targets);
  if (purpose === 'piping' || purpose === 'mixed') {
    if (targetSet.has('dimensions')) engines.add('dimensions-v3');
    if (targetSet.has('coordinates')) engines.add('coordinates-v3');
    if (targetSet.has('material-items') || targetSet.has('tables')) engines.add('ocr-table');
    if (targetSet.has('symbols')) engines.add('symbol-template');
  }
  if (purpose === 'schematic' || purpose === 'mixed') {
    if (targetSet.has('equipment')) engines.add('equipment-v3');
    if (targetSet.has('symbols')) engines.add('symbol-template');
    if (targetSet.has('text')) engines.add('ocr-text');
  }
  if (purpose === 'mixed') {
    if (targetSet.has('pipe-routes')) engines.add('piping-v3');
    if (targetSet.has('process-links') || targetSet.has('signal-links')) engines.add('schematic-v3');
    if (targetSet.has('native-geometry')) engines.add('native-cad');
  }
  if (purpose === 'structural' || purpose === 'equipment') {
    engines.add('native-cad');
    if (targetSet.has('dimensions')) engines.add('dimensions-v3');
  }
  if (purpose === 'dimensions' || purpose === 'coordinates' || purpose === 'drawing-metadata' || purpose === 'symbol-legend') {
    engines.add('ocr-text');
    if (purpose === 'symbol-legend') engines.add('native-cad');
  }
  if (purpose === 'symbol-example') {
    engines.add('native-cad');
  }
  if (purpose === 'general-cad' && (targetSet.has('text') || region.ocrProfile)) {
    engines.add(region.ocrProfile === 'ruled-table' ? 'ocr-table' : 'ocr-text');
  }
  engines.delete(primary);
  return [...engines];
}

const USES_ENGINEERING_PROFILE = new Set<RegionPurpose>([
  'unknown',
  'general-cad',
  'piping',
  'schematic',
  'structural',
  'equipment',
  'dimensions',
  'coordinates',
  'symbol-legend',
  'symbol-example',
  'mixed',
]);

/**
 * Pure single-function configuration resolver following C00.01a / C00.04a precedence:
 * 1. Explicit runtime/user overrides (including empty targets / false / 0)
 * 2. Saved region recognition settings
 * 3. Legacy compatible region metadata (view, scale, lines, ocrProfile)
 * 4. Purpose-specific defaults
 * 5. General CAD fallback (explicit 'unknown' never guesses piping)
 */
export function resolveRegionProfile(
  region: SourceRegion,
  explicitOverride?: Partial<NonNullable<SourceRegion['recognition']>> & {
    ocrProfile?: SourceRegionOcrProfile;
  },
): ResolvedRegionProfile {
  const saved = region.recognition;
  const purpose: RegionPurpose =
    explicitOverride?.purpose !== undefined
      ? explicitOverride.purpose
      : saved !== undefined
        ? saved.purpose
        : inferLegacyPurpose(region);
  const effectiveRegion: SourceRegion = explicitOverride
    ? {
      ...region,
      ...(explicitOverride.ocrProfile !== undefined ? { ocrProfile: explicitOverride.ocrProfile } : {}),
      recognition: {
        ...(saved ?? { purpose }),
        ...explicitOverride,
        purpose,
        ...(explicitOverride.advanced !== undefined || saved?.advanced !== undefined
          ? { advanced: { ...saved?.advanced, ...explicitOverride.advanced } }
          : {}),
      },
    }
    : region;
  const rec = effectiveRegion.recognition;
  const primaryEngine = PRIMARY_ENGINE_BY_PURPOSE[purpose] ?? 'native-cad';
  const discipline: EngineeringDiscipline =
    rec?.discipline && rec.discipline !== 'unknown'
      ? rec.discipline
      : DEFAULT_DISCIPLINE_BY_PURPOSE[purpose];
  const source: RecognitionSource = rec?.source ?? 'auto';
  const targets: RecognitionTarget[] =
    rec?.targets !== undefined
      ? [...rec.targets]
      : [...DEFAULT_TARGETS_BY_PURPOSE[purpose]];
  const secondaryEngines = secondaryEnginesFor(purpose, primaryEngine, targets, effectiveRegion);
  const ocrProfile = defaultOcrProfileForPurpose(purpose, effectiveRegion);
  const advisories: string[] = [];
  if (purpose === 'structural' || purpose === 'equipment' || (purpose === 'mixed' && (targets.includes('supports') || targets.includes('equipment')))) {
    advisories.push('Structural/equipment recognition in this phase retains editable native geometry without fabricating unsupported components.');
  }
  const engineeringProfile = USES_ENGINEERING_PROFILE.has(purpose)
    ? { ...profileForRegion(effectiveRegion), purpose, targets }
    : undefined;

  return {
    regionId: effectiveRegion.id,
    purpose,
    discipline,
    primaryEngine,
    secondaryEngines,
    source,
    targets,
    ...(engineeringProfile ? { engineeringProfile } : {}),
    ...(ocrProfile ? { ocrProfile } : {}),
    ...(advisories.length ? { advisories } : {}),
  };
}

export interface RegionProfileSuggestion {
  purpose: RegionPurpose;
  discipline?: EngineeringDiscipline;
  view?: SourceRegion['view'];
  representation?: NonNullable<SourceRegion['recognition']>['representation'];
  ocrProfile?: SourceRegionOcrProfile;
  reason: string;
}

const INSTRUMENT_TAG_RE = /^(?:[PFTL][ITCASR]{1,3}|PSV|XV|HV|MOV|SDV|ESDV|BDV|PCV|FCV|LCV|TCV|UZV)[- ]?\d+[A-Z0-9-]*$/i;

/**
 * Suggest a region purpose from available source geometry/text without requiring
 * confidence gates or overriding explicit user labels.
 */
export function suggestRegionProfile(input: {
  paths?: readonly CadHarvestedPath[];
  text?: readonly Pick<CadTextAnchor, 'text'>[];
  ocr?: readonly CadContent[];
}): RegionProfileSuggestion {
  const paths = input.paths ?? [];
  const texts = [
    ...(input.text ?? []).map(t => t.text.trim()),
    ...(input.ocr ?? []).flatMap(c => (c.kind === 'text' ? [c.text.trim()] : [])),
  ].filter(Boolean);

  let horizontalLines = 0;
  let verticalLines = 0;
  let closedShapes = 0;
  const openStrokeWidths: number[] = [];

  for (const path of paths) {
    if (path.content || path.paintingOp === 'clip-only') continue;
    const isClosed = Boolean(path.analytic) || path.subpaths.some(s => s.isClosed);
    if (isClosed) closedShapes++;
    for (const sub of path.subpaths) {
      if (sub.isClosed || sub.operations.length < 2) continue;
      for (let i = 1; i < sub.points.length; i++) {
        const a = sub.points[i - 1];
        const b = sub.points[i];
        const dx = Math.abs(b.x - a.x);
        const dy = Math.abs(b.y - a.y);
        if (dx + dy < 2) continue;
        if (dy <= dx * 0.05) horizontalLines++;
        else if (dx <= dy * 0.05) verticalLines++;
      }
      if (Number.isFinite(path.strokeWidth) && path.strokeWidth > 0) {
        openStrokeWidths.push(path.strokeWidth);
      }
    }
  }

  // Dense orthogonal grid -> table
  if (horizontalLines >= 4 && verticalLines >= 3 && paths.length >= 6) {
    return {
      purpose: 'material-table',
      discipline: 'piping',
      ocrProfile: 'ruled-table',
      reason: 'Dense horizontal and vertical table grid detected.',
    };
  }

  // Instrument bubbles / tags + closed shapes + lines -> P&ID / PEFS
  const instrumentTagCount = texts.filter(t => INSTRUMENT_TAG_RE.test(t)).length;
  if (instrumentTagCount >= 2 && closedShapes >= 2 && paths.length >= 4) {
    return {
      purpose: 'schematic',
      discipline: 'process',
      view: 'schematic',
      representation: 'centerline',
      reason: 'Instrument tags and closed symbol shapes detected.',
    };
  }

  // Repeated thick connected lines -> piping
  if (openStrokeWidths.length >= 3) {
    const sorted = [...openStrokeWidths].sort((a, b) => a - b);
    const thin = sorted[Math.floor(sorted.length * 0.25)];
    const thickCount = sorted.filter(w => w >= Math.max(1.2, thin * 2)).length;
    if (thickCount >= 3) {
      return {
        purpose: 'piping',
        discipline: 'piping',
        representation: 'thick-line',
        reason: 'Repeated thick connected line family detected.',
      };
    }
  }

  // Mostly text -> notes
  if (texts.length >= 4 && texts.length >= paths.length * 1.5) {
    return {
      purpose: 'text-notes',
      discipline: 'general',
      ocrProfile: 'clean-text',
      reason: 'Predominantly text content detected.',
    };
  }

  // Repeated closed geometric objects -> CAD / equipment
  if (closedShapes >= 3 && closedShapes >= paths.length * 0.5) {
    return {
      purpose: 'general-cad',
      discipline: 'general',
      reason: 'Repeated closed geometric objects detected.',
    };
  }

  return {
    purpose: 'unknown',
    discipline: 'unknown',
    reason: 'General CAD fallback.',
  };
}
