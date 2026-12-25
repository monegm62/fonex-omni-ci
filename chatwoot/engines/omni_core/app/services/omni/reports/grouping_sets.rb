# frozen_string_literal: true

module Omni
  module Reports
    # Shared GROUPING SETS machinery for the reference chart aggregates
    # (work order R7 B5): one pass over the filtered rows, grouped every
    # way the cards need, partitioned back into one series per set.
    # A class using it defines DIMENSIONS (in GROUPING() order) and
    # GROUPING_SETS (series name -> dimensions of that set). A class may
    # compute fewer sets by overriding active_grouping_sets (Historical does,
    # per tab, review of phases 4-6 H1); the dimensions are then only the
    # ones the active sets use.
    module GroupingSets
      private

      def active_grouping_sets
        self.class::GROUPING_SETS
      end

      def grouping_dimensions
        used = active_grouping_sets.values.flatten
        self.class::DIMENSIONS.select { |dim| used.include?(dim) }
      end

      # GROUPING() bitmask over the active dimensions: a set bit means that
      # dimension is not part of the grouping set that produced the row.
      def grouping_mask(set)
        dims = grouping_dimensions
        dims.each_with_index.sum do |dim, idx|
          set.include?(dim) ? 0 : (1 << (dims.size - 1 - idx))
        end
      end

      # GROUPING() takes at least one argument; a KPI-only pass has none.
      def grouping_mask_sql(dims)
        grouping_dimensions.empty? ? '0' : "GROUPING(#{dimension_list(dims)})"
      end

      # The aliased dimension columns followed by a comma, or nothing.
      def dimension_select_sql(dims)
        grouping_dimensions.empty? ? '' : "#{dimension_aliases(dims)},"
      end

      def partition_rows(rows)
        grouped = active_grouping_sets.each_with_object({}) { |(key, _set), h| h[key] = [] }
        masks = active_grouping_sets.transform_values { |set| grouping_mask(set) }.invert
        rows.each do |row|
          key = masks[row['grouping_mask'].to_i]
          grouped[key] << row if key
        end
        grouped
      end

      def dimension_list(dims)
        grouping_dimensions.map { |dim| dims[dim] }.join(', ')
      end

      def dimension_aliases(dims)
        grouping_dimensions.map { |dim| "#{dims[dim]} AS #{dim}" }.join(",\n            ")
      end

      def grouping_sets_sql(dims)
        active_grouping_sets.values.map do |set|
          "(#{set.map { |dim| dims[dim] }.join(', ')})"
        end.join(",\n            ")
      end

      # Bucket dimensions bind the workspace timezone once per textual
      # occurrence (SELECT list twice, GROUP BY once).
      def timezone_binds(dims, occurrences)
        count = grouping_dimensions.count { |dim| dims[dim].include?('?') }
        [@scope.timezone] * count * occurrences
      end
    end
  end
end
