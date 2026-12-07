import { describe, expect, it, vi } from 'vitest';
import { createPaletteCommands, searchPaletteCommands } from './commandPaletteActions';

const baseline = () => ({
  hasPdf: false,
  canDownloadRecovery: false,
  blankWriter: false,
  standaloneCad: false,
  canOpenAutomate: false,
  onOpenAutomate: vi.fn(),
  onOpenMacroStudio: vi.fn(),
  onToggleTheme: vi.fn(),
  onOpenCadDrawing: vi.fn(),
  onFindDocument: vi.fn(),
  onOpenSettings: vi.fn(),
});

describe('app command registry', () => {
  it('lists only applicable actions before opening a PDF and in independent workspaces', () => {
    const inputs = baseline();
    const ids = (changes = {}) => createPaletteCommands({ ...inputs, ...changes }).map((entry) => entry.id);
    expect(ids()).toContain('open-cad');
    expect(ids()).not.toContain('save');
    expect(ids()).not.toContain('print');
    expect(ids()).not.toContain('find');
    expect(ids()).not.toContain('macro-studio');
    expect(ids({ standaloneCad: true })).toContain('save');
    expect(ids({ standaloneCad: true })).not.toContain('print');
    expect(ids({ blankWriter: true })).toContain('rich-box');
    expect(ids({ blankWriter: true })).not.toContain('highlight');
  });

  it('searches labels, sections and plain-language synonyms; exact labels come first', () => {
    const commands = createPaletteCommands({ ...baseline(), hasPdf: true, onEnggTool: vi.fn() });
    const result = (query: string) => searchPaletteCommands(commands, query).map(({ id }) => id);
    expect(result('> Read MTO')[0]).toBe('mto');
    expect(result('BILL of Materials')[0]).toBe('mto');
    expect(result('recognize scanned image')[0]).toBe('ocr');
    expect(result('organize uniform size')[0]).toBe('normalize');
    expect(result('find in document')[0]).toBe('find');
    expect(result('not a command')).toEqual([]);
    expect(new Set(commands.map(({ id }) => id)).size).toBe(commands.length);
  });

  it('uses the active Engg runner, and does not advertise offline tools or unused recovery export', () => {
    const inputs = { ...baseline(), hasPdf: true };
    const onEnggTool = vi.fn();
    expect(createPaletteCommands(inputs).some(({ id }) => id === 'canvas')).toBe(false);
    const commands = createPaletteCommands({ ...inputs, onEnggTool });
    commands.find(({ id }) => id === 'chart')?.run();
    expect(onEnggTool).toHaveBeenCalledExactlyOnceWith('chart');
    expect(commands.some(({ id }) => id === 'download-recovery')).toBe(false);
    expect(createPaletteCommands({ ...inputs, canDownloadRecovery: true }).some(({ id }) => id === 'download-recovery')).toBe(true);
  });
});
