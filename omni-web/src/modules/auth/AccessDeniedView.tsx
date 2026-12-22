import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';

export function AccessDeniedView() {
  const navigate = useNavigate();
  const { t } = useTranslation();

  return (
    <OmniCard data-testid="access-denied-view">
      <OmniEmptyState
        title={t('auth.accessDeniedTitle')}
        subtitle={t('auth.accessDeniedMessage')}
        action={
          <OmniButton onClick={() => void navigate('/home')}>
            {t('moduleDirectory.backToHome')}
          </OmniButton>
        }
      />
    </OmniCard>
  );
}
