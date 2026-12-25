# Processor time of one message, per job class, the delayed jobs included. BASE=first customer, WARM=rounds before measuring.
ActiveRecord::Base.logger = nil
class QueueAdapter < ActiveJob::QueueAdapters::AbstractAdapter
  LIST = []
  def enqueue(job) = LIST << job.serialize
  def enqueue_at(job, _at) = LIST << job.serialize
end
ActiveJob::Base.queue_adapter = QueueAdapter.new
channel = Channel::Whatsapp.first
base = ENV.fetch('BASE').to_i; warm = ENV.fetch('WARM').to_i; people = 10; rounds = 4
pay = lambda do |n, turn|
  phone = format('1555%07d', n)
  { phone_number: channel.phone_number, object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: '1', display_phone_number: '15550000001' }, contacts: [{ profile: { name: "Customer #{n}" }, wa_id: phone }],
    messages: [{ from: phone, id: "wamid.j#{n}.#{turn}", type: 'text', timestamp: Time.current.to_i.to_s, text: { body: "Is the blue one in stock? #{turn}" } }]
  } }] }] }.with_indifferent_access
end
cpu = -> { Process.clock_gettime(Process::CLOCK_PROCESS_CPUTIME_ID) }
sql = 0
ActiveSupport::Notifications.subscribe('sql.active_record') { |*, p| sql += 1 unless p[:cached] }
run = lambda do |range|
  per = Hash.new { |h, k| h[k] = [0, 0.0, 0] }
  range.each do |t|
    people.times { |i| Webhooks::WhatsappEventsJob.perform_later(pay.call(base + i, t)) }
    while (job = QueueAdapter::LIST.shift)
      s0 = sql; c0 = cpu.call
      begin ActiveJob::Base.execute(job) rescue nil end
      row = per[job['job_class']]; row[0] += 1; row[1] += cpu.call - c0; row[2] += sql - s0
    end
  end
  per
end
run.call(1..warm)
per = run.call((warm + 1)..(warm + rounds)); n = people * rounds.to_f
puts format('PER MESSAGE cpu=%.1f ms sql=%.1f jobs=%.1f yjit=%s', per.values.sum { |r| r[1] } * 1000 / n, per.values.sum { |r| r[2] } / n, per.values.sum { |r| r[0] } / n, RubyVM::YJIT.enabled?)
per.sort_by { |_, r| -r[1] }.first(14).each { |k, r| puts format('   %-48s %5.2f runs %7.1f ms %6.1f sql', k, r[0] / n, r[1] * 1000 / n, r[2] / n) }
