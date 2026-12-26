# frozen_string_literal: true

module Omni
  # A Page ID is public, so typing one proves nothing: only a token that opens the Page (or the
  # Instagram account) does. Without this a second company could read another one's messages.
  module MetaAccountProof
    # Codes: the screen has the words (metaSafety.server); the English is for the API.
    WRONG_ACCOUNT = 'meta_wrong_account'
    TOKEN_REFUSED = 'meta_token_refused'
    PAGE_TAKEN = 'meta_page_taken'
    MESSAGES = {
      WRONG_ACCOUNT => 'This access token is for another Page or account.',
      TOKEN_REFUSED => 'Meta refused this access token.',
      'meta_unreachable' => 'Meta did not answer. Try again.',
      PAGE_TAKEN => 'This Page is already connected in another workspace.'
    }.freeze
    # How long the company of a dead token was told before its Page may go to another one.
    GIVE_UP_AFTER = 24.hours
    ASK_AGAIN_AFTER = 10.minutes
    # Meta gave no answer: soon enough for the next try, and an outage does not hold every message.
    ASK_AGAIN_AFTER_SILENCE = 30.seconds

    # Nobody knows yet whose message it is. The job tries again for longer than ASK_AGAIN_AFTER.
    class Unproven < StandardError
      RETRY_WAIT = 2.minutes
      ATTEMPTS = 8
    end

    module_function

    # A new channel, or a new token for one. Raises the text the admin reads.
    def require!(kind, external_id, attrs)
      return unless kind == 'messenger' || (kind == 'instagram_dm' && attrs[:auth_type] != 'unified_login')

      token = attrs[kind == 'messenger' ? :page_access_token : :access_token]
      return 'verified' if owner_of(kind, token) == external_id.to_s

      refuse!(WRONG_ACCOUNT)
    rescue Omni::MetaGraphClient::ApiError => e
      refuse!(e.code ? TOKEN_REFUSED : 'meta_unreachable')
    end

    def refuse!(code)
      raise Omni::ChannelProvisioner::ProvisionError.new(MESSAGES.fetch(code), code: code)
    end

    # The Messenger channels that may take this Page's messages. Normally one; two only where
    # companies were connected to one Page before, and then only those whose token opens it.
    def entitled_pages(page_id)
      pages = ::Channel::FacebookPage.where(page_id: page_id).order(:id).to_a
      proofs = pages.index_with { |page| proof_of(page) }
      verified = pages.select { |page| proofs[page] == 'verified' }
      return verified if verified.any?

      possible = pages.reject { |page| proofs[page] == 'mismatch' }
      return possible if possible.size < 2

      raise Unproven, "Page kept by #{possible.size} unproven channels: #{possible.map(&:id).join(',')}"
    end

    # Inside the transaction that creates the channel: the lock lets one company at a time claim a Page.
    # Asks nobody, so that no answer of Meta is waited for under a lock.
    def taken_by_another_company?(page)
      sql = ActiveRecord::Base.sanitize_sql_array(
        ['SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', "omni:meta_page:#{page.page_id}"]
      )
      ActiveRecord::Base.connection.execute(sql)
      pages_of_others(page.page_id, page.account_id).any? { |other| config_of(other)&.account_proof != 'mismatch' }
    end

    # Before that transaction, for a token Meta confirmed: asks about the channels other companies have
    # of this Page, and returns those that give it up. A dead token alone is no reason: its company is
    # told first, and has a day to put a new one in. Silence of Meta never is one.
    def given_up(page_id, account_id)
      pages_of_others(page_id, account_id).filter_map do |page|
        config = config_of(page)
        next if config.nil? || config.account_proof == 'mismatch'

        config if ask(config, page) == :dead && told_for_a_day?(config, page)
      end
    end

    def release!(configs)
      configs.each do |config|
        # A new token since then keeps the Page.
        released = Omni::ChannelConfig.where(id: config.id, updated_at: config.updated_at)
                                      .update_all(account_proof: 'mismatch', connection_status: 'disconnected', last_error: TOKEN_REFUSED)
        next if released.zero?

        Omni::AuditLog.record!(action: 'channel.page_released', account_id: config.account_id,
                               target_type: 'Omni::ChannelConfig', target_id: config.id,
                               metadata: { channel: config.inbox.name, channel_kind: config.channel_kind })
      end
    end

    # The mark starts the bell (Omni::ChannelHealthEvaluator), and the bell's time is the day's start.
    def told_for_a_day?(config, page)
      page.prompt_reauthorization! unless page.reauthorization_required?
      config.health_alerted_status == 'disconnected' && config.health_alerted_at.present? && config.health_alerted_at <= GIVE_UP_AFTER.ago
    end

    def pages_of_others(page_id, account_id)
      ::Channel::FacebookPage.where(page_id: page_id).where.not(account_id: account_id).order(:id)
    end

    def config_of(page) = Omni::ChannelConfig.find_by(inbox_id: page.inbox&.id)

    def proof_of(page, now: false)
      config = config_of(page)
      return config&.account_proof if config.nil? || config.account_proof

      asked = "omni:meta_account_proof:#{config.id}"
      return unless now || ::Redis::Alfred.set(asked, 1, nx: true, ex: ASK_AGAIN_AFTER)

      answer = ask(config, page)
      ::Redis::Alfred.set(asked, 1, ex: ASK_AGAIN_AFTER_SILENCE) if answer.nil?
      answer if answer.is_a?(String)
    end

    # 'verified' or 'mismatch', which are kept; :dead for a token Meta refuses; nil for no answer.
    def ask(config, page)
      if owner_of('messenger', page.page_access_token) == page.page_id
        config.update_columns(account_proof: 'verified')
        return 'verified'
      end

      # The channel health sweep rings the admins' bell for a disconnected channel.
      config.update_columns(account_proof: 'mismatch', connection_status: 'disconnected', last_error: WRONG_ACCOUNT)
      'mismatch'
    rescue Omni::MetaGraphClient::ApiError => e
      :dead if e.code == 190
    end

    def owner_of(kind, token)
      return Omni::MetaGraphClient.new.token_owner(access_token: token) if kind == 'messenger'

      host = ENV.fetch('OMNI_META_GRAPH_URL', 'https://graph.instagram.com')
      Omni::MetaGraphClient.new(host: host).token_owner(access_token: token, field: 'user_id')
    end
  end
end
