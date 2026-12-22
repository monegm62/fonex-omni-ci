# frozen_string_literal: true

# Review of phases 4-6 (H4) and CI run 50332049286: every report reads
# omni.report_metrics_dirty through its (account_id, marked_at) index. Every
# mark is an upsert that moves the indexed marked_at (never a HOT update) and
# the refresher deletes marks all day, so the table is mostly dead versions.
# The load spec showed the cost: an index scan returning 0 rows took 63-81 ms
# per report query, walking ~1M dead entries. With the default scale factor
# (20% of a table that is nearly empty) autovacuum rarely triggers on it;
# fixed thresholds keep it vacuumed and analyzed after every ~1000 changes.
class TuneAutovacuumForReportMetricsDirty < ActiveRecord::Migration[7.0]
  SETTINGS = %w[autovacuum_vacuum_scale_factor autovacuum_vacuum_threshold
                autovacuum_analyze_scale_factor autovacuum_analyze_threshold].freeze

  def up
    execute <<~SQL
      ALTER TABLE omni.report_metrics_dirty SET (
        autovacuum_vacuum_scale_factor = 0, autovacuum_vacuum_threshold = 1000,
        autovacuum_analyze_scale_factor = 0, autovacuum_analyze_threshold = 500
      )
    SQL
  end

  def down
    execute "ALTER TABLE omni.report_metrics_dirty RESET (#{SETTINGS.join(', ')})"
  end
end
