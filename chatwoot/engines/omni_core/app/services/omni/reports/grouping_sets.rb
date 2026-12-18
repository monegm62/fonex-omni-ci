# frozen_string_literal: true

module Omni
  module Reports
    # Shared GROUPING SETS machinery for the reference chart aggregates
    # (work order R7 B5): one pass over the filtered rows, grouped every
    # way the cards need, partitioned back into one series per set.
    # A class using it defines DIMENSIONS (in GROUPING() order) and
    # GROUPING_SETS (series name -> dimensions of that set).
    module GroupingSets
      private

      # GROUPING() bitmask over DIMENSIONS: a set bit means that
      # dimension is not part of the grouping set that produced the row.
      def grouping_mask(set)
        self.class::DIMENSIONS.each_with_index.sum do |dim, idx|
          set.include?(dim) ? 0 : (1 << (self.class::DIMENSIONS.size - 1 - idx))
        end
      end

      def partition_rows(rows)
        grouped = self.class::GROUPING_SETS.each_with_object({}) { |(key, _set), h| h[key] = [] }
        masks = self.class::GROUPING_SETS.transform_values { |set| grouping_mask(set) }.invert
        rows.each do |row|
          key = masks[row['grouping_mask'].to_i]
          grouped[key] << row if key
        end
        grouped
      end

      def dimension_list(dims)
        self.class::DIMENSIONS.map { |dim| dims[dim] }.join(', ')
      end

      def dimension_aliases(dims)
        self.class::DIMENSIONS.map { |dim| "#{dims[dim]} AS #{dim}" }.join(",\n            ")
      end

      def grouping_sets_sql(dims)
        self.class::GROUPING_SETS.values.map do |set|
          "(#{set.map { |dim| dims[dim] }.join(', ')})"
        end.join(",\n            ")
      end

      # Bucket dimensions bind the workspace timezone once per textual
      # occurrence (SELECT list twice, GROUP BY once).
      def timezone_binds(dims, occurrences)
        count = self.class::DIMENSIONS.count { |dim| dims[dim].include?('?') }
        [@scope.timezone] * count * occurrences
      end
    end
  end
end
