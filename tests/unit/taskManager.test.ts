import { describe, expect, it } from 'vitest';
import { ActionHistory } from '../../src/tasks/actionHistory.js';
import { TaskBlockedError, TaskManager } from '../../src/tasks/taskManager.js';

describe('TaskManager & ActionHistory', () => {
  it('creates tasks, tracks steps, supports pause/resume/cancel, and bounds history', () => {
    const history = new ActionHistory(3);
    const manager = new TaskManager(history);

    const task = manager.createTask({
      description: 'Verify login page observation',
      totalSteps: 3,
      sessionId: 'sess_1',
    });
    expect(task.status).toBe('pending');

    manager.beginAction(task.taskId);
    history.record({
      taskId: task.taskId,
      sessionId: 'sess_1',
      actionType: 'browser_open',
      url: 'https://example.com/?token=secret123',
      targetDescription: 'https://example.com',
      success: true,
      durationMs: 42,
      retryCount: 0,
    });
    manager.recordActionOutcome({
      taskId: task.taskId,
      actionType: 'browser_open',
      url: 'https://example.com/?token=secret123',
      sessionId: 'sess_1',
      success: true,
    });

    const status1 = manager.getTaskStatusWithActivity(task.taskId);
    expect(status1.status).toBe('running');
    expect(status1.currentStep).toBe(1);
    expect(status1.recentActivity[0]?.url).not.toContain('secret123');

    // Pause blocks subsequent actions until resumed
    manager.controlTask(task.taskId, 'pause', 'Waiting for user approval');
    expect(() => manager.beginAction(task.taskId)).toThrowError(TaskBlockedError);

    manager.controlTask(task.taskId, 'resume');
    manager.beginAction(task.taskId);

    // Cancel aborts & blocks subsequent actions
    const cancelled = manager.controlTask(task.taskId, 'cancel', 'User stopped');
    expect(cancelled.status).toBe('cancelled');
    expect(() => manager.beginAction(task.taskId)).toThrowError(TaskBlockedError);

    // Ring buffer limit (3)
    history.record({
      taskId: task.taskId,
      sessionId: 'sess_1',
      actionType: 'a2',
      url: 'https://example.com',
      targetDescription: 't2',
      success: true,
      durationMs: 5,
      retryCount: 0,
    });
    history.record({
      taskId: task.taskId,
      sessionId: 'sess_1',
      actionType: 'a3',
      url: 'https://example.com',
      targetDescription: 't3',
      success: true,
      durationMs: 5,
      retryCount: 0,
    });
    history.record({
      taskId: task.taskId,
      sessionId: 'sess_1',
      actionType: 'a4',
      url: 'https://example.com',
      targetDescription: 't4',
      success: false,
      durationMs: 5,
      errorCode: 'BROWSER_ERROR',
      retryCount: 1,
    });
    expect(history.size()).toBe(3);
  });
});
