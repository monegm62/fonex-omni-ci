# frozen_string_literal: true

module Omni
  # POST /flows/actions/{key}: what a flow may do in a conversation besides writing (contract).
  class FlowActionService
    KEYS = %w[handover add_label create_ticket send_template resolve].freeze
    # Without an opt-out list no marketing template may be sent by a machine, and authentication
    # templates are not a flow's to send.
    TEMPLATE_CATEGORY = 'utility'
    PLACEHOLDER = /\{\{\s*(\w+)\s*\}\}/

    def initialize(account:, conversation:, actor:, request: nil, system_event: nil)
      @account = account
      @conversation = conversation
      @actor = actor
      @request = request
      @system_event = system_event
    end

    def call(key, args)
      send(:"run_#{key}", args.to_h.stringify_keys)
    rescue Omni::AiToolService::ToolError => e
      raise Omni::FlowError.new(e.code, e.message, status: e.status)
    rescue Omni::TicketService::ForbiddenError => e
      raise Omni::FlowError.new('human_owns', e.message, status: :conflict)
    rescue Omni::TicketService::ValidationError => e
      raise Omni::FlowError.new('invalid_ticket', e.message)
    end

    private

    def run_handover(args)
      may_act!
      Omni::AiHandoverService.new(account: @account, conversation: @conversation, actor: @actor)
                             .call(workgroup: args['workgroup_id'], reason: args['note'])
    end

    def run_add_label(args)
      wanted = args['label'].to_s
      by_id = wanted.match?(/\A\d+\z/) && Omni::ConversationLabel.for_account(@account.id).find_by(id: wanted)
      Omni::AiToolService.new(account: @account, conversation: @conversation, actor: @actor)
                         .call('add_label', 'label' => by_id ? by_id.slug : wanted)
    end

    def run_create_ticket(args)
      text = ERB::Util.html_escape(args['description'].to_s.strip.truncate(4000))
      ticket = Omni::TicketService.new(account: @account, user: @actor, role: 'agent', request: @request).create!(
        { conversation_id: @conversation.id, subject: args['title'].to_s.strip.truncate(200),
          description_html: text.present? ? "<p>#{text.gsub("\n", '<br>')}</p>" : '',
          ticket_type: args['type'].presence, priority: args['priority'].presence, workgroup_id: args['workgroup_id'].presence }
      )
      { ok: true, ticket: { id: ticket.id, number: ticket.display_number } }
    end

    def run_resolve(_args)
      return { ok: true, status: 'already_resolved' } if @conversation.resolved?

      may_act!
      @conversation.resolved!
      Omni::ConversationEvent.record!(account: @account, conversation: @conversation, actor: @actor, event_type: 'resolved',
                                      summary: "#{@actor.name} resolved the conversation")
      { ok: true, status: 'resolved' }
    end

    def may_act!
      return if Omni::ConversationOwner.may_act?(@conversation, @system_event)

      raise Omni::FlowError.new('human_owns', 'This conversation is not the flow\'s to act on', status: :conflict)
    end

    # A template may go outside the reply window; every other guard of a flow message stays.
    def run_send_template(args)
      poster = Omni::FlowMessagePoster.new(conversation: @conversation, actor: @actor, system_event: @system_event)
      raise Omni::FlowError.new('not_whatsapp', 'Templates exist only on WhatsApp') unless poster.guard! == 'whatsapp'

      template = utility_template!(args['template_name'], args['language'])
      ensure_not_stopped!(template)
      body = template_body(template)
      values = template_values(body, args['variables'])
      message = poster.create!(
        content: body.gsub(PLACEHOLDER) { values.fetch(Regexp.last_match(1)) },
        additional_attributes: { 'template_params' => {
          'name' => template['name'], 'category' => template['category'], 'language' => template['language'],
          'processed_params' => { 'body' => values }
        } }
      )
      { ok: true, message_id: message.id }
    end

    def ensure_not_stopped!(template)
      Omni::MarketingOptOutGuard.ensure_allowed!(
        account: @account, channel: @conversation.inbox.channel, recipient: @conversation.contact_inbox&.source_id,
        contact: @conversation.contact, template_name: template['name'], language: template['language']
      )
    rescue Omni::MarketingOptOutGuard::CustomerOptedOutError => e
      raise Omni::FlowError.new('customer_opted_out', e.message, status: :conflict)
    end

    def utility_template!(name, language)
      template = Array(@conversation.inbox.channel.message_templates).find do |item|
        item['name'] == name.to_s && item['language'] == language.to_s && item['status'].to_s.casecmp?('approved')
      end
      raise Omni::FlowError.new('template_not_found', 'No approved template with this name and language') unless template
      return template if template['category'].to_s.casecmp?(TEMPLATE_CATEGORY) && body_variables_only?(template)

      raise Omni::FlowError.new('template_not_allowed', 'A flow sends only utility templates with variables in the body')
    end

    # A media header or a variable outside the body would need values a flow cannot give.
    def body_variables_only?(template)
      Array(template['components']).none? do |part|
        next false if part['type'].to_s.casecmp?('body')
        next true if part['type'].to_s.casecmp?('header') && !part['format'].to_s.casecmp?('text')

        part.except('example').to_json.include?('{{')
      end
    end

    def template_body(template)
      Array(template['components']).find { |c| c['type'].to_s.casecmp?('body') }&.fetch('text', nil).to_s
    end

    # variables: a list for {{1}}.., or {name => value}; every placeholder must get one.
    def template_values(body, variables)
      variables = variables.each_with_index.to_h { |value, index| [(index + 1).to_s, value] } if variables.is_a?(Array)
      values = variables.is_a?(Hash) ? variables.to_h { |key, value| [key.to_s, value.to_s] } : {}
      names = body.scan(PLACEHOLDER).flatten.uniq
      return values if body.present? && names.sort == values.keys.sort && values.values.all?(&:present?)

      raise Omni::FlowError.new('invalid_variables', "The template needs: #{names.join(', ')}")
    end
  end
end
