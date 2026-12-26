# == Schema Information
#
# Table name: channel_facebook_pages
#
#  id                :integer          not null, primary key
#  page_access_token :string           not null
#  user_access_token :string           not null
#  created_at        :datetime         not null
#  updated_at        :datetime         not null
#  account_id        :integer          not null
#  instagram_id      :string
#  page_id           :string           not null
#
# Indexes
#
#  index_channel_facebook_pages_on_page_id                 (page_id)
#  index_channel_facebook_pages_on_page_id_and_account_id  (page_id,account_id) UNIQUE
#

class Channel::FacebookPage < ApplicationRecord
  include Channelable
  include Reauthorizable

  # TODO: Remove guard once encryption keys become mandatory (target 3-4 releases out).
  if Chatwoot.encryption_configured?
    encrypts :page_access_token
    encrypts :user_access_token
  end

  self.table_name = 'channel_facebook_pages'

  validates :page_id, uniqueness: { scope: :account_id }
  validate :page_free, on: :create

  after_create_commit :subscribe
  before_destroy :unsubscribe

  # Fonex Omni: the messages of a Page go to one company only.
  def page_free
    Omni::MetaAccountProof.refuse!(Omni::MetaAccountProof::PAGE_TAKEN) if Omni::MetaAccountProof.taken_by_another_company?(self)
  end

  # Fonex Omni: the secret of the channel's own Meta app, when it has one.
  def app_secret
    Omni::ChannelConfig.find_by(inbox_id: inbox&.id)&.credentials.to_h['app_secret'].presence
  end

  def name
    'Facebook'
  end

  def create_contact_inbox(instagram_id, name)
    @contact_inbox = ::ContactInboxWithContactBuilder.new({
                                                            source_id: instagram_id,
                                                            inbox: inbox,
                                                            contact_attributes: { name: name }
                                                          }).perform
  end

  def subscribe
    # Fonex Omni: keeps the outcome on the channel, and asks for the Page's comments too when they are connected.
    config = Omni::ChannelConfig.find_by(inbox_id: reload_inbox&.id)
    return Omni::MetaPageSubscriber.call(config).nil? if config

    # ref https://developers.facebook.com/docs/messenger-platform/reference/webhook-events
    Facebook::Messenger::Subscriptions.subscribe(
      access_token: page_access_token,
      subscribed_fields: %w[
        messages message_deliveries message_echoes message_reads standby messaging_handovers messaging_postbacks
        messaging_referrals
      ]
    )
  rescue StandardError => e
    Rails.logger.debug { "Rescued: #{e.inspect}" }
    true
  end

  def unsubscribe
    # Fonex Omni: removing the app from the Page would stop every other channel that has it here.
    others = Omni::ChannelConfig.where(channel_kind: %w[messenger facebook_comments], external_account_id: page_id)
                                .where("account_proof IS DISTINCT FROM 'mismatch'").where.not(inbox_id: inbox&.id).to_a
    comments = others.find { |config| config.account_id == account_id && config.comment_channel? && config.enabled }
    Omni::MetaPageSubscriber.call(comments) if comments
    return true if others.any?

    Facebook::Messenger::Subscriptions.unsubscribe(access_token: page_access_token)
  rescue StandardError => e
    Rails.logger.debug { "Rescued: #{e.inspect}" }
    true
  end
end
