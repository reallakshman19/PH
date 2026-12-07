// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { WorkflowWorkerScheduler } from '@/core/execution/workflowWorkerScheduler';
import { inspectMacroRecipeBudget } from '../resourceBudget';

describe('workflow worker dispatch', () => {
  it('queues independent work fairly without rejecting it when capacity is occupied', async () => {
    const scheduler = new WorkflowWorkerScheduler(() => 1);
    let release!: () => void;
    const order: string[] = [];
    const first = scheduler.run('PDF', undefined, async () => {
      order.push('PDF');
      await new Promise<void>(resolve => { release = resolve; });
    });
    const second = scheduler.run('OCR', undefined, async () => { order.push('OCR'); });
    await Promise.resolve();
    expect(order).toEqual(['PDF']);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['PDF', 'OCR']);
  });
  it('allows independent tasks in parallel and cancels queued tasks without starting them', async () => {
    const scheduler = new WorkflowWorkerScheduler(() => 2);
    const releases: Array<() => void> = [];
    const work = () => new Promise<void>(resolve => releases.push(resolve));
    const a = scheduler.run('PDF', undefined, work);
    const b = scheduler.run('OCR', undefined, work);
    const controller = new AbortController();
    let started = false;
    const c = scheduler.run('queued', controller.signal, async () => { started = true; });
    const observed = expect(c).rejects.toMatchObject({ code: 'OPERATION_CANCELLED' });
    controller.abort();
    await Promise.resolve();
    expect(releases).toHaveLength(2);
    releases.forEach(release => release());
    await Promise.all([a, b, observed]);
    expect(started).toBe(false);
  });
  it('releases capacity after failures', async () => {
    const scheduler = new WorkflowWorkerScheduler(() => 1);
    const first = scheduler.run('failed', undefined, async () => { throw Error('worker failed'); });
    const second = scheduler.run('next', undefined, async () => 42);
    await expect(first).rejects.toThrow('worker failed');
    await expect(second).resolves.toBe(42);
  });
});

describe('macro recipe graph accounting', () => {
  it('counts shared references per occurrence without misclassifying them as cycles', () => {
    const step = { op: 'rotate_pages', selector: { mode: 'all' }, degrees: 90 };
    const recipe = { steps: [step, step] };
    expect(inspectMacroRecipeBudget(recipe)).toEqual(inspectMacroRecipeBudget(JSON.parse(JSON.stringify(recipe))));
  });
  it('still detects true cycles', () => {
    const value: { self?: unknown } = {};
    value.self = value;
    expect(() => inspectMacroRecipeBudget(value)).toThrow(/cyclic object graph/);
  });
});
