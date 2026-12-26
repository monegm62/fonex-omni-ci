# frozen_string_literal: true

module Omni
  # The nightly clean-up of messages that are older than their company keeps them. Until the installation owner turns
  # it on it walks the same way and only counts. Every page is finished before the next one starts, so it can be stopped
  # at any moment and goes on from its last page (docs/message-retention-design.md).
  class MessageCleanup
    PAGES_IN_A_ROW = 20
    SHORTEST_PAUSE = 0.05
    # Customers come first: their queues wait longer than this many seconds, or it stops until the next run.
    BUSY_SECONDS = 10
    SERVICES = { 'omni-ai' => 'Omni::AiServiceClient', 'omni-flows' => 'Omni::FlowsClient' }.freeze
    BUSY_QUEUES = %w[critical omni_inbound high omni_ai].freeze

    # Deleting needs a walk of the last nights before it: a clock that jumped must not delete everything at once.
    NIGHTS = 2
    # How often one service is asked to go on with one page.
    ROUNDS = 500

    # A service did not end, or the time or the switch changed: then the walk starts again.
    class Unfinished < StandardError; end
    class Changed < StandardError; end

    def self.busy?
      BUSY_QUEUES.any? { |name| ::Sidekiq::Queue.new(name).latency > BUSY_SECONDS }
    end

    def initialize(night:, stop_at:)
      @night = night
      @stop_at = stop_at
    end

    # The companies in turn, some pages each, so that a large one does not take the whole night.
    def call
      Omni::LeftFile.sweep
      waiting = accounts_to_walk
      waiting = waiting.select { |account_id| walk(account_id) == :more } while waiting.any? && !stop?
    end

    # One company, some pages. :more, :done or :failed (tried again in the next run).
    def walk(account_id)
      retention = Omni::MessageRetention.for_account(account_id)
      start(retention) unless going_on?(retention)
      return finish(retention) if cutoff(retention).nil?

      PAGES_IN_A_ROW.times do
        return :more if stop?

        began = Process.clock_gettime(Process::CLOCK_MONOTONIC)
        return finish(retention) unless page(retention)

        sleep([Process.clock_gettime(Process::CLOCK_MONOTONIC) - began, SHORTEST_PAUSE].max)
      end
      :more
    rescue Changed
      :more
    rescue Unfinished, Omni::AiServiceClient::Error, Omni::FlowsClient::Error,
           ActiveRecord::ActiveRecordError => e
      failed(account_id, e)
      :failed
    end

    private

    def failed(account_id, error)
      Rails.logger.error("[Omni::MessageCleanup] company #{account_id} waits for the next run: #{error.class}")
      Omni::MessageRetention.where(account_id: account_id).update_all(failed_night: @night)
      :failed
    end

    def accounts_to_walk
      walked = Omni::MessageRetention.where(walked_night: @night).select(:account_id)
      ::Account.where.not(id: walked).order(:id).ids
    end

    def stop?
      Time.current >= @stop_at || self.class.busy?
    end

    def deletes?(retention)
      last = [retention.walked_night, retention.failed_night].compact.max
      last.present? && last.between?(@night - NIGHTS, @night) && Omni::Installation.message_cleanup_on?
    end

    def going_on?(retention)
      retention.walk_night == @night && retention.walk_months == retention.current_months && retention.walk_deletes == deletes?(retention)
    end

    def start(retention)
      retention.update!(walk_night: @night, walk_months: retention.current_months, walk_deletes: deletes?(retention),
                        walk_at: nil, walk_id: nil, walk_found: 0)
    end

    # The same for the whole night, or the walk would never end.
    def cutoff(retention)
      retention.cutoff(@night.in_time_zone(Omni::WorkingHours.default_timezone), months: retention.walk_months)
    end

    def finish(retention)
      # What was found is gone now.
      found = retention.walk_deletes ? 0 : retention.walk_found
      retention.update!(walked_night: @night, failed_night: nil, found: found, found_at: Time.current)
      if retention.walk_deletes && retention.walk_found.positive?
        Omni::AuditLog.record!(action: 'message_retention.deleted', account_id: retention.account_id, target_type: 'Account',
                               target_id: retention.account_id, metadata: { messages: retention.walk_found, months: retention.walk_months })
      end
      :done
    end

    def page(retention)
      after = [retention.walk_at, retention.walk_id] if retention.walk_id
      page = Omni::MessageCleanupPage.new(retention.account_id, cutoff(retention), after)
      return false if page.rows.empty?

      retention.walk_deletes ? delete(retention, page) : step(retention, page, page.ids.size)
      true
    end

    def step(retention, page, count, deleted: 0)
      at, id = page.last
      retention.update!(walk_at: at, walk_id: id, walk_found: retention.walk_found + count,
                        deleted_total: retention.deleted_total + deleted)
    end

    # The other services first: while the messages are here, a run that stopped half way finds the same page again.
    def delete(retention, page)
      raise Changed unless going_on?(retention.reload)

      remote(retention.account_id, page, page.ids)
      ::ActiveRecord::Base.transaction do
        retention.lock!
        # A longer time, or a switch turned off, counts at once.
        raise Changed unless going_on?(retention)

        page.lock_contacts!
        ids = page.ids
        Omni::MessageRemoval.new(retention.account_id, page, ids).call
        step(retention, page, ids.size, deleted: ids.size)
      end
      Omni::LeftFile.sweep(Omni::LeftFile.where(account_id: retention.account_id, attempts: 0))
    end

    def remote(account_id, page, ids)
      return if ids.empty?

      emptied = page.emptied_by(ids)
      SERVICES.each do |name, client_class|
        next unless Omni::HealthAggregator.service_installed?(name)

        client = client_class.constantize.new
        until_done { client.purge(account_id: account_id, conversation_ids: [], message_ids: ids) }
        until_done { client.purge(account_id: account_id, conversation_ids: emptied) } if emptied.any?
      end
    end

    def until_done(&)
      raise Unfinished unless (1..ROUNDS).any?(&)
    end
  end
end
