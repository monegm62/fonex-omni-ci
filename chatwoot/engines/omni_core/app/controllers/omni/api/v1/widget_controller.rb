# frozen_string_literal: true

module Omni
  module Api
    module V1
      class WidgetController < ActionController::API
        rescue_from ActiveRecord::RecordInvalid do |err|
          render json: { error: 'unprocessable_entity', message: err.message }, status: :unprocessable_entity
        end

        before_action :load_web_widget!
        before_action :enforce_allowed_domain!
        before_action :authenticate_visitor!, only: %i[messages create_message answer_csat ask_for_agent]

        def show_config
          ws_setting = Omni::WorkspaceSetting.find_by(account_id: @channel_config.account_id)
          lang = ws_setting ? ws_setting.resolved_language_settings : default_language_payload
          settings = @channel_config.resolved_widget_settings

          # Asked for at every page view of the shop. The answer depends on the site that asks.
          expires_in 1.minute
          response.headers['Vary'] = 'Origin'
          render json: {
            website_token: @web_widget.website_token,
            help_center_path: Omni::HelpCenter.find_by(account_id: @channel_config.account_id)&.path,
            channel_name: @channel_config.inbox.name,
            banner_url: @channel_config.banner_url,
            hmac_mandatory: @web_widget.hmac_mandatory == true,
            appearance: settings['appearance'],
            position: settings['position'],
            advanced: settings['advanced'],
            languages: lang.slice(:supported_locales, :default_locale, :allow_user_language_choice, :auto_reply_texts)
          }
        end

        def create_session
          verified_id = verified_hmac_identifier
          if @web_widget.hmac_mandatory? && verified_id.blank?
            render json: { error: 'forbidden', message: 'Valid HMAC identity signature is required' }, status: :forbidden
            return
          end

          resumed_inbox = verified_id.blank? ? resolve_contact_inbox_from_token : nil
          contact_inbox = session_service.resolve_contact_inbox!(
            params,
            verified_identifier: verified_id,
            authenticated_contact_inbox: resumed_inbox
          )
          render_session_payload(contact_inbox)
        end

        def messages
          conversation = session_service.conversation_to_show(@contact_inbox)
          render json: { messages: session_service.serialize_messages(conversation) }
        end

        def create_message
          content = params[:content].to_s.strip
          if content.empty? && params[:attachment].blank?
            render json: { error: 'unprocessable_entity', message: 'content or attachment is required' },
                   status: :unprocessable_entity
            return
          end
          unless params[:attachment].blank? || params[:attachment].is_a?(ActionDispatch::Http::UploadedFile)
            return render json: { error: 'unprocessable_entity', message: 'attachment must be a file' }, status: :unprocessable_entity
          end

          message = session_service.create_visitor_message!(
            contact_inbox: @contact_inbox,
            content: content,
            locale: params[:locale],
            attachment: params[:attachment].presence,
            echo_id: params[:echo_id]
          )
          render json: { message: session_service.serialize_message(message) }, status: :created
        end

        # A visitor rates their own survey only.
        def answer_csat
          survey = session_service.find_survey(@contact_inbox, params[:message_id])
          return render json: { error: 'not_found' }, status: :not_found unless survey

          response = Omni::Csat::AnswerRecorder.new(survey).record!(params[:rating], comment: params[:comment])
          return render json: { error: 'unprocessable_entity' }, status: :unprocessable_entity unless response

          render json: { message: session_service.serialize_message(survey.reload) }
        end

        # After a Not satisfied rating: the conversation opens again. The answer is all its messages.
        def ask_for_agent
          survey = session_service.find_survey(@contact_inbox, params[:message_id])
          return render json: { error: 'not_found' }, status: :not_found unless survey
          return render json: { error: 'unprocessable_entity' }, status: :unprocessable_entity unless Omni::Csat::AgentRequest.call(survey)

          render json: { messages: session_service.serialize_messages(survey.conversation.reload) }
        end

        private

        def session_service
          @session_service ||= Omni::WidgetSessionService.new(
            channel_config: @channel_config,
            web_widget: @web_widget
          )
        end

        def load_web_widget!
          @web_widget = ::Channel::WebWidget.find_by(website_token: params[:website_token].to_s)
          @channel_config = @web_widget ? Omni::ChannelConfig.find_by(inbox_id: @web_widget.inbox&.id) : nil
          if @web_widget && @channel_config&.enabled?
            # A suspended company still receives; a closed one refuses.
            return unless Omni::CompanyStatus.closed?(@web_widget.account_id)

            return render json: { error: 'unauthorized', message: 'Account is closed' }, status: :unauthorized
          end

          render json: { error: 'not_found', message: 'Widget channel not found or disabled' }, status: :not_found
        end

        def enforce_allowed_domain!
          origin = request.headers['Origin'].presence || request.headers['Referer'].presence
          return if Omni::WidgetSecurity.domain_allowed?(@web_widget.allowed_domains, origin)

          render json: { error: 'forbidden', message: 'Origin is not in allowed_domains' }, status: :forbidden
        end

        def render_session_payload(contact_inbox)
          token = Omni::WidgetSecurity.issue_visitor_token(
            website_token: @web_widget.website_token,
            source_id: contact_inbox.source_id,
            contact_id: contact_inbox.contact_id
          )
          conversation = session_service.conversation_to_show(contact_inbox)

          render json: {
            session_token: token,
            pubsub_token: contact_inbox.pubsub_token,
            contact: session_service.serialize_contact(contact_inbox.contact),
            messages: session_service.serialize_messages(conversation)
          }
        end

        def verified_hmac_identifier
          ok = Omni::WidgetSecurity.valid_hmac?(
            hmac_token: @web_widget.hmac_token,
            identifier: params[:identifier],
            identifier_hash: params[:identifier_hash]
          )
          ok ? params[:identifier].to_s : nil
        end

        def raw_visitor_token
          header = request.headers['Authorization'].to_s
          return header.delete_prefix('Bearer ').strip if header.start_with?('Bearer ')

          request.headers['X-Omni-Widget-Session'].to_s.strip
        end

        def resolve_contact_inbox_from_token
          claims = Omni::WidgetSecurity.verify_visitor_token(
            raw_visitor_token,
            expected_website_token: @web_widget.website_token
          )
          return nil unless claims

          ::ContactInbox.find_by(
            inbox_id: @channel_config.inbox_id,
            source_id: claims[:source_id],
            contact_id: Omni::ContactMerge.resolve(@channel_config.account_id, claims[:contact_id])
          )
        end

        def authenticate_visitor!
          @contact_inbox = resolve_contact_inbox_from_token
          return if @contact_inbox

          render json: { error: 'unauthorized', message: 'Invalid widget visitor session' }, status: :unauthorized
        end

        def default_language_payload
          Omni::WorkspaceSetting.new(account_id: @channel_config.account_id).resolved_language_settings
        end
      end
    end
  end
end
