# frozen_string_literal: true

module Omni
  module Csat
    # HTML of the e-mail survey page. Plain forms, no script; every value is escaped by the tag helpers.
    class Page
      include ActionView::Helpers::TagHelper
      include ActionView::Helpers::FormTagHelper

      STYLE = 'body{font-family:sans-serif;background:#f8fafc;margin:0;padding:24px}main{max-width:420px;margin:auto;' \
              'background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:24px;text-align:center}' \
              'button{font-size:15px;padding:10px 16px;margin:6px;border:1px solid #cbd5e1;border-radius:8px;' \
              'background:#fff;cursor:pointer}' \
              'button[aria-pressed=true]{border-color:#1b2559;background:#1b2559;color:#fff}' \
              'textarea{width:100%;box-sizing:border-box;margin:8px 0;padding:8px}'

      def initialize(texts, locale, token)
        @texts = texts
        @locale = locale
        @token = token.to_s
      end

      # notice: the words after the customer asked for an agent.
      def html(choice: nil, rated: nil, commented: false, expired: false, agent: false, notice: nil)
        body = if expired then tag.p(@texts[:expired])
               elsif notice then tag.p(notice)
               elsif rated then thanks(rated, commented, agent)
               else
                 choices(choice)
               end
        head = tag.head(safe_join([tag.meta(charset: 'utf-8'), tag.meta(name: 'viewport', content: 'width=device-width, initial-scale=1'),
                                   tag.meta(name: 'robots', content: 'noindex'), tag.title(@texts[:question]), tag.style(STYLE.html_safe)]))
        safe_join(['<!DOCTYPE html>'.html_safe,
                   tag.html(safe_join([head, tag.body(tag.main(body))]), lang: @locale, dir: @locale == 'ar' ? 'rtl' : 'ltr')])
      end

      private

      def choices(chosen)
        buttons = Omni::Csat::RATINGS.keys.map do |key|
          tag.button(@texts[key.to_sym], type: 'submit', name: 'choice', value: key, 'aria-pressed': (chosen == key).to_s)
        end
        safe_join([tag.h1(@texts[:question]), form(buttons)])
      end

      def thanks(rated, commented, agent)
        parts = [tag.p(@texts[:thanks])]
        if rated == 'not_satisfied' && !commented
          parts << form([
                          hidden_field_tag(:choice, rated, id: nil),
                          tag.label(@texts[:comment_label], for: 'comment'),
                          tag.textarea('', id: 'comment', name: 'comment', rows: 4, maxlength: AnswerRecorder::MAX_COMMENT,
                                           placeholder: @texts[:comment_placeholder]),
                          tag.button(@texts[:submit], type: 'submit')
                        ])
        end
        if agent
          parts << form([hidden_field_tag(:choice, rated, id: nil), tag.button(@texts[:agent], type: 'submit', name: 'agent', value: '1')])
        end
        safe_join(parts)
      end

      def form(children)
        tag.form(safe_join([hidden_field_tag(:token, @token, id: nil), *children]), method: 'post', action: 'csat-survey')
      end

      def safe_join(parts)
        ActiveSupport::SafeBuffer.new.tap { |out| parts.each { |part| out << part } }
      end
    end
  end
end
