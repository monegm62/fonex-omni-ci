namespace :omni do
  namespace :secrets do
    desc 'Encrypt channel secrets stored before encryption (safe to run again)'
    task encrypt_existing: :environment do
      Omni::ChannelSecretsEncryptor.call.each { |name, count| puts "#{name}: #{count}" }
    end
  end
end
