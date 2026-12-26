# frozen_string_literal: true

module Omni
  # A new company with what it needs to start (blueprint 3.2): settings, the Not ready reasons,
  # and its first Admin, invited or, when the owner names himself, a member at once.
  class WorkspaceCreator
    class NameTaken < StandardError; end
    class BadTimezone < StandardError; end

    NOT_READY_REASONS = ['Break', 'Lunch', 'Training', 'Follow Up', 'Technical Issue'].freeze

    Result = Struct.new(:account, :sent, keyword_init: true)

    # One lock for the whole installation, so two requests cannot take the same name.
    def self.with_free_name(name, except: nil)
      ActiveRecord::Base.transaction do
        Omni::Installation.current.lock!
        others = ::Account.where('LOWER(name) = ?', name.downcase)
        others = others.where.not(id: except.id) if except
        raise NameTaken if others.exists?

        yield
      end
    end

    def initialize(actor:, claims:, request: nil)
      @actor = actor
      @claims = claims
      @request = request
    end

    def create!(name:, timezone:, admin_name:, admin_email:)
      owner_is_admin = [@actor.email.downcase, @claims[:email].to_s.downcase].include?(admin_email)
      ensure_can_invite! unless owner_is_admin

      account = self.class.with_free_name(name) { build!(name, timezone, owner_is_admin) }
      # After the commit: a mail that fails never undoes the company.
      Result.new(account: account, sent: owner_is_admin ? nil : invite!(account, admin_email, admin_name))
    end

    private

    # Checked before anything is made: the new company itself counts for the copy link rule.
    def ensure_can_invite!
      raise Omni::InvitationError, :smtp_required if Omni::InvitationActions.copy_link_refused?(::Account.count + 1)

      missing = Omni::InvitationActions.missing_settings
      return if missing.empty?

      raise Omni::InvitationError.new(:not_configured, "Inviting is not set up on this server. Missing: #{missing.join(', ')}")
    end

    # The first Admin needs a seat too. The invitation is made after the commit and asks again: should the
    # last seat go meanwhile, the company stands without an Admin and the owner invites one later.
    def ensure_licence!
      refused = Omni::InstallationLicence.refusal(:companies) ||
                Omni::InstallationLicence.refusal(:users) { Omni::Invitation.usable.count }
      raise Omni::InvitationError, refused if refused
    end

    def build!(name, timezone, owner_is_admin)
      ensure_licence!
      account = ::Account.create!(name: name)
      setting = Omni::WorkspaceSetting.new(account: account, timezone: timezone, default_locale: 'en', supported_locales: %w[en ar])
      raise BadTimezone unless setting.save

      NOT_READY_REASONS.each.with_index(1) { |reason, i| Omni::NotReadyReason.create!(account: account, name: reason, position: i) }
      make_member!(account) if owner_is_admin
      Omni::AuditLog.record!(action: 'workspace.created', actor_user_id: @actor.id, account_id: account.id, target_type: 'Account',
                             target_id: account.id, metadata: { name: name, timezone: timezone }, request: @request)
      account
    end

    def make_member!(account)
      Omni::WorkspaceMembership.create!(account: account, user: @actor, role: 'admin')
      Omni::MemberActions.new(account: account, actor: @actor).sync_account_user!(@actor, 'admin')
    end

    def invite!(account, email, name)
      Omni::InvitationActions.new(account: account, actor: @actor, request: @request, as_owner: true)
                             .invite_admin!(email: email, name: name)
    end
  end
end
