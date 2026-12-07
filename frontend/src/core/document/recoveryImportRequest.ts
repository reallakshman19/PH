export const RECOVERY_IMPORT_EVENT = 'docplane:import-recovery-data';

export function requestRecoveryImport() {
  document.dispatchEvent(new Event(RECOVERY_IMPORT_EVENT));
}
