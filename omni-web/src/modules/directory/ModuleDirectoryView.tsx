import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';

export interface ModuleDirectoryViewProps {
  parentLabelKey?: string;
  labelKey?: string;
  targetPhase?: number;
}

export function ModuleDirectoryView({
  parentLabelKey = 'nav.home',
  labelKey = 'nav.home',
  targetPhase = 1,
}: ModuleDirectoryViewProps) {
  const navigate = useNavigate();
  const { t } = useTranslation();

  const parentLabel = t(parentLabelKey);
  const moduleLabel = t(labelKey);

  return (
    <div data-testid="module-directory-view">
      <OmniBreadcrumbCard
        items={[{ label: parentLabel, to: '/home' }, { label: moduleLabel }]}
        subtitle={t('moduleDirectory.sectionReady')}
        badge={
          <OmniBadge tone="info">
            {t('moduleDirectory.scheduledBadge', { phase: targetPhase })}
          </OmniBadge>
        }
      />

      <OmniCard>
        <OmniEmptyState
          title={moduleLabel}
          subtitle={t('moduleDirectory.phaseNote', { module: moduleLabel, phase: targetPhase })}
          action={
            <OmniButton variant="secondary" onClick={() => void navigate('/home')}>
              {t('moduleDirectory.backToHome')}
            </OmniButton>
          }
        />
      </OmniCard>
    </div>
  );
}
