import { create } from 'zustand';
import { useSessionStore } from '@/core/session/store';
import { useToastStore } from '@/core/toast/store';
import { captureDocumentMutationOwner, isDocumentSessionOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { formValuesEqual, reconcileFormRevision } from './formRevisionReconciliation';
import { extractPdfFormFields } from './acroFormEngine';
import type { AcroFormFieldDescriptor, AcroFormFieldValue } from './types';

export interface AcroFormState {
  documentKey: string | null;
  fields: AcroFormFieldDescriptor[];
  /** Values in the working PDF, not the last successful disk receipt. */
  sourceValues: Record<string, AcroFormFieldValue>;
  initialValues: Record<string, AcroFormFieldValue>;
  values: Record<string, AcroFormFieldValue>;
  dirtyFieldNames: string[];
  highlightFields: boolean;
  loading: boolean;
}

export interface AcroFormActions {
  hydrateFromBytes: (documentKey: string, bytes: Uint8Array) => Promise<void>;
  setFieldValue: (fieldName: string, value: AcroFormFieldValue) => void;
  resetFormValues: () => void;
  markSaved: () => void;
  toggleHighlightFields: () => void;
  clearForm: () => void;
  getChangedFieldValues: () => Record<string, AcroFormFieldValue>;
  getPublicationFieldValues: () => Record<string, AcroFormFieldValue>;
}

let hydrationSeq = 0;
let hydratedOwner: DocumentMutationOwner | undefined;
let pending: { key: string; bytes: Uint8Array; owner?: DocumentMutationOwner; promise: Promise<void> } | undefined;

function sourceOwnerCurrent(owner: DocumentMutationOwner): boolean {
  const session = useSessionStore.getState();
  return isDocumentSessionOwnerCurrent(owner)
    && owner.session.documentKey === session.documentKey
    && owner.session.workingBytes === session.workingBytes;
}

function sameSourceLineage(owner: DocumentMutationOwner | undefined): boolean {
  return Boolean(owner && hydratedOwner && isDocumentSessionOwnerCurrent(hydratedOwner)
    && owner.generation === hydratedOwner.generation
    && owner.session.originalBytes === hydratedOwner.session.originalBytes);
}

/** Synchronize the existing form model before publication rather than capture
 * a stale revision during extraction. Do not parse a document twice. */
export async function prepareAcroFormPublication(owner: DocumentMutationOwner): Promise<void> {
  const { documentKey, workingBytes } = owner.session;
  if (!documentKey || !workingBytes || !sourceOwnerCurrent(owner)) return;
  if (pending?.key === documentKey && pending.bytes === workingBytes && pending.owner
      && sourceOwnerCurrent(pending.owner)) {
    await pending.promise;
  } else if (hydratedOwner && !sourceOwnerCurrent(hydratedOwner)) {
    await useAcroFormStore.getState().hydrateFromBytes(documentKey, workingBytes);
  }
}

export const useAcroFormStore = create<AcroFormState & AcroFormActions>((set, get) => ({
  documentKey: null,
  fields: [],
  sourceValues: {},
  initialValues: {},
  values: {},
  dirtyFieldNames: [],
  highlightFields: true,
  loading: false,

  hydrateFromBytes: (documentKey, bytes) => {
    const candidate = captureDocumentMutationOwner();
    const owner = candidate.session.documentKey === documentKey && candidate.session.workingBytes === bytes
      ? candidate : undefined;
    if (owner && pending?.key === documentKey && pending.bytes === bytes && pending.owner && sourceOwnerCurrent(pending.owner)) {
      return pending.promise;
    }
    if (owner && hydratedOwner && sourceOwnerCurrent(hydratedOwner) && get().documentKey === documentKey && !get().loading) {
      return Promise.resolve();
    }
    const seq = ++hydrationSeq;
    const preserve = sameSourceLineage(owner);
    // Until extraction completes, never label old fields with a new revision.
    if (!preserve) {
      hydratedOwner = undefined;
      set({ documentKey: null, fields: [], sourceValues: {}, initialValues: {}, values: {}, dirtyFieldNames: [], loading: true });
    } else set({ loading: true });
    const promise = (async () => {
      const extracted = await extractPdfFormFields(bytes);
      if (seq !== hydrationSeq || (owner && !sourceOwnerCurrent(owner))) return;
      const previous = preserve && sameSourceLineage(owner) ? get() : undefined;
      const { conflicts, ...next } = reconcileFormRevision(extracted.fields, previous);
      hydratedOwner = owner;
      set({ documentKey, fields: [...extracted.fields], ...next, loading: false });
      if (conflicts.length) useToastStore.getState().addToast({
        type: 'info', title: 'Form fields changed in the PDF',
        message: 'Previous form values could not be carried to changed or removed fields: ' + conflicts.join(', '),
      });
    })().finally(() => { if (seq === hydrationSeq) pending = undefined; });
    pending = { key: documentKey, bytes, owner, promise };
    return promise;
  },

  setFieldValue: (fieldName, value) => {
    set((state) => {
      const nextValues = {
        ...state.values,
        [fieldName]: Array.isArray(value) ? [...value] : value,
      };
      const dirtyFieldNames = Object.keys(nextValues).filter(
        (name) => !formValuesEqual(nextValues[name], state.initialValues[name]),
      );
      return {
        values: nextValues,
        dirtyFieldNames,
      };
    });
    if (get().dirtyFieldNames.length > 0) {
      const session = useSessionStore.getState();
      session.setDocumentDirty(true);
      session.setDirty(true);
    }
  },

  resetFormValues: () => {
    set((state) => ({
      values: { ...state.initialValues },
      dirtyFieldNames: [],
    }));
  },

  markSaved: () => {
    set((state) => ({
      initialValues: { ...state.values },
      dirtyFieldNames: [],
    }));
  },

  toggleHighlightFields: () => {
    set((state) => ({ highlightFields: !state.highlightFields }));
  },

  clearForm: () => {
    hydrationSeq += 1;
    hydratedOwner = undefined;
    pending = undefined;
    set({
      documentKey: null,
      fields: [],
      sourceValues: {},
      initialValues: {},
      values: {},
      dirtyFieldNames: [],
      loading: false,
    });
  },

  // Save publishes a copy and clears dirty flags, but does not replace the
  // working PDF. Subsequent publication must still apply those source deltas.
  getPublicationFieldValues: () => {
    const state = get();
    // A new session can open the exact same hash. A matching key alone must
    // not authorize form deltas from the preceding session.
    if (hydratedOwner && !sourceOwnerCurrent(hydratedOwner)) return {};
    const out: Record<string, AcroFormFieldValue> = {};
    for (const name of Object.keys(state.values)) {
      if (!formValuesEqual(state.values[name], state.sourceValues[name])) out[name] = state.values[name]!;
    }
    return out;
  },

  getChangedFieldValues: () => {
    const state = get();
    const out: Record<string, AcroFormFieldValue> = {};
    for (const fieldName of state.dirtyFieldNames) {
      if (fieldName in state.values) {
        out[fieldName] = state.values[fieldName]!;
      }
    }
    return out;
  },
}));
