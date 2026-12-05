import { describe, expect, it } from 'vitest';
import { getStyleContract } from './model';
import { wrapTextMetric, calculateCalloutBoxDimensions, estimateTextWidth } from './typography';
import { buildVectorCalloutPlan, getBoxAnchorTowards } from './vectorCalloutPlan';

describe('Professional Vector Callout Core (Layer 1)', () => {
  it('enforces professional CAD engineering styling for normal state and orange styling exclusively for review state', () => {
    const normalStyle = getStyleContract(false);
    expect(normalStyle.isReview).toBe(false);
    expect(normalStyle.backgroundColor).toBe('#ffffff');
    expect(normalStyle.textColor).toBe('#0f172a');
    expect(normalStyle.borderWidth).toBe(0.75);
    expect(normalStyle.cornerRadius).toBe(0);

    const reviewStyle = getStyleContract(true);
    expect(reviewStyle.isReview).toBe(true);
    expect(reviewStyle.backgroundColor).toBe('#ffffff');
    expect(reviewStyle.borderColor).toBe('#b91c1c');
  });

  it('computes deterministic text width and wraps lines predictably without DOM', () => {
    const text = 'This is a long ISONOTE instruction that needs to be wrapped into multiple lines accurately';
    const lines = wrapTextMetric(text, 120, 9);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join(' ')).toBe(text);
  });

  it('calculates deterministic box height and includes confidence code shorthand', () => {
    const dims = calculateCalloutBoxDimensions('Remove Guide', ':/PS-11168.8 Remove Guide', 'HIGH', 200, 10, 8);
    expect(dims.tagLine).toBe('Tag: Remove Guide');
    expect(dims.noteLines.join(' ')).toContain('ISO Note: :/PS-11168.8 Remove Guide');
    expect(dims.height).toBeGreaterThan(50);
  });

  it('builds a complete auditable vector callout plan containing exclusively primitive geometric types', () => {
    const plan = buildVectorCalloutPlan(
      'callout-1',
      'PS-11168.8',
      'Remove Guide',
      ':/PS-11168.8 Remove Guide',
      'HIGH',
      { x: 100, y: 150 },
      { x: 200, y: 130, width: 220 },
      { isReview: false },
    );

    expect(plan.id).toBe('callout-1');
    expect(plan.style.isReview).toBe(false);
    expect(plan.box.width).toBe(220);
    expect(plan.primitives.length).toBeGreaterThan(3);

    const primitiveTypes = plan.primitives.map((p) => p.type);
    expect(primitiveTypes).toContain('line');
    expect(primitiveTypes).toContain('arrow');
    expect(primitiveTypes).toContain('circle');
    expect(primitiveTypes).toContain('rectangle');
    expect(primitiveTypes).toContain('text');
    expect(primitiveTypes).not.toContain('image');
    expect(primitiveTypes).not.toContain('raster');
  });

  it('computes leader anchor point towards target correctly', () => {
    const box = { x: 200, y: 100, width: 100, height: 60 };
    // Target is to the left of the box
    const anchorLeft = getBoxAnchorTowards(box, { x: 150, y: 120 });
    expect(anchorLeft.x).toBe(200);
    expect(anchorLeft.y).toBe(120);
  });

  it('never emits a text line wider than the available width (long token overflow test)', () => {
    const token =
      'PS-11168.8/THIS_IS_A_SINGLE_UNBROKEN_ENGINEERING_IDENTIFIER_' +
      'WITH_A_VERY_LONG_SUFFIX_12345678901234567890';
    const maxWidth = 90;
    const fontSize = 9;
    const lines = wrapTextMetric(token, maxWidth, fontSize);

    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(
        estimateTextWidth(line, fontSize),
        `Overflowing line: "${line}"`,
      ).toBeLessThanOrEqual(maxWidth);
    }
    expect(lines.join('')).toBe(token);
  });

  it('renders an oblique leader relationship using a horizontal shelf line and diagonal arrow segment', () => {
    const plan = buildVectorCalloutPlan(
      'callout-orthogonal',
      'PS-101',
      'Elbow Check',
      'Note with diagonal target',
      'HIGH',
      { x: 80, y: 60 },
      { x: 220, y: 180, width: 160 },
    );

    const shelf = plan.primitives.find((primitive) => primitive.type === 'line' && primitive.start.y === primitive.end.y);
    const arrow = plan.primitives.find((primitive) => primitive.type === 'arrow');
    
    expect(shelf).toBeDefined();
    expect(arrow).toBeDefined();
    if (arrow && arrow.type === 'arrow') {
      expect(arrow.headStyle).toBe('filled-triangle');
      expect(arrow.end.x).toBe(80);
      expect(arrow.end.y).toBe(60);
    }
  });

  it('honors initialBox.height as requested minimum height', () => {
    const plan = buildVectorCalloutPlan(
      'callout-height',
      'PS-102',
      'Short Note',
      'Short',
      'HIGH',
      { x: 100, y: 100 },
      { x: 200, y: 200, width: 150, height: 180 },
    );
    expect(plan.box.height).toBeGreaterThanOrEqual(180);
  });

  it('applies custom box background, border/leader, and font colors while preserving review fallback', () => {
    const customPlan = buildVectorCalloutPlan(
      'callout-colors',
      'PS-103',
      'Tag-103',
      'Apply coating',
      'HIGH',
      { x: 80, y: 120 },
      { x: 220, y: 120, width: 180 },
      {
        isReview: true,
        backgroundColor: '#FEF3C7',
        borderColor: '#1D4ED8',
        textColor: '#991B1B',
      },
    );

    expect(customPlan.style.backgroundColor).toBe('#fef3c7');
    expect(customPlan.style.borderColor).toBe('#1d4ed8');
    expect(customPlan.style.leaderColor).toBe('#1d4ed8');
    expect(customPlan.style.textColor).toBe('#991b1b');

    const rect = customPlan.primitives.find((p) => p.type === 'rectangle');
    expect(rect && rect.type === 'rectangle' ? rect.fillColor : null).toBe('#fef3c7');
    expect(rect && rect.type === 'rectangle' ? rect.borderColor : null).toBe('#1d4ed8');

    const texts = customPlan.primitives.filter((p) => p.type === 'text');
    expect(texts.length).toBeGreaterThan(0);
    for (const t of texts) {
      if (t.type === 'text') expect(t.color).toBe('#991b1b');
    }

    const transparentReviewStyle = getStyleContract(true, 10, {
      backgroundColor: 'transparent',
      textColor: '#065f46',
    });
    expect(transparentReviewStyle.backgroundColor).toBe('transparent');
    expect(transparentReviewStyle.textColor).toBe('#065f46');
    expect(transparentReviewStyle.borderColor).toBe('#b91c1c');
    expect(transparentReviewStyle.leaderColor).toBe('#b91c1c');

    const transparentBorderStyle = getStyleContract(false, 10, {
      borderColor: 'transparent',
    });
    expect(transparentBorderStyle.borderColor).toBe('transparent');
    expect(transparentBorderStyle.leaderColor).toBe('#000000');

    const invalidFallback = getStyleContract(false, 10, {
      backgroundColor: 'not-a-color',
      borderColor: 'auto',
      textColor: 'transparent',
    });
    expect(invalidFallback.backgroundColor).toBe('#ffffff');
    expect(invalidFallback.borderColor).toBe('#000000');
    expect(invalidFallback.textColor).toBe('#0f172a');
  });
});
