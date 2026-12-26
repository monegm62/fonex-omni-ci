# frozen_string_literal: true

module Omni
  # On InboxMember and WorkgroupMember: who joins or leaves sees other conversations from now on.
  module ListRightsConcern
    extend ActiveSupport::Concern

    included { after_commit :omni_ask_to_reload, on: %i[create destroy] }

    private

    def omni_ask_to_reload
      account_id = is_a?(Omni::WorkgroupMember) ? workgroup&.account_id : inbox&.account_id
      Omni::ListReloadNoteJob.request(account_id, user_id) if account_id
    end
  end
end
