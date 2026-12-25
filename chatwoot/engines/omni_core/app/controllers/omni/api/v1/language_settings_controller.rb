# frozen_string_literal: true

module Omni
  module Api
    module V1
      class LanguageSettingsController < BaseController
        before_action -> { require_role!('admin') }, only: %i[update]
        before_action -> { require_role!('agent') }, only: %i[show]

        def show
          setting = find_or_init_setting
          render json: { language_settings: setting.resolved_language_settings }
        end

        def update
          setting = find_or_init_setting
          apply_updates!(setting)
          setting.save!

          Omni::AuditLog.record!(
            action: 'workspace.language_settings_updated',
            actor_user_id: current_omni_user.id,
            account_id: current_workspace.id,
            target_type: 'Omni::WorkspaceSetting',
            target_id: setting.id,
            metadata: {
              supported_locales: setting.supported_locales,
              default_locale: setting.default_locale,
              allow_user_language_choice: setting.allow_user_language_choice
            },
            request: request
          )

          render json: { language_settings: setting.resolved_language_settings }
        end

        private

        def find_or_init_setting
          Omni::WorkspaceSetting.find_or_initialize_by(account_id: current_workspace.id)
        end

        def apply_updates!(setting)
          setting.supported_locales = Array(params[:supported_locales]).map(&:to_s).uniq if params.key?(:supported_locales)
          setting.default_locale = params[:default_locale].to_s if params[:default_locale].present?
          if params.key?(:allow_user_language_choice)
            setting.allow_user_language_choice = ActiveModel::Type::Boolean.new.cast(params[:allow_user_language_choice])
          end
          return unless params[:auto_reply_texts].respond_to?(:to_unsafe_h) || params[:auto_reply_texts].is_a?(Hash)

          raw = params[:auto_reply_texts]
          incoming = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
          setting.auto_reply_texts = sanitize_auto_replies(incoming)
        end

        def sanitize_auto_replies(incoming)
          allowed_keys = Omni::WorkspaceSetting::DEFAULT_AUTO_REPLY_TEXTS['en'].keys
          incoming.each_with_object({}) do |(locale, templates), out|
            next unless Omni::WorkspaceSetting::SUPPORTED_LOCALE_OPTIONS.include?(locale.to_s)
            next unless templates.is_a?(Hash)

            out[locale.to_s] = templates.stringify_keys.slice(*allowed_keys).transform_values(&:to_s)
          end
        end
      end
    end
  end
end
