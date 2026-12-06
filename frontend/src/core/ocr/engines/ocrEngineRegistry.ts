import { isOcrTestRuntime, canRunOcrEngine } from '../ocrOutputPolicy';
import type {
  OcrEngine,
  OcrEngineRegistry,
} from './ocrEngineContract';
import { mockOcrEngine } from './mockOcrEngine';
import { tesseractJsEngine } from './tesseractJsEngine';

export function createOcrEngineRegistry(
  engines: OcrEngine[] = import.meta.env.MODE === 'test' && isOcrTestRuntime()
    ? [mockOcrEngine, tesseractJsEngine]
    : [tesseractJsEngine],
): OcrEngineRegistry {
  const byId = new Map(engines.map((engine) => [engine.id, engine]));

  return {
    getEngine(engineId: string): OcrEngine | null {
      return byId.get(engineId) ?? null;
    },

    listEngines(): OcrEngine[] {
      return [...byId.values()];
    },
  };
}

export const defaultOcrEngineRegistry = createOcrEngineRegistry();

/** Ordered real alternatives. Explicit fixture selection is still limited to
 * the existing test runtime; never choose fixture output as recovery. */
export function resolveOcrEngineCandidates(registry:OcrEngineRegistry,requested:string,fallback:readonly string[]=['tesseract-js']):OcrEngine[]{
  return [...new Set([requested,...fallback])]
    .filter(id=>id===requested||!['mock','demo-fixture'].includes(id))
    .flatMap(id=>{const engine=canRunOcrEngine(id)?registry.getEngine(id):null;return engine?[engine]:[];});
}
