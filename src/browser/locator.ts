import type { Locator, Page } from 'playwright';
import { isSensitiveFieldHint } from '../security/redaction.js';

export interface TargetDescriptor {
  selector?: string;
  role?: string;
  name?: string;
  text?: string;
  label?: string;
  placeholder?: string;
  exact?: boolean;
}

/**
 * Resolves a Playwright Locator using accessible locator strategies first
 * (role, label, placeholder, text) or an explicit CSS/Playwright selector.
 */
export function resolveLocator(page: Page, target: TargetDescriptor): {
  locator: Locator;
  description: string;
} {
  if (target.role) {
    const options: { name?: string; exact?: boolean } = {};
    if (target.name !== undefined) options.name = target.name;
    if (target.exact !== undefined) options.exact = target.exact;
    const locator = page.getByRole(
      target.role as Parameters<Page['getByRole']>[0],
      options
    );
    const desc = target.name
      ? `role="${target.role}" name="${target.name}"`
      : `role="${target.role}"`;
    return { locator: locator.first(), description: desc };
  }

  if (target.label) {
    return {
      locator: page.getByLabel(target.label, { exact: target.exact }).first(),
      description: `label="${target.label}"`,
    };
  }

  if (target.placeholder) {
    return {
      locator: page.getByPlaceholder(target.placeholder, { exact: target.exact }).first(),
      description: `placeholder="${target.placeholder}"`,
    };
  }

  if (target.text) {
    return {
      locator: page.getByText(target.text, { exact: target.exact }).first(),
      description: `text="${target.text}"`,
    };
  }

  if (target.selector) {
    return {
      locator: page.locator(target.selector).first(),
      description: `selector="${target.selector}"`,
    };
  }

  throw new Error(
    'No target specified. Provide one of: selector, role, label, placeholder, or text.'
  );
}

/**
 * Inspects the target DOM element to determine whether it is a password or
 * sensitive credential field so its value is never logged or echoed.
 */
export async function inspectElementSensitivity(locator: Locator): Promise<{
  isSensitive: boolean;
  tagName: string;
  inputType: string | null;
}> {
  try {
    const info = await locator.evaluate((el) => {
      const tagName = el.tagName.toLowerCase();
      const inputType = el.getAttribute('type')?.toLowerCase() ?? null;
      const name = el.getAttribute('name') ?? '';
      const id = el.getAttribute('id') ?? '';
      const autocomplete = el.getAttribute('autocomplete') ?? '';
      const ariaLabel = el.getAttribute('aria-label') ?? '';
      const placeholder = el.getAttribute('placeholder') ?? '';
      return {
        tagName,
        inputType,
        hints: [name, id, autocomplete, ariaLabel, placeholder],
      };
    });

    const isPassword = info.inputType === 'password';
    const hasSensitiveAttr = info.hints.some((h) => isSensitiveFieldHint(h));
    return {
      isSensitive: isPassword || hasSensitiveAttr,
      tagName: info.tagName,
      inputType: info.inputType,
    };
  } catch {
    return { isSensitive: false, tagName: 'unknown', inputType: null };
  }
}
