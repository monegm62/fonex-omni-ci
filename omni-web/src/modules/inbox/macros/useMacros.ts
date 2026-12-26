import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useUiStore } from '@/stores/ui.store';
import { macrosApi, type Macro } from './macrosApi';

/** The macros of one scope; `null` while they load. */
export function useMacros(scope?: 'manage') {
  const { t } = useTranslation();
  const [macros, setMacros] = useState<Macro[] | null>(null);
  const [failed, setFailed] = useState(false);
  const reload = useCallback(async () => {
    try {
      setMacros((await macrosApi.list(scope)).macros);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [scope]);
  useEffect(() => void reload(), [reload]);

  const remove = async (macro: Macro) => {
    if (!window.confirm(t('macros.deleteConfirm', { name: macro.name }))) return;
    try {
      await macrosApi.remove(macro.id);
      await reload();
    } catch {
      useUiStore.getState().pushToast({ type: 'error', title: t('common.error') });
    }
  };
  return { macros, failed, reload, remove };
}
