# frozen_string_literal: true

module Omni
  # Runs a macro through the same services as the buttons of the inbox, so the same rules,
  # events and audit apply. Every action is checked first; nothing runs when one cannot.
  class MacroRunner
    class BlockedError < StandardError
      attr_reader :reasons

      def initialize(reasons)
        @reasons = reasons
        super('The macro cannot run on this conversation')
      end
    end

    class ConflictError < StandardError; end

    def initialize(account:, user:, role:, request: nil)
      @account = account
      @user = user
      @role = role.to_s
      @request = request
      @catalog = Omni::MacroCatalog.new(account)
    end

    def run!(macro, conversation, key:)
      click, replay = claim(macro, conversation, key)
      return replay if replay

      reasons = check(macro, conversation)
      if reasons.any?
        click.destroy!
        raise BlockedError, reasons
      end

      result = execute(macro, conversation)
      click.update!(result: result)
      result.deep_stringify_keys
    end

    private

    # [new row, nil] for a new click, [nil, first result] for a repeated one.
    def claim(macro, conversation, key)
      mine = Omni::MacroRun.where(account_id: @account.id, user_id: @user.id)
      mine.where(created_at: ...1.day.ago).delete_all
      attrs = { macro_id: macro.id, conversation_id: conversation.id }
      [Omni::MacroRun.transaction(requires_new: true) { mine.create!(attrs.merge(idempotency_key: key)) }, nil]
    rescue ActiveRecord::RecordNotUnique
      prior = mine.find_by!(idempotency_key: key)
      raise ConflictError, 'This key was used for another run' unless prior.slice(:macro_id, :conversation_id) == attrs.stringify_keys
      raise ConflictError, 'This macro is already running' unless prior.result

      [nil, prior.result]
    end

    # Why each action cannot run, following the assignee as the actions would leave it.
    def check(macro, conversation)
      return [{ index: nil, type: nil, code: 'forbidden' }] unless Omni::Rbac.can?(@role, :inbox_reply)

      owner = conversation.assignee_id == @user.id
      reasons = macro.actions.each_with_index.filter_map do |action, index|
        code = @catalog.problem(action) || refusal(action, conversation, owner)
        owner &&= action['target_type'] == 'agent' && action['target_id'] == @user.id if action['type'] == 'transfer'
        { index: index, type: action['type'], code: code } if code
      end
      reasons << { index: nil, type: nil, code: 'workgroup_missing' } if reasons.empty? && @catalog.broken(macro).any?
      reasons
    end

    def refusal(action, conversation, owner)
      return ('not_assignee' unless owner || Omni::Rbac.at_least?(@role, 'supervisor')) if action['type'] == 'note'
      return 'not_assignee' unless owner

      case action['type']
      # Ready-made text: Meta's Human Agent mark, and its seven days, are for what a person types.
      when 'reply' then 'window_closed' unless conversation.can_reply?(automated: true)
      when 'transfer' then transfer_refusal(action, conversation)
      end
    end

    def transfer_refusal(action, conversation)
      return unless action['target_type'] == 'agent'

      target = ::User.find_by(id: action['target_id'])
      service = Omni::InboxTransferService.new(account: @account, user: @user)
      'agent_unavailable' if service.agent_refusal(conversation, target)
    end

    def execute(macro, conversation)
      failed = false
      steps = macro.actions.map do |action|
        status = failed ? 'not_run' : attempt(action, conversation.reload)
        failed ||= status == 'failed'
        { type: action['type'], status: status }
      end
      { status: failed ? 'partial' : 'completed', steps: steps }
    end

    def attempt(action, conversation)
      perform(action, conversation)
      'done'
    rescue StandardError => e
      # The class only: the message may carry message text.
      Rails.logger.error("[Omni::MacroRunner] #{action['type']} failed on conversation #{conversation.id}: #{e.class}")
      'failed'
    end

    def perform(action, conversation)
      case action['type']
      when 'reply', 'note' then post(action, conversation)
      when 'add_labels' then relabel(conversation, conversation.cached_label_list_array | action['labels'])
      when 'remove_labels' then relabel(conversation, conversation.cached_label_list_array - action['labels'])
      when 'transfer'
        actions.transfer!(conversation, target_type: action['target_type'], target_id: action['target_id'])
      when 'priority' then actions.update_priority!(conversation, priority: action['priority'])
      when 'snooze' then actions.snooze!(conversation, snoozed_until: action['minutes'].minutes.from_now.iso8601)
      when 'resolve' then actions.resolve!(conversation)
      end
    end

    def post(action, conversation)
      content = action['text'] || @catalog.canned_responses.fetch(action['canned_response_id']).content
      mode = action['type'] == 'note' ? 'note' : 'message'
      Omni::InboxMessageService.new(account: @account, user: @user, role: @role, request: @request)
                               .create_message!(conversation, params: { mode: mode, content: content })
    end

    def relabel(conversation, slugs)
      actions.update_labels!(conversation, slugs: slugs)
    end

    def actions
      @actions ||= Omni::InboxActionService.new(account: @account, user: @user, role: @role, request: @request)
    end
  end
end
