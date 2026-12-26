# frozen_string_literal: true

# For deploy/acceptance-check.sh only. `open` answers one line of JSON with a sign-in that works until `close`.
namespace :omni do
  namespace :acceptance do
    desc 'Make the company of the acceptance check'
    task open: :environment do
      Rails.logger.level = :warn
      puts "ACCEPTANCE #{Omni::AcceptanceCompany.new(check: ENV.fetch('CHECK', nil)).open!.to_json}"
    rescue Omni::AcceptanceCompany::Refused => e
      abort "REFUSED #{e.message}"
    end

    desc 'Remove the company of the acceptance check'
    task close: :environment do
      Omni::AcceptanceCompany.new(check: ENV.fetch('CHECK', nil)).close!
      puts 'CLOSED'
    rescue Omni::AcceptanceCompany::Refused, Omni::KeycloakAdminClient::Error => e
      abort "REFUSED #{e.message}"
    end
  end
end
