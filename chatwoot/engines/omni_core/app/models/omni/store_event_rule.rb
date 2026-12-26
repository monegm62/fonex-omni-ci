# frozen_string_literal: true

module Omni
  # What a workspace sends for one kind of store event. One rule per event.
  class StoreEventRule < ApplicationRecord
    self.table_name = 'omni.store_event_rules'

    ORDER_EVENTS = %w[order_placed order_shipped order_delivered order_cancelled].freeze
    CART_EVENT = 'abandoned_cart'
    EVENTS = [CART_EVENT, *ORDER_EVENTS].freeze
    # What a template variable can carry.
    VALUES = %w[customer_name order_number total currency items store_name tracking_number tracking_link cart_link].freeze
    MAX_MINUTES = 30 * 24 * 60

    belongs_to :account, class_name: '::Account'
    belongs_to :channel_config, class_name: 'Omni::ChannelConfig', optional: true

    validates :event_type, inclusion: { in: EVENTS }, uniqueness: { scope: :account_id }
    validates :wait_minutes, numericality: { only_integer: true, greater_than_or_equal_to: 0, less_than_or_equal_to: MAX_MINUTES }
    validates :max_age_minutes, numericality: { only_integer: true, greater_than: 0, less_than_or_equal_to: MAX_MINUTES }
    validate :max_age_after_wait
    validate :validate_send_settings
    validate :channel_of_this_workspace

    # Order updates are service messages; a cart reminder is marketing.
    def category = event_type == CART_EVENT ? 'MARKETING' : 'UTILITY'

    def marketing? = category == 'MARKETING'

    def template
      find_template(template_language)
    end

    # May this rule send its template, going by this list of a number's templates?
    def usable_in?(list)
      found = Array(list).find { |item| item['name'].to_s == template_name.to_s && item['language'].to_s == template_language.to_s }
      found.present? && usable?(found)
    end

    # The customer's language when the channel has this template approved in it, else the rule's.
    def template_for(language)
      wanted = language.to_s[0, 2].downcase
      return template if wanted.blank? || template_language.to_s.downcase.start_with?(wanted)

      other = templates.find do |item|
        item['name'] == template_name && item['language'].to_s.downcase.start_with?(wanted) && usable?(item)
      end
      other || template
    end

    private

    def templates = Array(channel_config && channel_config.inbox&.channel&.message_templates)

    def find_template(language)
      templates.find { |item| item['name'].to_s == template_name.to_s && item['language'].to_s == language.to_s }
    end

    def usable?(item)
      item['status'].to_s.casecmp?('APPROVED') && item['category'].to_s.casecmp?(category)
    end

    def max_age_after_wait
      return if max_age_minutes.to_i > wait_minutes.to_i

      refuse(:max_age_minutes, :max_age_too_short, 'must be longer than the wait time')
    end

    # A rule may be saved half done while it is Off.
    def validate_send_settings
      return unless enabled || template_name.present?
      return refuse(:channel_config_id, :channel_required, 'choose a WhatsApp channel') unless channel_config
      return unless own_whatsapp_channel?

      found = template
      return refuse(:template_name, :template_unknown, 'is not a template of this channel') unless found
      return refuse(:template_name, :template_not_approved, 'is not approved') unless found['status'].to_s.casecmp?('APPROVED')

      validate_category(found) && validate_values(found)
    end

    # Whether the rule is On or not: it is stored and shown.
    def channel_of_this_workspace
      return if channel_config_id.blank? || own_whatsapp_channel?

      refuse(:channel_config_id, :channel_not_whatsapp, 'choose a WhatsApp channel of this workspace')
    end

    # The type is the code the screen translates.
    def refuse(attribute, code, message)
      errors.add(attribute, code, message: message)
      false
    end

    def own_whatsapp_channel?
      channel_config && channel_config.account_id == account_id && channel_config.channel_kind == 'whatsapp_cloud'
    end

    def validate_category(found)
      return true if found['category'].to_s.casecmp?(category)

      message = if marketing?
                  'must be a marketing template: a cart reminder is marketing'
                else
                  'must be a utility template: order updates are service messages, and an offer or a discount code makes ' \
                    'a template marketing'
                end
      refuse(:template_name, marketing? ? :template_needs_marketing : :template_needs_utility, message)
    end

    def validate_values(found)
      meta = Omni::WhatsappTemplateSerializer.call(found)
      list = Array(variables)
      unless list.size == meta[:body_variables].size && list.all? { |value| VALUES.include?(value) }
        refuse(:variables, :values_missing, "must name #{meta[:body_variables].size} values")
      end
      validate_extras(meta)
    end

    def validate_extras(meta)
      button = meta[:buttons].index { |b| b[:url_has_variable] }
      params = { 'header_media_url' => header_media_url.presence, 'button_index' => button,
                 'button_url_param' => (button_value if VALUES.include?(button_value)) }.compact
      problem = Omni::CampaignTemplateRequirements.problem(meta, params)
      refuse(:template_name, :template_unsupported, problem.last) if problem
    end
  end
end
