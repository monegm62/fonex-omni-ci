# frozen_string_literal: true

module Omni
  # A production server never runs on a missing or development secret. Messages name the setting, never its value.
  module ProductionSecrets
    class Error < StandardError; end

    REQUIRED = %w[SECRET_KEY_BASE OMNI_SECRETS_KEY OMNI_SERVICE_TOKEN_SECRET OMNI_FLOWS_SERVICE_TOKEN_SECRET
                  POSTGRES_PASSWORD].freeze
    DEVELOPMENT_DEFAULT = /\A(dev_only|fonex_dev_password\z)/

    module_function

    def validate!(env: ENV, production: Rails.env.production?)
      return unless production
      return if ActiveModel::Type::Boolean.new.cast(env['SECRET_KEY_BASE_DUMMY'])

      problems = REQUIRED.filter_map { |name| problem(env, name) }
      raise Error, "Cannot start in production: #{problems.join('; ')}" if problems.any?
    end

    def problem(env, name)
      value = env[name].to_s.strip
      return "#{name} is the development default" if DEVELOPMENT_DEFAULT.match?(value)
      return if value.present?
      return if name == 'OMNI_SECRETS_KEY' && env['OMNI_SECRETS_KEY_FILE'].to_s.strip.present?

      "#{name} is not set"
    end
  end
end
