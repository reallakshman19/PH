import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const reportDir = path.join(root, 'reports');
const reportPath = path.join(reportDir, 'writer-overlay-v2-certification-report.json');

const VITEST_SERIAL_ARGS = ['--pool=forks', '--maxWorkers=1'];
const CERT_NODE_OPTIONS = mergeNodeOptions(process.env.NODE_OPTIONS, '--max-old-space-size=4096');

const commands = [
  {
    name: 'typecheck',
    command: 'npm',
    args: ['run', 'typecheck'],
  },
  {
    name: 'mojibake-audit',
    command: 'npm',
    args: ['run', 'audit:no-mojibake'],
  },
  {
    name: 'writer-v2-focused-tests',
    command: process.execPath,
    args: [
      vitestEntrypoint(),
      'run',
      ...VITEST_SERIAL_ARGS,
      'src/core/writer-v2/coordinateTransform.test.ts',
      'src/core/writer-v2/writerCommandStore.test.ts',
      'src/core/writer-v2/writerElementFactory.tableImage.test.ts',
      'src/core/writer-v2/persistence/documentFingerprint.test.ts',
      'src/core/writer-v2/persistence/indexedDbWriterStore.test.ts',
      'src/core/writer-v2/persistence/writerAutosave.test.ts',
      'src/core/writer-v2/editor/writerEditorState.test.ts',
      'src/core/writer-v2/editor/writerStarterEditorState.test.ts',
      'src/core/writer-v2/richEditorCommandQueue.test.ts',
      'src/core/writer-v2/richTemplateSnippetCommand.test.ts',
      'src/core/writer-v2/writerRichToolbarActions.test.ts',
      'src/core/writer-v2/writerLegacyObjectConsolidation.test.ts',
      'src/core/writer-v2/ensureRichTextEditing.test.ts',
      'src/core/writer-v2/writerRichInsertActions.test.ts',
      'src/core/writer-v2/writerRichBoxStyleActions.test.ts',
      'src/core/writer-v2/writerRichBoxFitActions.test.ts',
      'src/components/writer-v2/WriterBoxControl.test.tsx',
      'src/components/writer-v2/WriterExportPreflightDialog.test.tsx',
      'src/core/writer-v2/writerElementFactory.test.ts',
      'src/core/writer-v2/writerToolPolicy.test.ts',
      'src/core/writer-v2/writerV2Store.toolPolicy.test.ts',
      'src/core/writer-v2/writerPlacement.policy.test.ts',
      'src/components/writer-v2/WriterOverlayLayer.test.tsx',
      'src/components/writer-v2/WriterInlineEditor.test.tsx',
      'src/components/writer-v2/WriterDoubleClickEdit.test.tsx',
      'src/components/writer-v2/WriterCalloutElement.test.tsx',
      'src/core/tool-policy/disabledTools.test.ts',
      'src/core/writer-v2/clipboard/sanitizeClipboardHtml.test.ts',
      'src/core/writer-v2/clipboard/tableImport.test.ts',
      'src/core/writer-v2/clipboard/importClipboardData.test.ts',
      'src/components/writer-v2/WriterClipboardPlugin.test.tsx',
      'src/core/writer-v2/writerV2Store.test.ts',
      'src/core/writer-v2/persistence/writerPersistenceController.test.ts',
      'src/core/writer-v2/export/flattenedPdfExport.test.ts',
      'src/core/writer-v2/export/richTextRenderer.richBlocks.test.ts',
      'src/core/writer-v2/export/richContentMetrics.test.ts',
      'src/core/writer-v2/export/flattenedPdfExport.richBlocks.test.ts',
      'src/core/writer-v2/export/writerExportPreflight.test.ts',
      'src/core/writer-v2/export/writerExportPreflight.richContent.test.ts',
      'src/core/writer-v2/export/writerPreflightFixes.test.ts',
      'src/core/writer-v2/export/writerCommentSummary.test.ts',
      'src/core/writer-v2/export/exportCurrentWriterPdf.test.ts',
      'src/core/writer-v2/export/projectZip.test.ts',
      'src/core/writer-v2/export/projectImportController.test.ts',
      'src/core/writer-v2/export/exportCurrentWriterProject.test.ts',
      'src/core/writer-v2/writerPlacement.test.ts',
      'src/core/writer-v2/export/downloadWriterFile.test.ts',
      'src/components/writer-v2/WriterV2ToolbarControls.test.tsx',
      'src/core/writer-v2/writerSelectionActions.test.ts',
      'src/core/writer-v2/writerSelectionActions.objectControl.test.ts',
      'src/core/writer-v2/writerTableBoxActions.test.ts',
      'src/core/writer-v2/writerImageBoxActions.test.ts',
      'src/core/writer-v2/writerReviewActions.test.ts',
      'src/core/writer-v2/writerQuickTemplates.test.ts',
      'src/core/writer-v2/writerObjectSearch.test.ts',
      'src/components/writer-v2/WriterV2Inspector.test.tsx',
      'src/components/writer-v2/WriterObjectSearchPanel.test.tsx',
      'src/components/writer-v2/WriterToolsHub.test.tsx',
      'src/core/writer-v2/finalSmoke/writerOverlayV2FinalSmoke.test.ts',
      'src/core/select-box-copy/tableReconstruction.test.ts',
      'src/core/select-box-copy/formatSelection.test.ts',
      'src/core/select-box-copy/insertIntoWriterV2.test.ts',
      'src/core/select-box-copy/selectBoxCopyMode.test.ts',
      'src/core/select-box-copy/tableDraft.test.ts',
      'src/core/select-box-copy/selectBoxImageAsset.test.ts',
      'src/components/select-box-copy/SelectBoxCopyResultPanel.test.tsx',
    ],
  },
  {
    name: 'boundary-audit',
    command: 'node',
    args: ['scripts/writer-v2-boundary-audit.mjs'],
  },
  {
    name: 'disabled-tools-audit',
    command: 'node',
    args: ['scripts/writer-v2-disabled-tools-audit.mjs'],
  },
  {
    name: 'full-vitest-suite',
    command: process.execPath,
    args: [vitestEntrypoint(), 'run', ...VITEST_SERIAL_ARGS],
  },
  {
    name: 'build',
    command: 'npm',
    args: ['run', 'build'],
  },
];

fs.mkdirSync(reportDir, { recursive: true });

const startedAt = new Date().toISOString();
const results = [];
let failed = false;

for (const item of commands) {
  console.log(`\n=== ${item.name} ===`);
  console.log(`$ ${item.command} ${item.args.join(' ')}`);

  const result = spawnSync(item.command, item.args, {
    cwd: root,
    encoding: 'utf8',
    stdio: 'pipe',
    shell: item.command === 'npm' && process.platform === 'win32',
    env: {
      ...process.env,
      CI: process.env.CI ?? 'true',
      NODE_OPTIONS: CERT_NODE_OPTIONS,
      FORCE_COLOR: '0',
      NO_COLOR: '1',
    },
  });

  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  const passed = result.status === 0;

  process.stdout.write(stdout);

  if (stderr.trim()) {
    process.stderr.write(stderr);
  }

  results.push({
    name: item.name,
    command: `${item.command} ${item.args.join(' ')}`,
    statusCode: result.status,
    passed,
    stdoutTail: tail(stdout),
    stderrTail: tail(stderr),
  });

  if (!passed) {
    failed = true;
    console.error(`[FAIL] ${item.name}`);
    break;
  }

  console.log(`[PASS] ${item.name}`);
}

const report = {
  name: 'Writer Overlay V2 Certification',
  wave: 'Wave 14 — Select Box Copy UX Hardening',
  gates: {
    coordinateEngine: 'PASS_REQUIRED',
    commandStore: 'PASS_REQUIRED',
    persistenceAdapter: 'PASS_REQUIRED',
    documentFingerprint: 'PASS_REQUIRED',
    overlayRender: 'PASS_REQUIRED',
    selectionMoveResizeShell: 'PASS_REQUIRED',
    richEditorShell: 'PASS_REQUIRED',
    editorSaveCancel: 'PASS_REQUIRED',
    editorSerialization: 'PASS_REQUIRED',
    writerElementFactory: 'PASS_REQUIRED',
    calloutVariantRender: 'PASS_REQUIRED',
    clipboardHtmlSanitizer: 'PASS_REQUIRED',
    clipboardRichTextPaste: 'PASS_REQUIRED',
    clipboardImageAssetCapture: 'PASS_REQUIRED',
    clipboardTableDetection: 'PASS_REQUIRED',
    persistenceIntegration: 'PASS_REQUIRED',
    sameBrowserReload: 'PASS_REQUIRED',
    imageAssetPersistence: 'PASS_REQUIRED',
    flattenedPdfExport: 'PASS_REQUIRED',
    flattenedCalloutExport: 'PASS_REQUIRED',
    flattenedImageAssetExport: 'PASS_REQUIRED',
    projectZipExport: 'PASS_REQUIRED',
    projectZipImport: 'PASS_REQUIRED',
    freshBrowserProjectRestore: 'PASS_REQUIRED',
    writerV2Toolbar: 'PASS_REQUIRED',
    writerV2Placement: 'PASS_REQUIRED',
    writerV2ExportButtons: 'PASS_REQUIRED',
    writerV2Inspector: 'PASS_REQUIRED',
    writerV2DuplicateDelete: 'PASS_REQUIRED',
    writerV2LockHideZOrder: 'PASS_REQUIRED',
    disabledOldAnnotationToolsAudit: 'PASS_REQUIRED',
    finalCreateEditExportProjectRestoreSmoke: 'PASS_REQUIRED',
    selectBoxCopyTextExtraction: 'PASS_REQUIRED',
    selectBoxCopyFormattedHtml: 'PASS_REQUIRED',
    selectBoxCopyTableReconstruction: 'PASS_REQUIRED',
    selectBoxCopyWriterInsertion: 'PASS_REQUIRED',
    selectBoxCopyUxInspector: 'PASS_REQUIRED',
    selectBoxCopyConfidenceBadge: 'PASS_REQUIRED',
    selectBoxCopyTablePreviewCorrection: 'PASS_REQUIRED',
    selectBoxCopyForceModes: 'PASS_REQUIRED',
    selectBoxCopyImageWriterInsertion: 'PASS_REQUIRED',
  },
  startedAt,
  finishedAt: new Date().toISOString(),
  finalVerdict: failed ? 'FAIL' : 'PASS',
  results,
};

fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');

console.log(`\nCertification report written to ${normalize(path.relative(root, reportPath))}`);
console.log(`Final verdict: ${report.finalVerdict}`);

if (failed) {
  process.exit(1);
}

function vitestEntrypoint() {
  return path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
}

function tail(text) {
  const clean = text
    .replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, '')
    .replace(/\r/g, '');
  return clean
    .split(/\n/)
    .filter(Boolean)
    .slice(-80);
}

function mergeNodeOptions(existing, required) {
  const current = existing?.trim() ?? '';
  if (!current) return required;
  if (current.includes('--max-old-space-size')) return current;
  return `${current} ${required}`;
}

function normalize(value) {
  return value.replaceAll('\\', '/');
}
