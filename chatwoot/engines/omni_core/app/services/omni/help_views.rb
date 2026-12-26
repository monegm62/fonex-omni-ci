# frozen_string_literal: true

module Omni
  # Article views are counted in Redis and written to the database once a minute, never one update per view.
  module HelpViews
    KEY = 'omni:help:views'

    class << self
      def bump(article_id)
        Redis::Alfred.with { |conn| conn.hincrby(KEY, article_id.to_i, 1) }
      end

      # shortcut: what was read out is lost if the write then fails; keep a pending key if views ever carry money.
      def flush!
        counts = Redis::Alfred.with { |conn| conn.multi { |tx| [tx.hgetall(KEY), tx.del(KEY)] } }.first
        counts.each_slice(500) { |batch| add(batch) }
        counts.size
      end

      private

      # Only an article a customer can read is counted, so a made-up id changes nothing.
      def add(batch)
        values = batch.map { |id, count| "(#{Integer(id)}, #{Integer(count)})" }.join(',')
        Omni::HelpArticle.connection.execute(<<~SQL.squish)
          UPDATE omni.help_articles AS a SET views = a.views + v.count FROM (VALUES #{values}) AS v(id, count)
          WHERE a.id = v.id AND a.status = 'published' AND a.audience = 'public'
        SQL
      end
    end
  end
end
