import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { HelpArticlePicker } from './HelpArticlePicker';

/** The articles beside the open conversation; inserting puts text in the draft, nothing is sent. */
export function HelpDrawer({ onClose, onInsert }: { onClose: () => void; onInsert: (content: string) => void }) {
  const { t } = useTranslation();
  return (
    <Modal open onClose={onClose} testId="help-drawer" ariaLabel={t('helpCenter.title')} overlayClassName="bg-black/20 !justify-end !p-0" panelClassName="h-full w-full max-w-md overflow-auto bg-white p-4 space-y-3 shadow-xl">
      <div className="flex items-center justify-between">
        <h2 className="text-[15px] font-semibold">{t('helpCenter.title')}</h2>
        <button type="button" className="text-[13px] underline cursor-pointer" onClick={onClose}>{t('common.cancel')}</button>
      </div>
      <HelpArticlePicker
        onInsert={(content) => {
          onInsert(content);
          onClose();
        }}
      />
    </Modal>
  );
}
