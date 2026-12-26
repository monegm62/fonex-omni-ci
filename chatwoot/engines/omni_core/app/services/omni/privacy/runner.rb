# frozen_string_literal: true

module Omni
  module Privacy
    # Works on one request in short rounds. Each finished step is written down, so the next round, a job that
    # died and Try again do only the rest. An erase looks at every step twice, the second time five minutes
    # after the first: only then have the jobs that were running at its start ended. Nothing is "completed" before that.
    class Runner
      ROUND = 45.seconds
      # Longer than any job that knew the person may run: an AI run has 90 seconds for its tools alone.
      SETTLE = 5.minutes
      # Growing pauses, together about eight hours. Then a person decides: Failed, with Try again.
      PAUSES = [1, 2, 5, 10, 20, 30, 60, 60, 60, 60, 60, 60, 60].map(&:minutes).freeze
      # Side by side in the whole installation: the worker also has campaigns to send.
      LANES = 2

      def initialize(request_id)
        @request_id = request_id
      end

      # => when to go on (a time), or nil: finished, failed, or somebody else works on it.
      def call
        return unless claim

        @failures = {}
        outcome = catch(:round) do
          work
          :through
        end
        case outcome
        when :lost then nil
        when :again then go_on_at(Time.current)
        when :through then settle
        when Refused then failed!('omni-core' => outcome.code)
        end
      ensure
        release if @request
      end

      private

      def claim
        busy = PrivacyRequest.open.where('lease_until > ?', Time.current).where.not(id: @request_id).limit(LANES).count
        return if busy >= LANES

        token = SecureRandom.hex(16)
        # Two jobs of one request can wait in the queue: the second must not cut the pause short.
        free = PrivacyRequest.due.where(id: @request_id)
        return if free.update_all(lease_token: token, lease_until: Pace::LEASE.from_now, status: 'running').zero?

        @request = PrivacyRequest.find(@request_id)
      end

      def work
        return build_file if @request.export?

        stop_at = ROUND.from_now
        steps.each do |step|
          next if done.include?(step)

          run(step, stop_at)
          # The first step takes the person's names and addresses, and asks for a hold. Nothing may run without it.
          break unless done.include?(steps.first)
        end
      end

      def run(step, stop_at)
        eraser_class.new(@request, pace: Pace.new(@request, step: step, stop_at: stop_at), final: pass == 2).run(step)
        remember('done' => done + [step], 'cursor' => nil)
      rescue Refused => e
        throw :round, e
      rescue Unfinished => e
        @failures[e.service] = e.code
      rescue StandardError => e
        report(e)
        @failures['omni-core'] = 'error'
      end

      def build_file
        Export.new(@request, pace: Pace.new(@request)).call
      rescue Refused => e
        throw :round, e
      rescue Unfinished => e
        @failures[e.service] = e.code
      rescue StandardError => e
        report(e)
        @failures['omni-core'] = 'error'
      end

      def settle
        drop_exports if @request.erase? && @failures.empty?
        return postpone if @failures.any?
        return complete! if @request.export? || pass == 2

        remember('pass' => 2, 'done' => [], 'cursor' => nil)
        go_on_at(SETTLE.from_now)
      end

      # An export made before holds everything that was just erased.
      def drop_exports
        ids = [@request.subject_id, *@request.subject_data['merged_ids']]
        PrivacyRequest.of_subject(@request.subject_type, ids).where.not(file_key_encrypted: nil).find_each(&:delete_file!)
      rescue Unfinished => e
        @failures[e.service] = e.code
      end

      def postpone
        pause = PAUSES[@request.attempts]
        return failed!(@failures) unless pause

        @request.update!(status: 'waiting', failures: @failures, attempts: @request.attempts + 1, next_attempt_at: pause.from_now)
        @request.next_attempt_at
      end

      def failed!(failures)
        @request.update!(status: 'failed', failures: failures, next_attempt_at: nil)
        @request.audit!('failed', actor: nil, kind: @request.kind, services: failures)
        nil
      end

      def complete!
        now = Time.current
        # From here on nothing in the request names the person.
        @request.update!(status: 'completed', completed_at: now, failures: {}, subject_data: nil, next_attempt_at: nil,
                         expires_at: (PrivacyRequest::KEEP_FILE.from_now if @request.export?))
        @request.audit!("#{@request.kind}_completed", keep_text: (@request.keep_text? if @request.erase?))
        nil
      end

      def go_on_at(time)
        @request.update!(next_attempt_at: time)
        time
      end

      def release
        PrivacyRequest.where(id: @request.id, lease_token: @request.lease_token).update_all(lease_token: nil, lease_until: nil)
      end

      def steps = eraser_class::STEPS

      def eraser_class
        @request.subject_type == 'contact' ? ContactEraser : UserEraser
      end

      def done = @request.progress['done'] || []

      def pass = @request.progress['pass'] || 1

      def remember(changes)
        @request.update!(progress: @request.progress.merge(changes))
      end

      # The class only: a message may hold what is being erased.
      def report(error)
        Rails.logger.error("[Omni::Privacy::Runner] request #{@request.id}: #{error.class} at #{error.backtrace&.first}")
      end
    end
  end
end
