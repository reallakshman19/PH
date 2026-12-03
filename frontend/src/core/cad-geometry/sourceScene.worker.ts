import { buildSourceScene, type SourceSceneInput } from './sourceScene';

self.onmessage = ({ data }: MessageEvent<SourceSceneInput>) => {
  try {
    self.postMessage({ scene: buildSourceScene(data) });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'CAD path extraction failed.' });
  }
};
