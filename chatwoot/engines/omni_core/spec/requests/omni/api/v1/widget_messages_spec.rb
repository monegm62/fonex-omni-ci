# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Messages of the public web chat', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Web Chat') }
  let!(:channel_config) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat', attrs: { name: 'Shop', tag: 'webchat_messages', widget_settings: { security: { allowed_domains: '' } } }
    )
  end
  let(:path) { "/api/omni/v1/widget/#{channel_config.inbox.channel.website_token}" }
  let(:headers) do
    post "#{path}/sessions", params: { name: 'Mona Demo' }
    { 'Authorization' => "Bearer #{response.parsed_body['session_token']}" }
  end
  let(:conversation) { channel_config.inbox.conversations.last }
  let(:shown) { response.parsed_body['messages'] }

  def upload(body, type, name)
    Rack::Test::UploadedFile.new(StringIO.new(body), type, original_filename: name)
  end

  def send_file(file, content: '')
    post "#{path}/messages", params: { content: content, attachment: file }, headers: headers
  end

  it 'shows the last messages of a long conversation, in order' do
    post "#{path}/messages", params: { content: 'first' }, headers: headers
    first = conversation.messages.incoming.first
    row = first.attributes.except('id', 'content')
    Message.insert_all!((1..100).map { |n| row.merge('content' => "number #{n}") })

    get "#{path}/messages", headers: headers

    expect(shown.pluck('content')).to eq((1..100).map { |n| "number #{n}" })
  end

  it 'reads a long conversation with the same number of queries as a short one' do
    pdf = -> { upload('%PDF-1.4 demo', 'application/pdf', 'invoice.pdf') }
    send_file(pdf.call)
    get "#{path}/messages", headers: headers # warm
    queries = lambda do
      count = 0
      counter = ->(*, payload) { count += 1 unless payload[:name] == 'SCHEMA' || payload[:cached] }
      ActiveSupport::Notifications.subscribed(counter, 'sql.active_record') { get "#{path}/messages", headers: headers }
      count
    end
    short = queries.call
    3.times { send_file(pdf.call) }

    expect(queries.call).to eq(short)
    expect(shown.size).to eq(4)
  end

  it 'gives a file with its name and an address that stays valid' do
    send_file(upload('%PDF-1.4 demo', 'application/pdf', 'invoice.pdf'))
    expect(response).to have_http_status(:created)

    get "#{path}/messages", headers: headers
    file = shown.last['attachments'].first
    expect(file).to include('file_name' => 'invoice.pdf', 'file_type' => 'file')
    # The address of the storage itself ends after five minutes; the chat stays open longer.
    expect(file['data_url']).to eq(conversation.messages.last.attachments.first.push_event_data[:data_url]).or include('/blobs/redirect/')
  end

  it 'marks a photo of the visitor as a picture' do
    send_file(upload(Rails.root.join('spec/assets/avatar.png').binread, 'image/png', 'broken-item.png'))
    expect(response.parsed_body.dig('message', 'attachments', 0, 'file_type')).to eq('image')
  end

  it 'leaves nothing behind when the file is refused' do
    send_file(upload("MZ\x90\x00demo", 'application/x-msdownload', 'tool.exe'))

    expect(response).to have_http_status(:unprocessable_entity)
    expect(channel_config.inbox.messages).to be_empty
    expect(channel_config.inbox.conversations).to be_empty
  end

  it 'leaves nothing behind when the text is refused' do
    send_file(upload('%PDF-1.4 demo', 'application/pdf', 'invoice.pdf'), content: 'a' * 150_001)

    expect(response).to have_http_status(:unprocessable_entity)
    expect(channel_config.inbox.conversations).to be_empty
    expect(ActiveStorage::Blob.where(filename: 'invoice.pdf')).to be_empty
  end

  it 'refuses a text in the place of a file' do
    ['a text', { io: 'x' }].each do |attachment|
      post "#{path}/messages", params: { content: 'Hello', attachment: attachment }, headers: headers
      expect(response).to have_http_status(:unprocessable_entity)
    end
    expect(channel_config.inbox.messages).to be_empty
  end

  describe 'a message that is sent again because its answer was lost' do
    let(:echo_id) { SecureRandom.uuid }

    def write(content, echo_id:, by: headers, **more)
      post "#{path}/messages", params: { content: content, echo_id: echo_id, **more }, headers: by
      response.parsed_body['message']
    end

    it 'is there once, and carries the id of the visitor' do
      first = write('Hello', echo_id: echo_id)
      again = write('Hello', echo_id: echo_id)

      expect(response).to have_http_status(:created)
      expect(again).to eq(first).and include('echo_id' => echo_id)
      expect(channel_config.inbox.messages.incoming.count).to eq(1)
      get "#{path}/messages", headers: headers
      expect(shown.pluck('echo_id')).to eq([echo_id])
    end

    it 'keeps one copy of its file, also after the conversation was closed' do
      write('', echo_id: echo_id, attachment: upload('%PDF-1.4 demo', 'application/pdf', 'invoice.pdf'))
      conversation.resolved!
      write('', echo_id: echo_id, attachment: upload('%PDF-1.4 demo', 'application/pdf', 'invoice.pdf'))

      expect(response).to have_http_status(:created)
      expect(channel_config.inbox.conversations.count).to eq(1)
      expect(ActiveStorage::Blob.where(filename: 'invoice.pdf').count).to eq(1)
    end

    it 'never gives the message of another visitor' do
      write('My address is secret', echo_id: echo_id)
      post "#{path}/sessions", params: { name: 'Other' }
      other = { 'Authorization' => "Bearer #{response.parsed_body['session_token']}" }

      expect(write('Hello', echo_id: echo_id, by: other)['content']).to eq('Hello')
    end

    it 'does without an id it cannot use' do
      2.times { write('Hello', echo_id: 'x') }
      expect(response).to have_http_status(:created)
      expect(channel_config.inbox.messages.incoming.pluck(:source_id)).to eq([nil, nil])
    end
  end

  it 'tells the team and the AI Agent about a message that already has its file' do
    files = nil
    allow(Rails.configuration.dispatcher).to receive(:dispatch).and_wrap_original do |original, name, *args, **data|
      files = data[:message].attachments.map { |a| a.file.download } if name == 'message.created' && data[:message].incoming?
      original.call(name, *args, **data)
    end

    send_file(upload('%PDF-1.4 demo', 'application/pdf', 'invoice.pdf'), content: 'Here it is')

    expect(response).to have_http_status(:created)
    expect(files).to eq(['%PDF-1.4 demo'])
  end
end
