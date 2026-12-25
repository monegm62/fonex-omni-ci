import { useMemo } from 'react';
import type { HTMLAttributes, Ref } from 'react';

export interface SafeHtmlProps extends HTMLAttributes<HTMLDivElement> {
  html: string;
  testId?: string;
  ref?: Ref<HTMLDivElement>;
}

/**
 * Sole sanctioned location of `dangerouslySetInnerHTML` in omni-web.
 * Must ONLY receive server-sanitized HTML (e.g. ticket `description_html`).
 */
export function SafeHtml({ html, testId, ...rest }: SafeHtmlProps) {
  // A new object each render makes React write the old HTML back over what was typed in an editable box.
  const inner = useMemo(() => ({ __html: html }), [html]);
  return <div {...rest} data-testid={testId} dangerouslySetInnerHTML={inner} />;
}
