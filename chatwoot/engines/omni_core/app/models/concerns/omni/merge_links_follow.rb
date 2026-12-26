# frozen_string_literal: true

module Omni
  # Chatwoot's own merge (a web visitor giving an e-mail) must not drop a survivor's merge links
  # or a legal hold.
  module MergeLinksFollow
    private

    def merge_calls
      Omni::ContactMerge.where(surviving_contact_id: mergee_contact.id)
                        .update_all(surviving_contact_id: base_contact.id)
      Omni::PrivacyHold.follow!(mergee_contact.id, base_contact.id)
      super
    end
  end
end
