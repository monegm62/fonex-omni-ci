# frozen_string_literal: true

# 20261220000003 wrote the replacement as '\1' inside an interpolating heredoc,
# so the database got the byte 0x01: "متابعة الفاتورة" became one string,
# "متابعه<0x01>فاتوره". This restores the space (the regex's first group).
#
# idx_omni_messages_fts_ar_en is deliberately not rebuilt. The Postgres text
# parser ends a word at 0x01, so the index already holds the words the fixed
# function gives, and search found them before.
# What was wrong is the text itself (LIKE and equality on
# analytics.messages_fts.normalized_content, which is computed on read).
# So this takes no lock on messages and is instant at any size.
#
# Restart the app processes afterwards (a deploy does): a session opened before
# keeps the old inlined body as the index expression and stops using the index.
class FixArabicArticleInNormalizeArabicText < ActiveRecord::Migration[7.0]
  def up
    replace_function('\1')
  end

  # Back to exactly what 20261220000003 created, byte 0x01 included.
  def down
    replace_function("\u0001")
  end

  private

  # Ruby does not re-read an interpolated value: '\1' reaches SQL as two characters.
  def replace_function(replacement)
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
          '#{replacement}',
          'g'
        );
      $$;
    SQL
  end
end
