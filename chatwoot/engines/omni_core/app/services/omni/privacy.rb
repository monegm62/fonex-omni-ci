# frozen_string_literal: true

module Omni
  # Export and erase of one person's data (law 151/2020). What happens to each table is written in
  # config/privacy/data_map.json and explained in docs/privacy-data-map.md.
  module Privacy
    # An order that is not carried out; `code` names the reason.
    class Refused < StandardError
      attr_reader :code

      def initialize(code)
        super
        @code = code
      end
    end

    # A part that could not be finished now. The request waits, and tries the rest again.
    class Unfinished < StandardError
      attr_reader :service, :code

      def initialize(service, code)
        super("#{service}: #{code}")
        @service = service
        @code = code
      end
    end

    PSEUDONYMS = {
      'ar' => { 'contact' => 'عميل سابق', 'user' => 'مستخدم سابق' },
      'en' => { 'contact' => 'Former customer', 'user' => 'Former user' }
    }.freeze

    module_function

    # The name an erased person has from then on, in the workspace's language.
    def pseudonym(type, id, account)
      locale = Omni::WorkspaceSetting.where(account_id: account.id).pick(:default_locale)
      "#{PSEUDONYMS.fetch(locale.to_s.start_with?('ar') ? 'ar' : 'en').fetch(type)} ##{id}"
    end
  end
end
