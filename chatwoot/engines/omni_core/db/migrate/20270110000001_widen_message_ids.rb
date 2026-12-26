# frozen_string_literal: true

# messages.id and attachments.message_id were 32-bit. At ten million messages a day the numbers end after about
# 215 days, and then no message can be stored. Every other column that holds a message id is 64-bit already
# (message_ids_spec.rb looks at all of them). PostgreSQL writes both tables again and nobody can use them meanwhile,
# so a large table is refused unless the administrator says that the time is planned.
class WidenMessageIds < ActiveRecord::Migration[7.1]
  # Measured on a busy test server: 3 million messages in 7 minutes.
  ROWS_PER_MINUTE = 420_000
  LONGEST_MINUTES = 5
  PERMISSION = 'omni.long_migration'

  def up
    refuse_a_long_stop
    change('bigint')
  end

  # PostgreSQL refuses this by itself once a number no longer fits.
  def down
    change('integer')
  end

  private

  def change(type)
    execute('SET LOCAL statement_timeout = 0')
    # PostgreSQL changes no column that a view reads.
    view = select_value("SELECT pg_get_viewdef('analytics.messages_fts'::regclass)")
    execute('DROP VIEW analytics.messages_fts')
    execute("ALTER TABLE public.messages ALTER COLUMN id TYPE #{type}")
    execute("ALTER SEQUENCE public.messages_id_seq AS #{type}")
    execute("ALTER TABLE public.attachments ALTER COLUMN message_id TYPE #{type}")
    execute("CREATE VIEW analytics.messages_fts AS #{view}")
  end

  def refuse_a_long_stop
    minutes = (estimated_rows / ROWS_PER_MINUTE.to_f).ceil
    return if minutes <= LONGEST_MINUTES || select_value("SELECT current_setting('#{PERMISSION}', true)") == 'yes'

    raise <<~TEXT
      The table of messages is large: this change stops the product for about #{minutes} minutes, and needs free disk
      space for a second copy of the messages and attachments with their indexes. Nothing was changed.
      Plan the time. Then, as the database administrator, allow it and update again:
        ALTER DATABASE #{quote_table_name(select_value('SELECT current_database()'))} SET #{PERMISSION} = 'yes';
      Afterwards: ALTER DATABASE ... RESET #{PERMISSION};
    TEXT
  end

  # A table PostgreSQL has not looked at yet has no estimate (-1): then from its size, about 330 bytes a message.
  def estimated_rows
    select_value(<<~SQL.squish).to_i
      SELECT greatest(reltuples::bigint, pg_relation_size(oid) / 330) FROM pg_class WHERE oid = 'public.messages'::regclass
    SQL
  end
end
