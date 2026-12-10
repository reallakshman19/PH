import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PdfAnnotation } from '@/core/annotations/types';
import { HighlightNode } from './HighlightNode';

describe('highlight committed annotation identity', () => {
  it.each([1, 1.25, 1.5, 2])('identifies committed highlights but not placement previews at scale %s', scale => {
    const annotation: PdfAnnotation & { type: 'highlight' } = {
      id:'highlight-a', type:'highlight', pageNumber:1,
      rect:{x:72,y:100,width:80,height:14}, data:{backgroundColor:'#ffff00',opacity:0.38},
      createdAt:1,updatedAt:1,
    };
    const rect={x:72*scale,y:100*scale,width:80*scale,height:14*scale};
    const props={annotation,rect,scale,isSelected:false,onSelect:()=>{},onTransformStart:()=>{},onDoubleClick:()=>{},onCommitEdit:()=>{}};
    const {container,rerender}=render(<HighlightNode {...props}/>);
    const node=container.querySelector<HTMLElement>('[data-annotation-type="highlight"]');
    expect(node).not.toBeNull();
    expect(node?.style.mixBlendMode).toBe('multiply');
    expect(node?.style.width).toBe(rect.width+'px');
    rerender(<HighlightNode {...props} previewOnly/>);
    expect(container.querySelector('[data-annotation-type="highlight"]')).toBeNull();
  });
});
