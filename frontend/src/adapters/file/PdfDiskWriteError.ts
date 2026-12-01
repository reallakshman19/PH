export type PdfDiskWriteStage = 'open' | 'write' | 'close';

/** A destination was selected; an AbortError here isn't a cancelled picker. */
export class PdfDiskWriteError extends Error {
  readonly stage: PdfDiskWriteStage;

  constructor(stage: PdfDiskWriteStage, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.stage = stage;
  }
}
