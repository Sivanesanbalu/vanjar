import { describe, expect, it } from 'vitest';
import { ActionHistory } from '../../src/tasks/actionHistory.js';
import {
  ExecutionBoundsError,
  InvalidTaskTransitionError,
  TaskManager,
} from '../../src/tasks/taskManager.js';

describe('Phase 3 TaskEngine, Plan, Memory & Execution Bounds', () => {
  it('enforces deterministic lifecycle transitions and rejects invalid transitions', () => {
    const history = new ActionHistory(50);
    const manager = new TaskManager(history);
    const task = manager.createTask({ description: 'Test lifecycle' });

    manager.transitionStatus(task.taskId, 'planning');
    manager.transitionStatus(task.taskId, 'running');
    manager.transitionStatus(task.taskId, 'completed');

    expect(() => manager.transitionStatus(task.taskId, 'running')).toThrowError(
      InvalidTaskTransitionError
    );
  });

  it('manages plans: set, add_steps, update_step, reorder_pending, next_step', () => {
    const manager = new TaskManager(new ActionHistory(50));
    const task = manager.createTask({ description: 'Multi-step plan' });

    manager.setPlan(task.taskId, [
      {
        description: 'Open site',
        actionType: 'browser_open',
        target: 'https://example.com',
        expectedResult: 'Example Domain loaded',
        riskLevel: 'low',
        requiresApproval: false,
      },
      {
        description: 'Read content',
        actionType: 'browser_read_page',
        target: 'body',
        expectedResult: 'Text extracted',
        riskLevel: 'low',
        requiresApproval: false,
      },
    ]);

    manager.addPlanSteps(task.taskId, [
      {
        description: 'Verify title',
        actionType: 'browser_verify',
        target: 'title',
        expectedResult: 'Title matches',
        riskLevel: 'low',
        requiresApproval: false,
      },
    ]);

    manager.updatePlanStep(task.taskId, 1, 'completed');
    manager.reorderPendingSteps(task.taskId, [3, 2]);

    const next = manager.getNextPendingStep(task.taskId);
    expect(next?.description).toBe('Verify title');
  });

  it('bounds task memory, isolates tasks, and redacts secrets', () => {
    const manager = new TaskManager(new ActionHistory(50), {
      maxSteps: 10,
      maxDurationMs: 60000,
      maxActiveTasks: 5,
      maxActionsPerMinute: 30,
      maxMemoryItems: 2,
    });

    const t1 = manager.createTask({ description: 'Task A' });
    const t2 = manager.createTask({ description: 'Task B' });

    const m1 = manager.getMemory(t1.taskId);
    m1.addObservation({
      url: 'https://example.com/?token=secretXYZ',
      title: 'Page 1',
      elementCount: 3,
      summary: 'Bearer topSecretJwt123',
    });
    m1.addObservation({ url: 'https://example.com/2', title: 'P2', elementCount: 1, summary: 'S2' });
    m1.addObservation({ url: 'https://example.com/3', title: 'P3', elementCount: 1, summary: 'S3' });

    expect(m1.getSnapshot().observationsCount).toBe(2);
    expect(JSON.stringify(m1.getSnapshot())).not.toContain('secretXYZ');
    expect(JSON.stringify(m1.getSnapshot())).not.toContain('topSecretJwt123');
    expect(manager.getMemory(t2.taskId).getSnapshot().observationsCount).toBe(0);
  });

  it('enforces maxSteps, maxActiveTasks, and rate limits', () => {
    const manager = new TaskManager(new ActionHistory(50), {
      maxSteps: 1,
      maxDurationMs: 60000,
      maxActiveTasks: 2,
      maxActionsPerMinute: 5,
      maxMemoryItems: 10,
    });

    const t1 = manager.createTask({ description: 'Bounded task' });
    manager.beginAction(t1.taskId);
    manager.recordActionOutcome({
      taskId: t1.taskId,
      actionType: 'browser_open',
      url: 'https://example.com',
      sessionId: 'default',
      success: true,
    });

    // Step limit (1) exceeded
    expect(() => manager.beginAction(t1.taskId)).toThrowError(ExecutionBoundsError);

    // Active task limit (2)
    manager.createTask({ description: 'T2' });
    manager.createTask({ description: 'T3' });
    expect(() => manager.createTask({ description: 'T4' })).toThrowError(
      ExecutionBoundsError
    );
  });

  it('supports human-in-the-loop checkpoints, resume, and final reporting', () => {
    const manager = new TaskManager(new ActionHistory(50));
    const task = manager.createTask({ description: 'Login flow' });

    manager.setCheckpoint(task.taskId, {
      category: 'captcha',
      reason: 'CAPTCHA detected',
      details: 'Please solve the CAPTCHA in the browser window.',
      url: 'https://example.com/login',
    });
    expect(manager.getTask(task.taskId).status).toBe('paused');

    const resumed = manager.resumeTask(task.taskId, 'User solved CAPTCHA');
    expect(resumed.status).toBe('running');

    manager.controlTask(task.taskId, 'complete');
    const report = manager.buildSummaryAndReport(task.taskId);
    expect(report.outcomeLabel).toBe('Completed');
    expect(report.memory.userNotes).toContain('User solved CAPTCHA');
  });
});
