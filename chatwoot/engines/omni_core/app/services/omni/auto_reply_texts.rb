# frozen_string_literal: true

module Omni
  # What customers read when a workspace wrote no words of its own (Language settings).
  module AutoReplyTexts
    DEFAULTS = {
      'en' => {
        'welcome' => 'Hello! Welcome to our support desk. How can we help you today?',
        'out_of_hours' => 'We are currently outside business hours. Please leave a message and we will get back to you.',
        'queue_wait' => 'All agents are currently busy. You are in the queue and will be connected shortly.',
        'handover' => 'Transferring your conversation to a support specialist.',
        'resolved' => 'This conversation has been marked as resolved. Feel free to reach out anytime.',
        'bot_notice' => 'You are talking to an automated assistant. You can ask for a person at any time.'
      },
      'ar' => {
        'welcome' => 'مرحباً بك في خدمة العملاء! كيف يمكننا مساعدتك اليوم؟',
        'out_of_hours' => 'نحن حالياً خارج ساعات العمل الرسمية. اترك رسالتك وسنعاود التواصل معك قريباً.',
        'queue_wait' => 'جميع الوكلاء مشغولون حالياً. أنت في قائمة الانتظار وسيتم الرد عليك قريباً.',
        'handover' => 'جاري تحويل محادثتك إلى أحد ممثلي خدمة العملاء.',
        'resolved' => 'تم إغلاق هذه المحادثة. يمكنك التواصل معنا مجدداً في أي وقت.',
        'bot_notice' => 'أنت تتحدث مع مساعد آلي. يمكنك طلب التحدث إلى خدمة العملاء في أي وقت.'
      }
    }.freeze
  end
end
