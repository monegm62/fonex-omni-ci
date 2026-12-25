# frozen_string_literal: true

module Omni
  # The invitation e-mail, in the workspace's language. The link is a secret: send with
  # deliver_now (Omni::InvitationActions), never from a job.
  class InvitationMailer < ::ApplicationMailer
    # The template is a whole page of its own, in the workspace's colours.
    layout false

    TEXTS = {
      'en' => {
        subject: '%<inviter>s has invited you to join %<workspace>s',
        greeting: 'Hi %<name>s,',
        body: '%<inviter>s invited you to join the %<workspace>s workspace on %<brand>s.',
        button: 'Accept Invitation',
        note: 'Note: Invitation link will expire within 24 hours',
        roles: { 'admin' => 'Admin', 'supervisor' => 'Supervisor', 'agent' => 'Agent' }
      },
      'ar' => {
        subject: '%<inviter>s دعاك للانضمام إلى %<workspace>s',
        greeting: 'مرحبًا %<name>s،',
        body: '%<inviter>s دعاك للانضمام إلى مساحة العمل %<workspace>s على %<brand>s.',
        button: 'قبول الدعوة',
        note: 'ملاحظة: تنتهي صلاحية رابط الدعوة خلال 24 ساعة',
        roles: { 'admin' => 'مدير النظام', 'supervisor' => 'مشرف', 'agent' => 'وكيل خدمة' }
      }
    }.freeze

    # ApplicationMailer only logs an SMTP refusal. The Admin must hear that the e-mail did not go out.
    rescue_from(StandardError) { |error| raise error }

    def invite
      invitation = params[:invitation]
      setting = Omni::WorkspaceSetting.find_by(account_id: invitation.account_id) || Omni::WorkspaceSetting.new
      @locale = TEXTS.key?(setting.default_locale) ? setting.default_locale : 'en'
      @branding = setting.resolved_branding
      @workspace_name = invitation.account.name
      @action_url = params[:link]
      values = { inviter: invitation.inviter.available_name, workspace: @workspace_name,
                 name: invitation.full_name, brand: @branding['product_name'] }
      texts = TEXTS.fetch(@locale)
      @texts = texts.except(:roles).transform_values { |text| format(text, values) }.merge(role: texts[:roles].fetch(invitation.role))
      send_mail_with_liquid(to: invitation.email, subject: @texts[:subject].squish)
    end

    private

    def omni_mail_account
      params[:invitation].account
    end

    def omni_credential_mail? = true

    def liquid_locals
      super.merge(texts: @texts.stringify_keys, language: @locale, brand: brand,
                  workspace: { 'name' => @workspace_name, 'initial' => @workspace_name.strip.first.to_s.upcase }, **sides)
    end

    # E-mail programs do not know "start" and "end".
    def sides
      left = '10px 0 0 10px'
      right = '0 10px 10px 0'
      return { direction: 'rtl', start: 'right', card_start: right, card_end: left } if @locale == 'ar'

      { direction: 'ltr', start: 'left', card_start: left, card_end: right }
    end

    def brand
      primary, accent = %w[primary_color accent_color].map do |key|
        color = @branding[key].to_s
        color.match?(Omni::WorkspaceSetting::HEX_COLOR_REGEX) ? color : Omni::WorkspaceSetting::DEFAULT_BRANDING[key]
      end
      { 'name' => @branding['product_name'], 'primary' => primary, 'accent' => accent, 'on_primary' => readable_on(primary) }
    end

    # White or dark text, whichever is easier to read. The same rule as readableOn in omni-web.
    def readable_on(background)
      dark = Omni::WorkspaceSetting::DEFAULT_BRANDING['primary_dark_color']
      light = luminance(background) + 0.05
      1.05 / light >= light / (luminance(dark) + 0.05) ? '#FFFFFF' : dark
    end

    def luminance(hex)
      red, green, blue = hex.scan(/\h{2}/).map do |pair|
        value = pair.hex / 255.0
        value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055)**2.4
      end
      (0.2126 * red) + (0.7152 * green) + (0.0722 * blue)
    end
  end
end
