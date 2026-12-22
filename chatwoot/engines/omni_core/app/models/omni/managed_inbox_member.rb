# frozen_string_literal: true

module Omni
  class ManagedInboxMember < ApplicationRecord
    self.table_name = 'omni.managed_inbox_members'

    belongs_to :account, class_name: '::Account'
    belongs_to :inbox, class_name: '::Inbox'
    belongs_to :user, class_name: '::User'

    validates :user_id, uniqueness: { scope: :inbox_id }

    scope :for_account, ->(account_id) { where(account_id: account_id) }
  end
end
