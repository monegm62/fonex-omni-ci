# fill.rb <customers> <messages of each> <first customer number>
ActiveRecord::Base.logger = nil
customers, turns, first = ARGV.map(&:to_i)
channel = Channel::Whatsapp.first
turns.times do |turn|
  (first...(first + customers)).each_slice(500) do |slice|
    jobs = slice.map do |n|
      phone = format('1555%07d', n)
      Webhooks::WhatsappEventsJob.new({ phone_number: channel.phone_number, object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
        metadata: { phone_number_id: '1', display_phone_number: '15550000001' }, contacts: [{ profile: { name: "Customer #{n}" }, wa_id: phone }],
        messages: [{ from: phone, id: "wamid.#{n}.#{turn}", type: 'text', timestamp: Time.current.to_i.to_s, text: { body: "Is the blue one in stock? #{turn}" } }]
      } }] }] }.with_indifferent_access)
    end
    ActiveJob.perform_all_later(jobs)
  end
end
puts "FILLED #{customers * turns}"
