import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cardClass, errorText, helpApi, type HelpReports } from './helpApi';

function Table({ heads, rows }: { heads: string[]; rows: (string | number)[][] }) {
  return (
    <table className="w-full text-[13px]">
      <thead>
        <tr>{heads.map((head) => <th key={head} className="py-2 text-start font-semibold">{head}</th>)}</tr>
      </thead>
      <tbody className="divide-y divide-[#F1F5F9]">
        {rows.map((row, i) => (
          <tr key={i}>{row.map((value, j) => <td key={j} className="py-2">{value}</td>)}</tr>
        ))}
      </tbody>
    </table>
  );
}

export function HelpReportsPanel() {
  const { t } = useTranslation();
  const [data, setData] = useState<HelpReports | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    helpApi.reports().then(setData).catch((e: unknown) => setError(errorText(e)));
  }, []);

  if (!data) return <p className="text-[13px] text-[#6B7280]">{error ?? t('common.loading')}</p>;
  const h = (key: string) => t(`helpCenter.report.${key}`);

  return (
    <div className="space-y-4">
      <div className={cardClass}>
        <Table heads={[h('article'), h('views'), h('helpful'), h('notHelpful')]} rows={data.articles.map((a) => [a.title, a.views, a.helpful, a.not_helpful])} />
      </div>
      <div className={cardClass}>
        <h2 className="text-[14px] font-semibold">{h('noResults')}</h2>
        <Table heads={[h('query'), h('source'), h('count')]} rows={data.searches.map((s) => [s.query, h(s.source), s.hits])} />
      </div>
      {data.comments.length > 0 && (
        <div className={cardClass}>
          <h2 className="text-[14px] font-semibold">{h('comments')}</h2>
          <Table heads={[h('article'), h('helpful'), h('comment')]} rows={data.comments.map((c) => [data.articles.find((a) => a.id === c.article_id)?.title ?? c.article_id, c.helpful ? t('helpCenter.yes') : t('helpCenter.no'), c.comment])} />
        </div>
      )}
    </div>
  );
}
