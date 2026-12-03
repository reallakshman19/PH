import React from 'react';
import { create } from 'zustand';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';

export type OcrPageScope = 'current' | 'selected' | 'all';

const useOcrScopeChoice = create<{choice: {source:string;scope:OcrPageScope} | null}>(()=>({choice:null}));

/** A deliberate choice survives sidebar toggles, but never transfers to a new PDF session. */
export function useOcrPageScope(fingerprint:string|null|undefined, initialScope:OcrPageScope) {
  const generation=useSessionStore(getDocumentSessionGeneration);
  const source=JSON.stringify([generation,fingerprint??null]);
  const [defaultChoice,setDefaultChoice]=React.useState({source,scope:initialScope});
  const choice=useOcrScopeChoice(state=>state.choice?.source===source?state.choice.scope:null);
  if(defaultChoice.source!==source)setDefaultChoice({source,scope:initialScope});
  const scope=choice??(defaultChoice.source===source?defaultChoice.scope:initialScope);
  const selectScope=(next:OcrPageScope)=>useOcrScopeChoice.setState({choice:{source,scope:next}});
  return [scope,selectScope] as const;
}

/** Show the actual PDF page numbers, including gaps in a selection. */
export function describeOcrPages(indexes:readonly number[]):string {
  if(!indexes.length)return 'no pages';
  const pages=[...new Set(indexes)].sort((a,b)=>a-b).map(index=>index+1);
  const ranges:string[]=[];
  let start=pages[0],end=start;
  const finish=()=>ranges.push(start===end?String(start):`${start}–${end}`);
  for(const value of pages.slice(1)) {
    if(value===end+1){end=value;continue;}
    finish();start=end=value;
  }
  finish();
  return `${pages.length===1?'page':'pages'} ${ranges.join(', ')}`;
}

export interface OcrPageScopeControlProps {
  value: OcrPageScope;
  currentPageIndex: number;
  selectedPageIndexes: number[];
  pageCount: number;
  disabled?: boolean;
  onChange: (scope: OcrPageScope) => void;
}

export const OcrPageScopeControl: React.FC<OcrPageScopeControlProps> = ({
  value,
  currentPageIndex,
  selectedPageIndexes,
  pageCount,
  disabled = false,
  onChange,
}) => {
  const currentPage = Math.max(
    1,
    Math.min(currentPageIndex + 1, Math.max(1, pageCount)),
  );
  const selectedCount = selectedPageIndexes.length;

  const options: Array<{
    value: OcrPageScope;
    label: string;
    detail: string;
    disabled?: boolean;
  }> = [
    {
      value: 'current',
      label: 'Current',
      detail: `Page ${currentPage}`,
    },
    {
      value: 'selected',
      label: 'Selected',
      detail: selectedCount > 0 ? describeOcrPages(selectedPageIndexes) : 'No pages selected',
      disabled: selectedCount === 0,
    },
    {
      value: 'all',
      label: 'All',
      detail: `${Math.max(1, pageCount)} pages`,
    },
  ];

  return (
    <fieldset
      className="grid grid-cols-3 gap-2"
      data-testid="ocr-page-scope"
      disabled={disabled}
    >
      <legend className="sr-only">Pages to recognize</legend>
      {options.map((option) => {
        const checked = value === option.value;
        const optionDisabled = disabled || option.disabled === true;

        return (
          <label
            key={option.value}
            className={[
              'cursor-pointer rounded-lg border px-2 py-2 text-left transition',
              checked
                ? 'border-blue-400 bg-blue-50 text-blue-900 dark:border-blue-700 dark:bg-blue-950/40 dark:text-blue-100'
                : 'border-slate-200 bg-white text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200',
              optionDisabled ? 'cursor-not-allowed opacity-45' : 'hover:border-blue-300',
            ].join(' ')}
          >
            <input
              className="sr-only"
              type="radio"
              name="ocr-page-scope"
              value={option.value}
              checked={checked}
              disabled={optionDisabled}
              onChange={() => onChange(option.value)}
            />
            <span className="block text-xs font-semibold">{option.label}</span>
            <span className="mt-0.5 block text-[10px] text-slate-500 dark:text-slate-400">
              {option.detail}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
};

export default OcrPageScopeControl;
