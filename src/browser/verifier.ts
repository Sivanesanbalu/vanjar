import type { Page } from 'playwright';
import { isSensitiveFieldHint, redactSecrets } from '../security/redaction.js';
import { inspectElementSensitivity } from './locator.js';

export interface VerificationExpectation {
  expectedUrlContains?: string;
  expectedUrlEquals?: string;
  expectedTitleContains?: string;
  expectedSelectorVisible?: string;
  expectedSelectorHidden?: string;
  expectedTextPresent?: string;
  expectedTextAbsent?: string;
  inputCheck?: { selector: string; expectedValue: string };
  checkboxCheck?: { selector: string; expectedChecked: boolean };
  selectCheck?: { selector: string; expectedValue: string };
}

export interface VerificationCheckResult {
  name: string;
  passed: boolean;
  expected: string;
  actual: string;
}

export interface VerificationResult {
  status: 'verified' | 'failed' | 'inconclusive';
  url: string;
  title: string;
  checks: VerificationCheckResult[];
  summary: string;
  timestamp: string;
}

/**
 * Verifies expected webpage, element, input, checkbox, or select state
 * against the live Chromium DOM. Never claims `verified` without concrete
 * passing checks.
 */
export async function verifyBrowserState(
  page: Page,
  expectation: VerificationExpectation
): Promise<VerificationResult> {
  const checks: VerificationCheckResult[] = [];
  const url = redactSecrets(page.url());
  const title = redactSecrets(await page.title().catch(() => ''));

  if (expectation.expectedUrlContains !== undefined) {
    const passed = url.includes(expectation.expectedUrlContains);
    checks.push({
      name: 'url_contains',
      passed,
      expected: expectation.expectedUrlContains,
      actual: url,
    });
  }

  if (expectation.expectedUrlEquals !== undefined) {
    const passed = url === expectation.expectedUrlEquals;
    checks.push({
      name: 'url_equals',
      passed,
      expected: expectation.expectedUrlEquals,
      actual: url,
    });
  }

  if (expectation.expectedTitleContains !== undefined) {
    const passed = title.toLowerCase().includes(expectation.expectedTitleContains.toLowerCase());
    checks.push({
      name: 'title_contains',
      passed,
      expected: expectation.expectedTitleContains,
      actual: title,
    });
  }

  if (expectation.expectedSelectorVisible !== undefined) {
    const sel = expectation.expectedSelectorVisible;
    const visible = await page.locator(sel).first().isVisible().catch(() => false);
    checks.push({
      name: 'selector_visible',
      passed: visible,
      expected: `${sel} visible=true`,
      actual: `${sel} visible=${visible}`,
    });
  }

  if (expectation.expectedSelectorHidden !== undefined) {
    const sel = expectation.expectedSelectorHidden;
    const visible = await page.locator(sel).first().isVisible().catch(() => false);
    checks.push({
      name: 'selector_hidden',
      passed: !visible,
      expected: `${sel} visible=false`,
      actual: `${sel} visible=${visible}`,
    });
  }

  if (
    expectation.expectedTextPresent !== undefined ||
    expectation.expectedTextAbsent !== undefined
  ) {
    const bodyText = redactSecrets(
      await page.evaluate(() => (document.body?.innerText || '').trim()).catch(() => '')
    );

    if (expectation.expectedTextPresent !== undefined) {
      const passed = bodyText.includes(expectation.expectedTextPresent);
      checks.push({
        name: 'text_present',
        passed,
        expected: expectation.expectedTextPresent,
        actual: passed ? 'found in page text' : 'not found in page text',
      });
    }

    if (expectation.expectedTextAbsent !== undefined) {
      const passed = !bodyText.includes(expectation.expectedTextAbsent);
      checks.push({
        name: 'text_absent',
        passed,
        expected: `absent: ${expectation.expectedTextAbsent}`,
        actual: passed ? 'not found in page text' : 'still present in page text',
      });
    }
  }

  if (expectation.inputCheck) {
    const { selector, expectedValue } = expectation.inputCheck;
    const loc = page.locator(selector).first();
    const sensitivity = await inspectElementSensitivity(loc);
    if (sensitivity.isSensitive || isSensitiveFieldHint(selector)) {
      checks.push({
        name: 'input_value',
        passed: false,
        expected: '[REDACTED]',
        actual: 'Refused to inspect sensitive/password input value',
      });
    } else {
      const actualVal = redactSecrets(await loc.inputValue().catch(() => ''));
      checks.push({
        name: 'input_value',
        passed: actualVal === expectedValue,
        expected: redactSecrets(expectedValue),
        actual: actualVal,
      });
    }
  }

  if (expectation.checkboxCheck) {
    const { selector, expectedChecked } = expectation.checkboxCheck;
    const loc = page.locator(selector).first();
    const actualChecked = await loc.isChecked().catch(() => null);
    checks.push({
      name: 'checkbox_checked',
      passed: actualChecked === expectedChecked,
      expected: String(expectedChecked),
      actual: String(actualChecked),
    });
  }

  if (expectation.selectCheck) {
    const { selector, expectedValue } = expectation.selectCheck;
    const loc = page.locator(selector).first();
    const actualVal = redactSecrets(await loc.inputValue().catch(() => ''));
    checks.push({
      name: 'select_value',
      passed: actualVal === expectedValue,
      expected: redactSecrets(expectedValue),
      actual: actualVal,
    });
  }

  if (checks.length === 0) {
    return {
      status: 'inconclusive',
      url,
      title,
      checks: [],
      summary: 'No verification expectations were provided.',
      timestamp: new Date().toISOString(),
    };
  }

  const failedChecks = checks.filter((c) => !c.passed);
  const status = failedChecks.length === 0 ? 'verified' : 'failed';
  const summary =
    status === 'verified'
      ? `All ${checks.length} verification check(s) passed.`
      : `${failedChecks.length} of ${checks.length} verification check(s) failed (${failedChecks
          .map((c) => c.name)
          .join(', ')}).`;

  return {
    status,
    url,
    title,
    checks,
    summary,
    timestamp: new Date().toISOString(),
  };
}
