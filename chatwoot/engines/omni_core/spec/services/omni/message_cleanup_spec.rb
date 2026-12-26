# frozen_string_literal: true

require_relative '../../omni_spec_helper'
require_relative '../../omni_privacy_helper'

RSpec.describe Omni::MessageCleanup do
  include_context 'with privacy requests'

  let(:night) { Time.zone.today }
  let(:contact) { create(:contact, account: workspace, name: 'Mona Demo') }
  let(:talk) { conversation(contact) }
  let(:retention) { Omni::MessageRetention.for_account(workspace.id) }

  before do
    allow(Omni::MessageCleanup).to receive(:busy?).and_return(false)
    stub_const('Omni::MessageCleanup::SHORTEST_PAUSE', 0)
  end

  def conversation(person, status: :resolved)
    create(:conversation, account: workspace, inbox: whatsapp.inbox, contact: person, status: status)
  end

  def message(chat, age, **)
    create(:message, account: workspace, inbox: chat.inbox, conversation: chat, message_type: :incoming, sender: chat.contact, **)
      .tap { |row| row.update_columns(created_at: age.ago) }
  end

  # A new message opens its conversation again.
  def close(*chats) = chats.each { |chat| chat.update_columns(status: Conversation.statuses[:resolved]) }

  def turn_on! = Omni::Installation.current.update!(message_cleanup_on_at: Time.current)
  def run!(on: night) = described_class.new(night: on, stop_at: 1.minute.from_now).call
  def left = Message.unscoped.where(account_id: workspace.id).ids

  describe 'before the installation owner turns it on' do
    it 'deletes nothing, asks no other service, and says how many messages would go' do
      old = [message(talk, 25.months), message(talk, 30.months)]
      message(talk, 23.months)
      close(talk)

      expect { run! }.not_to(change { [Message.unscoped.count, talk.reload.additional_attributes, Omni::PastSurvey.count] })

      expect(retention.reload).to have_attributes(found: old.size, walk_deletes: false, deleted_total: 0, walked_night: night)
      expect(@purged).to be_empty
    end

    it 'deletes nothing for any choice of any company, also when a shorter time has started' do
      message(talk, 61.months)
      close(talk)

      Omni::MessageRetention::CHOICES.each_with_index do |months, day|
        retention.update!(months: months, pending_months: 3, pending_at: 1.minute.ago)
        expect { run!(on: night + day) }.not_to(change { Message.unscoped.count })
      end
    end
  end

  describe 'once it is on' do
    before do
      turn_on!
      retention.update!(walked_night: night - 1)
    end

    # The clock of the server jumped, or the server was off for days.
    it 'only counts in the first night after a gap, and deletes in the next one' do
      row = message(talk, 40.months)
      close(talk)
      retention.update!(walked_night: night - 30)

      run!
      expect(left).to eq([row.id])
      expect(@purged).to be_empty
      expect(retention.reload).to have_attributes(found: 1, walk_deletes: false, walked_night: night)

      run!(on: night + 1)
      expect(left).to be_empty
    end

    it 'only counts for a company that was never counted, and after a clock that was ahead' do
      row = message(talk, 40.months)
      close(talk)
      [nil, night + 300].each do |walked|
        retention.reload.update!(walked_night: walked)
        run!
        expect(left).to eq([row.id])
      end
    end

    it 'asks no other service any more once it is turned off in the middle' do
      row = message(talk, 40.months)
      close(talk)
      allow(Omni::MessageCleanupPage).to receive(:new).and_wrap_original do |original, *args|
        original.call(*args).tap { Omni::Installation.current.update!(message_cleanup_on_at: nil) }
      end

      run!

      expect(@purged).to be_empty
      expect(left).to eq([row.id])
    end

    describe 'with a file that cannot be deleted' do
      let(:storage) { ActiveStorage::Blob.service }

      def with_file(age)
        message(talk, age).attachments.create!(
          account: workspace, file_type: :file, file: { io: StringIO.new('demo'), filename: 'a.txt', content_type: 'text/plain' }
        ).file.blob
      end

      it 'goes on with the company, keeps the file in a list and tries it again in the next night' do
        bad = with_file(41.months)
        good = with_file(40.months)
        close(talk)
        allow(storage).to receive(:delete).and_call_original
        allow(storage).to receive(:delete).with(bad.key).and_raise(Errno::EACCES)

        run!
        expect(left).to be_empty
        expect([storage.exist?(bad.key), storage.exist?(good.key)]).to eq([true, false])
        expect(Omni::LeftFile.pluck(:blob_id, :account_id, :attempts)).to eq([[bad.id, workspace.id, 1]])

        allow(storage).to receive(:delete).with(bad.key).and_call_original
        run!(on: night + 1)
        expect(storage.exist?(bad.key)).to be(false)
        expect([Omni::LeftFile.count, ActiveStorage::Blob.where(id: [bad.id, good.id]).count]).to eq([0, 0])
      end

      it 'does not lose the file when its message stays' do
        blob = with_file(40.months)
        close(talk)
        allow(Omni::Privacy::ConversationWords).to receive(:empty!).and_raise(ActiveRecord::StatementInvalid)

        run!

        expect(left.size).to eq(1)
        expect(storage.exist?(blob.key)).to be(true)
        expect(retention.reload.failed_night).to eq(night)
      end

      it 'keeps a file that another record also uses' do
        blob = with_file(40.months)
        young = message(talk, 2.months).attachments.create!(account: workspace, file_type: :file, file: blob)
        close(talk)

        run!

        expect(storage.exist?(blob.key)).to be(true)
        expect(young.reload.file).to be_attached
        expect(Omni::LeftFile.count).to eq(0)
      end
    end

    it 'gives up on a service that never says it is done' do
      stub_const('Omni::MessageCleanup::ROUNDS', 3)
      row = message(talk, 40.months)
      close(talk)
      endless = stub_request(:post, %r{omni-ai\.test/.+/privacy/purge}).to_return(status: 200, body: { done: false }.to_json)

      run!

      expect(endless).to have_been_requested.times(3)
      expect(left).to eq([row.id])
    end

    it 'deletes what is older than 24 months for a company that never chose, and keeps the conversation' do
      old = message(talk, 25.months)
      young = message(talk, 23.months)
      close(talk)

      run!

      expect(left).to eq([young.id])
      expect(talk.reload.additional_attributes).to include('messages_deleted_at')
      shown = Omni::InboxSerializer.new(account: workspace, user: admin, role: 'admin').serialize_detail(talk)
      expect(shown[:messages_deleted_at]).to be_present
      expect(retention.reload).to have_attributes(found: 0, deleted_total: 1)
      expect(@purged['omni-ai'].flat_map { |body| body['message_ids'].to_a }).to eq([old.id])
      # Something is left, so what the AI wrote about the conversation stays.
      expect(@purged['omni-ai'].flat_map { |body| body['conversation_ids'].to_a }).to be_empty
      expect(Omni::AuditLog.find_by(action: 'message_retention.deleted').metadata).to include('messages' => 1, 'months' => 24)
    end

    it 'keeps the time each company chose, and touches no other company' do
      other = create(:account)
      theirs = create(:message, account: other, conversation: create(:conversation, account: other))
      [theirs].each { |row| row.update_columns(created_at: 20.months.ago) }
      theirs.conversation.update_columns(status: 1)
      Omni::MessageRetention.for_account(other.id).update!(months: 0, walked_night: night - 1)
      retention.update!(months: 12)
      message(talk, 13.months)
      close(talk)

      run!

      expect(Message.unscoped.ids).to eq([theirs.id])
    end

    it 'leaves open, waiting and snoozed conversations alone' do
      chats = %i[open pending snoozed].map { |status| [conversation(contact), status] }
      kept = chats.map { |chat, _| message(chat, 40.months) }
      chats.each { |chat, status| chat.update_columns(status: Conversation.statuses[status]) }

      run!

      expect(left).to match_array(kept.map(&:id))
    end

    it 'never touches a contact under a legal hold, or with an open or failed privacy request' do
      people = Array.new(4) { |i| create(:contact, account: workspace, name: "Demo #{i}") }
      kept = people.map { |person| message(conversation(person), 40.months) }
      close(*kept.map(&:conversation))
      Omni::PrivacyHold.create!(account_id: workspace.id, contact_id: people[0].id, placed_by_user_id: admin.id)
      %w[pending waiting failed].zip(people.drop(1)) do |status, person|
        Omni::PrivacyRequest.create!(account_id: workspace.id, subject_type: 'contact', subject_id: person.id, kind: 'export',
                                     status: status)
      end
      gone = message(talk, 40.months)
      close(talk)

      run!
      expect(left).to match_array(kept.map(&:id))
      expect(@purged['omni-ai'].flat_map { |body| body['message_ids'].to_a }).to eq([gone.id])

      Omni::PrivacyHold.delete_all
      run!(on: night + 1)
      expect(left).to match_array(kept.drop(1).map(&:id))
    end

    it 'asks again for a hold after the other services answered, before anything goes' do
      row = message(talk, 40.months)
      close(talk)
      allow(Omni::AiServiceClient).to receive(:new).and_wrap_original do |original|
        Omni::PrivacyHold.find_or_create_by!(account_id: workspace.id, contact_id: contact.id) { |hold| hold.placed_by_user_id = admin.id }
        original.call
      end

      run!

      expect(left).to eq([row.id])
    end

    it 'deletes files from the storage, notifications and copies of the text, and keeps the rows that reports count' do
      row = message(talk, 40.months)
      file = row.attachments.create!(account: workspace, file_type: :file,
                                     file: { io: StringIO.new('demo'), filename: 'a.txt', content_type: 'text/plain' })
      key = file.file.blob.key
      create(:notification, account: workspace, user: admin, primary_actor: talk, secondary_actor: row)
      insight = Omni::ConversationInsight.create!(account_id: workspace.id, conversation: talk, evidence: 'I want two',
                                                  classification: 'confirmed_sale', extracted_at: Time.current)
      Omni::ConversationEvent.record!(account: workspace, conversation: talk, event_type: 'transferred_agent', summary: 'Moved',
                                      metadata: { 'note' => 'Call Mona' })
      close(talk)

      run!

      expect(ActiveStorage::Blob.service.exist?(key)).to be(false)
      expect([Attachment.count, ActiveStorage::Attachment.where(record_type: 'Attachment').count]).to eq([0, 0])
      expect(Notification.where(secondary_actor_type: 'Message').count).to eq(0)
      expect(insight.reload.evidence).to be_nil
      expect(Omni::ConversationEvent.find_by(conversation_id: talk.id, event_type: 'transferred_agent').metadata).not_to have_key('note')
      expect(@purged.values.flatten.flat_map { |body| body['conversation_ids'].to_a }.uniq).to eq([talk.id])
      expect(Conversation.exists?(talk.id)).to be(true)
    end

    it 'keeps every number of the CSAT report' do
      survey = message(talk, 25.months, content_type: :input_csat)
      CsatSurveyResponse.create!(account: workspace, conversation: talk, contact: contact, message: survey, rating: 5)
                        .update_columns(created_at: 25.months.ago)
      message(conversation(contact), 25.months, content_type: :input_csat).conversation.tap { |chat| close(chat) }
      close(talk)
      report = lambda do |**params|
        scope = Omni::Reports::ScopeContext.new(account: workspace, user: admin, role: 'admin')
        result = Omni::Reports::CsatService.new(scope: scope).call({ from: 26.months.ago.to_date.iso8601,
                                                                     to: 24.months.ago.to_date.iso8601 }.merge(params))
        [result[:kpis], result[:responses].map { |row| row.merge(sent_at: row[:sent_at].to_time.to_i) }]
      end
      before = [report.call, report.call(channel_id: whatsapp.inbox.id), report.call(session_id: talk.display_id)]
      expect(before.first.first.values).to include(2)

      run!

      expect(left).to be_empty
      expect([report.call, report.call(channel_id: whatsapp.inbox.id), report.call(session_id: talk.display_id)]).to eq(before)
    end

    it 'waits for a service that does not answer, and deletes nothing of that company until it does' do
      row = message(talk, 40.months)
      close(talk)
      down = stub_request(:post, %r{omni-ai\.test/.+/privacy/purge}).to_return(status: 503)
      run!
      expect(left).to eq([row.id])
      expect(retention.reload).to have_attributes(walked_night: night - 1, failed_night: night)

      remove_request_stub(down)
      stub_request(:post, %r{omni-ai\.test/.+/privacy/purge}).to_return(status: 200, body: { done: true }.to_json)
      run!
      expect(left).to be_empty
    end

    it 'goes on where it stopped, page by page, and stops when it is turned off or the time is made longer' do
      stub_const('Omni::MessageCleanupPage::SIZE', 2)
      stub_const('Omni::MessageCleanup::PAGES_IN_A_ROW', 1)
      5.times { |i| message(talk, (40 - i).months) }
      close(talk)
      one_page = -> { described_class.new(night: night, stop_at: 1.minute.from_now).walk(workspace.id) }

      expect(one_page.call).to eq(:more)
      expect(left.size).to eq(3)
      Omni::Installation.current.update!(message_cleanup_on_at: nil)
      one_page.call
      expect(left.size).to eq(3)
      turn_on!
      retention.reload.update!(months: 60)
      one_page.call
      expect(left.size).to eq(3)
      # Nothing is that old, so this night is over for the company; the shorter time counts from the next one.
      retention.reload.update!(months: 24)
      run!(on: night + 1)
      expect(left).to be_empty
    end

    it 'stops while customers wait, and when its time is over' do
      message(talk, 40.months)
      close(talk)
      allow(described_class).to receive(:busy?).and_return(true)
      run!
      allow(described_class).to receive(:busy?).and_return(false)
      described_class.new(night: night, stop_at: 1.second.ago).call
      expect(left.size).to eq(1)
    end

    it 'cuts a page with many files, and never stands still' do
      stub_const('Omni::MessageCleanupPage::FILES', 1)
      2.times do |i|
        row = message(talk, (30 + i).months)
        2.times { row.attachments.create!(account: workspace, file_type: :image, external_url: 'https://files.example.test/a.png') }
      end
      close(talk)
      expect(Omni::MessageCleanupPage.new(workspace.id, 24.months.ago, nil).rows.size).to eq(1)

      run!
      expect(left).to be_empty
    end
  end

  describe Omni::MessageCleanupJob do
    def at(hour, &) = travel_to(Time.current.in_time_zone(Omni::WorkingHours.default_timezone).change(hour: hour), &)

    before { allow(Omni::MessageCleanup).to receive(:new).and_return(instance_double(Omni::MessageCleanup, call: nil)) }

    it 'works only at night, below customers\' messages, and never two at once' do
      at(14) { described_class.perform_now }
      expect(Omni::MessageCleanup).not_to have_received(:new)

      at(2) do
        Redis::Alfred.set(described_class::LOCK, 'another')
        described_class.perform_now
        expect(Omni::MessageCleanup).not_to have_received(:new)
        Redis::Alfred.delete(described_class::LOCK)

        described_class.perform_now
        expect(Redis::Alfred.exists?(described_class::LOCK)).to be(false)
      end
      expect(Omni::MessageCleanup).to have_received(:new).once
    end
  end
end
