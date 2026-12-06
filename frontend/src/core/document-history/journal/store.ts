import type {
  HistoryJournalManifest,
} from './types';

export interface HistoryJournalStoreCapabilities {
  readonly persistent: boolean;
}

export interface HistoryJournalStore {
  readonly id: string;
  readonly capabilities: Readonly<HistoryJournalStoreCapabilities>;

  /**
   * Atomically replace one manifest. A rejected save must leave the previously
   * visible manifest unchanged so document transactions can roll back safely.
   */
  save(
    manifest: HistoryJournalManifest,
  ): Promise<void>;
  /** Independently preserve an already-issued state-only write when primary storage fails. */
  retainRecoveryDraft?(baseline: HistoryJournalManifest, latest: HistoryJournalManifest,options?:{initialAdmission?:boolean}): Promise<void>;
  /** Atomic comparison for recovery publication where supported. */
  saveIfCurrent?(expected:HistoryJournalManifest|null,next:HistoryJournalManifest):Promise<boolean>;
  /** Retention roots only; never substitute archived claims for active journals. */
  listRecoveryReferences?():Promise<HistoryJournalManifest[]>;
  /** Diagnostic export only: these records do not authorize native mutations. */
  listRecoveryDrafts?(journalId:string):Promise<import('@/core/document/localRecoveryInventory').LocalRecoveryInventory<{
    version:1;baseline:HistoryJournalManifest;latest:HistoryJournalManifest;
  }>>;
  load(
    journalId: string,
  ): Promise<HistoryJournalManifest | null>;
  listByOriginalRevision(
    originalRevisionId: string,
  ): Promise<HistoryJournalManifest[]>;
  /** Deterministic complete inventory for cross-document reachability scans. */
  listAll(): Promise<HistoryJournalManifest[]>;
  remove(
    journalId: string,
  ): Promise<void>;
}
