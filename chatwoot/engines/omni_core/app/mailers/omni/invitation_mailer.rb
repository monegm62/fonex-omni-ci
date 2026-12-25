# frozen_string_literal: true

module Omni
  # The invitation e-mail, in the workspace's language. The link is a secret: send with
  # deliver_now (Omni::InvitationActions), never from a job.
  class InvitationMailer < ::ApplicationMailer
    TEXTS = {
      'en' => {
        subject: '%<inviter>s has invited you to join %<workspace>s',
        greeting: 'Hi %<name>s,',
        body: '%<inviter>s invited you to join the %<workspace>s workspace on %<brand>s.',
        button: 'Accept Invitation',
        note: 'Note: Invitation link will expire within 24 hours'
      },
      'ar' => {
        subject: '%<inviter>s دعاك للانضمام إلى %<workspace>s',
        greeting: 'مرحبًا %<name>s،',
        body: '%<inviter>s دعاك للانضمام إلى مساحة العمل %<workspace>s على %<brand>s.',
        button: 'قبول الدعوة',
        note: 'ملاحظة: تنتهي صلاحية رابط الدعوة خلال 24 ساعة'
      }
    }.freeze

    # ApplicationMailer only logs an SMTP refusal. The Admin must hear that the e-mail did not go out.
    rescue_from(StandardError) { |error| raise error }

    def invite
      invitation = params[:invitation]
      setting = Omni::WorkspaceSetting.find_by(account_id: invitation.account_id) || Omni::WorkspaceSetting.new
      @locale = TEXTS.key?(setting.default_locale) ? setting.default_locale : 'en'
      @brand = setting.resolved_branding['product_name']
      @action_url = params[:link]
      values = { inviter: invitation.inviter.available_name, workspace: invitation.account.name, name: invitation.full_name, brand: @brand }
      @texts = TEXTS.fetch(@locale).transform_values { |text| format(text, values) }
      send_mail_with_liquid(to: invitation.email, subject: @texts[:subject].squish)
    end

    private

    def liquid_locals
      super.merge(global_config: { 'BRAND_NAME' => ERB::Util.html_escape(@brand), 'BRAND_URL' => ENV.fetch('FRONTEND_URL', nil) },
                  texts: @texts.stringify_keys, direction: @locale == 'ar' ? 'rtl' : 'ltr')
    end
  end
end
