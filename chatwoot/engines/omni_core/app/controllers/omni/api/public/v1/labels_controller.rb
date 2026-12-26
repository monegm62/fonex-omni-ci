# frozen_string_literal: true

module Omni
  module Api
    module Public
      module V1
        class LabelsController < BaseController
          def index
            show_page(::Label.where(account_id: account.id), :label)
          end
        end
      end
    end
  end
end
