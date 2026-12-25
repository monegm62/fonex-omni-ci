# frozen_string_literal: true

require_relative '../../public_api_helper'

RSpec.describe Omni::WebhookRun, :public_api do
  let!(:workspace) { workspace_with_api('Acme Webhooks') }
  let(:sent) { [] }
  let(:answers) { Hash.new(200) }
  let(:client) do
    instance_double(Omni::WebhookClient).tap do |double|
      allow(double).to receive(:post) do |url, headers:, body:|
        sent << { url: url, headers: headers, body: JSON.parse(body), raw: body }
        answer = answers[url]
        answer.is_a?(String) ? raise(Omni::WebhookClient::RefusedError, answer) : answer
      end
    end
  end

  around { |example| travel_to(Time.utc(2027, 1, 7, 10, 0, 0)) { example.run } }
  before { allow(Omni::WebhookClient).to receive(:new).and_return(client) }

  def endpoint(account: workspace, url: 'https://hooks.example.com/in', events: Omni::WebhookEndpoint::EVENTS)
    Omni::WebhookEndpoint.new(account: account, url: url, events: events).tap do |webhook|
      @secret = webhook.new_secret
      webhook.save!
    end
  end

  def run(webhook)
    described_class.new(webhook.account_id).call
  end

  def types
    Omni::WebhookDelivery.order(:id).pluck(:event)
  end

  describe 'events' do
    before { endpoint }

    it 'tells about conversations, public messages, contacts, tickets and survey answers' do
      conversation = conversation_in(web_chat(workspace))
      message = message_in(conversation, 'Hello', message_type: :outgoing, sender: nil)
      agent = User.create!(name: 'Agent', email: 'agent.hook@example.test', password: 'Agent-Password1!')
      AccountUser.create!(account: workspace, user: agent, role: :agent)
      InboxMember.create!(inbox: conversation.inbox, user: agent)
      conversation.update!(assignee: agent)
      conversation.resolved!
      conversation.contact.update!(name: 'New Name')
      ticket = Omni::Ticket.create!(account: workspace, subject: 'T')
      ticket.update!(status: 'resolved')
      CsatSurveyResponse.create!(account: workspace, conversation: conversation, contact: conversation.contact, message: message, rating: 5)

      expect(types - ['contact.updated']).to eq(%w[contact.created conversation.created message.created conversation.assigned
                                                   conversation.resolved ticket.created ticket.updated survey.answered])
      expect(types).to include('contact.updated')
      created = JSON.parse(Omni::WebhookDelivery.find_by!(event: 'conversation.created').body)
      expect(created).to include('type' => 'conversation.created', 'workspace_id' => workspace.id)
      expect(created['data']).to include('id' => conversation.id, 'number' => conversation.reload.display_id)
    end

    it 'says nothing about Whispers, Notes, system lines or a contact that was only seen' do
      conversation = conversation_in(web_chat(workspace))
      Omni::WebhookDelivery.delete_all
      message_in(conversation, 'secret', message_type: :outgoing, private: true, sender: nil)
      message_in(conversation, 'Assigned', message_type: :activity, sender: nil)
      conversation.contact.update!(last_activity_at: Time.current)
      expect(types).to eq([])
    end

    it 'sees a change that another save of the same transaction followed' do
      conversation = conversation_in(web_chat(workspace))
      Conversation.transaction do
        conversation.resolved!
        conversation.update!(custom_attributes: { a: 1 })
      end
      expect(types).to include('conversation.resolved')
    end

    it 'reaches only the webhooks of its own company that asked for the event and are on' do
      Omni::WebhookEndpoint.delete_all
      other = workspace_with_api('Other Webhooks')
      off = workspace_with_api('Webhooks Off', enabled: false)
      endpoint(account: other)
      endpoint(account: off)
      endpoint(events: ['ticket.created'])
      endpoint.pause!('manual')
      Contact.create!(account: workspace, name: 'A')
      Contact.create!(account: off, name: 'B')
      expect(types).to eq([])
      wanted = endpoint(events: ['contact.created'])
      Contact.create!(account: workspace, name: 'C')
      expect(Omni::WebhookDelivery.sole.endpoint).to eq(wanted)
    end

    it 'never breaks the product when it cannot store an event' do
      allow(Omni::WebhookDelivery).to receive(:record!).and_raise(ActiveRecord::StatementInvalid)
      expect { Contact.create!(account: workspace, name: 'Stored') }.to change(Contact, :count).by(1)
    end

    it 'masks as the workspace’s switches say' do
      Omni::WorkspaceSetting.find_by!(account_id: workspace.id).update!(mask_personal_data_enabled: true)
      Contact.create!(account: workspace, name: 'A', phone_number: '+15550100321')
      expect(Omni::WebhookDelivery.last.body).not_to include('5550100321')
    end
  end

  describe 'sending' do
    it 'signs id, time and body, and keeps no text once it is delivered' do
      webhook = endpoint
      Contact.create!(account: workspace, name: 'Private Name')
      expect(Omni::WebhookDelivery.sole.payload_encrypted).not_to include('Private Name')
      expect(run(webhook)).to be(false)

      call = sent.sole
      id, time, signature = call[:headers].values_at('webhook-id', 'webhook-timestamp', 'webhook-signature')
      key = Base64.strict_decode64(@secret.delete_prefix('whsec_'))
      expected = Base64.strict_encode64(OpenSSL::HMAC.digest('SHA256', key, "#{id}.#{time}.#{call[:raw]}"))
      expect(signature).to eq("v1,#{expected}")
      expect([id, time]).to eq([call[:body]['id'], Time.current.to_i])
      row = Omni::WebhookDelivery.sole
      expect(row).to have_attributes(status: 'delivered', attempts: 1, response_status: 200, payload_encrypted: nil)
      expect(row.attributes.to_json).not_to include('Private Name')
    end

    it 'tries again after growing pauses with the same id, and starts afresh after a success' do
      webhook = endpoint
      answers[webhook.url] = 500
      Contact.create!(account: workspace, name: 'A')
      pauses = Array.new(4) do
        run(webhook)
        pause = webhook.reload.retry_at - Time.current
        expect { run(webhook) }.not_to(change { sent.size })
        travel(pause)
        pause.to_i
      end
      expect(pauses).to eq([30, 120, 600, 1800])
      answers[webhook.url] = 200
      run(webhook)
      expect(sent.map { |call| call[:headers]['webhook-id'] }.uniq.size).to eq(1)
      expect(webhook.reload).to have_attributes(failures_in_a_row: 0, failing_since: nil, retry_at: nil)
      expect(Omni::WebhookDelivery.sole).to have_attributes(status: 'delivered', attempts: 5)
    end

    it 'lets the others through when one event is refused' do
      webhook = endpoint
      calls = 0
      allow(client).to receive(:post) { |*, body:, **| JSON.parse(body)['data']['name'] == 'Bad' ? 400 : (calls += 1) && 200 }
      %w[Bad Good Better].each { |name| Contact.create!(account: workspace, name: name) }
      run(webhook)
      travel 31.seconds
      run(webhook)
      expect(calls).to eq(2).or eq(1)
      travel 3.minutes
      run(webhook)
      expect(calls).to eq(2)
      expect(Omni::WebhookDelivery.pending.count).to eq(1)
    end

    it 'pauses after a day without a success and tells the Admins once' do
      webhook = endpoint
      answers[webhook.url] = 'timeout'
      Contact.create!(account: workspace, name: 'A')
      60.times do
        break if webhook.reload.paused_at

        run(webhook)
        Omni::PublicApiSweepJob.perform_now
        travel 1.hour
      end
      perform_enqueued_jobs(only: Omni::WebhookAbandonJob)
      expect(webhook.reload).to have_attributes(pause_reason: 'failing')
      expect(sent.size).to be_between(9, 26)
      notice = Omni::AuditLog.where(account_id: workspace.id).alerts.sole
      expect(notice).to have_attributes(action: 'webhook.paused', metadata: include('host' => 'hooks.example.com'))
      expect(Omni::WebhookDelivery.pending).to be_empty
      expect(Omni::WebhookDelivery.where.not(payload_encrypted: nil)).to be_empty
    end

    it 'stops at once when the webhook is paused, removed or switched off' do
      webhook = endpoint
      [-> { webhook.pause!('manual') }, -> { webhook.resume! && webhook.remove! },
       -> { webhook.update!(removed_at: nil) && Omni::WorkspaceSetting.update_all(public_api_enabled: false) }].each do |stop|
        Omni::WorkspaceSetting.update_all(public_api_enabled: true)
        Omni::WebhookDelivery.record!(webhook, 'contact.created', { id: 1 })
        stop.call
        run(webhook)
        expect(sent).to eq([])
      end
    end

    it 'gives a delivery to one worker only, and takes it back from one that died' do
      webhook = endpoint
      delivery = Omni::WebhookDelivery.record!(webhook, 'contact.created', { id: 1 })
      described_class.new(webhook.account_id).tap { |dead| dead.instance_variable_set(:@endpoint, webhook) }.send(:claim)
      run(webhook)
      expect(sent).to eq([])
      travel described_class::LEASE + 1.second
      run(webhook)
      expect(sent.sole[:headers]['webhook-id']).to eq(delivery.event_id)
    end

    # Review (3): one company with several webhooks held every worker.
    it 'counts the workers of a company over all its webhooks' do
      stub_const('Omni::WebhookRun::LANES', 1)
      first = endpoint
      second = endpoint(url: 'https://hooks.example.com/second')
      theirs = endpoint(account: workspace_with_api('Other Lanes'), url: 'https://hooks.example.net/theirs')
      [first, second, theirs].each { |webhook| Omni::WebhookDelivery.record!(webhook, 'contact.created', { id: 1 }) }
      during = nil
      allow(client).to receive(:post) do |url, **|
        sent << url
        # While the first company's only worker is busy: its other webhook waits, another company's does not.
        during ||= [second, theirs].map do |webhook|
          before = sent.size
          run(webhook)
          sent.size - before
        end
        200
      end
      run(first)
      expect(during).to eq([0, 1])
      run(second)
      expect(sent).to include(first.url, second.url, theirs.url)
    end

    it 'stops inside a batch when its time is over, and leaves the rest due' do
      webhook = endpoint
      described_class::BATCH.times { Omni::WebhookDelivery.record!(webhook, 'contact.created', { id: 1 }) }
      allow(client).to receive(:post) do
        sent << 1
        travel 6.seconds
        200
      end
      expect(run(webhook)).to be_truthy
      expect(sent.size).to eq(4)
      expect(Omni::WebhookDelivery.due.count).to eq(described_class::BATCH - 4)
    end

    # Review (1).
    it 'sends and records nothing while the company is not active, and no burst when it is again' do
      webhook = endpoint
      old = Omni::WebhookDelivery.record!(webhook, 'contact.created', { id: 1 })
      travel 23.hours
      recent = Omni::WebhookDelivery.record!(webhook, 'contact.created', { id: 2 })
      Account.where(id: workspace.id).update_all('status = 1')
      run(webhook)
      Contact.create!(account: workspace, name: 'Nobody hears of it')
      expect([sent.size, Omni::WebhookDelivery.count]).to eq([0, 2])

      travel 2.hours
      Account.where(id: workspace.id).update_all('status = 0')
      run(webhook)
      expect(sent.map { |call| call[:headers]['webhook-id'] }).to eq([recent.event_id])
      expect(old.reload).to have_attributes(status: 'failed', error: 'expired', payload_encrypted: nil, attempts: 0)
    end

    it 'keeps no text of a company that stays closed for more than a day, and does not blame its receiver' do
      webhook = endpoint
      answers[webhook.url] = 500
      Omni::WebhookDelivery.record!(webhook, 'contact.created', { id: 1 })
      run(webhook)
      Account.where(id: workspace.id).update_all('status = 1')
      travel 25.hours
      Omni::PublicApiSweepJob.perform_now
      expect(Omni::WebhookDelivery.sole).to have_attributes(status: 'failed', error: 'expired', payload_encrypted: nil)
      Account.where(id: workspace.id).update_all('status = 0')
      Omni::PublicApiSweepJob.perform_now
      expect(webhook.reload).to have_attributes(paused_at: nil, failures_in_a_row: 0, retry_at: nil)
    end

    it 'leaves one worker free for the others, however busy a webhook is' do
      webhook = endpoint
      Omni::WebhookDelivery.record!(webhook, 'contact.created', { id: 1 })
      locks = Array.new(described_class::LANES) { |n| Omni::AiRunLock.new("#{webhook.account_id}:#{n}", namespace: 'webhook') }
      expect(locks.map(&:acquire)).to all(be(true))
      expect(run(webhook)).to be(false)
      expect(sent).to eq([])
      expect(described_class::LANES).to be < described_class::WORKERS
    end
  end

  describe Omni::WebhookDeliveryJob do
    it 'has threads of its own: its queue is a capsule, never one of the common queues' do
      file = YAML.safe_load(ERB.new(Rails.root.join('config/sidekiq.yml').read).result, permitted_classes: [Symbol])
      expect(file.dig(:capsules, 'omni_webhooks')).to eq(concurrency: Omni::WebhookRun::WORKERS, queues: ['omni_webhooks'])
      expect(file[:queues]).not_to include('omni_webhooks')
    end

    it 'has a queue of its own, and one waiting job however many events arrive' do
      webhook = endpoint
      expect { 5.times { |i| Contact.create!(account: workspace, name: "C#{i}") } }
        .to have_enqueued_job(described_class).with(webhook.account_id).once.on_queue('omni_webhooks')
      described_class.perform_now(webhook.account_id)
      expect(sent.size).to eq(5)
      expect { Contact.create!(account: workspace, name: 'Later') }.to have_enqueued_job(described_class).once
    end
  end

  describe Omni::PublicApiSweepJob do
    it 'wakes what is due, pauses an overrun webhook and deletes the old log in parts' do
      stub_const('Omni::PublicApiSweepJob::PART', 2)
      webhook = endpoint
      5.times { Omni::WebhookDelivery.record!(webhook, 'contact.created', { id: 1 }) }
      Omni::WebhookDelivery.update_all(created_at: 15.days.ago, status: 'delivered')
      fresh = Omni::WebhookDelivery.record!(webhook, 'contact.created', { id: 2 })
      expect { described_class.perform_now }.to have_enqueued_job(Omni::WebhookDeliveryJob).with(webhook.account_id).once
      expect(Omni::WebhookDelivery.pluck(:id)).to eq([fresh.id])

      ENV['OMNI_WEBHOOK_MAX_WAITING'] = '1'
      described_class.perform_now
      expect(webhook.reload.paused_at).to be_nil
      Omni::WebhookDelivery.record!(webhook, 'contact.created', { id: 3 })
      described_class.perform_now
      expect(webhook.reload).to have_attributes(pause_reason: 'overrun')
      webhook.remove!
      described_class.perform_now
      expect(Omni::WebhookEndpoint.exists?(webhook.id)).to be(false)
    ensure
      ENV.delete('OMNI_WEBHOOK_MAX_WAITING')
    end

    it 'is in the schedule' do
      expect(Omni::CronSchedule.schedule_hash).to include('omni_public_api_sweep_job' => include('class' => 'Omni::PublicApiSweepJob'))
    end
  end
end
