# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# What changes when a server runs Rails in production mode.
RSpec.describe 'Production mode' do
  describe 'required secrets' do
    let(:env) do
      { 'SECRET_KEY_BASE' => 'a' * 64, 'OMNI_SECRETS_KEY' => 'b' * 64, 'OMNI_SERVICE_TOKEN_SECRET' => 'c' * 64,
        'OMNI_FLOWS_SERVICE_TOKEN_SECRET' => 'd' * 64, 'POSTGRES_PASSWORD' => 'e' * 32 }
    end

    def check(vars, production: true)
      Omni::ProductionSecrets.validate!(env: vars, production: production)
    end

    it 'starts with its own secrets' do
      expect { check(env) }.not_to raise_error
    end

    it 'names the missing secret' do
      expect { check(env.merge('OMNI_SECRETS_KEY' => ' ')) }
        .to raise_error(Omni::ProductionSecrets::Error, /OMNI_SECRETS_KEY is not set/)
    end

    it 'refuses a development default without printing it' do
      expect { check(env.merge('SECRET_KEY_BASE' => 'dev_only_secret_key_base_change_me')) }.to raise_error do |error|
        expect(error.message).to include('SECRET_KEY_BASE is the development default')
        expect(error.message).not_to include('change_me')
      end
    end

    it 'refuses the development database password' do
      expect { check(env.merge('POSTGRES_PASSWORD' => 'fonex_dev_password')) }
        .to raise_error(Omni::ProductionSecrets::Error, /POSTGRES_PASSWORD/)
    end

    it 'accepts a key file in place of the key' do
      expect { check(env.except('OMNI_SECRETS_KEY').merge('OMNI_SECRETS_KEY_FILE' => __FILE__)) }.not_to raise_error
    end

    it 'asks nothing outside production' do
      expect { check({}, production: false) }.not_to raise_error
    end
  end

  describe 'the outside hub' do
    before do
      allow(RestClient).to receive(:post)
      allow(RestClient).to receive(:get)
    end

    it 'is never called' do
      ChatwootHub.sync_with_hub
      ChatwootHub.sync_with_hub(refresh_billing: true)
      ChatwootHub.register_instance('Company', 'Owner', 'owner@example.com')
      ChatwootHub.send_push({ token: 't' })
      ChatwootHub.emit_event('event', {})
      expect { ChatwootHub.send_push_with_response({ token: 't' }) }.to raise_error(StandardError, /turned off/)

      expect(RestClient).not_to have_received(:post)
    end

    it 'is not called by the daily version check in production' do
      allow(Rails.env).to receive(:production?).and_return(true)

      Internal::CheckNewVersionsJob.perform_now

      expect(RestClient).not_to have_received(:post)
    end
  end

  describe 'cross-origin requests with the API-only server flag' do
    let(:app) do
      block = nil
      middleware = Object.new
      middleware.define_singleton_method(:insert_before) { |*_, &given| block = given }
      allow(Rails.application.config).to receive(:middleware).and_return(middleware)
      allow(ENV).to receive(:fetch).and_call_original
      allow(ENV).to receive(:fetch).with('CW_API_ONLY_SERVER', false).and_return('true')
      load Rails.root.join('config/initializers/cors.rb').to_s
      Rack::Cors.new(->(_env) { [200, {}, []] }, &block)
    end

    def allowed_origin(path)
      env = Rack::MockRequest.env_for(path, 'HTTP_ORIGIN' => 'https://shop.example.com')
      app.call(env)[1]['access-control-allow-origin']
    end

    it 'lets the chat widget of a customer site in' do
      expect(allowed_origin('/api/omni/v1/widget/token/config')).to eq('*')
      expect(allowed_origin('/api/omni/v1/widget/token/messages')).to eq('*')
    end

    it 'keeps every other path to its own origin' do
      expect(allowed_origin('/api/omni/v1/me')).to be_nil
      expect(allowed_origin('/api/v1/profile')).to be_nil
      expect(allowed_origin('/api/omni/internal/v1/workspace-access')).to be_nil
    end
  end

  describe 'rate limits' do
    before { Omni::RackAttack.install! }

    def safelisted?(path)
      Rack::Attack.configuration.safelisted?(Rack::Attack::Request.new(Rack::MockRequest.env_for(path)))
    end

    it 'never limit a call from another service' do
      expect(safelisted?('/api/omni/internal/v1/workspace-access')).to be true
    end

    it 'still limit public paths' do
      expect(safelisted?('/api/omni/v1/widget/token/sessions')).to be false
    end
  end
end
