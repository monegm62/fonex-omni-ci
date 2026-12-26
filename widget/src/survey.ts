import type { WidgetCopy } from './i18n';
import type { CsatChoice, WidgetMessage } from './types';

/** The satisfaction survey inside its message: two choices, one optional question, and a way back to an agent. */
export function renderSurvey(
  message: WidgetMessage,
  copy: WidgetCopy,
  feedback: string,
  escape: (value: string) => string,
): string {
  // A survey that just arrived over the cable has no `csat` yet: it is open and unanswered.
  const csat =
    message.csat ?? (message.content_attributes?.omni_csat ? { open: true, rating: null, comment: null } : null);
  if (!csat) return '';

  const id = escape(String(message.id));
  const button = (choice: CsatChoice, label: string) =>
    `<button type="button" data-csat="${choice}" data-message="${id}" data-testid="omni-widget-csat-${choice}" aria-pressed="${csat.rating === choice}"${csat.open ? '' : ' disabled'}>${escape(label)}</button>`;
  const thanks = csat.rating ? `<p data-testid="omni-widget-csat-thanks">${escape(copy.rateThanks)}</p>` : '';
  const question =
    csat.open && csat.rating === 'not_satisfied' && !csat.comment
      ? `<label for="csat-comment">${escape(copy.feedbackLabel)}</label>
         <textarea id="csat-comment" data-el="csat-comment" rows="2" maxlength="1000" placeholder="${escape(copy.feedbackPlaceholder)}">${escape(feedback)}</textarea>
         <button type="button" data-action="csat-submit" data-message="${id}">${escape(copy.feedbackSubmit)}</button>`
      : '';
  // The server says when: not satisfied, allowed by the company, and the chat is still closed.
  const agent = csat.agent
    ? `<button type="button" data-action="csat-agent" data-message="${id}" data-testid="omni-widget-csat-agent">${escape(copy.talkToAgent)}</button>`
    : '';
  return `<div class="survey">${button('satisfied', copy.satisfied)}${button('not_satisfied', copy.notSatisfied)}${thanks}${question}${agent}</div>`;
}
