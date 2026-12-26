# frozen_string_literal: true

module Omni
  # Runs a built-in AI tool on a real conversation as the AI Agent (Phase 7 S6,
  # design §13). `arguments` is the model's tool input as omni-ai's built-in
  # schemas define it; results are small JSON objects the model reads.
  class AiToolService
    KEYS = %w[handover add_label create_ticket lookup_contact send_carousel].freeze
    MAX_CARDS = 10
    CARD_URL_SCHEMES = %w[http https].freeze

    class ToolError < StandardError
      attr_reader :code, :status, :details

      def initialize(code, message, status: :unprocessable_entity, details: {})
        super(message)
        @code = code
        @status = status
        @details = details
      end
    end

    # summary: the handover summary omni-ai sends next to the arguments (Phase 7 S7).
    def initialize(account:, conversation:, actor:, run_id: nil, request: nil, summary: nil)
      @account = account
      @conversation = conversation
      @actor = actor
      @run_id = run_id.presence&.to_s
      @request = request
      @summary = summary
    end

    def call(key, arguments)
      raise ArgumentError, "Unknown AI tool #{key}" unless KEYS.include?(key)

      send(:"run_#{key}", arguments.to_h.stringify_keys)
    end

    private

    def run_handover(args)
      Omni::AiHandoverService.new(account: @account, conversation: @conversation, actor: @actor)
                             .call(workgroup: args['workgroup_id'].presence || args['workgroup'], reason: args['reason'],
                                   summary: @summary)
    end

    def run_add_label(args)
      wanted = args['label'].to_s.strip
      label = find_label(wanted)
      unless label
        raise ToolError.new('label_not_found', "No label named #{wanted}",
                            details: { available: Omni::ConversationLabel.for_account(@account.id).ordered.limit(50).pluck(:title) })
      end

      # Row lock: a person editing labels at the same moment is not overwritten.
      added = @conversation.with_lock do
        current = @conversation.cached_label_list_array
        next false if current.include?(label.slug)

        @conversation.update_labels(current | [label.slug])
        true
      end
      record_label_added!(label) if added
      { ok: true, label: label.title, added: added }
    end

    def run_create_ticket(args)
      ensure_ai_may_write!
      subject = args['subject'].to_s.strip.truncate(200)
      existing = ticket_from_this_run(subject)
      return ticket_result(existing).merge(duplicate: true) if existing

      ticket = Omni::TicketService.new(account: @account, user: @actor, role: 'agent', request: @request).create!(
        conversation_id: @conversation.id, subject: subject, description_html: plain_text_html(args['description']),
        ticket_type: checked_choice(args['type'] || args['ticket_type'], Omni::Ticket::TICKET_TYPES, 'type'),
        priority: checked_choice(args['priority'], Omni::Ticket::PRIORITIES, 'priority')
      )
      ticket_result(ticket)
    rescue Omni::TicketService::ForbiddenError => e
      raise ToolError.new('human_holds', e.message, status: :conflict)
    rescue Omni::TicketService::ValidationError, ActiveRecord::RecordInvalid => e
      raise ToolError.new('invalid_ticket', e.message)
    end

    def run_lookup_contact(args)
      result = Omni::AiContactLookup.new(account: @account, conversation: @conversation)
                                    .call(email: args['email'], phone: args['phone'], name: args['name'])
      result || raise(ToolError.new('missing_query', 'Give a phone number, an email address or a name'))
    end

    def run_send_carousel(args)
      ensure_ai_may_write!
      cards = Array(args['cards']).select { |card| card.is_a?(Hash) }.map(&:stringify_keys)
      unless valid_cards?(cards)
        raise ToolError.new('invalid_cards', "Send 1 to #{MAX_CARDS} cards, each with a title; links and images must be http(s)")
      end

      message, delivered_as = Omni::AiMessagePoster.new(conversation: @conversation, actor: @actor)
                                                   .carousel!(cards: cards, text: args['text'], run_id: @run_id)
      { ok: true, delivered_as: delivered_as, message_id: message.id }
    end

    def ensure_ai_may_write!
      return if @conversation.open? && Omni::AiChannelRuntime.available_to_ai?(@conversation)

      raise ToolError.new('human_holds', 'A person is handling this conversation', status: :conflict)
    end

    def valid_cards?(cards)
      return false if cards.empty? || cards.size > MAX_CARDS

      cards.all? do |card|
        card['title'].to_s.strip.present? && [card['url'], card['image_url']].compact_blank.all? { |url| web_url?(url) }
      end
    end

    def web_url?(value)
      uri = URI.parse(value.to_s.strip)
      CARD_URL_SCHEMES.include?(uri.scheme&.downcase) && uri.host.present?
    rescue URI::InvalidURIError
      false
    end

    def find_label(wanted)
      return nil if wanted.empty?

      scope = Omni::ConversationLabel.for_account(@account.id)
      scope.find_by(slug: wanted) || scope.find_by(Omni::ConversationLabel.arel_table[:title].lower.eq(wanted.downcase))
    end

    def record_label_added!(label)
      Omni::ConversationEvent.record!(account: @account, conversation: @conversation, actor: @actor, event_type: 'label_added',
                                      summary: "#{@actor.name} added label #{label.slug}", metadata: { label_slug: label.slug })
    end

    # omni-ai retrying the same run must not open a second ticket: the AI actor
    # stamps ai_run_id on the ticket_created event.
    def ticket_from_this_run(subject)
      return nil unless @run_id

      metadata = Omni::ConversationEvent.arel_table[:metadata]
      run_expr = Arel::Nodes::InfixOperation.new('->>', metadata, Arel::Nodes.build_quoted('ai_run_id'))
      ticket_ids = Omni::ConversationEvent.for_account(@account.id)
                                          .where(conversation_id: @conversation.id, event_type: 'ticket_created')
                                          .where(run_expr.eq(@run_id)).limit(20).pluck(:metadata)
                                          .filter_map { |meta| meta['ticket_id'] }
      Omni::Ticket.for_account(@account.id).where(id: ticket_ids, subject: subject).order(:id).first
    end

    def ticket_result(ticket)
      { ok: true, ticket: { id: ticket.id, number: ticket.display_number, subject: ticket.subject,
                            type: ticket.ticket_type, priority: ticket.priority, status: ticket.status } }
    end

    def checked_choice(value, allowed, field)
      return nil if value.blank?
      return value.to_s if allowed.include?(value.to_s)

      raise ToolError.new("invalid_#{field}", "#{field} must be one of #{allowed.join(', ')}", details: { allowed: allowed })
    end

    def plain_text_html(text)
      escaped = ERB::Util.html_escape(text.to_s.strip.truncate(4000))
      escaped.empty? ? '' : "<p>#{escaped.gsub("\n", '<br>')}</p>"
    end
  end
end
