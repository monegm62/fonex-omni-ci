# frozen_string_literal: true

# The first installation owner, and the way back when that account is lost (blueprint 2.2).
# Whoever can run this controls the server already.
#   bundle exec rake omni:set_owner EMAIL=owner@example.test NAME="Owner Demo" [REPLACE=1]
namespace :omni do
  desc 'Set the installation owner'
  task set_owner: :environment do
    email = ENV.fetch('EMAIL', '').strip.downcase
    name = ENV.fetch('NAME', '').squish
    abort 'Give EMAIL and NAME.' if email.empty? || name.empty?

    result = Omni::OwnerSetup.new(email: email, name: name, replace: ENV['REPLACE'] == '1').call
    puts "Installation owner: #{email}"
    puts "Temporary password (shown once, must be changed at first sign-in): #{result}" if result
  rescue Omni::OwnerSetup::Refused => e
    abort e.message
  end
end
