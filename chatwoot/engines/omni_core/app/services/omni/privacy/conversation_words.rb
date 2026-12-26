# frozen_string_literal: true

module Omni
  module Privacy
    # What conversations hold in words beside their messages: the customer's own sentence, the AI's reason, a
    # colleague's transfer note. The rows stay for the reports.
    module ConversationWords
      def self.empty!(account_id, ids)
        Omni::ConversationInsight.where(account_id: account_id, conversation_id: ids).update_all(evidence: nil)
        events = Omni::ConversationEvent.where(account_id: account_id, conversation_id: ids)
        events.where("metadata ->> 'note' IS NOT NULL").update_all("metadata = metadata - 'note'")
        events.where(event_type: 'bot_handover').where("metadata ->> 'reason' IS NOT NULL").update_all("metadata = metadata - 'reason'")
      end
    end
  end
end
