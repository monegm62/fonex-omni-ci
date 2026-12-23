import {
  AlarmClock, AlarmClockOff, Bot, CheckSquare, CircleDot, CloudCog, CornerDownRight, Flame, GalleryHorizontal,
  GalleryHorizontalEnd, Group, Keyboard, KeyboardOff, List, ListChecks, MessageSquarePlus, MousePointerClick, Play,
  Reply, ReplyAll, Settings, Shuffle, StickyNote, Type, Variable, type LucideIcon,
} from 'lucide-react';

const TEAL = '#0F7C8A';
const GREEN = '#15803D';
const ORANGE = '#B45309';
const GRAY = '#475569';

export const NODE_ICONS: Record<string, [LucideIcon, string]> = {
  user_input: [Keyboard, GRAY],
  text: [Type, TEAL],
  random_text: [Shuffle, TEAL],
  condition: [CheckSquare, GREEN],
  action: [Settings, GRAY],
  api: [CloudCog, TEAL],
  fire: [Flame, ORANGE],
  set_variable: [Variable, TEAL],
  set_timer: [AlarmClock, ORANGE],
  cancel_timer: [AlarmClockOff, ORANGE],
  initialize_conversation: [MessageSquarePlus, GREEN],
  resume_flow: [Play, GREEN],
  grouped: [Group, GRAY],
  start_typing: [Keyboard, TEAL],
  end_typing: [KeyboardOff, GRAY],
  trigger_agent: [Bot, TEAL],
  carousel: [GalleryHorizontal, TEAL],
  dynamic_carousel: [GalleryHorizontalEnd, TEAL],
  quick_replies: [Reply, GREEN],
  dynamic_quick_reply: [ReplyAll, GREEN],
  interactive_list: [List, GREEN],
  dynamic_interactive_list: [ListChecks, GREEN],
  interactive_button: [MousePointerClick, GREEN],
  note: [StickyNote, ORANGE],
  jump: [CornerDownRight, GRAY],
};

export const nodeIcon = (type: string): [LucideIcon, string] => NODE_ICONS[type] ?? [CircleDot, GRAY];
