import { useTranslation } from 'react-i18next';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { MailServerForm } from './MailServerForm';

/** Organization -> Email: the server the company's system e-mail goes through. */
export function MailServerView() {
  const { t } = useTranslation();
  return (
    <div className="space-y-5" data-testid="mail-server-view">
      <OmniBreadcrumbCard items={[{ label: t('mailServer.title') }]} />
      <MailServerForm scope="company" />
    </div>
  );
}
