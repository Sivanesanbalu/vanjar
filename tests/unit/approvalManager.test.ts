import { describe, expect, it } from 'vitest';
import {
  ApprovalInvalidStateError,
  ApprovalManager,
  classifyActionRisk,
  computeProposalHash,
} from '../../src/tasks/approvalManager.js';

describe('ApprovalManager & Risk Classification', () => {
  it('classifies high-risk external/irreversible actions vs read-only actions', () => {
    expect(
      classifyActionRisk({ actionType: 'browser_read_page', target: 'body' })
    ).toMatchObject({ riskLevel: 'low', requiresApproval: false });

    expect(
      classifyActionRisk({ actionType: 'browser_click', target: 'Submit Application' })
    ).toMatchObject({ riskLevel: 'high', requiresApproval: true });

    expect(
      classifyActionRisk({ actionType: 'browser_click', target: 'Pay Now $49' })
    ).toMatchObject({ riskLevel: 'high', requiresApproval: true, category: 'financial' });

    expect(
      classifyActionRisk({ actionType: 'browser_click', target: 'Delete Account' })
    ).toMatchObject({ riskLevel: 'high', requiresApproval: true, category: 'destructive' });
  });

  it('enforces single-use approval and rejects reuse', () => {
    const mgr = new ApprovalManager();
    const assessment = classifyActionRisk({
      actionType: 'browser_click',
      target: 'Submit Form',
    });
    const req = mgr.createApprovalRequest(
      {
        taskId: 'task_1',
        sessionId: 'sess_1',
        actionType: 'browser_click',
        target: 'Submit Form',
        url: 'https://example.com/form',
      },
      assessment
    );

    mgr.approve(req.approvalId);
    const consumed = mgr.consume(req.approvalId, req.proposalHash);
    expect(consumed.status).toBe('consumed');

    expect(() => mgr.consume(req.approvalId, req.proposalHash)).toThrowError(
      ApprovalInvalidStateError
    );
  });

  it('expires approval if proposal changes or TTL elapses', async () => {
    const mgr = new ApprovalManager(5000);
    const req = mgr.createApprovalRequest(
      {
        taskId: 'task_1',
        sessionId: 'sess_1',
        actionType: 'browser_click',
        target: 'Send Email',
        url: 'https://example.com/mail',
      },
      { riskLevel: 'high', requiresApproval: true }
    );
    mgr.approve(req.approvalId);

    const changedHash = computeProposalHash({
      taskId: 'task_1',
      sessionId: 'sess_1',
      actionType: 'browser_click',
      target: 'Send Email to Everyone',
      url: 'https://example.com/mail',
    });

    expect(() => mgr.consume(req.approvalId, changedHash)).toThrowError(
      /underlying proposal changed/
    );
    expect(mgr.getApproval(req.approvalId).status).toBe('expired');

    const shortMgr = new ApprovalManager(10);
    const shortReq = shortMgr.createApprovalRequest(
      {
        taskId: 'task_2',
        sessionId: 'sess_1',
        actionType: 'browser_click',
        target: 'Confirm Booking',
        url: 'https://example.com/book',
      },
      { riskLevel: 'high', requiresApproval: true }
    );
    await new Promise((r) => setTimeout(r, 25));
    expect(shortMgr.getApproval(shortReq.approvalId).status).toBe('expired');
  });

  it('prevents execution after rejection', () => {
    const mgr = new ApprovalManager();
    const req = mgr.createApprovalRequest(
      {
        taskId: 'task_1',
        sessionId: 'sess_1',
        actionType: 'browser_click',
        target: 'Publish Post',
        url: 'https://example.com/post',
      },
      { riskLevel: 'high', requiresApproval: true }
    );
    mgr.reject(req.approvalId, 'User declined');
    expect(() => mgr.consume(req.approvalId)).toThrowError(ApprovalInvalidStateError);
  });
});
