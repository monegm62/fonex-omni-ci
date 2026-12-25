# frozen_string_literal: true

# An erased contact keeps its row for the reports. A job that read the contact before the erase may still save
# a name, a number or a picture's address on it: the database keeps the erased row as it is.
class KeepErasedContactsErased < ActiveRecord::Migration[7.1]
  def up
    execute <<~SQL
      CREATE OR REPLACE FUNCTION omni.keep_erased_contact() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        RETURN OLD;
      END
      $fn$;
    SQL
    execute 'DROP TRIGGER IF EXISTS trg_omni_keep_erased_contact ON public.contacts'
    execute <<~SQL
      CREATE TRIGGER trg_omni_keep_erased_contact BEFORE UPDATE ON public.contacts
      FOR EACH ROW WHEN (OLD.additional_attributes ? 'erased_at')
      EXECUTE FUNCTION omni.keep_erased_contact()
    SQL
  end

  def down
    execute 'DROP TRIGGER IF EXISTS trg_omni_keep_erased_contact ON public.contacts'
    execute 'DROP FUNCTION IF EXISTS omni.keep_erased_contact()'
  end
end
