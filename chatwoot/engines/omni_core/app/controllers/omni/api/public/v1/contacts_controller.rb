# frozen_string_literal: true

module Omni
  module Api
    module Public
      module V1
        class ContactsController < BaseController
          def index
            show_page(contacts, :contact)
          end

          def search
            limit_masked_search
            show_page(contacts.where(body.slice('email', 'phone_number').transform_values { |value| value.strip.downcase }), :contact, body)
          end

          def show
            show_record(contact)
          end

          def create
            write(:created) { service.create!(fields) }
          end

          def update
            write(:ok) { service.update!(contact, fields) }
          end

          def labels
            write(:ok) do
              unknown = body['labels'] - account.labels.where(title: body['labels']).pluck(:title)
              raise Omni::PublicApi::Error.invalid('labels', 'unknown') if unknown.any?

              service.update!(contact, tags: body['labels'])
            end
          end

          private

          # Who owns a number is hidden, but an exact search confirms it: guessing must take for ever.
          def limit_masked_search
            return unless Omni::PersonalDataMask.new(setting).personal?

            limit = Omni::PublicApi::RateLimit.count('masked_search', account.id)
            raise over_limit(limit, 'rate_limited', 'Too many searches while personal data is masked') if limit.exceeded?
          end

          def contacts
            ::Contact.where(account_id: account.id).includes(:label_taggings, :labels)
          end

          # The id of a contact that was merged leads to the one that stayed.
          def contact
            contacts.find(Omni::ContactMerge.resolve(account.id, params[:id]))
          end

          def fields
            Omni::PublicApi::Fields.check!(account.id, 'contact', body['custom_attributes'])
            body.symbolize_keys
          end

          def service
            Omni::ContactService.new(**service_context)
          end
        end
      end
    end
  end
end
