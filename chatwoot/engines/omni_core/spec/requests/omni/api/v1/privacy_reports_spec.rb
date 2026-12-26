# frozen_string_literal: true

require_relative '../../../../omni_privacy_helper'

# The reports say the same before and after an erase: same rows, same counts, same averages.
RSpec.describe 'Omni API v1 — reports around an erase', type: :request do
  include_context 'with privacy requests'

  let(:contact) { new_contact }
  let(:other) { Contact.create!(account: workspace, name: 'Omar Demo', phone_number: '+15550100060') }

  # Two resolved conversations, one of the person, with everything a report counts.
  def finished_conversation(person)
    conversation = conversation_for(person, status: :open, assignee: admin, custom_attributes: { 'campaign_id' => 'summer' })
    say(conversation, 'Where is my order?')
    say(conversation, 'On its way', message_type: :outgoing, sender: admin)
    conversation.update_labels(%w[billing])
    survey = say(conversation, 'Rate your conversation', message_type: :template, content_type: :input_csat, sender: nil)
    CsatSurveyResponse.create!(account: workspace, conversation: conversation, contact: person, message: survey, rating: 5,
                               assigned_agent: admin)
    fill_results(person, conversation)
    conversation.resolved!
  end

  def fill_results(person, conversation)
    Omni::ConversationInsight.create!(account: workspace, conversation: conversation, classification: 'confirmed_sale', lead_score: 80,
                                      sales_value_cents: 5000, currency: 'EGP', extracted_at: Time.current)
    Omni::SalesOrder.create!(account: workspace, contact: person, conversation: conversation, external_order_id: "o-#{person.id}",
                             source_platform: 'api', status: 'paid', currency: 'EGP', amount_cents: 5000, ordered_at: Time.current,
                             metadata: { 'type' => 'retail' })
    Omni::AdReferral.create!(account_id: workspace.id, conversation_id: conversation.id, platform: 'whatsapp', source_type: 'ad',
                             source_id: 'ad-1', headline: 'Summer', click_id: "click-#{person.id}", received_at: Time.current)
    Omni::ConversationEvent.record!(account: workspace, conversation: conversation, event_type: 'manual_joined', summary: 'joined',
                                    actor: admin)
    ReportingEvent.create!(account: workspace, inbox: conversation.inbox, conversation: conversation, user: admin,
                           name: 'first_response', value: 60)
  end

  def reports
    today = Time.current.in_time_zone('Africa/Cairo').to_date
    window = { from: (today - 1).iso8601, to: (today + 1).iso8601 }
    names = %w[live-performance historical-performance csat sales-insights conversations-labels ads agents/activity
               agents/performance sla home-summary]
    names.index_with do |name|
      get "/api/omni/v1/reports/#{name}", params: window.merge(date: today.iso8601), headers: admin_h
      expect(response).to have_http_status(:ok), "#{name}: #{response.body.first(200)}"
      # Names of the person may change, nothing else.
      without_clock(JSON.parse(response.body.gsub('Mona Demo', '*').gsub("Former customer ##{contact.id}", '*')))
    end
  end

  # What moves by itself between two calls.
  def without_clock(value)
    case value
    when Hash then value.except('generated_at', 'refreshed_at', 'as_of', 'now').transform_values { |one| without_clock(one) }
    when Array then value.map { |one| without_clock(one) }
    else value
    end
  end

  it 'gives the same answer to every report before and after' do
    finished_conversation(contact)
    finished_conversation(other)
    before = reports
    expect(before['sales-insights'].to_json).to include('5000')
    expect(before['csat'].to_json).to include('5')

    expect(erase!('contact', contact).status).to eq('completed')

    after = reports
    before.each { |name, answer| expect(after[name]).to eq(answer), "#{name} changed" }
    # Also the stored figures, once they are counted again.
    Omni::ReportMetricsRefreshJob.perform_now
    reports.each { |name, answer| expect(answer).to eq(before[name]), "#{name} changed after the refresh" }
  end
end
