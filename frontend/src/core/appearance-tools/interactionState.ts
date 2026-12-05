import { create } from 'zustand';
import type { AppearanceSnapshot, AppearanceField } from './contracts';

// Session-local appearance clipboard and interaction state. This module does
// not import any editor stores or subscribe to a particular workspace.
interface MatchState {
  phase: 'idle' | 'source' | 'targets';
  source: AppearanceSnapshot | null;
  sourceId: string | null;
  generation: number;
  fields: readonly AppearanceField[] | undefined;
  clipboard: AppearanceSnapshot | null;
  message: string;
}
export const useMatchProperties = create<MatchState>(() => ({
  phase: 'idle', source: null, sourceId: null, generation: -1, fields: undefined, clipboard: null, message: '',
}));

