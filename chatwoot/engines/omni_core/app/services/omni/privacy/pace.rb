# frozen_string_literal: true

module Omni
  module Privacy
    # Keeps the lease of a running request alive, remembers how far a step came, and ends a round in time, so
    # that a very large contact never holds a worker: the request goes on in the next round.
    class Pace
      LEASE = 5.minutes

      def initialize(request, step: nil, stop_at: nil)
        @request = request
        @step = step
        @stop_at = stop_at
      end

      # Where the last round of this step stopped.
      def cursor
        saved = @request.progress['cursor'] || {}
        saved['at'] if saved['step'] == @step
      end

      # Several walks in one step, each with its own place: "<walk>:<place>".
      def each_walk(names)
        walk, place = cursor.to_s.split(':', 2)
        names.drop(names.index(walk) || 0).each { |name| yield name, (place if name == walk) }
      end

      def tick(at = nil)
        progress = at ? @request.progress.merge('cursor' => { 'step' => @step, 'at' => at }) : @request.progress
        held = PrivacyRequest.where(id: @request.id, lease_token: @request.lease_token)
                             .update_all(lease_until: LEASE.from_now, progress: progress, updated_at: Time.current)
        # Another worker took over after a long silence.
        throw :round, :lost if held.zero?

        @request.progress = progress
        throw :round, :again if @stop_at&.past?
      end
    end
  end
end
