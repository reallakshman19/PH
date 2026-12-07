import { planResizeAtOriginalScale, type ResizeAtOriginalScalePlan } from './pageResizeGeometry';

type ResizeInput = Parameters<typeof planResizeAtOriginalScale>[0];

export interface ResizeFitPlan extends ResizeAtOriginalScalePlan {
  /** Multiplies PDF user-space coordinates AND display-space lengths. */
  contentScale: number;
}

/**
 * One affine geometry contract for a fitting page: native PDF coordinates are
 * multiplied about their user-space origin; the new paper origin centers the
 * result without adding a second translation to content, annotations or links.
 * View coordinates are scaled and then shifted to the new visible origin.
 */
export function planResizeFit(input: ResizeInput): ResizeFitPlan {
  const paper = planResizeAtOriginalScale(input);
  const source = input.visible;
  const sideways = paper.rotation % 180 !== 0;
  const sourceWidth = (sideways ? source.height : source.width) * input.userUnit;
  const sourceHeight = (sideways ? source.width : source.height) * input.userUnit;
  const contentScale = Math.min(paper.displayWidth / sourceWidth, paper.displayHeight / sourceHeight);
  const scaled = planResizeAtOriginalScale({
    ...input,
    orientation: 'preset',
    alignment: 'center',
    target: { width: paper.displayWidth, height: paper.displayHeight },
    visible: { x: source.x * contentScale, y: source.y * contentScale,
      width: source.width * contentScale, height: source.height * contentScale },
  });
  return { ...scaled, previous: source, contentScale };
}
