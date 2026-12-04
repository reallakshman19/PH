import type {
  ExistingTextFontDecoders,
} from './fontDecoding';
import type {
  ExistingTextSpan,
  ExistingTextTransform,
} from './types';

export interface ExistingTextDecodedContentStream {
  streamIndex: number;
  streamRef: string | null;
  decodedBytes: Uint8Array;
}

export type ExistingTextContentStreamDiagnosticCode =
  | 'NON_RAW_CONTENT_STREAM'
  | 'CONTENT_STREAM_DECODE_FAILED';

export interface ExistingTextContentStreamDiagnostic {
  streamIndex: number;
  streamRef: string | null;
  code:
    ExistingTextContentStreamDiagnosticCode;
  message: string;
}

export interface ExistingTextContentStreamReadResult {
  pageIndex: number;
  complete: boolean;
  streams:
    ExistingTextDecodedContentStream[];
  diagnostics:
    ExistingTextContentStreamDiagnostic[];
  /** Per page font resource name (without leading slash): how to decode its string bytes. */
  fontDecoders?:
    ExistingTextFontDecoders;
}

export type ExistingTextSimpleStringEncoding =
  | 'ascii-literal'
  | 'ascii-hex';

export interface ExistingTextSimpleTextOperatorBase {
  streamIndex: number;
  streamRef: string | null;
  /** Physical Do operand path from page contents to the scoped Form. */
  formPath?: readonly { streamIndex: number; streamRef: string | null; operandStart: number; formName: string }[];
  operatorIndex: number;
  operatorRange: {
    start: number;
    end: number;
  };
  operandRange: {
    start: number;
    end: number;
  };
  decodedText: string;
  encoding:
    ExistingTextSimpleStringEncoding;
  fontResourceName: string;
  fontSizePt: number;
  textMatrix:
    ExistingTextTransform;
  /**
   * Character (Tc) and word (Tw) spacing in page-space points per glyph /
   * per single-byte space, when the operator was matched in page space.
   * Absent for the legacy exact-subset scanner, which rejects Tc/Tw.
   */
  spacingPt?: {
    char: number;
    word: number;
  };
}

export interface ExistingTextTjOperator
  extends ExistingTextSimpleTextOperatorBase {
  operator: 'Tj';
}

export interface ExistingTextSingleStringTjArrayOperator
  extends ExistingTextSimpleTextOperatorBase {
  operator: 'TJ';
  arrayRange: {
    start: number;
    end: number;
  };
}

export interface ExistingTextNextLineShowOperator extends ExistingTextSimpleTextOperatorBase {
  operator: "'" | '"';
}

export function isNextLineTextShow(operator: unknown): operator is "'" | '"' {
  return operator === "'" || operator === '"';
}

export type ExistingTextSimpleTextOperator =
  | ExistingTextNextLineShowOperator
  | ExistingTextTjOperator
  | ExistingTextSingleStringTjArrayOperator;

export type ExistingTextNativeTextOperator =
  ExistingTextSimpleTextOperator;

export interface ExistingTextContentScanResult {
  complete: boolean;
  candidates:
    ExistingTextSimpleTextOperator[];
  diagnostics: string[];
}

export type ExistingTextProvenanceUnmappedReason =
  | 'SPAN_NOT_NATIVE_REPLACEMENT_CANDIDATE'
  | 'INCOMPLETE_CONTENT_STREAM_SET'
  | 'UNSUPPORTED_CONTENT_STREAM_SYNTAX'
  | 'SPAN_OUTSIDE_SIMPLE_TEXT_SUBSET'
  | 'NO_SIMPLE_TEXT_OPERATOR_MATCH'
  | 'AMBIGUOUS_SIMPLE_TEXT_OPERATOR_MATCH';

export type ExistingTextProvenanceMatchResult =
  | {
      status: 'matched';
      spanId: string;
      provenance:
        ExistingTextSimpleTextOperator;
    }
  | {
      status: 'unmapped';
      spanId: string;
      reason:
        ExistingTextProvenanceUnmappedReason;
      candidateCount: number;
      diagnostics: string[];
    };

export interface ExistingTextProvenanceMatchInput {
  span: ExistingTextSpan;
  content:
    ExistingTextContentStreamReadResult;
}
