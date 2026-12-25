import { Navigate, Route, Routes } from 'react-router';
import { ReportsHubView } from './ReportsHubView';
import { AdsReportView } from './AdsReportView';
import { LivePerformanceReportView } from './LivePerformanceReportView';
import { HistoricalPerformanceReportView } from './HistoricalPerformanceReportView';
import { CsatReportView } from './CsatReportView';
import { AgentsAdherenceReportView } from './AgentsAdherenceReportView';
import { TextSearchReportView } from './TextSearchReportView';
import { SalesInsightsReportView } from './SalesInsightsReportView';
import { ConversationsLabelsReportView } from './ConversationsLabelsReportView';
import { AgentsActivityReportView } from './AgentsActivityReportView';
import { AgentsPerformanceReportView } from './AgentsPerformanceReportView';

export function ReportsRoutes() {
  return (
    <Routes>
      <Route index element={<ReportsHubView />} />
      <Route path="live-performance" element={<LivePerformanceReportView />} />
      <Route path="historical-performance" element={<HistoricalPerformanceReportView />} />
      <Route path="csat" element={<CsatReportView />} />
      <Route path="agents-adherence" element={<AgentsAdherenceReportView />} />
      <Route path="text-search" element={<TextSearchReportView />} />
      <Route path="sales-insights" element={<SalesInsightsReportView />} />
      <Route path="conversations-labels" element={<ConversationsLabelsReportView />} />
      <Route path="ads" element={<AdsReportView />} />
      <Route path="agents/activity" element={<AgentsActivityReportView />} />
      <Route path="agents/performance" element={<AgentsPerformanceReportView />} />
      <Route path="*" element={<Navigate to="/supervisor/reports" replace />} />
    </Routes>
  );
}

export default ReportsRoutes;
