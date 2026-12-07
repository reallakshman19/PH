import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MacroRecipeBuilder } from './MacroRecipeBuilder';

describe('visual workflow parameter editors', () => {
  it('updates typed appearance rules through dropdowns and editable cells', () => {
    render(<MacroRecipeBuilder initialRecipe={{id:'rules',name:'Rules',steps:[{op:'replace_annotation_properties',selector:{mode:'all'},rules:[{field:'borderColor',find:'#ff0000',replace:'#0000ff'}]}]}}/>);
    fireEvent.change(screen.getByLabelText('Property 1'),{target:{value:'opacity'}});
    fireEvent.change(screen.getByLabelText('Find 1'),{target:{value:'0.5'}});
    fireEvent.change(screen.getByLabelText('Replace 1'),{target:{value:'1'}});
    fireEvent.click(screen.getByText('Advanced'));
    fireEvent.click(screen.getByRole('button',{name:'View recipe source'}));
    const result=JSON.parse((screen.getByLabelText('Macro JSON') as HTMLTextAreaElement).value);
    expect(result.steps[0].rules).toEqual([{field:'opacity',find:'0.5',replace:'1'}]);
  });
  it('edits variable values without JSON', () => {
    render(<MacroRecipeBuilder initialRecipe={{id:'vars',name:'Vars',steps:[{op:'apply_template_vars',vars:{status:'draft'}}]}}/>);
    fireEvent.change(screen.getByLabelText('Variable value 1'),{target:{value:'reviewed'}});
    fireEvent.click(screen.getByText('Advanced'));
    fireEvent.click(screen.getByRole('button',{name:'View recipe source'}));
    expect(JSON.parse((screen.getByLabelText('Macro JSON') as HTMLTextAreaElement).value).steps[0].vars.status).toBe('reviewed');
  });
});
