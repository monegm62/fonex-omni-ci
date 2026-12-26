# frozen_string_literal: true

# Where "Support Center" on the home page leads. Empty: the button is not shown.
class AddSupportUrlToOmniInstallation < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.installation', :support_url, :string, limit: 500
  end
end
