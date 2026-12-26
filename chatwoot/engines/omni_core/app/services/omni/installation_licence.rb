# frozen_string_literal: true

module Omni
  # What the signed licence allows, for all companies together. It only ever refuses additions:
  # over a limit, or after its end and the grace time. Messages, sign-in, exports, erases and
  # removals never ask it. Until an installation has had its first valid licence nothing is refused.
  class InstallationLicence
    WARN_DAYS = 14
    # For a licence that cannot be read, so its own grace time is unknown.
    GRACE_DAYS = 14
    CLOCK_SLACK = 1.hour
    # A longer jump of the clock is only suspected until a check on a later day agrees.
    CLOCK_JUMP = 2.days
    CLOCK_AGREES = 12.hours
    SHARED_FOR = 1.hour
    # A Redis that hangs shows as an empty pool.
    REDIS_ERRORS = [::Redis::BaseError, ::ConnectionPool::TimeoutError].freeze

    FULL = { companies: :companies_limit_reached, users: :licence_seats_full, channels: :channels_limit_reached }.freeze
    MESSAGES = {
      licence_ended: 'Nothing new can be added: the license of this installation is no longer valid.',
      companies_limit_reached: 'You’ve reached your maximum number of Workspaces',
      licence_seats_full: 'The license of this installation has no seats left.',
      channels_limit_reached: 'Channel Limit Reached'
    }.freeze

    class << self
      # Read from the database and verified now.
      def fresh(installation = Omni::Installation.uncached { Omni::Installation.first })
        new(facts_of(installation))
      end

      # The same through Redis, for what every page asks. A saved row has a new key.
      def shared(installation)
        return new({}) unless installation&.licensed_at

        kept = ::Redis::Alfred.get(shared_key(installation))
        return new(JSON.parse(kept)) if kept

        fresh(installation).tap { |licence| licence.share!(shared_key(installation)) }
      rescue *REDIS_ERRORS
        fresh(installation)
      end

      # The code of the reason why one more cannot be added, nil when it can. Ask again inside the
      # transaction that adds: the lock then holds until it commits. The block counts places promised.
      def refusal(kind, adding: 1)
        licence = fresh
        return if licence.state == 'none'
        return :licence_ended if licence.state == 'ended'

        limit = licence.limits[kind.to_s]
        return unless limit

        Omni::Installation.uncached do
          # Not the installation row: renaming a company locks that one before the company.
          Omni::Installation.connection.execute("SELECT pg_advisory_xact_lock(hashtextextended('omni:installation_licence', 0))")
          FULL.fetch(kind) if used(kind) + (block_given? ? yield : 0) + adding > limit
        end
      end

      # A closed company holds no place: opening it again asks for one (refusal_to_reopen).
      def used(kind)
        open = ::Account.where.not(status: :closed)
        case kind
        when :companies then open.count
        when :users then Omni::WorkspaceMembership.active.where(account_id: open.select(:id)).count
        when :channels then Omni::ChannelConfig.where(account_id: open.select(:id)).count
        end
      end

      def refusal_to_reopen(account_id)
        back = { companies: 1, users: Omni::WorkspaceMembership.active.where(account_id: account_id).count,
                 channels: Omni::ChannelConfig.where(account_id: account_id).count }
        back.each do |kind, adding|
          refused = refusal(kind, adding: adding) if adding.positive?
          return refused if refused
        end
        nil
      end

      # Raises LicenceFile::Invalid; the licence before it then stays.
      def upload!(text, actor:, request: nil)
        installation = Omni::Installation.current
        installation.with_lock { take!(installation, text, actor, request) }
      rescue Omni::LicenceFile::Invalid => e
        audit!('installation.licence_refused', installation, { reason: e.code }, actor: actor, request: request)
        raise
      end

      # Daily, and when a process starts: moves the latest time seen and notes a new state.
      def check!
        installation = Omni::Installation.first
        return unless installation&.licensed_at

        installation.with_lock { move_clock(installation) ? note_state!(installation) : installation.save! }
      end

      private

      def shared_key(installation) = "omni:licence:#{installation.id}:#{installation.updated_at.to_f}"

      def facts_of(installation)
        return {} unless installation&.licensed_at

        # Through JSON, so the types are the same as after Redis.
        JSON.parse(file_facts(installation).merge(seen_at: installation.licence_seen_at).to_json)
      end

      def file_facts(installation)
        file = Omni::LicenceFile.read(installation.licence_text, installation.id)
        { customer: file.customer, plan_name: file.plan_name, limits: file.limits, ends_on: file.ends_on,
          ended_at: file.ends_at, grace_days: file.grace_days }
      rescue Omni::LicenceFile::Invalid => e
        { problem: e.code, limits: installation.licence_limits,
          ended_at: installation.licence_failing_since || Time.current, grace_days: GRACE_DAYS }
      end

      def take!(installation, text, actor, request)
        file = Omni::LicenceFile.read(text, installation.id)
        # As stored, to the microsecond, so the same file again is not newer.
        issued_at = file.issued_at.floor(6)
        present = installation.licence_issued_at
        raise Omni::LicenceFile::Invalid, 'older' if present && issued_at < present

        # A licence issued later proves the date, so it also ends a clock that once ran ahead.
        seen_at = present == issued_at ? installation.licence_seen_at : issued_at
        raise Omni::LicenceFile::Invalid, 'ended' if [Time.current, seen_at].max > file.ends_at

        installation.assign_attributes(licence_text: text.to_s.gsub(/\s+/, ''), licence_seen_at: seen_at, licence_issued_at: issued_at,
                                       licensed_at: installation.licensed_at || Time.current)
        move_clock(installation)
        licence = note_state!(installation)
        audit!('installation.licence_uploaded', installation,
               file.limits.merge('plan_name' => file.plan_name, 'ends_on' => file.ends_on.iso8601), actor: actor, request: request)
        licence
      end

      # Moves the latest time seen. False while the clock is far ahead of it and only suspected:
      # nothing is noted then, because it could not be taken back.
      def move_clock(installation)
        now = Time.current
        seen = installation.licence_seen_at
        suspected = installation.licence_suspected_at
        suspected = nil if suspected && suspected > now
        if suspected && now >= suspected + CLOCK_AGREES && now.to_date > suspected.to_date
          seen = [seen, suspected].max
          suspected = nil
        end
        jumped = now - seen > CLOCK_JUMP
        installation.assign_attributes(licence_seen_at: jumped ? seen : [seen, now].max, licence_suspected_at: (suspected || now if jumped))
        !jumped
      end

      def note_state!(installation)
        failing = fresh(installation).problem
        installation.licence_failing_since = failing ? installation.licence_failing_since || installation.licence_seen_at : nil
        licence = fresh(installation)
        installation.licence_limits = licence.limits unless failing
        before = installation.licence_state
        installation.update!(licence_state: licence.state)
        licence.share!(shared_key(installation))
        if before && before != licence.state
          audit!('installation.licence_state_changed', installation, { from: before, to: licence.state, reason: licence.problem }.compact)
        end
        licence
      end

      def audit!(action, installation, metadata, actor: nil, request: nil)
        Omni::AuditLog.record!(action: action, actor_user_id: actor&.id, target_type: 'Omni::Installation',
                               target_id: installation.id, metadata: metadata, request: request)
      end
    end

    # facts: what facts_of answers; empty when there never was a valid licence.
    def initialize(facts)
      @facts = facts
    end

    def problem = @facts['problem']
    def limits = @facts['limits'] || {}

    def state
      return 'none' if @facts.empty?
      return 'ended' if now > last_moment
      return 'grace' if problem || now > ended_at

      now > ended_at - WARN_DAYS.days ? 'ending' : 'active'
    end

    # The last day on which something can be added.
    def grace_ends_on = @facts.empty? ? nil : last_moment.to_date.iso8601

    # For the banner: nil while there is nothing to say.
    def notice
      { state: state, ends_on: @facts['ends_on'], grace_ends_on: grace_ends_on } if %w[ending grace ended].include?(state)
    end

    # For the owner's panel.
    def details(installation)
      { installation_id: installation.id, state: state, problem: problem, clock_back: clock_back?,
        customer: @facts['customer'], plan_name: @facts['plan_name'], ends_on: @facts['ends_on'], grace_ends_on: grace_ends_on,
        limits: FULL.keys.index_with { |kind| { used: self.class.used(kind), limit: limits[kind.to_s] } } }
    end

    def share!(key)
      ::Redis::Alfred.set(key, @facts.to_json, ex: SHARED_FOR)
    rescue *REDIS_ERRORS
      # Whoever asks next reads the database.
      nil
    end

    private

    # Never earlier than the latest time seen, so setting the clock back brings nothing back.
    def now = [Time.current, seen_at].compact.max
    def seen_at = @facts['seen_at']&.then { |value| Time.iso8601(value) }
    def clock_back? = seen_at.present? && Time.current < seen_at - CLOCK_SLACK
    def ended_at = Time.iso8601(@facts['ended_at']).in_time_zone(Omni::WorkingHours.default_timezone)
    def last_moment = ended_at + @facts['grace_days'].days
  end
end
