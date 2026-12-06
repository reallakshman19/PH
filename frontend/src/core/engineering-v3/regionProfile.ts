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
  | 'section-v3'
  | 'assembly-section-v3'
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
  const section = effectiveRegion.view==='section';
  const assembly = effectiveRegion.view==='assembly-section';
  const primaryEngine = section?'section-v3':assembly?'assembly-section-v3':PRIMARY_ENGINE_BY_PURPOSE[purpose] ?? 'native-cad';
  const discipline: EngineeringDiscipline =
    rec?.discipline && rec.discipline !== 'unknown'
      ? rec.discipline
      : DEFAULT_DISCIPLINE_BY_PURPOSE[purpose];
  const source: RecognitionSource = rec?.source ?? 'auto';
  const targets: RecognitionTarget[] =
    section?['native-geometry']:assembly?['native-geometry','dimensions']:rec?.targets !== undefined
      ? [...rec.targets]
      : [...DEFAULT_TARGETS_BY_PURPOSE[purpose]];
  const secondaryEngines = section||assembly?[]:secondaryEnginesFor(purpose, primaryEngine, targets, effectiveRegion);
  const ocrProfile = section||assembly?undefined:defaultOcrProfileForPurpose(purpose, effectiveRegion);
  const advisories: string[] = [];
  if(assembly)advisories.push('Assembly section: editable 2D linework and printed dimension evidence, not pipe-wall, quantity or XYZ recognition.');
  if (purpose === 'structural' || purpose === 'equipment' || (purpose === 'mixed' && (targets.includes('supports') || targets.includes('equipment')))) {
    advisories.push('Structural/equipment recognition in this phase retains editable native geometry without fabricating unsupported components.');
  }
  const engineeringProfile = section||assembly||USES_ENGINEERING_PROFILE.has(purpose)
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

function clusterUniqueCoords(values: number[], tol = 2.5): number[] {
  if (!values.length) return [];
  const sorted = [...values].sort((a, b) => a - b);
  const clusters = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - clusters[clusters.length - 1] > tol) clusters.push(sorted[i]);
  }
  return clusters;
}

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

  const hSpans: { y: number; x0: number; x1: number; len: number }[] = [];
  const vSpans: { x: number; y0: number; y1: number; len: number }[] = [];
  let diagonalLines = 0;
  let closedShapes = 0;
  const openStrokeWidths: number[] = [];

  for (const path of paths) {
    if (path.content || path.paintingOp === 'clip-only') continue;
    const fullEllipse = path.analytic && Math.abs(path.analytic.sweep) >= 2*Math.PI-1e-5;
    const closes = path.subpaths.map(sub => {
      const a=sub.points[0], b=sub.points.at(-1);
      // PDF producers may return to the starting point without a close-path operator.
      return sub.isClosed || Boolean(a&&b&&sub.points.length>=4&&Math.hypot(b.x-a.x,b.y-a.y)<=0.1);
    });
    if (fullEllipse || closes.some(Boolean)) closedShapes++;
    for (const [index,sub] of path.subpaths.entries()) {
      const closed = Boolean(fullEllipse) || closes[index];
      if (sub.operations.length < 2) continue;
      for (let i = 1; i < sub.points.length; i++) {
        const a = sub.points[i - 1];
        const b = sub.points[i];
        const dx = Math.abs(b.x - a.x);
        const dy = Math.abs(b.y - a.y);
        const len = Math.hypot(dx, dy);
        if (len < 2) continue;
        if (dy <= dx * 0.05) hSpans.push({ y: (a.y + b.y) / 2, x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), len });
        else if (dx <= dy * 0.05) vSpans.push({ x: (a.x + b.x) / 2, y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y), len });
        else if (!closed && Math.min(dx, dy) / Math.max(dx, dy) > 0.25) diagonalLines++;
      }
      if (!closed && Number.isFinite(path.strokeWidth) && path.strokeWidth > 0) {
        openStrokeWidths.push(path.strokeWidth);
      }
    }
  }

  const instrumentTagCount = new Set(texts.flatMap(text=>text.split(/\s+/).filter(t=>INSTRUMENT_TAG_RE.test(t)))).size;

  // Instrument bubbles / tags + closed shapes + lines -> P&ID / PEFS (prioritized over frame lines)
  if (instrumentTagCount >= 2 && closedShapes >= 2 && paths.length >= 4) {
    return {
      purpose: 'schematic',
      discipline: 'process',
      view: 'schematic',
      representation: 'centerline',
      reason: 'Instrument tags and closed symbol shapes detected.',
    };
  }

  // Genuine ruled table: multiple aligned same-width horizontal rows crossed by shared vertical columns,
  // not a broad ISO/piping sheet with diagonal isometric geometry.
  const longH = hSpans.filter(s => s.len >= 20);
  const longV = vSpans.filter(s => s.len >= 12);
  const hRowLevels = clusterUniqueCoords(longH.map(s => s.y), 2.5);
  const vColLevels = clusterUniqueCoords(longV.map(s => s.x), 2.5);
  const maxHLen = longH.reduce((m, s) => Math.max(m, s.len), 0);
  const regularRows = maxHLen > 0 ? longH.filter(s => s.len >= maxHLen * 0.65).length : 0;
  const maxVLen = longV.reduce((m, s) => Math.max(m, s.len), 0);
  const regularCols = maxVLen > 0 ? longV.filter(s => s.len >= maxVLen * 0.55).length : 0;
  const isRuledTableGrid =
    hRowLevels.length >= 4 &&
    vColLevels.length >= 3 &&
    regularRows >= 3 &&
    regularCols >= 2 &&
    diagonalLines < 3 &&
    paths.length >= 6;

  if (isRuledTableGrid) {
    return {
      purpose: 'material-table',
      discipline: 'piping',
      ocrProfile: 'ruled-table',
      reason: 'Regular multi-row and multi-column ruled table grid detected.',
    };
  }

  // Repeated separated thick line family or isometric diagonal piping -> piping
  const orthoCount = hSpans.length + vSpans.length;
  const viewGuess: SourceRegion['view'] | undefined =
    diagonalLines >= 3 && diagonalLines >= orthoCount * 0.15 ? 'isometric' : undefined;
  if (openStrokeWidths.length >= 3) {
    const sorted = [...openStrokeWidths].sort((a, b) => a - b);
    const thin = sorted[Math.floor(sorted.length * 0.25)];
    const thickCount = sorted.filter(w => w >= thin * 1.45 && (w - thin) >= 0.15).length;
    if (thickCount >= 3 || (diagonalLines >= 4 && paths.length >= 4)) {
      return {
        purpose: 'piping',
        discipline: 'piping',
        ...(viewGuess ? { view: viewGuess } : {}),
        representation: 'thick-line',
        reason: viewGuess === 'isometric' ? 'Isometric diagonal piping network detected.' : 'Repeated thick connected line family detected.',
      };
    }
  }
  if (diagonalLines >= 4 && paths.length >= 4) {
    return {
      purpose: 'piping',
      discipline: 'piping',
      view: 'isometric',
      representation: 'centerline',
      reason: 'Diagonal isometric geometry detected.',
    };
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
