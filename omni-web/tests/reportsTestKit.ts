/**
 * Shared fixtures for the reports test suites: filter-pill helpers and
 * the mocked report API (every dashboard endpoint with clearly fake data).
 */
import { vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useAuthStore } from '@/stores/auth.store';

export type User = ReturnType<typeof userEvent.setup>;

/** R7 C1 filter pill: open popover, tick one value, Apply. */
export async function pickPillOption(user: User, testId: string, value: string): Promise<void> {
  await user.click(screen.getByTestId(testId));
  await user.click(screen.getByTestId(`${testId}-option-${value}`));
  await user.click(screen.getByTestId(`${testId}-apply`));
}

/** R7 C1 Day Hour pill: "between" range inputs + Apply. */
export async function setDayHour(user: User, testId: string, low: string, high: string): Promise<void> {
  await user.click(screen.getByTestId(testId));
  await user.type(screen.getByTestId(`${testId}-from`), low);
  await user.type(screen.getByTestId(`${testId}-to`), high);
  await user.click(screen.getByTestId(`${testId}-apply`));
}

/** R7 C1 text pill: type in popover + Apply. */
export async function typeTextPill(user: User, testId: string, value: string): Promise<void> {
  await user.click(screen.getByTestId(testId));
  await user.type(screen.getByTestId(`${testId}-input`), value);
  await user.click(screen.getByTestId(`${testId}-apply`));
}

export const mockCatalog = {
  dashboards: [],
  options: {
    timezone: 'Africa/Cairo',
    restricted_scope: false,
    sales_api_key_prefix: 'omni_sk_abcd12',
    workgroups: [{ id: 1, name: 'Billing Desk' }],
    channels: [{ id: 10, name: 'Main Webchat', platform: 'Channel::WebWidget' }],
    platforms: ['Channel::WebWidget'],
    agents: [{ id: 2, name: 'Nadia Agent', email: 'nadia@demo.local' }],
    labels: [{ id: 1, title: 'vip_order', color: '#0C646E' }],
    dissatisfaction_reasons: ['Slow response'],
    sales_types: ['confirmed_sale'],
    sales_root_causes: ['price'],
    sales_lead_scores: ['80'],
  },
};

export function setupMockApi() {
  const api = useAuthStore.getState().api;
  vi.spyOn(api, 'getReportsCatalog').mockResolvedValue(mockCatalog);
  vi.spyOn(api, 'listWorkspaces').mockResolvedValue({ workspaces: [] });
  vi.spyOn(api, 'getHomeReportsSummary').mockResolvedValue({
    timezone: 'Africa/Cairo',
    last_24h: { count: 142, prev_count: 100, delta_pct: 42.0 },
    this_week: { count: 890, prev_count: 750, delta_pct: 18.7 },
  });
  vi.spyOn(api, 'listChannels').mockResolvedValue({
    channels: [],
    limits: {},
  } as never);
  vi.spyOn(api, 'getLivePerformanceReport').mockResolvedValue({
    tab: 'overall',
    date: '2026-12-16',
    timezone: 'Africa/Cairo',
    notice: 'Today only (Midnight to Current Time, Africa/Cairo)',
    kpis: {
      total_conversations: 256,
      routed_conversations: 210,
      handled_conversations: 195,
      abandoned_conversations: 12,
      misses_count: 4,
      misses_impacted_count: 3,
      transfers_count: 9,
      manual_joined_count: 6,
      avg_first_response_sec: 34.5,
      avg_resolution_sec: 280.0,
      avg_wait_sec: 22.0,
      operational_routed_conversations: 180,
      avg_operational_wait_sec: 18.0,
    },
    series: [{ hour: 10, label: '10:00', total: 40, routed: 35, handled: 30, abandoned: 2 }],
    by_channel: [
      {
        id: 10, name: 'Main Webchat', total: 256, routed: 210, handled: 195, abandoned: 12,
        resolved: 190, resolution_rate_pct: 74.2, avg_wait_sec: 22.0,
        avg_operational_wait_sec: 18.0, avg_first_response_sec: 34.5,
        avg_resolution_sec: 280.0, avg_handle_time_sec: 240.0,
      },
    ],
    by_platform: [
      {
        id: null, name: 'Channel::WebWidget', total: 256, routed: 210, handled: 195,
        abandoned: 12, resolved: 190, resolution_rate_pct: 74.2, avg_wait_sec: 22.0,
        avg_operational_wait_sec: 18.0, avg_first_response_sec: 34.5,
        avg_resolution_sec: 280.0, avg_handle_time_sec: 240.0,
      },
    ],
    by_workgroup: [
      {
        id: 1, name: 'Billing Desk', total: 256, routed: 210, handled: 195, abandoned: 12,
        resolved: 190, resolution_rate_pct: 74.2, avg_wait_sec: 22.0,
        avg_operational_wait_sec: 18.0, avg_first_response_sec: 34.5,
        avg_resolution_sec: 280.0, avg_handle_time_sec: 240.0,
      },
    ],
    by_day_hour: [
      {
        hour: 10, total: 40, routed: 35, resolved: 30, abandoned: 2, avg_wait_sec: 22.0,
        avg_operational_wait_sec: 18.0, avg_first_response_sec: 34.5, avg_handle_time_sec: 240.0,
      },
    ],
    by_agent: [
      {
        id: 2, name: 'Nadia Agent', total: 195, routed: 195, handled: 195, abandoned: 0,
        resolved: 190, resolution_rate_pct: 97.4, avg_wait_sec: 22.0,
        avg_operational_wait_sec: 18.0, avg_first_response_sec: 34.5,
        avg_resolution_sec: 280.0, avg_handle_time_sec: 240.0,
        missed_count: 4, transferred_count: 9, avg_csat: 4.5,
      },
    ],
    handled_rows: [
      {
        conversation_id: 101, session_id: 501, channel_name: 'Main Webchat',
        platform: 'Channel::WebWidget', workgroup_name: 'Billing Desk',
        agent_name: 'Nadia Agent', enqueued_at: '2026-12-16T08:00:00Z',
        assigned_at: '2026-12-16T08:01:00Z', resolved_at: '2026-12-16T08:10:00Z',
        created_at: '2026-12-16T08:00:00Z', agent_frt_sec: 30, wh_queued: true,
        wait_sec: 60, first_response_sec: 90, handle_time_sec: 540, snooze_sec: 0,
      },
    ],
    handled_pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
    rows: [
      {
        conversation_id: 101,
        session_id: 501,
        contact_name: 'Tariq Visitor',
        channel_name: 'Main Webchat',
        platform: 'Channel::WebWidget',
        workgroup_name: 'Billing Desk',
        agent_name: 'Nadia Agent',
        status: 1,
        first_response_sec: 25,
        resolution_time_sec: 190,
      },
    ],
    pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
  });
  vi.spyOn(api, 'getHistoricalPerformanceReport').mockResolvedValue({
    tab: 'overall',
    from: '2026-12-01',
    to: '2026-12-16',
    granularity: 'day',
    timezone: 'Africa/Cairo',
    kpis: {
      total_conversations: 1200,
      routed_conversations: 1000,
      handled_conversations: 970,
      operational_routed_conversations: 900,
      resolved_conversations: 1080,
      abandoned_conversations: 30,
      resolution_rate_pct: 90.0,
      avg_first_response_sec: 41.2,
      avg_resolution_sec: 310.0,
      avg_wait_sec: 18.5,
      avg_operational_wait_sec: 15.0,
      misses_count: 7,
      misses_impacted_count: 5,
      transfers_count: 3,
      manual_joined_count: 2,
    },
    trend: [{ bucket: '2026-12-15', total: 120, routed: 100, resolved: 110, abandoned: 3 }],
    trends: {
      daily: [{ bucket: '2026-12-15', total: 120, routed: 100, resolved: 110, abandoned: 3 }],
      weekly: [{ bucket: '2026-12-14', total: 700, routed: 600, resolved: 640, abandoned: 20 }],
      monthly: [{ bucket: '2026-12-01', total: 1200, routed: 1000, resolved: 1080, abandoned: 30 }],
    },
    abandoned_trends: {
      daily: [{ bucket: '2026-12-15', abandoned: 3 }],
      weekly: [{ bucket: '2026-12-14', abandoned: 20 }],
      monthly: [{ bucket: '2026-12-01', abandoned: 30 }],
    },
    by_channel: [
      {
        id: 10,
        name: 'Main Webchat',
        total: 1200,
        routed: 1000,
        handled: 970,
        abandoned: 30,
        resolved: 1080,
        resolution_rate_pct: 90.0,
        avg_wait_sec: 18.5,
        avg_operational_wait_sec: 15.0,
        avg_first_response_sec: 41.2,
        avg_resolution_sec: 310.0,
        avg_handle_time_sec: 240.0,
      },
    ],
    by_workgroup: [
      {
        id: 1,
        name: 'Billing Desk',
        total: 1200,
        routed: 1000,
        handled: 970,
        abandoned: 30,
        resolved: 1080,
        resolution_rate_pct: 90.0,
        avg_wait_sec: 18.5,
        avg_operational_wait_sec: 15.0,
        avg_first_response_sec: 41.2,
        avg_resolution_sec: 310.0,
        avg_handle_time_sec: 240.0,
      },
    ],
    by_agent: [
      {
        id: 2, name: 'Nadia Agent', total: 970, routed: 970, handled: 970, abandoned: 0,
        resolved: 950, resolution_rate_pct: 97.9, avg_wait_sec: 18.5,
        avg_operational_wait_sec: 15.0, avg_first_response_sec: 41.2,
        avg_resolution_sec: 310.0, avg_handle_time_sec: 240.0,
        missed_count: 7, transferred_count: 3, avg_csat: 4.25,
      },
    ],
    by_platform: [
      {
        id: null,
        name: 'Channel::WebWidget',
        total: 1200,
        routed: 1000,
        handled: 970,
        abandoned: 30,
        resolved: 1080,
        resolution_rate_pct: 90.0,
        avg_wait_sec: 18.5,
        avg_operational_wait_sec: 15.0,
        avg_first_response_sec: 41.2,
        avg_resolution_sec: 310.0,
        avg_handle_time_sec: 240.0,
      },
    ],
    rows: [
      {
        conversation_id: 201, session_id: 601, channel_name: 'Main Webchat',
        platform: 'Channel::WebWidget', workgroup_name: 'Billing Desk',
        agent_name: 'Nadia Agent', created_at: '2026-12-15T08:00:00Z',
        assigned_at: '2026-12-15T08:01:00Z', routing_path_agents: 'Nadia Agent',
        assign_count: 1, missed_routing_path_agents: 'Nadia Agent', misses_count: 1,
        occurred_at: '2026-12-15T08:02:00Z',
      },
    ],
    pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
    handled_rows: [
      {
        conversation_id: 201, session_id: 601, channel_name: 'Main Webchat',
        platform: 'Channel::WebWidget', workgroup_name: 'Billing Desk',
        agent_name: 'Nadia Agent', created_at: '2026-12-15T08:00:00Z',
        enqueued_at: '2026-12-15T08:00:00Z', assigned_at: '2026-12-15T08:01:00Z',
        resolved_at: '2026-12-15T08:10:00Z', agent_frt_sec: 30, wh_queued: true,
        wait_sec: 60, first_response_sec: 90, handle_time_sec: 540, snooze_sec: 0,
        csat_score: 5,
      },
    ],
    handled_pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
    by_day_hour: [
      {
        hour: 10,
        total: 120,
        routed: 100,
        resolved: 110,
        abandoned: 3,
        avg_wait_sec: 18.5,
        avg_operational_wait_sec: 15.0,
        avg_first_response_sec: 41.2,
        avg_handle_time_sec: 240.0,
      },
    ],
    metrics_monthly: [
      {
        bucket: '2026-12-01',
        total: 1080,
        avg_wait_sec: 18.5,
        avg_operational_wait_sec: 15.0,
        avg_first_response_sec: 41.2,
        avg_handle_time_sec: 240.0,
      },
    ],
  });
  vi.spyOn(api, 'getCsatReport').mockResolvedValue({
    tab: 'overall',
    from: '2026-12-01',
    to: '2026-12-16',
    timezone: 'Africa/Cairo',
    kpis: {
      csat_score_pct: 92.5,
      avg_rating: 4.6,
      total_responses: 40,
      surveys_sent: 80,
      response_rate_pct: 50.0,
    },
    distribution: [
      { rating: 1, count: 1 },
      { rating: 5, count: 30 },
    ],
    trend: [{ bucket: '2026-12-15', total: 10, csat_score_pct: 90.0, avg_rating: 4.5 }],
    trends: {
      daily: [{ bucket: '2026-12-15', total: 10, csat_score_pct: 90.0, avg_rating: 4.5 }],
      weekly: [{ bucket: '2026-12-14', total: 25, csat_score_pct: 92.0, avg_rating: 4.6 }],
      monthly: [{ bucket: '2026-12-01', total: 40, csat_score_pct: 92.5, avg_rating: 4.6 }],
    },
    by_platform: [
      { name: 'Channel::WebWidget', total: 40, csats: 37, dsats: 3, csat_score_pct: 92.5 },
    ],
    by_channel: [{ name: 'Main Webchat', total: 40, csats: 37, dsats: 3, csat_score_pct: 92.5 }],
    by_agent: [{ name: 'Nadia Agent', total: 40, csats: 37, dsats: 3, csat_score_pct: 92.5 }],
    dissatisfaction_reasons: [{ reason: 'Slow response', count: 3 }],
    responses: [
      {
        id: 1,
        conversation_id: 101,
        session_id: 501,
        contact_name: 'Tariq Visitor',
        agent_name: 'Nadia Agent',
        channel_name: 'Main Webchat',
        platform: 'Channel::WebWidget',
        workgroup_name: 'Billing Desk',
        rating: 5,
        dissatisfaction_reason: null,
        feedback_message: 'Great support',
        sent_at: '2026-12-16T08:55:00Z',
        created_at: '2026-12-16T09:00:00Z',
      },
    ],
    pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
  });
  vi.spyOn(api, 'getAgentsAdherenceReport').mockResolvedValue({
    tab: 'schedule_adherence',
    from: '2026-12-10',
    to: '2026-12-16',
    timezone: 'Africa/Cairo',
    kpis: {
      total_agents: 2,
      scheduled_agents: 1,
      unscheduled_agents: 1,
      avg_adherence_pct: 94.0,
      avg_conformance_pct: 98.5,
      total_late_logins: 1,
      total_early_logouts: 0,
      total_break_overuse_min: 10,
    },
    agents: [
      {
        user_id: 2,
        name: 'Nadia Agent',
        email: 'nadia@demo.local',
        shift_status: 'scheduled',
        shift_name: 'Night Shift',
        scheduled_min: 480,
        ready_min: 451,
        adherence_pct: 94.0,
        conformance_pct: 98.5,
        late_login_min: 5,
        late_login_count: 1,
        early_logout_min: 0,
        early_logout_count: 0,
        break_min: 40,
        break_overuse_min: 10,
      },
      {
        user_id: 3,
        name: 'Samir Unscheduled',
        email: 'samir@demo.local',
        shift_status: 'no_shift',
        shift_name: null,
        scheduled_min: 0,
        ready_min: 0,
        adherence_pct: null,
        conformance_pct: null,
        late_login_min: 0,
        late_login_count: 0,
        early_logout_min: 0,
        early_logout_count: 0,
        break_min: 0,
        break_overuse_min: 0,
      },
    ],
    reference: {
      thresholds: { warning_min: 45, exceeded_min: 60 },
      kpis: { avg_ready_min: 424.7, avg_not_ready_min: 55.3, total_shifts: 3 },
      status_distribution: [
        { status: 'within_limit', count: 1, pct: 33.3 },
        { status: 'warning', count: 1, pct: 33.3 },
        { status: 'exceeded', count: 1, pct: 33.3 },
      ],
      score_card: [
        {
          user_id: 2,
          name: 'Nadia Agent',
          pct_shifts_within_limit: 100.0,
          pct_shifts_exceeded: 0.0,
          avg_not_ready_min: 45.0,
          avg_not_ready_count: 1.0,
          longest_not_ready_min: 45.0,
          total_logged_hours: 8.0,
          total_available_hours: 7.25,
          shifts_worked: 1,
          avg_shift_hours: 8.0,
          pct_shifts_complete: 100.0,
        },
      ],
      details: [
        {
          user_id: 2,
          name: 'Nadia Agent',
          shift_date: '2026-12-16',
          shift_start: '2026-12-16T07:00:00Z',
          shift_end: '2026-12-16T15:00:00Z',
          total_shift_hours: 8.0,
          total_not_ready_min: 45.0,
          not_ready_count: 1,
          longest_not_ready_min: 45.0,
          not_ready_adherence: 'within_limit',
          complete: true,
        },
      ],
      breaks: [
        {
          user_id: 2,
          name: 'Nadia Agent',
          shift_date: '2026-12-16',
          break_start: '2026-12-16T10:00:00Z',
          break_end: '2026-12-16T10:45:00Z',
          break_duration_min: 45.0,
          break_number: 1,
          break_reason: 'Break',
        },
      ],
    },
  });
  vi.spyOn(api, 'updateNotReadyThresholds').mockResolvedValue({
    workspace_id: 1,
    not_ready_warning_min: 30,
    not_ready_exceeded_min: 50,
  });
  vi.spyOn(api, 'listReportShifts').mockResolvedValue({
    shifts: [
      {
        id: 1,
        name: 'Night Shift',
        timezone: 'Africa/Cairo',
        start_time: '22:00',
        end_time: '06:00',
        overnight: true,
        break_allowance_min: 30,
        days_of_week: [0, 1, 2, 3, 4],
        active: true,
      },
    ],
  });
  vi.spyOn(api, 'listShiftSchedules').mockResolvedValue({ schedules: [] });
  vi.spyOn(api, 'createReportShift').mockResolvedValue({
    shift: {
      id: 2,
      name: 'Morning Shift',
      timezone: 'UTC',
      start_time: '09:00',
      end_time: '17:00',
      overnight: false,
      break_allowance_min: 60,
      days_of_week: [0, 1, 2, 3, 4],
      active: true,
    },
  });
  vi.spyOn(api, 'getTextSearchReport').mockResolvedValue({
    query: 'فاتوره',
    from: '2026-12-01',
    to: '2026-12-16',
    timezone: 'Africa/Cairo',
    include_private: false,
    kpis: { total_matches: 1, distinct_conversations: 1 },
    trend: [{ bucket: '2026-12-16', matches: 1 }],
    results: [
      {
        message_id: 77,
        conversation_id: 101,
        session_id: 501,
        channel_name: 'Main Webchat',
        platform: 'Channel::WebWidget',
        workgroup_name: 'Billing Desk',
        contact_name: 'Tariq Visitor',
        agent_name: 'Nadia Agent',
        message_type: 'incoming',
        private: false,
        content: 'مَرْحَبًا أريد الفَاتُورَة',
        snippet: 'مَرْحَبًا أريد <<الفَاتُورَة>>',
        created_at: '2026-12-16T08:00:00Z',
      },
    ],
    pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
  });
  vi.spyOn(api, 'getSalesInsightsReport').mockResolvedValue({
    from: '2026-12-01',
    to: '2026-12-16',
    timezone: 'Africa/Cairo',
    kpis: {
      total_orders: 3,
      converted_orders: 2,
      gross_revenue_cents: 30000,
      avg_order_value_cents: 15000,
      converted_conversations: 2,
      total_conversations: 3,
      conversion_rate_pct: 66.67,
      order_rows: 1,
      minimum_sales_value_cents: 10000,
      average_sales_value_cents: 15000,
      currency: 'EGP',
    },
    classification: [
      { label: 'confirmed_sale', count: 2 },
      { label: 'abandoned_order', count: 1 },
    ],
    root_causes: [{ label: 'price', count: 1 }],
    confirmed_sales_daily: [{ date: '2026-12-16', value: 2 }],
    sales_timeline: [{ date: '2026-12-16', value: 30000 }],
    average_daily_sales: [{ date: '2026-12-16', value: 15000 }],
    by_queue: [{ queue: 'Sales Desk', count: 3, value_cents: 30000 }],
    by_channel: [],
    by_label: [],
    orders: [
      {
        id: 55,
        external_order_id: 'ORD-55',
        source_platform: 'shopify',
        status: 'paid',
        currency: 'USD',
        amount_cents: 15000,
        campaign_ref: 'spring',
        ordered_at: '2026-12-16T08:00:00Z',
        conversation_id: 101,
        session_id: 501,
        channel_name: 'Main Webchat',
        agent_name: 'Nadia Agent',
        contact_name: 'Tariq Visitor',
        source: 'order',
        platform: 'Channel::WebWidget',
        sales_value_cents: 15000,
        classification: 'confirmed_sale',
        root_cause: null,
        lead_score: '70',
        queue: 'Sales Desk',
      },
      {
        id: 56,
        external_order_id: 'ORD-56',
        source_platform: 'shopify',
        status: 'pending',
        currency: 'USD',
        amount_cents: 4250,
        campaign_ref: null,
        ordered_at: '2026-12-16T07:00:00Z',
        conversation_id: 102,
        session_id: 502,
        channel_name: 'Main Webchat',
        agent_name: 'Nadia Agent',
        contact_name: 'Pending Visitor',
        source: 'order',
        platform: 'Channel::WebWidget',
        sales_value_cents: null,
        classification: 'pending',
        root_cause: null,
        lead_score: null,
        queue: 'Sales Desk',
      },
    ],
    pagination: { page: 1, per_page: 25, total: 3, total_pages: 1 },
  });
  vi.spyOn(api, 'rotateSalesApiKey').mockResolvedValue({
    api_key: 'omni_sk_live_generated_key_1234',
    prefix: 'omni_sk_live_g',
  });
  vi.spyOn(api, 'getConversationsLabelsReport').mockResolvedValue({
    from: '2026-12-01',
    to: '2026-12-16',
    timezone: 'Africa/Cairo',
    kpis: {
      labeled_conversations: 15,
      total_conversations: 20,
      unique_labels_used: 1,
      top_label: 'vip_order',
      unlabeled_pct: 25.0,
    },
    labels: [
      {
        slug: 'vip_order',
        title: 'vip_order',
        color: '#0C646E',
        conversations_count: 15,
        pct_of_total: 75.0,
        resolved_pct: 80.0,
        avg_resolution_sec: 120.0,
        avg_handle_time_sec: 100.0,
      },
    ],
    labels_by_platform: [
      { title: 'vip_order', platform: 'Channel::WebWidget', conversations_count: 15 },
    ],
    sessions: [
      {
        id: 7,
        conversation_id: 101,
        session_id: 501,
        created_at: '2026-12-16T09:00:00Z',
        agent_name: 'Nadia Agent',
        workgroup_name: 'Billing Desk',
        platform: 'Channel::WebWidget',
        channel_name: 'Main Webchat',
        label: 'vip_order',
      },
    ],
    pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
  });
  vi.spyOn(api, 'getAgentsActivityReport').mockResolvedValue({
    from: '2026-12-10',
    to: '2026-12-16',
    timezone: 'Africa/Cairo',
    kpis: { active_agents: 1, total_ready_min: 120, total_not_ready_min: 15, total_transitions: 4 },
    agents: [
      {
        user_id: 2,
        name: 'Nadia Agent',
        email: 'nadia@demo.local',
        ready_sec: 7200,
        not_ready_sec: 900,
        offline_sec: 0,
        disconnected_sec: 0,
        transitions_count: 4,
      },
    ],
    transitions: [],
  });
  vi.spyOn(api, 'getAgentsPerformanceReport').mockResolvedValue({
    from: '2026-12-01',
    to: '2026-12-16',
    timezone: 'Africa/Cairo',
    kpis: { total_agents: 1, total_handled: 20, total_resolved: 18, total_misses: 1, total_tickets: 3 },
    agents: [
      {
        user_id: 2,
        name: 'Nadia Agent',
        email: 'nadia@demo.local',
        handled: 20,
        resolved: 18,
        avg_first_response_sec: 30,
        avg_resolution_sec: 210,
        misses: 1,
        transfers_out: 2,
        manual_joins: 1,
        avg_csat: 4.8,
        csat_responses: 5,
        tickets_created: 3,
      },
    ],
  });
  vi.spyOn(api, 'exportReport').mockResolvedValue({
    blob: new Blob(['a,b\n1,2'], { type: 'text/csv' }),
    filename: 'report.csv',
    contentType: 'text/csv',
    truncated: true,
    limit: 10000,
    total: 12500,
  });
  vi.spyOn(api, 'updateWorkspaceTimezone').mockResolvedValue({
    workspace_id: 1,
    timezone: 'Africa/Cairo',
  });
  return api;
}

/** The argument of the most recent call of a mocked API method. */
export function lastCallArg<T = Record<string, unknown>>(spy: { mock: { calls: unknown[][] } }): T {
  const calls = spy.mock.calls;
  return calls[calls.length - 1][0] as T;
}

/** A promise the test resolves by hand (to hold a request "in flight"). */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Sign a fake user into a fake workspace. */
export function signInAs(role: 'admin' | 'supervisor', workspaceId = 1, userId = 1): void {
  useAuthStore.setState({
    initialized: true,
    role,
    user: {
      id: userId,
      chatwoot_user_id: userId,
      name: 'Admin Tester',
      email: 'admin@demo.local',
      initials: 'AT',
      role,
      preferred_locale: 'en',
    },
    activeWorkspace: {
      id: workspaceId,
      name: 'Demo Workspace',
      logo_url: null,
      website: null,
      default_locale: 'en',
      timezone: 'UTC',
    },
  });
}

/** A paginated response with more than one page. */
export const PAGED = { page: 1, per_page: 25, total: 60, total_pages: 3 };
