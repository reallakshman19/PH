import type { ReactNode } from 'react';

export interface WorkflowGridColumn<T> { key: string; label: string; render: (row: T, index: number) => ReactNode }
interface Props<T> {
  label: string;
  rows: readonly T[];
  columns: readonly WorkflowGridColumn<T>[];
  onRemove: (index: number) => void;
  onAdd: () => void;
  addLabel?: string;
}
/** Controlled grid: the typed workflow draft remains the only persisted model. */
export function WorkflowGrid<T>({ label, rows, columns, onRemove, onAdd, addLabel = 'Add row' }: Props<T>) {
  return <div className="space-y-2" aria-label={label}>
    <div className="overflow-x-auto">
      <table className="w-full text-xs border-collapse" aria-label={label}>
        <thead><tr>{columns.map(column => <th key={column.key} scope="col" className="text-left p-1">{column.label}</th>)}<th scope="col">Actions</th></tr></thead>
        <tbody>{rows.map((row, index) => <tr key={index} className="border-b border-slate-200 dark:border-slate-700">
          {columns.map(column => <td key={column.key} className="p-1 align-top">{column.render(row,index)}</td>)}
          <td><button type="button" className="macro-builder-btn" aria-label={'Remove row ' + (index + 1)} onClick={() => onRemove(index)}>Remove</button></td>
        </tr>)}</tbody>
      </table>
    </div>
    <button type="button" className="macro-builder-btn" onClick={onAdd}>{addLabel}</button>
  </div>;
}
