# frozen_string_literal: true

module Omni
  # WhatsApp product catalogue of one channel: connected by an Admin, Off until switched on.
  module Catalogue
    # code: what is wrong, translated by the web app; message: the same in English.
    class Error < StandardError
      attr_reader :code

      def initialize(code, message)
        @code = code
        super(message)
      end
    end

    HEADER_LIMIT = 60
    CATALOG_ID = /\A\d{3,30}\z/

    module_function

    def settings(config)
      config&.catalogue_settings.to_h
    end

    def enabled?(config)
      settings(config)['enabled'] == true && settings(config)['catalog_id'].present?
    end

    def view(config)
      data = settings(config)
      {
        connected: data['catalog_id'].present?, enabled: enabled?(config), catalog_id: data['catalog_id'],
        catalog_name: data['catalog_name'], cart_enabled: data['cart_enabled'], header_text: data['header_text'].to_s
      }
    end

    def connect!(config, catalog_id)
      catalog_id = catalog_id.to_s.strip
      raise Error.new('invalid_id', 'The catalogue id is a number') unless catalog_id.match?(CATALOG_ID)

      client = MetaClient.new(channel_of!(config))
      found = linked!(client, catalog_id)
      cart = client.cart_enabled
      update_settings!(config) do |data|
        data.merge('catalog_id' => catalog_id, 'catalog_name' => found['name'].to_s.first(200), 'cart_enabled' => cart,
                   'enabled' => data['catalog_id'] == catalog_id && data['enabled'] == true)
      end
    end

    def change!(config, attrs)
      changes = {}
      changes['enabled'] = attrs[:enabled] == true if attrs.key?(:enabled)
      changes['header_text'] = bounded_header(attrs[:header_text]) if attrs.key?(:header_text)
      if attrs.key?(:cart_enabled)
        connected!(config)
        changes['cart_enabled'] = attrs[:cart_enabled] == true
        MetaClient.new(channel_of!(config)).switch_cart(changes['cart_enabled'])
      end
      update_settings!(config) do |data|
        connected!(config, data) if changes['enabled']
        data.merge(changes)
      end
    end

    def disconnect!(config)
      update_settings!(config) { |data| data.slice('header_text') }
    end

    def channel_of!(config)
      channel = config.inbox.channel
      unless config.channel_kind == 'whatsapp_cloud' && channel.is_a?(::Channel::Whatsapp) && channel.provider == 'whatsapp_cloud'
        raise Error.new('not_cloud', 'Catalogues need a WhatsApp Cloud API channel')
      end
      if %w[api_key business_account_id phone_number_id].any? { |key| channel.provider_config[key].blank? }
        raise Error.new('incomplete_channel', 'The channel is missing its access token, account id or phone number id')
      end

      channel
    end

    def connected!(config, data = settings(config))
      raise Error.new('not_connected', 'Connect a catalogue first') if data['catalog_id'].blank?
    end

    def bounded_header(value)
      text = value.to_s.strip
      raise Error.new('too_long', 'The header is at most 60 characters') if text.length > HEADER_LIMIT

      text
    end

    # The row is locked so two Admins saving at once do not undo each other.
    def update_settings!(config)
      config.with_lock { config.update!(catalogue_settings: yield(config.catalogue_settings.to_h)) }
      config
    end

    def linked!(client, catalog_id)
      found = client.linked_catalogs.find { |catalog| catalog['id'].to_s == catalog_id }
      return found if found

      existing = client.catalog(catalog_id)
      raise Error.new('not_found', 'Meta found no catalogue with this id that the channel token can open') unless existing

      raise Error.new('not_linked', 'The catalogue exists but is not linked to this WhatsApp account. Link it in Meta Commerce Manager')
    end

    private_class_method :bounded_header, :update_settings!, :linked!
  end
end
