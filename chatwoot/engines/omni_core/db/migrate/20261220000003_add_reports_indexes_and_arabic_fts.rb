# frozen_string_literal: true

class AddReportsIndexesAndArabicFts < ActiveRecord::Migration[7.0]
  disable_ddl_transaction!

  def up
    execute 'CREATE SCHEMA IF NOT EXISTS analytics;'

    # Strip Arabic diacritics/tatweel, normalize Alef/Teh-Marbuta/Yeh, and strip leading definite article "ال"
    # so "فاتورة" matches "الفَاتُورَة" on both index and query sides.
    execute <<~SQL
      CREATE OR REPLACE FUNCTION analytics.normalize_arabic_text(input text)
      RETURNS text
      LANGUAGE sql
      IMMUTABLE
      PARALLEL SAFE
      AS $$
        SELECT regexp_replace(
          lower(
            translate(
              regexp_replace(
                coalesce(input, ''),
                '[\u064B-\u065F\u0670\u0640]',
                '',
                'g'
              ),
              'أإآٱىةؤئ',
              'اااايهوي'
            )
          ),
          '(^|[[:space:]])ال',
          '\1',
          'g'
        );
      $$;
    SQL

    # Drop any leftover INVALID concurrent index before recreating cleanly.
    execute <<~SQL
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1
          FROM pg_class c
          INNER JOIN pg_namespace n ON n.oid = c.relnamespace
          INNER JOIN pg_index i ON i.indexrelid = c.oid
          WHERE n.nspname = 'public'
            AND c.relname = 'idx_omni_messages_fts_ar_en'
            AND NOT i.indisvalid
        ) THEN
          DROP INDEX public.idx_omni_messages_fts_ar_en;
        END IF;
      END $$;
    SQL

    execute <<~SQL.squish
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_omni_messages_fts_ar_en
      ON public.messages
      USING GIN (
        (
          to_tsvector('simple', analytics.normalize_arabic_text(coalesce(content, ''))) ||
          to_tsvector('english', coalesce(content, ''))
        )
      )
      WHERE content IS NOT NULL AND content <> '';
    SQL

    execute <<~SQL.squish
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_omni_queue_entries_acct_conv_latest
      ON omni.queue_entries (account_id, conversation_id, enqueued_at DESC, id DESC);
    SQL

    execute <<~SQL.squish
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_omni_conversations_acct_created_at
      ON public.conversations (account_id, created_at);
    SQL

    execute <<~SQL.squish
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_omni_csat_acct_created_at
      ON public.csat_survey_responses (account_id, created_at);
    SQL
  end

  def down
    execute 'DROP INDEX CONCURRENTLY IF EXISTS public.idx_omni_csat_acct_created_at;'
    execute 'DROP INDEX CONCURRENTLY IF EXISTS public.idx_omni_conversations_acct_created_at;'
    execute 'DROP INDEX CONCURRENTLY IF EXISTS omni.idx_omni_queue_entries_acct_conv_latest;'
    execute 'DROP INDEX CONCURRENTLY IF EXISTS public.idx_omni_messages_fts_ar_en;'
    execute 'DROP FUNCTION IF EXISTS analytics.normalize_arabic_text(text);'
  end
end
