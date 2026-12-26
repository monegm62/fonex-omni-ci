import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { AiAgentTool, AiCustomerField } from '@/app/aiApi';
import { FIELD_CLASS, InfoTip, LABEL_CLASS } from './AgenticAiParts';

const FIELDS: AiCustomerField[] = ['phone', 'email', 'identifier'];

/** An e-mail's sender can be forged: a tool that changes something and takes it always waits for an approval. */
export const needsApproval = (tool: AiAgentTool): boolean =>
  !tool.read_only && Object.values(tool.customer_params ?? {}).includes('email');

/** The names in a tool's JSON schema: what can take the customer's own value. */
export function schemaParameters(schema: unknown): string[] | undefined {
  const properties = (schema as { properties?: unknown } | null | undefined)?.properties;
  return properties && typeof properties === 'object' ? Object.keys(properties) : undefined;
}

/** Which parameter of the tool takes the customer's phone or e-mail from the channel, never from the model. */
export function ToolCustomerParams({ tool, onChange }: { tool: AiAgentTool; onChange: (next: Record<string, AiCustomerField>) => void }) {
  const { t } = useTranslation();
  const id = useId();
  const bound = tool.customer_params ?? {};
  // A parameter that is gone from the tool still shows, so it can be taken away.
  const names = [...new Set([...(tool.parameters ?? []), ...Object.keys(bound)])];
  if (names.length === 0) return null;

  function choose(field: AiCustomerField, name: string): void {
    const rest = Object.entries(bound).filter(([param, value]) => value !== field && param !== name);
    onChange(Object.fromEntries(name ? [...rest, [name, field]] : rest));
  }

  return (
    <>
      {FIELDS.map((field) => (
        <div key={field}>
          <div className="mb-1.5 flex items-center gap-1.5">
            <label htmlFor={`${id}-${field}`} className={`${LABEL_CLASS} mb-0`}>
              {t(`agenticAi.agents.form.customerParams.${field}`)}
            </label>
            <InfoTip
              text={(field === 'email' ? ['info', 'emailInfo'] : ['info'])
                .map((key) => t(`agenticAi.agents.form.customerParams.${key}`))
                .join(' ')}
            />
          </div>
          <select
            id={`${id}-${field}`}
            className={`${FIELD_CLASS} h-10 cursor-pointer border-[var(--omni-border-input)]`}
            value={names.find((name) => bound[name] === field) ?? ''}
            onChange={(e) => choose(field, e.target.value)}
          >
            <option value="">{t('agenticAi.agents.form.customerParams.none')}</option>
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
      ))}
    </>
  );
}
