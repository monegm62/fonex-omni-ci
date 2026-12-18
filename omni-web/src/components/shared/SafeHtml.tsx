export interface SafeHtmlProps {
  html: string;
  className?: string;
  testId?: string;
}

/**
 * Sole sanctioned location of `dangerouslySetInnerHTML` in omni-web.
 * Must ONLY receive server-sanitized HTML (e.g. ticket `description_html`).
 */
export function SafeHtml({ html, className, testId }: SafeHtmlProps) {
  return (
    <div
      data-testid={testId}
      className={className}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
