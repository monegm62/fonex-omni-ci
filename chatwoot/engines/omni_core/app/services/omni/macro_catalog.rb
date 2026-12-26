# frozen_string_literal: true

module Omni
  # What a macro of one workspace may point at. A reference that is gone makes the macro broken.
  class MacroCatalog
    def initialize(account)
      @account = account
    end

    def labels
      @labels ||= Omni::ConversationLabel.for_account(@account.id).ordered.to_a.index_by(&:slug)
    end

    def canned_responses
      @canned_responses ||= ::CannedResponse.where(account_id: @account.id).order(:short_code).to_a.index_by(&:id)
    end

    def workgroups
      @workgroups ||= Omni::Workgroup.for_account(@account.id).order(:name).pluck(:id, :name).to_h
    end

    # The people a conversation can be transferred to.
    def agents
      @agents ||= ::User.where(id: Omni::WorkspaceMembership.active.where(account_id: @account.id).select(:user_id))
                        .where.not(id: Omni::WorkspaceMembership.collaborator_users(@account.id).select(:id))
                        .order(:name, :id).pluck(:id, :name).to_h
    end

    def problem(action)
      case action['type']
      when 'reply' then 'canned_missing' if action['canned_response_id'] && !canned_responses[action['canned_response_id']]
      when 'add_labels', 'remove_labels' then 'label_missing' unless action['labels'].all? { |slug| labels[slug] }
      when 'transfer' then target_problem(action)
      end
    end

    def broken(macro)
      found = macro.actions.filter_map { |action| problem(action) }
      found << 'workgroup_missing' if (macro.workgroup_ids - workgroups.keys).any?
      found.uniq
    end

    # The name a preview shows beside each action.
    def detail(action)
      case action['type']
      when 'reply' then action['text'] || canned_responses[action['canned_response_id']]&.content
      when 'note' then action['text']
      when 'add_labels', 'remove_labels' then action['labels'].map { |slug| labels[slug]&.title || slug }.join(', ')
      when 'transfer' then (action['target_type'] == 'agent' ? agents : workgroups)[action['target_id']]
      end
    end

    private

    def target_problem(action)
      agent = action['target_type'] == 'agent'
      return if (agent ? agents : workgroups).key?(action['target_id'])

      agent ? 'agent_missing' : 'workgroup_missing'
    end
  end
end
