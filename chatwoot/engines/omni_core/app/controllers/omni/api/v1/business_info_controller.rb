# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Phase 11 P11.3: Organization -> Business Info & workspace working hours.
      # Admin-only writes (all audited without secrets); logo upload verifies
      # magic bytes (PNG/JPEG <= 2 MB) and rejects SVG/HTML/spoofed files.
      class BusinessInfoController < BaseController
        MAX_LOGO_BYTES = 2 * 1024 * 1024
        PNG_MAGIC = "\x89PNG\r\n\x1a\n".b.freeze
        JPEG_MAGIC = "\xFF\xD8\xFF".b.freeze

        before_action :require_workspace!
        before_action -> { require_role!('admin') }, only: %i[show update upload_logo]

        rescue_from Omni::WorkingHours::ValidationError do |e|
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        def show
          render json: serialize_business_info(find_or_init_setting)
        end

        def update
          setting = find_or_init_setting
          updated_fields = []
          updated_fields << 'business_profile' if apply_business_profile!(setting)
          updated_fields << 'work_availability' if apply_work_availability!(setting)
          setting.save!

          audit!('workspace.business_info_updated', setting, updated_fields: updated_fields)
          render json: serialize_business_info(setting)
        end

        def upload_logo
          file = params[:file]
          return render_invalid('A PNG or JPEG logo file is required') unless file.respond_to?(:read)

          bytes = read_logo_bytes(file)
          return render_invalid('Logo must be 2 MB or smaller') if bytes.bytesize > MAX_LOGO_BYTES

          content_type = detect_image_type(bytes)
          return render_invalid('Only PNG and JPEG images are allowed') unless content_type

          setting = find_or_init_setting
          attach_logo!(setting, bytes, content_type)
          setting.save!
          audit!('workspace.business_logo_updated', setting, content_type: content_type, byte_size: bytes.bytesize)
          render json: { logo_url: logo_url_path, content_type: content_type, byte_size: bytes.bytesize }
        end

        def logo
          setting = Omni::WorkspaceSetting.find_by(account_id: current_workspace.id)
          return head(:not_found) unless setting&.business_logo&.attached?

          blob = setting.business_logo.blob
          response.set_header('X-Content-Type-Options', 'nosniff')
          send_data blob.download, type: blob.content_type, disposition: 'inline', filename: blob.filename.to_s
        end

        private

        def require_workspace!
          return if current_workspace

          render json: { error: 'forbidden', message: 'Access to requested workspace denied' }, status: :forbidden
        end

        def find_or_init_setting
          Omni::WorkspaceSetting.find_or_initialize_by(account_id: current_workspace.id)
        end

        def apply_business_profile!(setting)
          return false unless params[:business_profile].is_a?(ActionController::Parameters) || params[:business_profile].is_a?(Hash)

          raw = params[:business_profile].respond_to?(:to_unsafe_h) ? params[:business_profile].to_unsafe_h : params[:business_profile]
          clean = raw.stringify_keys.slice(*Omni::WorkspaceBusinessInfoConcern::BUSINESS_PROFILE_KEYS)
                     .transform_values { |v| v.to_s.strip.presence }
          setting.business_profile = setting.resolved_business_profile.merge(clean)
          true
        end

        def apply_work_availability!(setting)
          return false unless params.key?(:work_availability)

          raw = params[:work_availability]
          payload = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
          setting.work_availability = raw.nil? ? nil : Omni::WorkingHours.validate_and_normalize!(payload)
          true
        end

        def read_logo_bytes(file)
          file.rewind if file.respond_to?(:rewind)
          file.read(MAX_LOGO_BYTES + 1).to_s.b
        end

        def detect_image_type(bytes)
          return 'image/png' if bytes.start_with?(PNG_MAGIC)
          return 'image/jpeg' if bytes.start_with?(JPEG_MAGIC)

          nil
        end

        def attach_logo!(setting, bytes, content_type)
          ext = content_type == 'image/png' ? 'png' : 'jpg'
          setting.business_logo.attach(
            io: StringIO.new(bytes),
            filename: "workspace-logo-#{current_workspace.id}.#{ext}",
            content_type: content_type
          )
          setting.branding = (setting.branding || {}).merge('workspace_logo_url' => logo_url_path)
        end

        def logo_url_path
          '/api/omni/v1/business-info/logo'
        end

        def serialize_business_info(setting)
          profile = setting.resolved_business_profile.merge('contact_email' => current_omni_user&.email)
          {
            workspace_id: current_workspace.id,
            timezone: setting.timezone.presence || 'UTC',
            business_profile: profile,
            logo_url: setting.business_logo.attached? ? logo_url_path : setting.resolved_branding['workspace_logo_url'],
            work_availability: setting.resolved_work_availability
          }
        end

        def audit!(action, setting, metadata)
          Omni::AuditLog.record!(
            action: action, actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Omni::WorkspaceSetting', target_id: setting.id, metadata: metadata, request: request
          )
        end

        def render_invalid(message)
          render json: { error: 'unprocessable_entity', message: message }, status: :unprocessable_entity
        end
      end
    end
  end
end
