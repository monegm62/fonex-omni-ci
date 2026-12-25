# frozen_string_literal: true

module Omni
  module Reports
    # Row builders for ReferenceAdherence (R7 B6): KPI scalars, the
    # status donut distribution, Score Card, Details and Not Ready
    # breakdown rows, in the exact 04-adherence.md column order.
    module ReferenceAdherenceRows
      STATUSES = %w[within_limit warning exceeded].freeze

      private

      def build_kpis(shifts)
        return { avg_ready_min: nil, avg_not_ready_min: nil, total_shifts: 0 } if shifts.empty?

        {
          avg_ready_min: (shifts.sum { |s| s[:ready_sec] } / shifts.size / 60.0).round(1),
          avg_not_ready_min: (shifts.sum { |s| s[:not_ready_sec] } / shifts.size / 60.0).round(1),
          total_shifts: shifts.size
        }
      end

      def build_distribution(shifts)
        STATUSES.map do |status|
          count = shifts.count { |s| s[:status] == status }
          { status: status, count: count, pct: shifts.empty? ? 0.0 : (count * 100.0 / shifts.size).round(1) }
        end
      end

      def build_score_card(shifts)
        shifts.group_by { |s| s[:user_id] }.values.map { |agent_shifts| score_row(agent_shifts) }
              .sort_by { |row| row[:name].to_s }
      end

      def score_row(shifts)
        total = shifts.size
        counts = shifts.each_with_object(Hash.new(0)) { |s, h| h[s[:status]] += 1 }
        {
          user_id: shifts.first[:user_id], name: shifts.first[:name],
          pct_shifts_within_limit: pct(counts['within_limit'], total),
          pct_shifts_exceeded: pct(counts['exceeded'], total),
          shifts_worked: total,
          pct_shifts_complete: pct(shifts.count { |s| s[:complete] }, total)
        }.merge(score_averages(shifts, total))
      end

      def score_averages(shifts, total)
        not_ready_sec = shifts.sum { |s| s[:not_ready_sec] }
        logged_sec = shifts.sum { |s| s[:shift_sec] }
        {
          avg_not_ready_min: (not_ready_sec / total / 60.0).round(1),
          avg_not_ready_count: (shifts.sum { |s| s[:breaks].size }.to_f / total).round(2),
          longest_not_ready_min: (shifts.map { |s| s[:longest_not_ready_sec] }.max / 60.0).round(1),
          total_logged_hours: hours(logged_sec),
          total_available_hours: hours(shifts.sum { |s| s[:ready_sec] }),
          avg_shift_hours: hours(logged_sec / total)
        }
      end

      def detail_row(shift)
        {
          user_id: shift[:user_id], name: shift[:name], shift_date: shift[:shift_date].iso8601,
          shift_start: iso(shift[:first_start]), shift_end: iso(shift[:end_epoch]),
          total_shift_hours: hours(shift[:shift_sec]),
          total_not_ready_min: (shift[:not_ready_sec] / 60.0).round(1),
          not_ready_count: shift[:breaks].size,
          longest_not_ready_min: (shift[:longest_not_ready_sec] / 60.0).round(1),
          not_ready_adherence: shift[:status], complete: shift[:complete]
        }
      end

      def build_breaks(shifts)
        shifts.flat_map do |shift|
          shift[:breaks].sort_by { |brk| brk[:start] }.each_with_index.map do |brk, idx|
            {
              user_id: shift[:user_id], name: shift[:name], shift_date: shift[:shift_date].iso8601,
              break_start: iso(brk[:start]), break_end: iso(brk[:end]),
              break_duration_min: (brk[:duration_sec] / 60.0).round(1),
              break_number: idx + 1, break_reason: brk[:reason]
            }
          end
        end
      end

      def pct(count, total)
        total.zero? ? 0.0 : (count * 100.0 / total).round(1)
      end

      def hours(seconds)
        (seconds / 3600.0).round(2)
      end

      def iso(epoch)
        epoch.nil? ? nil : Time.at(epoch).utc.iso8601
      end
    end
  end
end
