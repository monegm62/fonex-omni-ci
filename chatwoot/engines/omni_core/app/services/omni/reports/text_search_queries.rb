# frozen_string_literal: true

module Omni
  module Reports
    module TextSearchQueries
      private

      def from_joins_sql
        <<~SQL
          FROM public.messages m
          INNER JOIN public.conversations c ON c.id = m.conversation_id AND c.account_id = m.account_id
          LEFT JOIN public.inboxes i ON i.id = m.inbox_id AND i.account_id = m.account_id
          #{WorkgroupSql.joins_sql(account_sql: 'm.account_id', conversation_id_sql: 'm.conversation_id', team_id_sql: 'c.team_id')}
        SQL
      end

      # MATERIALIZED so PostgreSQL first resolves the FTS predicate through
      # idx_omni_messages_fts_ar_en (Bitmap Index Scan) instead of scanning
      # messages newest-first and evaluating the tsvector expression per row
      # until LIMIT is satisfied, which is far slower for sparse matches.
      # Display joins and ts_headline run only for the requested page.
      # Bind order: where binds, limit, offset, query text, query text.
      def results_sql_template(where_sql)
        <<~SQL
          WITH matched AS MATERIALIZED (
            SELECT m.id AS message_id, m.created_at
            #{from_joins_sql}
            WHERE #{where_sql}
          ),
          page AS (
            SELECT message_id, created_at FROM matched
            ORDER BY created_at DESC, message_id DESC
            LIMIT ? OFFSET ?
          )
          SELECT
            m.id AS message_id, m.conversation_id, c.display_id, i.name AS channel_name, i.channel_type AS platform,
            #{WorkgroupSql::NAME_SQL} AS workgroup_name, ct.name AS contact_name, u.name AS agent_name,
            m.message_type, m.private, m.content,
            ts_headline(
              'simple', m.content,
              plainto_tsquery('simple', analytics.normalize_arabic_text(?)) || plainto_tsquery('english', ?),
              'MaxFragments=2, MaxWords=25, MinWords=5, StartSel=<<, StopSel=>>'
            ) AS snippet, m.created_at
          FROM page
          INNER JOIN public.messages m ON m.id = page.message_id
          INNER JOIN public.conversations c ON c.id = m.conversation_id AND c.account_id = m.account_id
          LEFT JOIN public.inboxes i ON i.id = m.inbox_id AND i.account_id = m.account_id
          #{WorkgroupSql.joins_sql(account_sql: 'm.account_id', conversation_id_sql: 'm.conversation_id', team_id_sql: 'c.team_id')}
          LEFT JOIN public.contacts ct ON ct.id = c.contact_id AND ct.account_id = m.account_id
          LEFT JOIN public.users u ON u.id = c.assignee_id
          ORDER BY page.created_at DESC, page.message_id DESC
        SQL
      end

      def serialize_row(row)
        {
          message_id: row['message_id'].to_i, conversation_id: row['conversation_id'].to_i,
          session_id: row['display_id'].to_i, channel_name: row['channel_name'], platform: row['platform'],
          workgroup_name: row['workgroup_name'], contact_name: row['contact_name'], agent_name: row['agent_name'],
          message_type: row['message_type'].to_i == 1 ? 'outgoing' : 'incoming',
          private: row['private'] == true, content: row['content'], snippet: row['snippet'], created_at: row['created_at']
        }
      end
    end
  end
end
