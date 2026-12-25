# frozen_string_literal: true

module Omni
  module Sla
    # Brings one conversation's clocks up to date. Safe to run again: it reads the state as it is now.
    class Clock
      WARN_AT_MOST = 2 # warn no earlier than half of the target

      def initialize(conversation, now: Time.current)
        @conversation = conversation
        @account = conversation.account
        @now = now
      end

      def call(message: nil, rematch: false)
        row = Omni::SlaConversation.find_by(conversation_id: @conversation.id) || start_row(message)
        return unless row

        row.with_lock do
          # A copy of our own: reloading the caller's object would wipe the changes its other callbacks read.
          @conversation = ::Conversation.find(@conversation.id)
          apply_rematch(row) if rematch || row.team_id != @conversation.team_id || row.priority != priority_number
          @conversation.resolved? ? close(row) : run(row, message)
          row.refresh_summary!
        end
      end

      # The hours changed: the same time left, counted on the new hours.
      def recompute
        row = Omni::SlaConversation.find_by(conversation_id: @conversation.id)
        return unless row

        row.with_lock do
          row.targets.where(state: 'running', breached_at: nil, business_hours: true).find_each do |target|
            next if target.overdue?(@now)

            schedule(target, row)
          end
          row.refresh_summary!
        end
      end

      private

      # Snoozed, or a flow or AI Agent is answering and no person has been asked to.
      def held?
        return true if @conversation.snoozed? || @conversation.pending? || @conversation.assignee_agent_bot_id.present?
        return false if Omni::AiChannelRuntime.held_by_human?(@conversation)

        decision = Omni::ConversationOwner.last_decision(@conversation)
        return %w[flow ai_agent].include?(decision.metadata['decision']) if decision

        Omni::InboundDispatcher.claims?(@conversation)
      end

      def customer?(message)
        message&.incoming?
      end

      def person_reply?(message)
        message&.outgoing? && message.send(:human_response?) && message.content_attributes['omni_automated'].blank?
      end

      def comment_channel?
        Omni::ChannelConfig.find_by(inbox_id: @conversation.inbox_id)&.comment_channel? == true
      end

      def start_row(message)
        return unless customer?(message) && !comment_channel?

        Omni::SlaConversation.create_or_find_by!(conversation_id: @conversation.id) do |row|
          row.account_id = @account.id
          row.cycle_started_at = message.created_at
          assign_policy(row)
        end
      end

      def priority_number
        ::Conversation.priorities[@conversation.priority]
      end

      def assign_policy(row)
        workgroup_id = Omni::RoutingRule.workgroup_for(@conversation)&.id
        tags = @conversation.contact ? @conversation.contact.label_list.map(&:downcase) : []
        policy = Omni::SlaPolicy.for_account(@account.id).to_a.find do |p|
          p.matches?(inbox_id: @conversation.inbox_id, workgroup_id: workgroup_id, priority: @conversation.priority, tags: tags)
        end
        row.assign_attributes(policy_id: policy&.id, terms: policy ? policy.terms : {}, workgroup_id: workgroup_id,
                              team_id: @conversation.team_id, priority: priority_number)
      end

      def apply_rematch(row)
        old_workgroup = row.workgroup_id
        assign_policy(row)
        row.targets.open.where(breached_at: nil).find_each { |t| move(t, row, old_workgroup) }
      end

      # The target takes the new terms; the time it has already used still counts.
      def move(target, row, old_workgroup)
        minutes = row.terms["#{target.kind}_min"]
        return target.drop!(@now) unless minutes
        return if target.overdue?(@now)

        left = left_now(target, old_workgroup) + (minutes * 60) - target.target_sec
        target.assign_attributes(policy_id: row.policy_id, policy_name: row.terms['name'], workgroup_id: row.workgroup_id,
                                 business_hours: row.terms['business_hours'], target_sec: minutes * 60, remaining_sec: left)
        target.resumed_at = @now if target.state == 'running'
        target.state == 'running' ? schedule(target, row) : target.save!
      end

      def left_now(target, workgroup_id)
        return target.remaining_sec unless target.state == 'running'

        math = TimeMath.new(account: @account, workgroup_id: workgroup_id, business_hours: target.business_hours)
        target.remaining_sec - math.between(target.resumed_at, @now)
      end

      def close(row)
        return if row.resolved_at

        row.targets.open.find_each do |target|
          target.kind == 'resolution' ? target.settle!(@now, user_id: @conversation.assignee_id) : target.drop!(@now)
        end
        row.resolved_at = @now
        row.save!
      end

      def run(row, message)
        if row.resolved_at
          row.assign_attributes(resolved_at: nil, cycle: row.cycle + 1, cycle_started_at: @now)
          row.save!
        end
        paused = held?
        answer(row, message) if person_reply?(message)
        start_resolution(row, paused)
        start_response(row, message, paused) if customer?(message)
        row.targets.open.where(breached_at: nil).find_each { |t| paused ? pause(t) : resume(t, row) }
      end

      def answer(row, message)
        user_id = message.sender.is_a?(::User) ? message.sender_id : @conversation.assignee_id
        row.targets.open.where.not(kind: 'resolution').find_each { |t| t.settle!(message.created_at, user_id: user_id) }
      end

      def start_resolution(row, paused)
        return if row.targets.where(kind: 'resolution', cycle: row.cycle).where.not(state: 'cancelled').exists?

        start(row, 'resolution', row.cycle_started_at, paused)
      end

      def start_response(row, message, paused)
        return if row.targets.open.where.not(kind: 'resolution').exists?

        answered = @conversation.first_reply_created_at.present? && @conversation.first_reply_created_at < message.created_at
        start(row, answered ? 'next_response' : 'first_response', message.created_at, paused)
      end

      def start(row, kind, from, paused)
        minutes = row.terms["#{kind}_min"]
        return unless minutes

        target = Omni::SlaTarget.new(
          account_id: @account.id, conversation_id: @conversation.id, policy_id: row.policy_id, policy_name: row.terms['name'],
          kind: kind, cycle: row.cycle, workgroup_id: row.workgroup_id, business_hours: row.terms['business_hours'],
          target_sec: minutes * 60, remaining_sec: minutes * 60, started_at: from, resumed_at: from
        )
        return schedule(target, row) unless paused

        target.update!(state: 'paused', resumed_at: nil)
      end

      def pause(target)
        return unless target.state == 'running'
        return if target.overdue?(@now)

        left = left_now(target, target.workgroup_id)
        target.update!(state: 'paused', remaining_sec: left, resumed_at: nil, due_at: nil, warn_at: nil)
      end

      def resume(target, row)
        return unless target.state == 'paused'

        target.assign_attributes(state: 'running', resumed_at: @now)
        schedule(target, row)
      end

      # Due times are stored: a screen only compares them with now.
      def schedule(target, row)
        math = TimeMath.new(account: @account, workgroup_id: target.workgroup_id, business_hours: target.business_hours)
        warn = [(row.terms['warn_before_min'] || 15) * 60, target.target_sec / WARN_AT_MOST].min
        target.due_at = target.remaining_sec.positive? ? math.add(target.resumed_at, target.remaining_sec) : @now
        before = target.remaining_sec - warn
        target.warn_at = before.positive? ? math.add(target.resumed_at, before) : target.resumed_at
        target.save!
      end
    end
  end
end
