/**
 * Declarative reference-dashboard structure (work order R7 B3/B4).
 *
 * Transcribed exactly from docs/reference-screens/reports-structure/*.md:
 * every card of the 7 reference dashboards, in order, with its type,
 * title key, grid position (r/c) and size (w/h) on the 24-column
 * ReportGrid (1 row = 50px), its table columns in order, and the chart
 * dimension/metrics named in the structure file. Views render their cards
 * from this definition; a card whose data is not available yet shows the
 * honest empty state in the same position (data lands in B5-B7).
 *
 * Title/tooltip/column/series text lives under reports.structure.* in the
 * locales (EN + AR). The tooltip key of a card is its title key with
 * ".titles." replaced by ".tooltips."; a column header key is
 * reports.structure.columns.<column>.
 */

export type ReportCardType =
  | 'scalar'
  | 'bar'
  | 'row'
  | 'line'
  | 'pie'
  | 'gauge'
  | 'table'
  | 'text';

export interface ReportCardDef {
  /** Stable id, unique within its tab (slug of the reference title). */
  id: string;
  type: ReportCardType;
  /** i18n key suffix under reports.structure.titles (absent for notes). */
  titleKey?: string;
  /** i18n key suffix under reports.structure.notes (text cards only). */
  noteKey?: string;
  /** Grid row/column of the top-left corner, 0-based, 24-column grid. */
  r: number;
  c: number;
  /** Width in grid columns, height in 50px grid rows. */
  w: number;
  h: number;
  /** Table column keys in reference order (table cards only). */
  columns?: string[];
  /** Chart dimension named in the structure file, when given. */
  dims?: string;
  /** Chart metrics named in the structure file, when given. */
  metrics?: string[];
}

export type ReportDashboardKey =
  | 'live'
  | 'historical'
  | 'csat'
  | 'adherence'
  | 'textSearch'
  | 'sales'
  | 'labels';

/** Cards per dashboard, per tab key ('main' for tab-less dashboards). */
export const REPORT_STRUCTURE: Record<ReportDashboardKey, Record<string, ReportCardDef[]>> = {
  live: {
    overall: [
      { id: 'note-0-0', type: 'text', noteKey: 'liveDaily', r: 0, c: 0, w: 24, h: 2 },
      { id: 'total-number-of-conversations', type: 'scalar', titleKey: 'totalNumberOfConversations', r: 2, c: 0, w: 24, h: 3 },
      { id: 'total-routed-conversations-to-agent', type: 'scalar', titleKey: 'totalRoutedConversationsToAgent', r: 5, c: 0, w: 8, h: 3 },
      { id: 'handled-conversations-by-agents', type: 'scalar', titleKey: 'handledConversationsByAgents', r: 5, c: 8, w: 8, h: 3 },
      { id: 'abandoned-conversations', type: 'scalar', titleKey: 'abandonedConversations', r: 5, c: 16, w: 8, h: 3 },
      { id: 'note-8-0', type: 'text', noteKey: 'liveDifference', r: 8, c: 0, w: 24, h: 3 },
      { id: 'conversations-platforms', type: 'bar', titleKey: 'conversationsPlatforms', r: 11, c: 0, w: 24, h: 9 },
      { id: 'conversations-channels', type: 'bar', titleKey: 'conversationsChannels', r: 20, c: 0, w: 24, h: 10 },
      { id: 'conversations-day-hour', type: 'line', titleKey: 'conversationsDayHour', r: 30, c: 0, w: 24, h: 8 },
    ],
    routed: [
      { id: 'total-routed-conversations-to-agent', type: 'scalar', titleKey: 'totalRoutedConversationsToAgent', r: 0, c: 0, w: 12, h: 3 },
      { id: 'operational-routed-conversations-to-agent', type: 'scalar', titleKey: 'operationalRoutedConversationsToAgent', r: 0, c: 12, w: 12, h: 3 },
      { id: 'handled-conversations-by-agents', type: 'scalar', titleKey: 'handledConversationsByAgents', r: 3, c: 0, w: 24, h: 3 },
      { id: 'missed-impacted-conversations', type: 'scalar', titleKey: 'missedImpactedConversations', r: 6, c: 0, w: 8, h: 3 },
      { id: 'agents-misses', type: 'scalar', titleKey: 'agentsMisses', r: 6, c: 8, w: 8, h: 3 },
      { id: 'agents-transfers', type: 'scalar', titleKey: 'agentsTransfers', r: 6, c: 16, w: 8, h: 3 },
      { id: 'total-waiting-time-avg', type: 'scalar', titleKey: 'totalWaitingTimeAvg', r: 9, c: 0, w: 6, h: 3 },
      { id: 'operational-waiting-time-avg', type: 'scalar', titleKey: 'operationalWaitingTimeAvg', r: 9, c: 6, w: 6, h: 3 },
      { id: 'average-first-response-time', type: 'scalar', titleKey: 'averageFirstResponseTime', r: 9, c: 12, w: 6, h: 3 },
      { id: 'average-handling-time', type: 'scalar', titleKey: 'averageHandlingTime', r: 9, c: 18, w: 6, h: 3 },
      { id: 'agent-score-board', type: 'table', titleKey: 'agentScoreBoard', r: 12, c: 0, w: 24, h: 8, columns: ['agent', 'assigned', 'resolved', 'missed', 'transferred', 'avgFRTMin', 'avgHandlingTimeMin', 'avgCSAT'] },
      { id: 'assigned-conversations-details', type: 'table', titleKey: 'assignedConversationsDetails', r: 20, c: 0, w: 24, h: 10, columns: ['sessionId', 'assignTime', 'dayHour', 'queue', 'platform', 'channel', 'assignRoutingPathAgents', 'assignCounts', 'link'] },
      { id: 'handled-conversations-details', type: 'table', titleKey: 'handledConversationsDetails', r: 30, c: 0, w: 24, h: 10, columns: ['sessionId', 'queuedTime', 'assignTime', 'agentFRT', 'resolveTime', 'dayHour', 'queue', 'platform', 'channel', 'agent', 'whQueued', 'waitingTime', 'frt', 'handlingTime', 'snoozeTime', 'link'] },
    ],
    misses: [
      { id: 'missed-impacted-conversations', type: 'scalar', titleKey: 'missedImpactedConversations', r: 0, c: 0, w: 12, h: 3 },
      { id: 'agents-misses', type: 'scalar', titleKey: 'agentsMisses', r: 0, c: 12, w: 12, h: 3 },
      { id: 'missed-conversations-details', type: 'table', titleKey: 'missedConversationsDetails', r: 3, c: 0, w: 24, h: 10, columns: ['sessionId', 'date', 'dayHour', 'queue', 'platform', 'channel', 'missedRoutingPathAgents', 'misses', 'link'] },
    ],
    transfers: [
      { id: 'agents-transfers', type: 'scalar', titleKey: 'agentsTransfers', r: 0, c: 0, w: 24, h: 3 },
      { id: 'agents-transfers-details', type: 'table', titleKey: 'agentsTransfersDetails', r: 3, c: 0, w: 24, h: 10, columns: ['sessionId', 'date', 'dayHour', 'queue', 'platform', 'channel', 'agents', 'link'] },
    ],
    manual_joined: [
      { id: 'manual-joined-conversations', type: 'scalar', titleKey: 'manualJoinedConversations', r: 0, c: 0, w: 24, h: 3 },
      { id: 'manual-joined-conversations-details', type: 'table', titleKey: 'manualJoinedConversationsDetails', r: 3, c: 0, w: 24, h: 10, columns: ['sessionId', 'date', 'dayHour', 'queue', 'platform', 'channel', 'manualJoinByAgent', 'link'] },
    ],
    abandoned: [
      { id: 'abandoned-conversations', type: 'scalar', titleKey: 'abandonedConversations', r: 0, c: 0, w: 24, h: 3 },
      { id: 'abandoned-conversations-day-hour', type: 'line', titleKey: 'abandonedConversationsDayHour', r: 3, c: 0, w: 24, h: 8 },
      { id: 'abandoned-conversations-details', type: 'table', titleKey: 'abandonedConversationsDetails', r: 11, c: 0, w: 24, h: 10, columns: ['sessionId', 'date', 'dayHour', 'queue', 'platform', 'channel', 'link'] },
    ],
    metrics: [
      { id: 'total-waiting-time-avg', type: 'scalar', titleKey: 'totalWaitingTimeAvg', r: 0, c: 0, w: 6, h: 3 },
      { id: 'operational-waiting-time-avg', type: 'scalar', titleKey: 'operationalWaitingTimeAvg', r: 0, c: 6, w: 6, h: 3 },
      { id: 'average-first-response-time', type: 'scalar', titleKey: 'averageFirstResponseTime', r: 0, c: 12, w: 6, h: 3 },
      { id: 'average-handling-time', type: 'scalar', titleKey: 'averageHandlingTime', r: 0, c: 18, w: 6, h: 3 },
      { id: 'metrics-performance-queues', type: 'bar', titleKey: 'metricsPerformanceQueues', r: 3, c: 0, w: 24, h: 8 },
      { id: 'metrics-performance-channels', type: 'bar', titleKey: 'metricsPerformanceChannels', r: 11, c: 0, w: 12, h: 8 },
      { id: 'metrics-performance-platforms', type: 'bar', titleKey: 'metricsPerformancePlatforms', r: 11, c: 12, w: 12, h: 8 },
      { id: 'metrics-performance-day-hour', type: 'bar', titleKey: 'metricsPerformanceDayHour', r: 19, c: 0, w: 24, h: 8 },
    ],
  },
  historical: {
    overall: [
      { id: 'total-number-of-conversations', type: 'scalar', titleKey: 'totalNumberOfConversations', r: 0, c: 0, w: 24, h: 3 },
      { id: 'total-routed-conversations-to-agent', type: 'scalar', titleKey: 'totalRoutedConversationsToAgent', r: 3, c: 0, w: 8, h: 3 },
      { id: 'handled-conversations-by-agents', type: 'scalar', titleKey: 'handledConversationsByAgents', r: 3, c: 8, w: 8, h: 3 },
      { id: 'abandoned-conversations', type: 'scalar', titleKey: 'abandonedConversations', r: 3, c: 16, w: 8, h: 3 },
      { id: 'conversations-platforms', type: 'bar', titleKey: 'conversationsPlatforms', r: 6, c: 0, w: 24, h: 9, dims: 'platform_name', metrics: ['All Conversations', 'Routed Conversations to Agents', 'Resolved Conversations by Agents'] },
      { id: 'conversations-channels', type: 'bar', titleKey: 'conversationsChannels', r: 15, c: 0, w: 24, h: 9, dims: 'channel_name', metrics: ['(same 3)'] },
      { id: 'conversations-day-hour', type: 'line', titleKey: 'conversationsDayHour', r: 24, c: 0, w: 24, h: 8, dims: 'Day Hour', metrics: ['(same 3)'] },
      { id: 'conversations-daily', type: 'line', titleKey: 'conversationsDaily', r: 32, c: 0, w: 24, h: 8, dims: 'session_start_local (day)', metrics: ['(same 3)'] },
      { id: 'conversations-weekly', type: 'line', titleKey: 'conversationsWeekly', r: 40, c: 0, w: 24, h: 8, dims: 'session_start_local (week)', metrics: ['(same 3)'] },
      { id: 'conversations-monthly', type: 'line', titleKey: 'conversationsMonthly', r: 48, c: 0, w: 24, h: 8, dims: 'session_start_local (month)', metrics: ['(same 3)'] },
    ],
    routed: [
      { id: 'total-routed-conversations-to-agent', type: 'scalar', titleKey: 'totalRoutedConversationsToAgent', r: 0, c: 0, w: 12, h: 3 },
      { id: 'operational-routed-conversations-to-agent', type: 'scalar', titleKey: 'operationalRoutedConversationsToAgent', r: 0, c: 12, w: 12, h: 3 },
      { id: 'handled-conversations-by-agents', type: 'scalar', titleKey: 'handledConversationsByAgents', r: 3, c: 0, w: 24, h: 3 },
      { id: 'misses-impacted-conversations', type: 'scalar', titleKey: 'missesImpactedConversations', r: 6, c: 0, w: 8, h: 3 },
      { id: 'agents-misses', type: 'scalar', titleKey: 'agentsMisses', r: 6, c: 8, w: 8, h: 3 },
      { id: 'agents-transfers', type: 'scalar', titleKey: 'agentsTransfers', r: 6, c: 16, w: 8, h: 3 },
      { id: 'total-waiting-time-avg', type: 'scalar', titleKey: 'totalWaitingTimeAvg', r: 9, c: 0, w: 6, h: 3 },
      { id: 'operational-waiting-time-avg', type: 'scalar', titleKey: 'operationalWaitingTimeAvg', r: 9, c: 6, w: 6, h: 3 },
      { id: 'average-first-response-time', type: 'scalar', titleKey: 'averageFirstResponseTime', r: 9, c: 12, w: 6, h: 3 },
      { id: 'average-handling-time', type: 'scalar', titleKey: 'averageHandlingTime', r: 9, c: 18, w: 6, h: 3 },
      { id: 'agent-score-board', type: 'table', titleKey: 'agentScoreBoard', r: 12, c: 0, w: 24, h: 9, columns: ['agent', 'assigned', 'resolved', 'missed', 'transferred', 'avgFRTMin', 'avgHandlingTimeMin', 'avgCSAT'] },
      { id: 'assigned-conversations-details', type: 'table', titleKey: 'assignedConversationsDetails', r: 21, c: 0, w: 24, h: 9, columns: ['sessionId', 'assignTime', 'dayHour', 'queue', 'platform', 'channel', 'assignRoutingPathAgents', 'assignCounts', 'link'] },
      { id: 'handled-conversations-details', type: 'table', titleKey: 'handledConversationsDetails', r: 30, c: 0, w: 24, h: 9, columns: ['sessionId', 'queuedTime', 'assignTime', 'agentFRT', 'resolveTime', 'dayHour', 'queue', 'platform', 'channel', 'agent', 'whQueued', 'waitingTime', 'frt', 'handlingTime', 'snoozeTime', 'csatScore', 'link'] },
    ],
    misses: [
      { id: 'misses-impacted-conversations', type: 'scalar', titleKey: 'missesImpactedConversations', r: 0, c: 0, w: 12, h: 3 },
      { id: 'agents-misses', type: 'scalar', titleKey: 'agentsMisses', r: 0, c: 12, w: 12, h: 3 },
      { id: 'missed-conversations-details', type: 'table', titleKey: 'missedConversationsDetails', r: 3, c: 0, w: 24, h: 11, columns: ['sessionId', 'date', 'dayHour', 'queue', 'platform', 'channel', 'missedRoutingPathAgents', 'misses', 'link'] },
    ],
    transfers: [
      { id: 'agents-transfers', type: 'scalar', titleKey: 'agentsTransfers', r: 0, c: 0, w: 24, h: 3 },
      { id: 'agents-transfers-details', type: 'table', titleKey: 'agentsTransfersDetails', r: 3, c: 0, w: 24, h: 11, columns: ['sessionId', 'date', 'dayHour', 'queue', 'platform', 'channel', 'agents', 'link'] },
    ],
    manual_joined: [
      { id: 'manual-joined-conversations', type: 'scalar', titleKey: 'manualJoinedConversations', r: 0, c: 0, w: 24, h: 3 },
      { id: 'manual-joined-conversations-details', type: 'table', titleKey: 'manualJoinedConversationsDetails', r: 3, c: 0, w: 24, h: 11, columns: ['sessionId', 'date', 'dayHour', 'queue', 'platform', 'channel', 'agent', 'link'] },
    ],
    abandoned: [
      { id: 'abandoned-conversations', type: 'scalar', titleKey: 'abandonedConversations', r: 0, c: 0, w: 24, h: 3 },
      { id: 'abandoned-conversations-channels', type: 'bar', titleKey: 'abandonedConversationsChannels', r: 3, c: 0, w: 24, h: 8, dims: 'channel_name', metrics: ['count'] },
      { id: 'abandoned-conversations-daily', type: 'line', titleKey: 'abandonedConversationsDaily', r: 11, c: 0, w: 24, h: 8, dims: 'abandoned_time_local', metrics: ['count'] },
      { id: 'abandoned-conversations-weekly', type: 'line', titleKey: 'abandonedConversationsWeekly', r: 19, c: 0, w: 24, h: 8 },
      { id: 'abandoned-conversations-monthly', type: 'line', titleKey: 'abandonedConversationsMonthly', r: 27, c: 0, w: 24, h: 8 },
      { id: 'abandoned-conversations-details', type: 'table', titleKey: 'abandonedConversationsDetails', r: 35, c: 0, w: 24, h: 11, columns: ['sessionId', 'date', 'dayHour', 'queue', 'platform', 'channel', 'link'] },
    ],
    metrics: [
      { id: 'total-waiting-time-avg', type: 'scalar', titleKey: 'totalWaitingTimeAvg', r: 0, c: 0, w: 6, h: 3 },
      { id: 'operational-waiting-time-avg', type: 'scalar', titleKey: 'operationalWaitingTimeAvg', r: 0, c: 6, w: 6, h: 3 },
      { id: 'average-first-response-time', type: 'scalar', titleKey: 'averageFirstResponseTime', r: 0, c: 12, w: 6, h: 3 },
      { id: 'average-handling-time', type: 'scalar', titleKey: 'averageHandlingTime', r: 0, c: 18, w: 6, h: 3 },
      { id: 'metrics-performance-queues', type: 'bar', titleKey: 'metricsPerformanceQueues', r: 3, c: 0, w: 24, h: 8, dims: 'queue_name', metrics: ['Total Waiting Time Avg', 'Operational Waiting Time Avg', 'Avg FRT', 'Avg Handling Time'] },
      { id: 'metrics-performance-channels', type: 'bar', titleKey: 'metricsPerformanceChannels', r: 11, c: 0, w: 12, h: 8, dims: 'channel_name', metrics: ['(same 4)'] },
      { id: 'metrics-performance-platforms', type: 'bar', titleKey: 'metricsPerformancePlatforms', r: 11, c: 12, w: 12, h: 8, dims: 'platform_name', metrics: ['(same 4)'] },
      { id: 'metrics-performance-day-hour', type: 'bar', titleKey: 'metricsPerformanceDayHour', r: 19, c: 0, w: 24, h: 8, dims: 'Day Hour', metrics: ['(same 4)'] },
      { id: 'metrics-performance-monthly', type: 'line', titleKey: 'metricsPerformanceMonthly', r: 27, c: 0, w: 24, h: 8, dims: 'agent_resolved_local', metrics: ['(same 4)'] },
    ],
  },
  csat: {
    overall: [
      { id: 'surveys-sent', type: 'scalar', titleKey: 'surveysSent', r: 0, c: 0, w: 8, h: 3 },
      { id: 'responses-received', type: 'scalar', titleKey: 'responsesReceived', r: 0, c: 8, w: 8, h: 3 },
      { id: 'response-rate', type: 'scalar', titleKey: 'responseRate', r: 0, c: 16, w: 8, h: 3 },
      { id: 'csats', type: 'scalar', titleKey: 'csats', r: 3, c: 0, w: 12, h: 3 },
      { id: 'dsats', type: 'scalar', titleKey: 'dsats', r: 3, c: 12, w: 12, h: 3 },
      { id: 'csat-percentage', type: 'gauge', titleKey: 'csatPercentage', r: 6, c: 0, w: 12, h: 5 },
      { id: 'dissatisfaction-reason', type: 'pie', titleKey: 'dissatisfactionReason', r: 6, c: 12, w: 12, h: 5 },
      { id: 'csat-platform', type: 'bar', titleKey: 'csatPctPlatform', r: 11, c: 0, w: 12, h: 8, dims: 'Platform', metrics: ['CSAT %'] },
      { id: 'csat-channel', type: 'bar', titleKey: 'csatPctChannel', r: 11, c: 12, w: 12, h: 8, dims: 'Channel', metrics: ['CSAT %'] },
      { id: 'csat-daily', type: 'line', titleKey: 'csatPctDaily', r: 19, c: 0, w: 24, h: 7 },
      { id: 'csat-weekly', type: 'line', titleKey: 'csatPctWeekly', r: 26, c: 0, w: 24, h: 7 },
      { id: 'csat-monthly', type: 'line', titleKey: 'csatPctMonthly', r: 33, c: 0, w: 24, h: 7 },
    ],
    agents: [
      { id: 'csat-agent', type: 'bar', titleKey: 'csatPctAgent', r: 0, c: 0, w: 24, h: 8, dims: 'Agent Name', metrics: ['CSAT %'] },
      { id: 'satisfaction-score-agent', type: 'bar', titleKey: 'satisfactionScoreAgent', r: 8, c: 0, w: 24, h: 8, dims: 'Agent Name', metrics: ['CSATs', 'DSATs'] },
      { id: 'survey-responses-details', type: 'table', titleKey: 'surveyResponsesDetails', r: 16, c: 0, w: 24, h: 10, columns: ['sessionID', 'sentDate', 'responseDate', 'queueName', 'platform', 'channel', 'agentName', 'satisfactionScore', 'dissatisfactionReason', 'feedbackDetails', 'link'] },
    ],
  },
  adherence: {
    adherence_performance: [
      { id: 'average-ready-time-agent', type: 'scalar', titleKey: 'averageReadyTimeAgent', r: 0, c: 0, w: 12, h: 4 },
      { id: 'average-not-ready-time-agent', type: 'scalar', titleKey: 'averageNotReadyTimeAgent', r: 0, c: 12, w: 12, h: 4 },
      { id: 'agents-adherence-score-card', type: 'table', titleKey: 'agentsAdherenceScoreCard', r: 4, c: 0, w: 24, h: 9, columns: ['agent', 'pctShiftsWithinLimit', 'pctShiftsExceeded', 'avgNotReadyMinutes', 'avgNotReadyCount', 'longestNotReadyMin', 'totalLoggedHours', 'totalAvailableHours', 'shiftsWorked', 'avgShiftHours', 'pctShiftsComplete'] },
      { id: 'agents-adherence-details', type: 'table', titleKey: 'agentsAdherenceDetails', r: 13, c: 0, w: 24, h: 10, columns: ['agent', 'shiftDate', 'shiftStart', 'shiftEnd', 'totalShiftHours', 'totalNotReadyMinutes', 'notReadyCount', 'longestNotReadyMin', 'notReadyAdherence'] },
    ],
    not_ready_breakdown: [
      { id: 'not-ready-status-percentage', type: 'pie', titleKey: 'notReadyStatusPercentage', r: 0, c: 0, w: 24, h: 5, metrics: ['Within Limit', 'Warning', 'Exceeded'] },
      { id: 'note-5-0', type: 'text', noteKey: 'adherenceThreshold', r: 5, c: 0, w: 24, h: 2 },
      { id: 'not-ready-breakdown-details', type: 'table', titleKey: 'notReadyBreakdownDetails', r: 7, c: 0, w: 24, h: 10, columns: ['agentName', 'shiftDate', 'breakStart', 'breakEnd', 'breakDurationMin', 'breakNumber', 'breakReason'] },
    ],
  },
  textSearch: {
    main: [
      { id: 'search-output-details', type: 'table', titleKey: 'searchOutputDetails', r: 0, c: 0, w: 24, h: 10, columns: ['date', 'sessionID', 'text', 'queue', 'channel', 'type', 'source', 'link'] },
    ],
  },
  sales: {
    main: [
      { id: 'note-0-0', type: 'text', noteKey: 'salesNightly', r: 0, c: 0, w: 24, h: 2 },
      { id: 'note-2-0', type: 'text', noteKey: 'salesAi', r: 2, c: 0, w: 24, h: 2 },
      { id: 'minimum-sales-value-in-currency', type: 'scalar', titleKey: 'minimumSalesValueInCurrency', r: 4, c: 0, w: 7, h: 3 },
      { id: 'conversations-classification', type: 'pie', titleKey: 'conversationsClassification', r: 4, c: 7, w: 8, h: 6 },
      { id: 'abandoned-order-cause', type: 'pie', titleKey: 'abandonedOrderCause', r: 4, c: 15, w: 9, h: 6 },
      { id: 'conversations', type: 'scalar', titleKey: 'conversations', r: 7, c: 0, w: 7, h: 3 },
      { id: 'sales-report-confirmed-sales', type: 'line', titleKey: 'salesReportConfirmedSales', r: 10, c: 0, w: 24, h: 9, dims: 'createdat', metrics: ['count'] },
      { id: 'sales-report-sales-volume-by-queue', type: 'row', titleKey: 'salesReportSalesVolumeByQueue', r: 19, c: 0, w: 9, h: 6, dims: 'queue', metrics: ['sum'] },
      { id: 'sales-report-sales-timeline', type: 'line', titleKey: 'salesReportSalesTimeline', r: 19, c: 9, w: 15, h: 6, dims: 'createdat', metrics: ['sum'] },
      { id: 'average-sales-value', type: 'scalar', titleKey: 'averageSalesValue', r: 25, c: 0, w: 9, h: 6, metrics: ['avg'] },
      { id: 'average-daily-sales-value', type: 'line', titleKey: 'averageDailySalesValue', r: 25, c: 9, w: 15, h: 6, dims: 'createdat', metrics: ['avg'] },
      { id: 'sales-report-conversations', type: 'table', titleKey: 'salesReportConversations', r: 31, c: 0, w: 24, h: 6, columns: ['sessionId', 'date', 'platform', 'channel', 'agentName', 'status', 'amount', 'link'] },
    ],
  },
  labels: {
    main: [
      { id: 'labels-distribution', type: 'bar', titleKey: 'labelsDistribution', r: 0, c: 0, w: 24, h: 9, dims: 'label (tag_name)', metrics: ['count'] },
      { id: 'labels-distribution-platforms', type: 'bar', titleKey: 'labelsDistributionPlatforms', r: 9, c: 0, w: 24, h: 9, dims: 'label, platform', metrics: ['count'] },
      { id: 'labels-per-session-details', type: 'table', titleKey: 'labelsPerSessionDetails', r: 18, c: 0, w: 24, h: 15, columns: ['sessionId', 'date', 'agentName', 'queue', 'platform', 'channel', 'label', 'link'] },
    ],
  },
};

