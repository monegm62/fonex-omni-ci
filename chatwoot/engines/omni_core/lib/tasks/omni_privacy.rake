# frozen_string_literal: true

# A restored backup brings back persons who were erased after it was made. Run this right after a restore, before
# customers write again (docs/privacy-data-map.md).
#   bundle exec rake omni:privacy:repeat_erases          only says who is back
#   bundle exec rake omni:privacy:repeat_erases RUN=1    erases them again
namespace :omni do
  namespace :privacy do
    desc 'Erase again the persons a restored backup brought back'
    task repeat_erases: :environment do
      found = Omni::Privacy::RepeatErases.new(run: ENV['RUN'] == '1').call
      found.each { |line| puts line }
      puts "#{found.size} to erase again. Nothing was changed: add RUN=1." if found.any? && ENV['RUN'] != '1'
      puts 'Nobody has to be erased again.' if found.empty?
    end
  end
end
