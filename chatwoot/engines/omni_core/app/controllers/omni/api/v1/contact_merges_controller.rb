# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Merging two contacts of one person. Supervisor and above, as deleting a contact is; the
      # system only suggests, and nothing happens without this request.
      class ContactMergesController < BaseController
        before_action -> { require_role!('supervisor') }
        before_action :require_switch!, except: :duplicates

        rescue_from Omni::ContactMerger::Error do |e|
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        def duplicates
          contact = find_contact!(params[:id])
          return render json: { enabled: false, duplicates: [] } unless enabled?

          found = Omni::ContactDuplicates.new(account: current_workspace).for(contact)
          others = scoped_contacts.where(id: found.keys).order(:id)
          render json: { enabled: true, duplicates: others.map { |c| { contact: summary(c), reasons: found[c.id] } } }
        end

        def reject
          contact = find_contact!(params[:id])
          other = find_contact!(params[:other_id])
          raise Omni::ContactMerger::Error, 'A contact cannot be merged with itself' if contact.id == other.id

          Omni::ContactDuplicateRejection.reject!(current_workspace.id, contact.id, other.id)
          Omni::AuditLog.record!(
            action: 'contact.duplicate_rejected', actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Contact', target_id: contact.id, metadata: { other_contact_id: other.id }, request: request
          )
          head :no_content
        end

        def preview
          keep, other = pair
          render json: {
            keep: summary(keep), other: summary(other),
            fields: Omni::ContactMergePlan.new(keep: keep, other: other).fields,
            tags: keep.label_list.to_a | other.label_list.to_a,
            blocked: keep.blocked || other.blocked,
            moving: moving(other)
          }
        end

        def create
          keep, other = pair
          merger = Omni::ContactMerger.new(account: current_workspace, user: current_omni_user, request: request)
          render json: { contact_id: merger.merge!(keep_id: keep.id, other_id: other.id).id }
        end

        private

        # The two contacts of the request, the one that stays first.
        def pair
          both = [find_contact!(params[:id]), find_contact!(params[:other_id])]
          raise Omni::ContactMerger::Error, 'A contact cannot be merged with itself' if both[0].id == both[1].id

          keep_id = params[:keep_id].to_i
          raise Omni::ContactMerger::Error, 'Choose which of the two contacts stays' unless both.map(&:id).include?(keep_id)

          both.partition { |contact| contact.id == keep_id }.flatten
        end

        def scoped_contacts
          Omni::ContactScope.new(account: current_workspace, user: current_omni_user, role: current_workspace_role)
                            .apply(current_workspace.contacts)
        end

        def find_contact!(id)
          scoped_contacts.find(id)
        end

        def summary(contact)
          { id: contact.id, name: contact.name.presence || 'Visitor', email: contact.email, phone_number: contact.phone_number }
        end

        def moving(contact)
          {
            conversations: current_workspace.conversations.where(contact_id: contact.id).count,
            tickets: Omni::Ticket.for_account(current_workspace.id).where(contact_id: contact.id).count,
            notes: contact.notes.count,
            orders: Omni::SalesOrder.where(account_id: current_workspace.id, contact_id: contact.id).count
          }
        end

        def enabled?
          Omni::WorkspaceSetting.find_by(account_id: current_workspace.id)&.contact_merge_enabled == true
        end

        def require_switch!
          return if enabled?

          # Not 403: the role is allowed, the workspace has the feature Off.
          render json: { error: 'unprocessable_entity', message: 'Merging contacts is turned off for this workspace' },
                 status: :unprocessable_entity
        end
      end
    end
  end
end
