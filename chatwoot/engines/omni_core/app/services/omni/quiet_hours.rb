# frozen_string_literal: true

module Omni
  # Between two times of the company's day no store or campaign message leaves; what falls inside waits
  # until they end. Off unless an Admin turns them on. Answers to a customer are never held.
  class QuietHours
    # Not held. The customer has just ordered, day or night, and waits for the confirmation. The later stages
    # come when the shop works on the order, and a cart reminder is marketing: both can wait until morning.
    # A new kind of message that somebody waits for (a one-time code) belongs here.
    AWAITED_EVENTS = %w[order_placed].freeze
    # Longer than any message may wait (Omni::StoreEventRule::MAX_MINUTES).
    COUNTED_DAYS = 60

    class << self
      # nil: nothing is held.
      def for(account_id, event_type: nil)
        return if AWAITED_EVENTS.include?(event_type)

        setting = Omni::WorkspaceSetting.find_by(account_id: account_id)
        new(setting) if setting&.quiet_hours_enabled
      end

      def for_campaign(campaign)
        self.for(campaign.account_id, event_type: (store_event_type(campaign) if campaign.origin == 'store_event'))
      end

      private

      # A store campaign holds the events of one rule, so of one type.
      def store_event_type(campaign)
        Omni::StoreEvent.where(recipient_id: campaign.recipients.limit(1).pick(:id)).pick(:event_type)
      end
    end

    def initialize(setting)
      @zone = TZInfo::Timezone.get(setting.timezone.presence || Omni::WorkingHours.default_timezone)
      @from = setting.quiet_hours_from
      @till = setting.quiet_hours_to
    end

    # When a message of this moment may leave: at once, or when the hours it falls in end.
    def over_at(time = Time.current)
      today = local_date(time)
      span = [today - 1, today].map { |date| span_of(date) }.find { |from, till| time >= from && time < till }
      span ? span.last.in_time_zone : time
    end

    def covers?(time = Time.current) = over_at(time) > time

    # The seconds between two moments, without those inside quiet hours: a message does not grow old in them.
    def awake_seconds(from, till)
      return till - from if till - from > COUNTED_DAYS.days

      quiet = ((local_date(from) - 1)..local_date(till)).sum do |date|
        start, over = span_of(date)
        [[over, till].min - [start, from].max, 0].max
      end
      till - from - quiet
    end

    private

    def local_date(time) = @zone.to_local(time.utc).to_date

    # The span that begins on this day; it may end on the next one.
    def span_of(date)
      [moment(date, @from, :first), moment(@till > @from ? date : date + 1, @till, :last)]
    end

    def moment(date, clock, pick)
      hour, minute = clock.split(':').map(&:to_i)
      Omni::Shift.safe_local_to_utc(@zone, date, hour, minute, 0, pick: pick)
    end
  end
end
