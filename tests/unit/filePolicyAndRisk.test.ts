import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FilePolicyError,
  MAX_UPLOAD_BYTES,
  validateUploadPaths,
} from '../../src/security/filePolicy.js';
import { classifyActionRisk } from '../../src/tasks/approvalManager.js';

let root: string;
let allowed: string;
let outside: string;

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vanjar-files-')));
  allowed = path.join(root, 'uploads');
  outside = path.join(root, 'private');
  fs.mkdirSync(path.join(allowed, '.ssh'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(allowed, 'resume.pdf'), 'pdf');
  fs.writeFileSync(path.join(allowed, '.env'), 'SECRET=1');
  fs.writeFileSync(path.join(allowed, 'server.pem'), 'key');
  fs.writeFileSync(path.join(allowed, '.ssh', 'notes.txt'), 'x');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(allowed, 'link.txt'));
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('validateUploadPaths', () => {
  it('accepts a normal file inside an allowed folder', () => {
    expect(validateUploadPaths([path.join(allowed, 'resume.pdf')], [allowed])).toEqual([
      path.join(allowed, 'resume.pdf'),
    ]);
  });

  it.each([
    ['outside the allowed folders', () => path.join(outside, 'secret.txt')],
    ['a symlink pointing outside', () => path.join(allowed, 'link.txt')],
    ['path traversal', () => path.join(allowed, '..', 'private', 'secret.txt')],
    ['a .env file', () => path.join(allowed, '.env')],
    ['a private key', () => path.join(allowed, 'server.pem')],
    ['a file inside .ssh', () => path.join(allowed, '.ssh', 'notes.txt')],
    ['a folder', () => allowed],
    ['a missing file', () => path.join(allowed, 'nope.pdf')],
    ['a relative path', () => 'resume.pdf'],
  ])('refuses %s', (_label, p) => {
    expect(() => validateUploadPaths([p()], [allowed])).toThrowError(FilePolicyError);
  });

  it('refuses files over the size limit and more than 5 files', () => {
    const big = path.join(allowed, 'big.bin');
    fs.writeFileSync(big, Buffer.alloc(MAX_UPLOAD_BYTES + 1));
    expect(() => validateUploadPaths([big], [allowed])).toThrowError(/limit/);
    const many = new Array(6).fill(path.join(allowed, 'resume.pdf'));
    expect(() => validateUploadPaths(many, [allowed])).toThrowError(/At most 5/);
  });
});

describe('approval false alarms', () => {
  const gated = (target: string) =>
    classifyActionRisk({ actionType: 'browser_click', target }).requiresApproval;

  it.each(['Apply filters', 'Order history', 'Sort order', '201 comments', 'Remove filter', 'Email address'])(
    'does not gate harmless "%s"',
    (label) => {
      expect(gated(label)).toBe(false);
    }
  );

  it.each(['Delete my account', 'Buy now', 'Place order', 'Submit application', 'Post comment', 'Apply filters | /checkout'])(
    'still gates risky "%s"',
    (label) => {
      expect(gated(label)).toBe(true);
    }
  );

  it('always gates uploads when forced', () => {
    expect(
      classifyActionRisk({ actionType: 'browser_upload', target: 'resume.pdf', requiresApproval: true })
        .requiresApproval
    ).toBe(true);
  });
});
