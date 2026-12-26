# frozen_string_literal: true

module Omni
  # Phase 11 B2: per-workspace capacity switch (Off by default) + per-employee
  # chat/email limits. When the switch is Off, routing is untouched.
  class AgentCapacity
    DEFAULT_CAPACITY = 5
    MAX_CAPACITY = 100
    MEDIA = %w[chat email].freeze

    class InvalidCapacity < StandardError; end

    def self.medium_for(conversation)
      conversation&.inbox&.channel_type == 'Channel::Email' ? 'email' : 'chat'
    end

    def self.settings_for(account_id)
      setting = Omni::WorkspaceSetting.find_by(account_id: account_id)
      return { check_on_agents_capacity: false, agents_capacity: DEFAULT_CAPACITY } unless setting

      enabled = setting.has_attribute?(:check_on_agents_capacity) && setting.check_on_agents_capacity == true
      cap = setting.has_attribute?(:agents_capacity) && setting.agents_capacity.present?
      {
        check_on_agents_capacity: enabled,
        agents_capacity: cap ? setting.agents_capacity.to_i : DEFAULT_CAPACITY
      }
    end

    def self.serialized_capacity(membership)
      raw = membership.has_attribute?(:capacity) && membership.capacity.is_a?(Hash) ? membership.capacity : {}
      {
        chat: raw['chat']&.to_i,
        email: raw['email']&.to_i
      }
    end

    # F6: partial updates keep omitted media unchanged; explicit nil/blank clears to default.
    def self.normalize_capacity!(raw, existing: {})
      raise InvalidCapacity, 'capacity must be an object' unless raw.is_a?(Hash)

      data = raw.stringify_keys
      out = existing.is_a?(Hash) ? existing.stringify_keys.slice(*MEDIA) : {}
      MEDIA.each do |medium|
        next unless data.key?(medium)

        val = data[medium]
        if val.nil? || (val.is_a?(String) && val.strip.empty?)
          out.delete(medium)
          next
        end

        out[medium] = parse_non_negative_int!(val, "#{medium} capacity")
      end
      out
    end

    def self.parse_non_negative_int!(val, label)
      if val.is_a?(Integer)
        num = val
      elsif val.is_a?(String) && /\A\d+\z/.match?(val.strip)
        num = val.strip.to_i
      else
        raise InvalidCapacity, "#{label} must be a whole number between 0 and #{MAX_CAPACITY}"
      end
      raise InvalidCapacity, "#{label} must be between 0 and #{MAX_CAPACITY}" if num.negative? || num > MAX_CAPACITY

      num
    end

    def self.employee_limit_for(membership:, medium:, default_capacity:)
      raw = membership&.has_attribute?(:capacity) && membership.capacity.is_a?(Hash) ? membership.capacity : {}
      val = raw[medium.to_s]
      val.nil? ? default_capacity.to_i : val.to_i
    end

    def self.effective_limit(workgroup_cap:, employee_cap:)
      [workgroup_cap.to_i, employee_cap.to_i].min
    end

    def self.open_counts_by_medium(account_id:, user_ids:)
      return {} if user_ids.empty?

      result = Hash.new { |h, k| h[k] = { 'chat' => 0, 'email' => 0 } }
      rows = ::Conversation.joins(:inbox)
                           .where(account_id: account_id, status: :open, assignee_id: user_ids)
                           .group(:assignee_id, Arel.sql("CASE WHEN inboxes.channel_type = 'Channel::Email' THEN 'email' ELSE 'chat' END"))
                           .count
      rows.each do |(uid, medium), count|
        result[uid][medium] = count.to_i
      end
      result
    end

    def self.open_count_for_medium(account_id:, user_id:, medium:)
      rel = ::Conversation.joins(:inbox).where(account_id: account_id, status: :open, assignee_id: user_id)
      if medium.to_s == 'email'
        rel.where(inboxes: { channel_type: 'Channel::Email' }).count
      else
        rel.where.not(inboxes: { channel_type: 'Channel::Email' }).count
      end
    end

    def self.monitor_capacity_map(account_id:, user_ids:)
      return {} if user_ids.empty?

      cfg = settings_for(account_id)
      memberships = Omni::WorkspaceMembership.active.where(account_id: account_id, user_id: user_ids).index_by(&:user_id)
      counts = open_counts_by_medium(account_id: account_id, user_ids: user_ids)

      user_ids.index_with do |uid|
        membership = memberships[uid]
        chat_cap = employee_limit_for(membership: membership, medium: 'chat', default_capacity: cfg[:agents_capacity])
        email_cap = employee_limit_for(membership: membership, medium: 'email', default_capacity: cfg[:agents_capacity])
        active_chat = counts[uid]['chat']
        active_email = counts[uid]['email']
        full = if cfg[:check_on_agents_capacity]
                 (chat_cap.positive? && active_chat >= chat_cap) ||
                   (email_cap.positive? && active_email >= email_cap) ||
                   (chat_cap.zero? && email_cap.zero?)
               else
                 false
               end

        {
          full_capacity: full,
          capacity: { chat: chat_cap, email: email_cap },
          active_by_medium: { chat: active_chat, email: active_email }
        }
      end
    end
  end
end
