# frozen_string_literal: true

# Export and erase of one person's data (law 151/2020): the requests, the persons already erased and the
# contacts under a legal hold. Adds only.
class CreateOmniPrivacy < ActiveRecord::Migration[7.1]
  def up
    create_requests
    create_erased_subjects
    create_holds
  end

  def down
    %w[privacy_holds erased_subjects privacy_requests].each { |name| drop_table "omni.#{name}", if_exists: true }
  end

  private

  def create_requests
    create_table 'omni.privacy_requests' do |t|
      t.bigint :account_id, null: false
      t.string :subject_type, null: false, limit: 10
      t.bigint :subject_id, null: false
      t.string :kind, null: false, limit: 10
      t.string :status, null: false, limit: 10, default: 'pending'
      t.jsonb :options, null: false, default: {}
      t.bigint :requested_by_user_id
      # The person's numbers, addresses and names, encrypted. Needed until the last step, then emptied.
      t.text :subject_encrypted
      # The steps that are done, so that a second run does the rest only.
      t.jsonb :progress, null: false, default: {}
      # Which service did not finish, and why: { "omni-ai" => "unreachable" }
      t.jsonb :failures, null: false, default: {}
      t.integer :attempts, null: false, default: 0
      t.datetime :next_attempt_at
      t.string :lease_token, limit: 32
      t.datetime :lease_until
      # The key of the export file, encrypted. Without it the file cannot be read.
      t.text :file_key_encrypted
      t.datetime :expires_at
      t.datetime :completed_at
      t.timestamps
    end
    add_index 'omni.privacy_requests', %i[account_id id], name: 'ix_omni_privacy_requests_list'
    add_index 'omni.privacy_requests', %i[account_id subject_type subject_id], name: 'ix_omni_privacy_requests_subject'
    # One open request of a kind per person, however many people press at once.
    add_index 'omni.privacy_requests', %i[account_id subject_type subject_id kind], unique: true,
                                                                                    where: "status IN ('pending', 'running', 'waiting')",
                                                                                    name: 'ux_omni_privacy_requests_open'
    add_index 'omni.privacy_requests', :next_attempt_at, where: "status IN ('pending', 'running', 'waiting')",
                                                         name: 'ix_omni_privacy_requests_due'
    add_index 'omni.privacy_requests', :expires_at, where: 'file_key_encrypted IS NOT NULL', name: 'ix_omni_privacy_requests_files'
    add_foreign_key 'omni.privacy_requests', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.privacy_requests', 'public.users', column: :requested_by_user_id, on_delete: :nullify
  end

  # Id, date and request only: enough to repeat the erases after a backup is restored.
  def create_erased_subjects
    create_table 'omni.erased_subjects' do |t|
      t.bigint :account_id, null: false
      t.string :subject_type, null: false, limit: 10
      t.bigint :subject_id, null: false
      t.bigint :privacy_request_id, null: false
      t.datetime :erased_at, null: false
    end
    add_index 'omni.erased_subjects', %i[subject_type subject_id], unique: true, name: 'ux_omni_erased_subjects'
  end

  def create_holds
    create_table 'omni.privacy_holds' do |t|
      t.bigint :account_id, null: false
      t.bigint :contact_id, null: false
      t.bigint :placed_by_user_id
      t.datetime :created_at, null: false
    end
    add_index 'omni.privacy_holds', :contact_id, unique: true, name: 'ux_omni_privacy_holds_contact'
    add_index 'omni.privacy_holds', :account_id, name: 'ix_omni_privacy_holds_account'
    add_foreign_key 'omni.privacy_holds', 'public.accounts', column: :account_id, on_delete: :cascade
    # A held contact cannot be deleted by any path.
    add_foreign_key 'omni.privacy_holds', 'public.contacts', column: :contact_id, on_delete: :restrict
    add_foreign_key 'omni.privacy_holds', 'public.users', column: :placed_by_user_id, on_delete: :nullify
  end
end
