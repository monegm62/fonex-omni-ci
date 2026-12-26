# frozen_string_literal: true

# The signed licence of the installation. licensed_at stays empty until the first valid one,
# and while it is empty nothing is refused.
class AddLicenceToOmniInstallation < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.installation', :licence_text, :text
    add_column 'omni.installation', :licence_issued_at, :datetime
    add_column 'omni.installation', :licensed_at, :datetime
    add_column 'omni.installation', :licence_failing_since, :datetime
    add_column 'omni.installation', :licence_seen_at, :datetime
    add_column 'omni.installation', :licence_state, :string, limit: 20
  end
end
