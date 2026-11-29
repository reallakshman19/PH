import {
  describe,
  expect,
  it,
} from 'vitest';
import type { OcrEnginePageInput } from '../engines/ocrEngineContract';
import {
  cancelQueuedOcrBatchTasks,
  createOcrBatchSchedulerSnapshot,
  createOcrBatchTasksFromPages,
  createRetryTasksFromFailedBatches,
  runOcrBatchScheduler,
} from '../ocrBatchScheduler';

describe('ocrBatchScheduler', () => {
  it('creates batch tasks from pages', () => {
    const tasks = createOcrBatchTasksFromPages({
      pages: makePages(5),
      batchSize: 2,
      idPrefix: 'test-batch',
    });

    expect(tasks).toHaveLength(3);
    expect(tasks[0].id).toBe('test-batch-1');
    expect(tasks[0].pageIndexes).toEqual([0, 1]);
    expect(tasks[1].pageIndexes).toEqual([2, 3]);
    expect(tasks[2].pageIndexes).toEqual([4]);
    expect(tasks[0].status).toBe('queued');
  });

  it('creates scheduler snapshot', () => {
    const tasks = createOcrBatchTasksFromPages({
      pages: makePages(3),
      batchSize: 1,
    });

    tasks[0].status = 'completed';
    tasks[1].status = 'running';

    const snapshot = createOcrBatchSchedulerSnapshot(tasks);

    expect(snapshot.status).toBe('running');
    expect(snapshot.completedCount).toBe(1);
    expect(snapshot.runningCount).toBe(1);
    expect(snapshot.queuedCount).toBe(1);
    expect(snapshot.totalCount).toBe(3);
    expect(snapshot.progress).toBeCloseTo(1 / 3);
  });

  it('runs scheduler tasks successfully', async () => {
    const snapshots: string[] = [];

    const tasks = createOcrBatchTasksFromPages({
      pages: makePages(4),
      batchSize: 2,
      idPrefix: 'run',
    });

    const result = await runOcrBatchScheduler({
      tasks,
      concurrency: 1,
      runTask: async (task) => {
        return task.pageIndexes;
      },
      onSnapshot: (snapshot) => {
        snapshots.push(snapshot.status);
      },
    });

    expect(result.snapshot.status).toBe('completed');
    expect(result.snapshot.completedCount).toBe(2);
    expect(result.results).toHaveLength(2);
    expect(result.results[0].pageIndexes).toEqual([0, 1]);
    expect(snapshots.length).toBeGreaterThan(0);
  });

  it('runs tasks with concurrency', async () => {
    let running = 0;
    let maxRunning = 0;

    const tasks = createOcrBatchTasksFromPages({
      pages: makePages(6),
      batchSize: 1,
    });

    const result = await runOcrBatchScheduler({
      tasks,
      concurrency: 3,
      runTask: async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);

        await delay(10);

        running -= 1;

        return true;
      },
    });

    expect(result.snapshot.status).toBe('completed');
    expect(result.snapshot.completedCount).toBe(6);
    expect(maxRunning).toBeLessThanOrEqual(3);
    expect(maxRunning).toBeGreaterThan(1);
  });

  it('marks failed task and returns failed snapshot', async () => {
    const tasks = createOcrBatchTasksFromPages({
      pages: makePages(3),
      batchSize: 1,
    });

    const result = await runOcrBatchScheduler({
      tasks,
      concurrency: 1,
      runTask: async (task) => {
        if (task.pageIndexes[0] === 1) {
          throw new Error('Synthetic OCR failure.');
        }

        return task.pageIndexes;
      },
    });

    expect(result.snapshot.status).toBe('failed');
    expect(result.snapshot.completedCount).toBe(2);
    expect(result.snapshot.failedCount).toBe(1);
    expect(result.snapshot.tasks[1].errorMessage).toBe('Synthetic OCR failure.');
    expect(result.snapshot.diagnostics.some((diagnostic) => diagnostic.code === 'OCR_BATCH_FAILED')).toBe(true);
  });

  it('creates retry tasks from failed batches', async () => {
    const tasks = createOcrBatchTasksFromPages({
      pages: makePages(2),
      batchSize: 1,
    });

    tasks[0].status = 'failed';
    tasks[0].errorMessage = 'bad';
    tasks[1].status = 'completed';

    const snapshot = createOcrBatchSchedulerSnapshot(tasks);
    const retryTasks = createRetryTasksFromFailedBatches(snapshot, {
      idPrefix: 'retry',
    });

    expect(retryTasks).toHaveLength(1);
    expect(retryTasks[0].id).toBe('retry-1');
    expect(retryTasks[0].status).toBe('queued');
    expect(retryTasks[0].errorMessage).toBeUndefined();
  });

  it('cancels queued tasks', () => {
    const tasks = createOcrBatchTasksFromPages({
      pages: makePages(3),
      batchSize: 1,
    });

    tasks[0].status = 'running';

    const cancelled = cancelQueuedOcrBatchTasks(
      tasks,
      '2026-01-01T00:00:00.000Z',
    );

    expect(cancelled[0].status).toBe('running');
    expect(cancelled[1].status).toBe('cancelled');
    expect(cancelled[2].status).toBe('cancelled');
    expect(cancelled[1].finishedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('cancels scheduler using abort signal', async () => {
    const controller = new AbortController();

    const tasks = createOcrBatchTasksFromPages({
      pages: makePages(5),
      batchSize: 1,
    });

    const promise = runOcrBatchScheduler({
      tasks,
      concurrency: 1,
      signal: controller.signal,
      runTask: async () => {
        controller.abort();
        await delay(5);
        return true;
      },
    });

    const result = await promise;

    expect(result.snapshot.status === 'cancelled' || result.snapshot.cancelledCount > 0).toBe(true);
  });

  it('returns empty snapshot when no tasks are supplied', async () => {
    const result = await runOcrBatchScheduler({
      tasks: [],
      runTask: async () => true,
    });

    expect(result.snapshot.status).toBe('idle');
    expect(result.snapshot.totalCount).toBe(0);
    expect(result.snapshot.diagnostics[0].code).toBe('OCR_BATCH_EMPTY');
  });

  it('triggers checkpoints, worker recycling, and computes duration metrics', async () => {
    const checkpoints: string[] = [];
    const recycledBatches: number[] = [];

    const tasks = createOcrBatchTasksFromPages({
      pages: makePages(4),
      batchSize: 2,
      idPrefix: 'batch-metrics',
    });

    let mockClock = 1000;
    const now = () => new Date(mockClock).toISOString();

    const result = await runOcrBatchScheduler({
      tasks,
      now,
      concurrency: 1,
      recycleAfterBatch: true,
      runTask: async (task) => {
        mockClock += 200; // simulate 200ms duration per batch
        return task.pageIndexes;
      },
      onBatchCheckpoint: async (task) => {
        checkpoints.push(task.id);
      },
      onRecycleWorker: async (batchIndex) => {
        recycledBatches.push(batchIndex);
      },
    });

    expect(result.snapshot.status).toBe('completed');
    expect(checkpoints).toEqual(['batch-metrics-1', 'batch-metrics-2']);
    expect(recycledBatches).toEqual([0, 1]);
    expect(result.snapshot.diagnostics.some((d) => d.code === 'OCR_BATCH_CHECKPOINT_SAVED')).toBe(true);
    expect(result.snapshot.diagnostics.some((d) => d.code === 'OCR_BATCH_WORKER_RECYCLED')).toBe(true);
    expect(result.snapshot.averageBatchDurationMs).toBeGreaterThan(0);
    expect(result.snapshot.estimatedRemainingMs).toBe(0);
  });

  it('records diagnostic warnings when checkpoint or recycle worker hooks fail', async () => {
    const tasks = createOcrBatchTasksFromPages({
      pages: makePages(1),
      batchSize: 1,
      idPrefix: 'batch-err',
    });

    const result = await runOcrBatchScheduler({
      tasks,
      concurrency: 1,
      recycleAfterBatch: true,
      runTask: async (task) => task.pageIndexes,
      onBatchCheckpoint: async () => {
        throw new Error('Disk quota exceeded');
      },
      onRecycleWorker: async () => {
        throw new Error('Worker termination error');
      },
    });

    expect(result.snapshot.status).toBe('completed');
    expect(result.snapshot.diagnostics.some((d) => d.code === 'OCR_BATCH_CHECKPOINT_FAILED')).toBe(true);
    expect(result.snapshot.diagnostics.some((d) => d.code === 'OCR_BATCH_WORKER_RECYCLE_FAILED')).toBe(true);
  });

  it('marks only the timed-out batch failed and continues later batches', async () => {
    const { OcrBatchTimeoutError } = await import('../ocrExecutionPolicy');
    const tasks = createOcrBatchTasksFromPages({
      pages: makePages(6),
      batchSize: 2,
      idPrefix: 'timeout-recovery',
    });

    const result = await runOcrBatchScheduler({
      tasks,
      concurrency: 1,
      runTask: async (task) => {
        if (task.index === 1) {
          throw new OcrBatchTimeoutError(5_000, task.pageIndexes);
        }
        return task.pageIndexes;
      },
    });

    expect(result.snapshot.status).toBe('failed');
    expect(result.snapshot.completedCount).toBe(2);
    expect(result.snapshot.failedCount).toBe(1);
    expect(result.snapshot.cancelledCount).toBe(0);
    expect(result.snapshot.tasks[0].status).toBe('completed');
    expect(result.snapshot.tasks[1].status).toBe('failed');
    expect(result.snapshot.tasks[2].status).toBe('completed');
  });
});

function makePages(count: number): OcrEnginePageInput[] {
  return Array.from({ length: count }, (_, pageIndex) => ({
    pageIndex,
    imageBytes: new Uint8Array([1, 2, 3]),
    width: 595,
    height: 842,
  }));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
