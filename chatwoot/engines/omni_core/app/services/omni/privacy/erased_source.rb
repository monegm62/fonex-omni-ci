# frozen_string_literal: true

module Omni
  module Privacy
    # The id a channel gave a message. A WhatsApp id holds the customer's number, so an erased message keeps
    # only a keyed hash of it: enough to know the message when the channel delivers it again.
    module ErasedSource
      PREFIX = 'erased:'

      module_function

      def key(source_id)
        value = source_id.to_s
        return value if value.start_with?(PREFIX)

        PREFIX + Omni::PhoneHmac.for_bsuid("message:#{value}")
      end

      # Is this the repeat of a message whose sender was erased? Per inbox: one e-mail to two companies has one id.
      def repeat?(inbox_id, source_id)
        source_id.present? && ::Message.unscoped.exists?(source_id: key(source_id), inbox_id: inbox_id)
      end
    end
  end
end
