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
  helpCenter: string;
  pickEmoji: string;
  closeChat: string;
  openChat: string;
  sendError: string;
  online: string;
  satisfied: string;
  notSatisfied: string;
  rateThanks: string;
  feedbackLabel: string;
  feedbackPlaceholder: string;
  feedbackSubmit: string;
  talkToAgent: string;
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
    helpCenter: 'Help center',
    pickEmoji: 'Insert emoji',
    closeChat: 'Close chat',
    openChat: 'Open chat',
    sendError: 'Could not send message. Please try again.',
    online: 'Online',
    satisfied: '😍 Satisfied',
    notSatisfied: '😡 Not satisfied',
    rateThanks: 'Thank you for submitting the rating',
    feedbackLabel: "Do you have any thoughts you'd like to share?",
    feedbackPlaceholder: 'Your feedback (optional)',
    feedbackSubmit: 'Submit feedback',
    talkToAgent: 'Talk to a person',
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
    helpCenter: 'مركز المساعدة',
    pickEmoji: 'إدراج إيموجي',
    closeChat: 'إغلاق المحادثة',
    openChat: 'فتح المحادثة',
    sendError: 'تعذّر إرسال الرسالة. يرجى المحاولة مجدداً.',
    online: 'متصل الآن',
    satisfied: '😍 راضي',
    notSatisfied: '😡 غير راضي',
    rateThanks: 'شكرا لك على تقييم المحادثة',
    feedbackLabel: 'هل لديك أي أفكار ترغب في مشاركتها؟',
    feedbackPlaceholder: 'ملاحظاتك على الخدمة المقدمة (اختياري)',
    feedbackSubmit: 'إرسال التقييم',
    talkToAgent: 'تحدث مع خدمة العملاء',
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
