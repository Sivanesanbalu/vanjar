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
/**
 * Reads what the page itself says an element does (visible text, aria-label,
 * title, button value, link target, and the action of the form it submits),
 * so risk classification does not depend on the agent's own description.
 */
export async function describeElementForRisk(locator: Locator): Promise<string> {
  try {
    const text = await locator.evaluate((el) => {
      const node = el as Element & {
        innerText?: string;
        value?: string;
        form?: { getAttribute(name: string): string | null } | null;
      };
      const tag = node.tagName.toLowerCase();
      const type = (node.getAttribute('type') ?? '').toLowerCase();
      const parts: Array<string | null | undefined> = [
        node.getAttribute('aria-label'),
        node.getAttribute('title'),
        node.innerText ?? node.textContent,
      ];
      const labelledBy = node.getAttribute('aria-labelledby');
      if (labelledBy) {
        for (const id of labelledBy.split(/\s+/)) {
          parts.push(node.ownerDocument.getElementById(id)?.textContent);
        }
      }
      if (tag === 'input' && ['button', 'submit', 'reset', 'image'].includes(type)) {
        parts.push(node.value, node.getAttribute('alt'));
      }
      if (tag === 'a') {
        parts.push(node.getAttribute('href'));
      }
      const isSubmitControl =
        (tag === 'button' && (type === '' || type === 'submit')) ||
        (tag === 'input' && (type === 'submit' || type === 'image'));
      if (isSubmitControl && node.form) {
        parts.push(node.getAttribute('formaction') ?? node.form.getAttribute('action'));
      }
      return parts
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .map((p) => p.replace(/\s+/g, ' ').trim())
        .join(' | ');
    });
    return text.slice(0, 500);
  } catch {
    return '';
  }
}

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
