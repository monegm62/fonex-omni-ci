# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Owner decision (wayfinder #22): the Sales Insights taxonomy is a fixed list. One outcome per
# conversation; a root cause only for an abandoned order (and then exactly one); "other" only
# with the customer's sentence as evidence; the AI's confidence is 0-1.
RSpec.describe Omni::ConversationInsight do
  let!(:workspace) { Account.create!(name: 'Acme Taxonomy') }
  let!(:inbox) { Inbox.create!(account: workspace, channel: Channel::Api.create!(account: workspace), name: 'Taxonomy API') }
  let(:conversation) do
    contact = Contact.create!(account: workspace, name: 'Sara Fake')
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: ci)
  end

  def insight(**attrs)
    described_class.new({ account: workspace, conversation: conversation, classification: 'abandoned_order',
                          root_cause: 'price', extracted_at: Time.current }.merge(attrs))
  end

  it 'accepts the five outcomes and the eight abandoned-order causes' do
    expect(described_class::CLASSIFICATIONS).to eq(%w[confirmed_sale abandoned_order inquiry_only not_sales still_open])
    expect(described_class::ROOT_CAUSES).to eq(%w[price out_of_stock payment_issue delivery_cost delivery_time
                                                  competitor no_response other])
    (described_class::CLASSIFICATIONS - ['abandoned_order']).each do |outcome|
      expect(insight(classification: outcome, root_cause: nil)).to be_valid
    end
    (described_class::ROOT_CAUSES - ['other']).each { |cause| expect(insight(root_cause: cause)).to be_valid }
  end

  it 'refuses a value outside the lists' do
    expect(insight(classification: 'vip_customer')).not_to be_valid
    expect(insight(root_cause: 'rude agent')).not_to be_valid
  end

  it 'has a root cause only for an abandoned order, and always one there' do
    expect(insight(classification: 'confirmed_sale', root_cause: 'price')).not_to be_valid
    expect(insight(root_cause: nil)).not_to be_valid
  end

  it 'needs the evidence sentence for other' do
    expect(insight(root_cause: 'other')).not_to be_valid
    expect(insight(root_cause: 'other', evidence: 'My cousin works there.')).to be_valid
  end

  it 'keeps the confidence between 0 and 1' do
    expect(insight(confidence: 0.85)).to be_valid
    expect(insight(confidence: 1.5)).not_to be_valid
    expect(insight(confidence: -0.1)).not_to be_valid
  end
end
