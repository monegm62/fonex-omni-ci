# frozen_string_literal: true

module Omni
  module Privacy
    # Finds persons of one company for a new request. Never searches with an empty text.
    class SubjectSearch
      LIMIT = 10

      def initialize(account)
        @account = account
      end

      def call(type, query)
        text = query.to_s.strip
        return [] if text.length < 2

        records(type, text).map { |record| Subject.new(@account, type.to_s, record) }.reject(&:erased?)
      end

      private

      def records(type, text)
        case type.to_s
        when 'contact'
          Omni::ContactQueryService.new(account: @account, params: { q: text }).filtered_relation.limit(LIMIT).to_a
        when 'user'
          like = "%#{::User.sanitize_sql_like(text)}%"
          members = Omni::WorkspaceMembership.where(account_id: @account.id).select(:user_id)
          ::User.where(id: members).where('name ILIKE ? OR email ILIKE ?', like, like).order(:name, :id).limit(LIMIT).to_a
        else []
        end
      end
    end
  end
end
