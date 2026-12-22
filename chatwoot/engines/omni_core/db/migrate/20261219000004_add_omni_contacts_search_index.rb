# frozen_string_literal: true

class AddOmniContactsSearchIndex < ActiveRecord::Migration[7.0]
  def up
    execute <<~SQL.squish
      CREATE INDEX IF NOT EXISTS idx_omni_contacts_search_trgm
      ON public.contacts
      USING gin (
        (
          coalesce(name, '') || ' ' ||
          coalesce(email, '') || ' ' ||
          coalesce(phone_number, '') || ' ' ||
          coalesce(identifier, '')
        ) gin_trgm_ops
      )
    SQL
  end

  def down
    execute 'DROP INDEX IF EXISTS public.idx_omni_contacts_search_trgm'
  end
end
