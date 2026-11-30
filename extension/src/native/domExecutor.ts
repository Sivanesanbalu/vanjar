/**
 * Pure DOM functions injected into the user-consented Chrome tab via
 * chrome.scripting.executeScript. Never reads cookies, localStorage,
 * sessionStorage, or password/OTP/payment field values.
 */

export function observeNativeDom(maxElements = 60) {
  const obsId = `nobs_${Math.random().toString(36).slice(2, 10)}`;
  const isVisible = (el: Element): boolean => {
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      parseFloat(style.opacity || '1') === 0
    ) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const headings: string[] = [];
  document.querySelectorAll('h1, h2, h3').forEach((h) => {
    if (headings.length < 20 && isVisible(h)) {
      const txt = (h.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt) headings.push(txt.slice(0, 160));
    }
  });

  let rawText = '';
  if (document.body) {
    const clone = document.body.cloneNode(true) as HTMLElement;
    clone
      .querySelectorAll(
        'script, style, noscript, svg, template, input[type="password"], input[type="hidden"]'
      )
      .forEach((el) => el.remove());
    rawText = (clone.innerText || clone.textContent || '').trim();
  }

  const selector =
    'button, a[href], input:not([type="hidden"]), textarea, select, [role="button"], [role="link"], [role="textbox"], [role="checkbox"], [role="radio"]';
  const candidates = Array.from(document.querySelectorAll(selector));
  const elements: Array<Record<string, unknown>> = [];
  let totalVisible = 0;

  for (const el of candidates) {
    if (!isVisible(el)) continue;
    totalVisible++;
    if (elements.length >= maxElements) continue;

    const idx = elements.length;
    const obsToken = `${obsId}:${idx}`;
    el.setAttribute('data-vanjar-obs', obsToken);

    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role')?.toLowerCase() ?? '';
    const inputType = el.getAttribute('type')?.toLowerCase() ?? undefined;

    let kind = 'other';
    if (tag === 'button' || role === 'button' || inputType === 'submit' || inputType === 'button') {
      kind = 'button';
    } else if (tag === 'a' || role === 'link') {
      kind = 'link';
    } else if (tag === 'textarea') {
      kind = 'textarea';
    } else if (tag === 'select') {
      kind = 'select';
    } else if (inputType === 'checkbox' || role === 'checkbox') {
      kind = 'checkbox';
    } else if (inputType === 'radio' || role === 'radio') {
      kind = 'radio';
    } else if (tag === 'input' || role === 'textbox') {
      kind = 'input';
    }

    const ariaLabel = el.getAttribute('aria-label') ?? '';
    const placeholder = el.getAttribute('placeholder') ?? '';
    const nameAttr = el.getAttribute('name') ?? '';
    const idAttr = el.getAttribute('id') ?? '';
    const autocomplete = el.getAttribute('autocomplete') ?? '';
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    const accessibleName = (ariaLabel || text || placeholder || nameAttr || tag).slice(0, 120);

    elements.push({
      index: idx,
      kind,
      tagName: tag,
      accessibleName,
      placeholder: placeholder ? placeholder.slice(0, 80) : undefined,
      inputType,
      disabled: el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true',
      visible: true,
      checked:
        kind === 'checkbox' || kind === 'radio'
          ? (el as HTMLInputElement).checked
          : undefined,
      hints: [nameAttr, idAttr, ariaLabel, placeholder, autocomplete, inputType ?? ''],
      obsToken,
    });
  }

  return {
    url: window.location.href,
    title: document.title,
    loadState: document.readyState,
    headings,
    rawText,
    elements,
    elementsTruncated: totalVisible > maxElements,
    domSignature: `${window.location.href}|${totalVisible}`,
  };
}

export function executeNativeAction(payload: {
  action: string;
  obsRef?: string;
  obsToken?: string;
  value?: string;
  direction?: string;
  amount?: number;
  isSensitive?: boolean;
}) {
  if (payload.action === 'scroll' && !payload.obsRef && !payload.obsToken) {
    const px = payload.amount ?? 600;
    if (payload.direction === 'top') window.scrollTo({ top: 0, behavior: 'instant' });
    else if (payload.direction === 'bottom')
      window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' });
    else if (payload.direction === 'up') window.scrollBy({ top: -px, behavior: 'instant' });
    else window.scrollBy({ top: px, behavior: 'instant' });
    return {
      action: 'scroll',
      url: window.location.href,
      title: document.title,
    };
  }

  const ref = payload.obsRef ?? payload.obsToken;
  if (!ref) {
    return { error: 'Missing obsRef for element action', code: 'STALE_OBSERVATION' };
  }

  const el = document.querySelector(`[data-vanjar-obs="${CSS.escape(ref)}"]`) as
    | HTMLElement
    | null;
  if (!el) {
    return {
      error: 'Observed element is no longer in the DOM. Re-observe first.',
      code: 'STALE_OBSERVATION',
    };
  }

  if ((el as HTMLButtonElement).disabled) {
    return { error: 'Target element is disabled.', code: 'ELEMENT_DISABLED' };
  }

  switch (payload.action) {
    case 'click':
      el.click();
      break;
    case 'fill':
    case 'type': {
      const inp = el as HTMLInputElement;
      inp.focus();
      inp.value = payload.value ?? '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      break;
    }
    case 'select': {
      const sel = el as HTMLSelectElement;
      sel.value = payload.value ?? '';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      break;
    }
    case 'check': {
      const cb = el as HTMLInputElement;
      if (!cb.checked) cb.click();
      break;
    }
    case 'uncheck': {
      const cb = el as HTMLInputElement;
      if (cb.checked) cb.click();
      break;
    }
    case 'scroll':
      el.scrollIntoView({ behavior: 'instant', block: 'center' });
      break;
    default:
      return { error: `Unsupported native action "${payload.action}"`, code: 'UNSUPPORTED_ACTION' };
  }

  return {
    action: payload.action,
    url: window.location.href,
    title: document.title,
    submitted: false,
    valueLogged: payload.isSensitive ? '[REDACTED]' : payload.value,
  };
}

export function verifyNativeDom(expectation: {
  expectedUrlContains?: string;
  expectedTitleContains?: string;
  expectedTextPresent?: string;
  expectedSelectorVisible?: string;
  inputCheck?: { selector: string; expectedValue: string };
}) {
  const checks: Array<{ name: string; passed: boolean; expected: string; actual: string }> = [];
  const url = window.location.href;
  const title = document.title;

  if (expectation.expectedUrlContains !== undefined) {
    checks.push({
      name: 'url_contains',
      passed: url.includes(expectation.expectedUrlContains),
      expected: expectation.expectedUrlContains,
      actual: url,
    });
  }
  if (expectation.expectedTitleContains !== undefined) {
    checks.push({
      name: 'title_contains',
      passed: title.toLowerCase().includes(expectation.expectedTitleContains.toLowerCase()),
      expected: expectation.expectedTitleContains,
      actual: title,
    });
  }
  if (expectation.expectedTextPresent !== undefined) {
    const bodyText = (document.body?.innerText || '').trim();
    const passed = bodyText.includes(expectation.expectedTextPresent);
    checks.push({
      name: 'text_present',
      passed,
      expected: expectation.expectedTextPresent,
      actual: passed ? 'found' : 'not found',
    });
  }
  if (expectation.expectedSelectorVisible !== undefined) {
    const el = document.querySelector(expectation.expectedSelectorVisible);
    const visible = Boolean(el && (el as HTMLElement).offsetParent !== null);
    checks.push({
      name: 'selector_visible',
      passed: visible,
      expected: 'visible=true',
      actual: `visible=${visible}`,
    });
  }
  if (expectation.inputCheck) {
    const el = document.querySelector(expectation.inputCheck.selector) as HTMLInputElement | null;
    if (el && el.type?.toLowerCase() === 'password') {
      checks.push({
        name: 'input_value',
        passed: false,
        expected: '[REDACTED]',
        actual: 'Refused to inspect password input',
      });
    } else {
      const actual = el?.value ?? '';
      checks.push({
        name: 'input_value',
        passed: actual === expectation.inputCheck.expectedValue,
        expected: expectation.inputCheck.expectedValue,
        actual,
      });
    }
  }

  const failed = checks.filter((c) => !c.passed);
  const status = checks.length === 0 ? 'inconclusive' : failed.length === 0 ? 'verified' : 'failed';
  return {
    status,
    url,
    title,
    checks,
    summary:
      status === 'verified'
        ? `All ${checks.length} native verification check(s) passed.`
        : status === 'inconclusive'
          ? 'No verification criteria provided.'
          : `${failed.length} of ${checks.length} check(s) failed.`,
    timestamp: new Date().toISOString(),
  };
}
