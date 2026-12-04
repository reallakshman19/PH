import { useMemo } from 'react';
import { create } from 'zustand';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { createOcrExecutionPolicy, type OcrExecutionPolicy, type OcrExecutionPolicyInput } from './ocrExecutionPolicy';
import { getOcrProfile, type OcrProfileId } from './ocrProfiles';
import { useOcrStore } from './ocrStore';

const PROFILE_PROCESSING_DEFAULTS: Record<OcrProfileId, Pick<OcrExecutionPolicyInput, 'preset' | 'preprocessing'>> = {
  'clean-scan': {},
  'low-quality-scan': { preset: 'accurate', preprocessing: { mode: 'unsharp-sauvola' } },
  'table-heavy': { preset: 'accurate', preprocessing: { mode: 'contrast' } },
  'engineering-drawing': { preset: 'high' },
  'region-only': {},
  'force-ocr': {},
};

function createProfilePolicy(profileId: OcrProfileId, languageHints?: string[]): OcrExecutionPolicy {
  return createOcrExecutionPolicy({
    ...PROFILE_PROCESSING_DEFAULTS[profileId],
    domainLexicon: getOcrProfile(profileId).domainLexicon,
    languageHints: languageHints?.slice(),
  });
}

interface SessionPolicy {
  generation: number;
  documentKey: string | null;
  profileId: OcrProfileId;
  policy: OcrExecutionPolicy;
}

const useSessionOcrPreferences = create<{ current: SessionPolicy | null }>(() => ({ current: null }));

export function getOcrProcessingPolicy(): OcrExecutionPolicy {
  const current = useSessionOcrPreferences.getState().current;
  const { profileId } = useOcrStore.getState();
  return current?.generation === getDocumentSessionGeneration()
    && current.documentKey === useSessionStore.getState().documentKey
    && current.profileId === profileId
    ? current.policy : createProfilePolicy(profileId);
}

export function updateOcrProcessingPolicy(
  next: OcrExecutionPolicy | ((previous: OcrExecutionPolicy) => OcrExecutionPolicy),
): void {
  const current = typeof next === 'function' ? next(getOcrProcessingPolicy()) : next;
  useSessionOcrPreferences.setState({
    current: {
      generation: getDocumentSessionGeneration(),
      documentKey: useSessionStore.getState().documentKey,
      profileId: useOcrStore.getState().profileId,
      policy: current,
    },
  });
}

export function applyOcrProcessingProfile(profileId: OcrProfileId): void {
  const policy = createProfilePolicy(profileId, getOcrProcessingPolicy().languageHints);
  useOcrStore.getState().setOcrProfileId(profileId);
  updateOcrProcessingPolicy(policy);
}

export function useOcrProcessingPolicy(): OcrExecutionPolicy {
  const generation = useSessionStore(getDocumentSessionGeneration);
  const documentKey = useSessionStore(state => state.documentKey);
  const profileId = useOcrStore(state => state.profileId);
  const policy = useSessionOcrPreferences(state =>
    state.current?.generation === generation && state.current.documentKey === documentKey
      && state.current.profileId === profileId ? state.current.policy : undefined);
  const defaultPolicy = useMemo(() => createProfilePolicy(profileId), [profileId]);
  return policy ?? defaultPolicy;
}
