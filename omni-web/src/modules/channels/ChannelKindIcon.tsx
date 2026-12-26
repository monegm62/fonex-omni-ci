import type { CSSProperties } from 'react';
import { Globe, Instagram, Mail, MessageCircle, MessageSquare, Send } from 'lucide-react';
import type { ChannelKind } from '@/app/api';

/** The one icon of each kind of channel. */
export function ChannelKindIcon({
  kind,
  className,
  style,
}: {
  kind: ChannelKind;
  className?: string;
  style?: CSSProperties;
}) {
  switch (kind) {
    case 'messenger':
      return <Send className={className} style={style} />;
    case 'facebook_comments':
      return <MessageSquare className={className} style={style} />;
    case 'instagram_dm':
    case 'instagram_comments':
      return <Instagram className={className} style={style} />;
    case 'whatsapp_cloud':
      return <MessageCircle className={className} style={style} />;
    case 'webchat':
      return <Globe className={className} style={style} />;
    case 'email':
      return <Mail className={className} style={style} />;
  }
}
