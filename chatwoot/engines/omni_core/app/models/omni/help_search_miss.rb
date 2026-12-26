# frozen_string_literal: true

module Omni
  # A search that found nothing: what the help centre still has to write about.
  class HelpSearchMiss < ApplicationRecord
    self.table_name = 'omni.help_search_misses'

    KEY = 'omni:help:misses'
    # A visitor may type their own address or number: neither is kept.
    PERSONAL = /\S+@\S+|\p{Nd}[\p{Nd} ()+-]{4,}\p{Nd}/

    # Counted in Redis: a public search never writes to the database.
    def self.record(account_id, source, query)
      clean = query.to_s.delete("\u0000").gsub(PERSONAL, '#').squish.downcase.first(100)
      return if clean.length < 2

      Redis::Alfred.with { |conn| conn.hincrby(KEY, [account_id, source, clean].to_json, 1) }
    end

    def self.flush!
      counts = Redis::Alfred.with { |conn| conn.multi { |tx| [tx.hgetall(KEY), tx.del(KEY)] } }.first
      counts.each_slice(500) { |batch| add(batch) }
    end

    def self.add(batch)
      now = Time.current
      rows = batch.map do |field, hits|
        account_id, source, query = JSON.parse(field)
        { account_id: account_id, source: source, query: query, hits: hits.to_i, last_at: now }
      end
      # A workspace deleted in the meantime would fail the whole batch.
      living = ::Account.where(id: rows.pluck(:account_id)).ids.to_set
      rows.select! { |row| living.include?(row[:account_id]) }
      return if rows.empty?

      upsert_all(rows, unique_by: 'idx_omni_help_misses_query',
                       on_duplicate: Arel.sql('hits = help_search_misses.hits + excluded.hits, last_at = excluded.last_at'))
    end
    private_class_method :add
  end
end
