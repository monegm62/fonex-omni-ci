# frozen_string_literal: true

module Omni
  # The company that deploy/acceptance-check.sh works in: made for one check, with one Admin who can sign in, and
  # removed after it. It has no channel that reaches anybody, and its address ends in .invalid, so no mail leaves.
  # What stays are rows of the audit log, which nobody can delete.
  class AcceptanceCompany
    class Refused < StandardError; end

    NAME = 'Fonex Omni check'
    EMAIL = 'acceptance-check@fonex.invalid'
    # Only this class writes it. A company is removed by its mark, never by its name.
    MARK = 'omni_acceptance_check'
    LOCK = 'omni:acceptance_check'
    # Seconds that one of open and close waits for the other.
    WAIT = 300

    # check: the script's own number of this check, the same for open and close.
    def initialize(check: nil, keycloak: Omni::KeycloakAdminClient.new)
      @check = check.presence
      @keycloak = keycloak
    end

    # The company, the sign-in and the state of every service, for the script.
    def open!
      missing = Omni::KeycloakAdminClient.missing_settings
      raise Refused, "Set #{missing.join(', ')} first (keycloak-invitations.sh)." if missing.any?

      alone do
        raise Refused, 'This check has ended already.' if @check && ::Redis::Alfred.exists?(ended_key)

        make!
      end
    end

    # Safe to run again. The account goes first: nobody can sign in while the rest is removed.
    # Ctrl-C ends the script but not an open that still runs in the container. That one comes after us and makes nothing,
    # or before us and we wait for it.
    def close!
      alone do
        ::Redis::Alfred.set(ended_key, '1', ex: 1.day.to_i) if @check
        remove!
      end
    end

    private

    def ended_key = "omni:acceptance:ended:#{@check}"

    def alone
      connection = ActiveRecord::Base.connection
      key = connection.select_value("SELECT hashtextextended('#{LOCK}', 0)")
      give_up = Process.clock_gettime(Process::CLOCK_MONOTONIC) + WAIT
      until connection.get_advisory_lock(key)
        raise Refused, 'Another check is still at work.' if Process.clock_gettime(Process::CLOCK_MONOTONIC) > give_up

        sleep 0.1
      end
      begin
        yield
      ensure
        connection.release_advisory_lock(key)
      end
    end

    def make!
      remove!
      user = Omni::UserProvisioner.find_or_create!(email: EMAIL, name: 'Acceptance Check')
      account = create_company!(user)
      password = "Omni-#{SecureRandom.alphanumeric(24)}9a"
      @keycloak.create_account!(email: EMAIL, name: 'Acceptance Check', password: password, email_verified: true)
      { company: account.id, email: EMAIL, password: password, services: services }
    rescue Omni::InvitationError, Omni::KeycloakAdminClient::Error => e
      sweep
      raise Refused, e.message
    end

    def remove!
      found = @keycloak.find_by_email(EMAIL)
      @keycloak.delete_account!(found.id) if found
      sweep
    end

    # One transaction, so there is never a check company without its mark.
    def create_company!(user)
      ActiveRecord::Base.transaction do
        account = Omni::WorkspaceCreator.new(actor: user, claims: {}).create!(
          name: NAME, timezone: Omni::WorkingHours.default_timezone, admin_name: user.name, admin_email: EMAIL
        ).account
        account.update!(internal_attributes: account.internal_attributes.merge(MARK => true))
        account
      end
    rescue Omni::WorkspaceCreator::NameTaken
      raise Refused, "A company is called \"#{NAME}\" already. Give it another name."
    end

    def sweep
      user = ::User.find_by(email: EMAIL)
      ::Account.where('internal_attributes ->> ? IS NOT NULL', MARK).find_each do |account|
        people = Omni::WorkspaceMembership.where(account_id: account.id).pluck(:user_id) | account.account_users.pluck(:user_id)
        raise Refused, "The check company #{account.id} has people in it. Nothing was removed." if (people - [user&.id]).any?

        # Without its callback: a job for this person's things would run after the person is gone.
        ::AccountUser.where(account_id: account.id).delete_all
        # Conversations, contacts and channels first, then the company.
        ::DeleteObjectJob.perform_now(account)
        Omni::CompanyStatus.forget_cache(account.id)
      end
      user&.destroy!
    end

    def services
      Omni::HealthAggregator.new.call(detailed: true, bypass_cache: true)[:services].map { |service| service.slice(:name, :status) }
    end
  end
end
