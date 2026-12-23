export interface WidgetCopy {
  typeMessage: string;
  send: string;
  chooseLanguageTitle: string;
  chooseLanguageSubtitle: string;
  startConversation: string;
  preChatTitle: string;
  nameLabel: string;
  emailLabel: string;
  phoneLabel: string;
  poweredBy: string;
  attachFile: string;
  pickEmoji: string;
  closeChat: string;
  openChat: string;
  sendError: string;
  online: string;
}

const LOCALE_LABELS: Record<string, string> = {
  en: 'English',
  ar: 'العربية',
  fr: 'Français',
  es: 'Español',
  de: 'Deutsch',
  tr: 'Türkçe',
};

const COPY: Record<string, WidgetCopy> = {
  en: {
    typeMessage: 'Type a message ...',
    send: 'Send',
    chooseLanguageTitle: 'Choose your language',
    chooseLanguageSubtitle: 'Select your preferred language to start chatting.',
    startConversation: 'Start Conversation',
    preChatTitle: 'Tell us a bit about yourself',
    nameLabel: 'Full name',
    emailLabel: 'Email address',
    phoneLabel: 'Phone number',
    poweredBy: 'Powered by Fonex Omni',
    attachFile: 'Attach file',
    pickEmoji: 'Insert emoji',
    closeChat: 'Close chat',
    openChat: 'Open chat',
    sendError: 'Could not send message. Please try again.',
    online: 'Online',
  },
  ar: {
    typeMessage: 'اكتب رسالتك هنا...',
    send: 'إرسال',
    chooseLanguageTitle: 'اختر لغتك المفضلة',
    chooseLanguageSubtitle: 'اختر لغة التواصل قبل بدء المحادثة.',
    startConversation: 'بدء المحادثة',
    preChatTitle: 'أدخل بياناتك للتواصل',
    nameLabel: 'الاسم الكامل',
    emailLabel: 'البريد الإلكتروني',
    phoneLabel: 'رقم الهاتف',
    poweredBy: 'مدعوم بواسطة Fonex Omni',
    attachFile: 'إرفاق ملف',
    pickEmoji: 'إدراج إيموجي',
    closeChat: 'إغلاق المحادثة',
    openChat: 'فتح المحادثة',
    sendError: 'تعذّر إرسال الرسالة. يرجى المحاولة مجدداً.',
    online: 'متصل الآن',
  },
};

export function getWidgetCopy(locale: string): WidgetCopy {
  return COPY[locale] ?? COPY['en'];
}

export function getLocaleDisplayName(locale: string): string {
  return LOCALE_LABELS[locale] ?? locale.toUpperCase();
}

export function dirForLocale(locale: string): 'rtl' | 'ltr' {
  return locale === 'ar' ? 'rtl' : 'ltr';
}
