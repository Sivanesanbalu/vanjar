import { z } from 'zod';

export const PairRequestSchema = z.object({
  pairingCode: z.string().min(4).max(64),
});

export const PauseTaskSchema = z.object({
  category: z
    .enum([
      'approval_needed',
      'login_required',
      'captcha',
      'mfa',
      'blocked',
      'missing_info',
      'unexpected_state',
      'safety_decision',
    ])
    .optional(),
  reason: z.string().min(1).max(300).optional(),
  details: z.string().min(1).max(600).optional(),
});

export const ResumeTaskSchema = z.object({
  userNote: z.string().max(400).optional(),
  reobserve: z.boolean().optional().default(true),
});

export const CancelTaskSchema = z.object({
  reason: z.string().max(300).optional(),
});

export const ApproveActionSchema = z.object({
  note: z.string().max(300).optional(),
  executeNow: z.boolean().optional().default(true),
});

export const RejectActionSchema = z.object({
  reason: z.string().max(300).optional(),
  cancelTask: z.boolean().optional().default(false),
});

// Phase 6 — Native Chrome Bridge Schemas
export const NativeTabsSyncSchema = z.object({
  tabs: z
    .array(
      z.object({
        tabId: z.number().int().positive(),
        url: z.string().min(1),
        title: z.string().default(''),
        active: z.boolean().optional(),
      })
    )
    .max(200),
});

export const NativeTabConsentSchema = z.object({
  permissionLevel: z.enum(['observe_only', 'interactive', 'restricted']),
  ttlMinutes: z.number().int().min(1).max(240).optional(),
});

export const NativeTakeoverSchema = z.object({
  active: z.boolean(),
});

export const NativeCommandResultSchema = z.object({
  ok: z.boolean(),
  data: z.unknown().optional(),
  error: z.string().max(500).optional(),
  code: z.string().max(64).optional(),
});
