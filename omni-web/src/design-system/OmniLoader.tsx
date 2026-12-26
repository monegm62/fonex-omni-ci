import { useTranslation } from 'react-i18next';

/** The small face of the logo, while something loads. Its movement is in index.html, where it is needed first. */
export function OmniLoader() {
  const { t } = useTranslation();
  return (
    <div className="omni-loader" role="status" aria-label={t('common.loading')}>
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <g className="omni-loader-bob">
          <path d="M34 26H86C95 26 102 33 102 42V70C102 79 95 86 86 86H60L36 106V86H34C25 86 18 79 18 70V42C18 33 25 26 34 26Z" fill="var(--omni-primary, #1B2559)" />
          <g className="omni-loader-look">
            <path d="M44 56H76" stroke="var(--omni-accent, #FFC531)" strokeOpacity="0.35" strokeWidth="6" />
            <path className="omni-loader-cord" d="M44 56H76" stroke="var(--omni-accent, #FFC531)" strokeWidth="6" />
            <circle className="omni-loader-eye" cx="42" cy="56" r="9" fill="#FFFFFF" />
            <circle className="omni-loader-eye" cx="78" cy="56" r="9" fill="#FFFFFF" />
          </g>
        </g>
      </svg>
    </div>
  );
}
