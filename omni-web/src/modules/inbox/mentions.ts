import type { MentionableMember } from '@/app/api';

/**
 * A mention inside a Whisper or a Note, as Chatwoot stores it:
 * "[@Mona Adel](mention://user/7/Mona%20Adel)". People see "@Mona Adel".
 */
const MARKUP = /\[([^[\]]+)\]\(mention:\/\/(?:user|team)\/\d+\/[^()\s]*\)/g;

function labelOf(member: MentionableMember): string {
  return `@${member.name.replace(/[[\]]/g, '')}`;
}

function markupOf(member: MentionableMember): string {
  const name = encodeURIComponent(member.name).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'));
  return `[${labelOf(member)}](mention://user/${member.id}/${name})`;
}

/** The text the picker leaves in the box for a chosen person. */
export function mentionText(member: MentionableMember): string {
  return `${labelOf(member)} `;
}

/** What is typed after the last "@" when the person may be choosing a name, else null. */
export function mentionQuery(draft: string): string | null {
  const match = draft.match(/(?:^|\s)@([^\s@]{0,40})$/);
  return match ? match[1].toLowerCase() : null;
}

/** The typed text with every chosen person's "@Name" as a stored mention. Longer names go
 * first, so "@Mona Adel" is never read as "@Mona". */
export function withMentions(text: string, chosen: MentionableMember[]): string {
  const people = [...new Map(chosen.map((m) => [labelOf(m), m])).values()].sort(
    (a, b) => b.name.length - a.name.length
  );
  if (people.length === 0) return text;
  const names = people.map((m) => labelOf(m).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return text.replace(new RegExp(`(?:${names.join('|')})(?![\\p{L}\\p{N}])`, 'gu'), (label) => {
    const member = people.find((m) => labelOf(m) === label);
    return member ? markupOf(member) : label;
  });
}

export interface TextPart {
  text: string;
  mention: boolean;
}

export function splitMentions(content: string): TextPart[] {
  const parts: TextPart[] = [];
  let from = 0;
  for (const match of content.matchAll(MARKUP)) {
    if (match.index > from) parts.push({ text: content.slice(from, match.index), mention: false });
    parts.push({ text: `@${match[1].replace(/^@/, '')}`, mention: true });
    from = match.index + match[0].length;
  }
  if (from < content.length) parts.push({ text: content.slice(from), mention: false });
  return parts;
}
