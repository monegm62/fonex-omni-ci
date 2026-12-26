# frozen_string_literal: true

# licence_suspected_at: a clock that jumped far ahead, until a check on a later day agrees.
# licence_limits: the limits of the last licence that could be read.
class AddLicenceClockAndLimitsToOmniInstallation < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.installation', :licence_suspected_at, :datetime
    add_column 'omni.installation', :licence_limits, :jsonb
  end
end
