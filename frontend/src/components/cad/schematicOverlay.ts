import type { Point2D } from '@/core/cad-geometry/types';
import type { SchematicGraph, SchematicLinkKind } from '@/core/schematic/connectivity';

const linkColors: Record<SchematicLinkKind, string> = { process: '#05755b', signal: '#7133b8' };

export function drawSchematicOverlay(
  ctx: CanvasRenderingContext2D, graph: SchematicGraph, scale: number, trace: Point2D[],
) {
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const draw = (points: Point2D[], color: string, dashed: boolean) => {
    if (points.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.4 / scale;
    ctx.setLineDash(dashed ? [6 / scale, 4 / scale] : []);
    ctx.stroke();
  };
  for (const link of graph.links) {
    const from = byId.get(link.from), to = byId.get(link.to);
    if (from && to) draw([from.point, ...link.waypoints, to.point], linkColors[link.kind], link.kind === 'signal');
  }
  draw(trace, '#b45309', true);
  ctx.setLineDash([]);
  ctx.font = `600 ${12 / scale}px system-ui`;
  const r = 5 / scale;
  const labels: {left:number; top:number; right:number; bottom:number}[] = [];
  for (const node of graph.nodes) {
    const { x, y } = node.point;
    ctx.beginPath();
    if (node.kind === 'off-page') {
      ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath();
    } else if (node.kind === 'equipment') ctx.rect(x-r, y-r, 2*r, 2*r);
    else if (node.kind === 'valve') {
      ctx.moveTo(x-r, y-r); ctx.lineTo(x+r,y+r); ctx.lineTo(x+r,y-r); ctx.lineTo(x-r,y+r); ctx.closePath();
    } else ctx.arc(x, y, node.kind === 'junction' ? r * .55 : r, 0, Math.PI * 2);
    ctx.fillStyle = node.kind === 'junction' ? '#1e3a8a' : '#fff';
    ctx.fill();
    ctx.strokeStyle = node.kind === 'off-page' ? '#b45309' : '#1e3a8a';
    ctx.lineWidth = 1.7 / scale;
    ctx.stroke();
    const width = ctx.measureText(node.label).width, gap = 2 / scale, height = 14 / scale;
    const side = r + 2 * gap;
    const positions = [[x+side,y-gap],[x-side-width,y-gap],[x+side,y+height],[x-side-width,y+height]];
    for (const [left, baseline] of positions) {
      const label = { left:left-gap, right:left+width+gap, top:baseline-height, bottom:baseline+gap };
      if (labels.some(placed => label.left < placed.right && label.right > placed.left
        && label.top < placed.bottom && label.bottom > placed.top)) continue;
      labels.push(label);
      ctx.lineWidth = 2.5 / scale;
      ctx.strokeStyle = '#fff';
      ctx.strokeText(node.label, left, baseline);
      ctx.fillStyle = '#142651';
      ctx.fillText(node.label, left, baseline);
      break;
    }
  }
}
