# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Export and erase of one person's data on request (law 151/2020). Admin only, also while the company is
      # suspended or closed.
      class PrivacyRequestsController < BaseController
        PER_PAGE = 20
        MESSAGES = {
          'name_mismatch' => 'The name does not match',
          'already_open' => 'A request for this person is already open',
          'already_erased' => 'The data of this person was already deleted',
          'export_running' => 'An export for this person is still running',
          'erase_running' => 'The data of this person is being deleted',
          'legal_hold' => 'This contact is under a legal hold',
          'last_admin' => 'A workspace needs at least one Admin',
          'installation_owner' => 'The installation owner cannot be deleted',
          'cannot_erase_self' => 'You cannot delete yourself',
          'other_workspace' => 'This person also belongs to another workspace',
          'not_failed' => 'Only a failed request can be tried again'
        }.freeze

        before_action -> { require_role!('admin') }

        rescue_from Omni::Privacy::Refused do |e|
          render json: { error: e.code, message: MESSAGES.fetch(e.code, 'The request was refused') }, status: :unprocessable_entity
        end

        def index
          rows, more = page(requests.includes(:requested_by))
          render json: { requests: serializer.requests(rows), page: page_number, has_more: more }
        end

        def holds
          rows, more = page(Omni::PrivacyHold.where(account_id: current_workspace.id).includes(:contact, :placed_by))
          render json: { holds: serializer.holds(rows), page: page_number, has_more: more }
        end

        # What the window of a new request shows: who it is, and whether something stands in the way.
        def subject
          render json: { subject: serializer.subject(find_subject!) }
        end

        # Finds a person by name, number or address: the way in while the company's other screens are closed.
        def subjects
          render json: { subjects: Omni::Privacy::SubjectSearch.new(current_workspace).call(params[:type], params[:q]).map(&:as_json) }
        end

        def create
          raise Omni::Privacy::Refused, 'invalid_kind' unless Omni::PrivacyRequest::KINDS.include?(params[:kind].to_s)

          request_row = service.create!(find_subject!, kind: params[:kind].to_s, confirm_name: params[:confirm_name],
                                                       keep_text: ActiveModel::Type::Boolean.new.cast(params[:keep_text]) == true)
          render json: { request: serializer.requests([request_row]).first }, status: :created
        end

        def retry
          render json: { request: serializer.requests([service.try_again!(requests.find(params[:id]))]).first }
        end

        # Only for the Admin who asked, for seven days.
        def download
          row = requests.where(requested_by_user_id: current_omni_user.id).find(params[:id])
          return render json: { error: 'not_ready', message: 'The file is not available' }, status: :not_found unless row.file_ready?

          file = Omni::Privacy::DownloadBody.new(row)
          row.audit!('downloaded', actor: current_omni_user, http_request: request)
          response.headers['Content-Type'] = 'application/zip'
          response.headers['Content-Length'] = file.size.to_s
          response.headers['Content-Disposition'] = ActionDispatch::Http::ContentDisposition.format(
            disposition: 'attachment', filename: "personal-data-#{row.subject_type}-#{row.subject_id}.zip"
          )
          response.headers['Cache-Control'] = 'no-store'
          self.response_body = file
        end

        def hold
          service.hold!(current_workspace.contacts.find(params[:contact_id]))
          render json: { subject: serializer.subject(Omni::Privacy::Subject.find!(current_workspace, 'contact', params[:contact_id])) }
        end

        def release
          service.release!(current_workspace.contacts.find(params[:contact_id]))
          render json: { subject: serializer.subject(Omni::Privacy::Subject.find!(current_workspace, 'contact', params[:contact_id])) }
        end

        private

        # The other screens of a suspended or closed company are shut; this one is not.
        def resolve_active_workspace!
          id = request.headers['X-Omni-Workspace-Id'].to_i
          membership = Omni::WorkspaceMembership.active.includes(:account).find_by(user_id: @current_omni_user.id, account_id: id)
          return super if membership.nil? || membership.account.active?

          @current_workspace = membership.account
          @current_workspace_role = effective_role_in(membership)
        end

        def requests
          Omni::PrivacyRequest.for_account(current_workspace.id)
        end

        def page(scope)
          rows = scope.order(id: :desc).offset((page_number - 1) * PER_PAGE).limit(PER_PAGE + 1).to_a
          [rows.first(PER_PAGE), rows.size > PER_PAGE]
        end

        def page_number
          [params[:page].to_i, 1].max
        end

        def find_subject!
          Omni::Privacy::Subject.find!(current_workspace, params[:subject_type], params[:subject_id])
        end

        def service
          @service ||= Omni::Privacy::Requests.new(account: current_workspace, actor: current_omni_user, http_request: request)
        end

        def serializer
          @serializer ||= Omni::Privacy::Serializer.new(current_workspace, current_omni_user)
        end
      end
    end
  end
end
