import { EventEmitter } from 'node:events';

export type VanjarEventType =
  | 'task_created'
  | 'task_started'
  | 'task_plan_updated'
  | 'step_updated'
  | 'action_executed'
  | 'verification_completed'
  | 'approval_required'
  | 'approval_approved'
  | 'approval_rejected'
  | 'task_paused'
  | 'task_resumed'
  | 'task_cancelled'
  | 'task_completed'
  | 'task_failed'
  | 'session_created'
  | 'session_closed'
  | 'session_switched';

export interface VanjarEvent {
  id: string;
  type: VanjarEventType;
  timestamp: string;
  taskId?: string;
  sessionId?: string;
  payload?: Record<string, unknown>;
}

export class VanjarEventBus {
  private readonly emitter = new EventEmitter();
  private seq = 0;

  constructor() {
    this.emitter.setMaxListeners(50);
  }

  emit(
    type: VanjarEventType,
    data?: { taskId?: string; sessionId?: string; payload?: Record<string, unknown> }
  ): VanjarEvent {
    this.seq += 1;
    const event: VanjarEvent = {
      id: String(this.seq),
      type,
      timestamp: new Date().toISOString(),
      taskId: data?.taskId,
      sessionId: data?.sessionId,
      payload: data?.payload,
    };
    this.emitter.emit('event', event);
    return event;
  }

  subscribe(listener: (event: VanjarEvent) => void): () => void {
    this.emitter.on('event', listener);
    return () => {
      this.emitter.off('event', listener);
    };
  }
}
