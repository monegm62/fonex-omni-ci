/* eslint-disable react-refresh/only-export-components -- the drawer context lives with the fields that read it */
/** The pieces the node drawers are composed from. */
import { createContext, useContext, useId, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { FieldError } from '@/modules/agentic-ai/AgenticAiParts';
import { inputClass, labelClass } from '../automationUi';
import { countedLimit, kv, maxItems, message, type Kv, type Msg, type Option, type ProblemCode } from './graph';

export interface DrawerContextValue {
  type: string;
  channel: string;
  /** The code of the problem on a settings path, if any. */
  errorFor: (path: string) => ProblemCode | undefined;
}

export const DrawerContext = createContext<DrawerContextValue>({ type: '', channel: 'general', errorFor: () => undefined });

export const problemKey = (code: string) => `flowEditor.problem.${code}`;

const areaClass = `${inputClass} !h-auto py-2 leading-relaxed`;
const smallButton =
  'inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--omni-text-secondary)] hover:bg-gray-100 disabled:cursor-default disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]';
const addButton =
  'inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-md border border-[#D0D5DD] bg-white px-3 text-sm font-medium text-[var(--omni-primary)] hover:bg-[#F9FAFB] disabled:cursor-not-allowed disabled:opacity-50';

interface TextFieldProps {
  label: string;
  path: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  rows?: number;
  /** Code and JSON: a plain monospace area, always left to right. */
  code?: boolean;
  info?: string;
  /** Shown under the field in place of a settings problem. */
  error?: string;
}

export function TextField({ label, path, value, onChange, placeholder, rows, code, info, error }: TextFieldProps) {
  const { t } = useTranslation();
  const id = useId();
  const { type, channel, errorFor } = useContext(DrawerContext);
  const limit = countedLimit(type, path, channel);
  const problem = errorFor(path);
  const text = error ?? (problem ? t(problemKey(problem)) : undefined);
  const props = {
    id,
    value,
    placeholder,
    'aria-invalid': text ? true : undefined,
    'aria-describedby': text ? `${id}-error` : undefined,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
  };
  return (
    <div>
      <div className="mb-1 flex items-center gap-1.5">
        <label htmlFor={id} className={`${labelClass} !mb-0`}>
          {label}
        </label>
        {info && <InfoTip text={info} />}
        {limit !== undefined && (
          <span
            className={`ms-auto text-[11px] tabular-nums ${value.length > limit ? 'text-[var(--omni-danger-dark)]' : 'text-[var(--omni-text-secondary)]'}`}
          >
            <bdi dir="ltr">
              {value.length}/{limit}
            </bdi>
          </span>
        )}
      </div>
      {rows || code ? (
        <textarea
          {...props}
          rows={rows ?? 6}
          dir={code ? 'ltr' : 'auto'}
          spellCheck={code ? false : undefined}
          className={`${areaClass} ${code ? 'font-mono text-xs' : ''}`}
        />
      ) : (
        <input {...props} dir="auto" className={inputClass} />
      )}
      <FieldError id={`${id}-error`} message={text} />
    </div>
  );
}

export function NumberField({ label, path, value, onChange }: { label: string; path: string; value: number; onChange: (v: number) => void }) {
  const { t } = useTranslation();
  const id = useId();
  const { errorFor } = useContext(DrawerContext);
  const problem = errorFor(path);
  // The typed text is kept so that "1." stays on screen while typing 1.5.
  const [raw, setRaw] = useState(String(value));
  return (
    <div>
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      <input
        id={id}
        type="number"
        min={0}
        step={1}
        value={raw === '' || Number(raw) === value ? raw : String(value)}
        aria-invalid={problem ? true : undefined}
        onChange={(e) => {
          setRaw(e.target.value);
          onChange(e.target.value === '' ? 0 : Number(e.target.value));
        }}
        className={inputClass}
      />
      <FieldError id={`${id}-error`} message={problem && t(problemKey(problem))} />
    </div>
  );
}

export function SliderField({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (v: number) => void }) {
  const id = useId();
  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <label htmlFor={id} className={`${labelClass} !mb-0`}>
          {label}
        </label>
        <output htmlFor={id} className="text-sm tabular-nums">
          {value}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={0}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-6 w-full cursor-pointer accent-[var(--omni-primary)]"
      />
    </div>
  );
}

export function SelectField({
  label,
  path,
  value,
  options,
  placeholder,
  onChange,
}: {
  label: string;
  path: string;
  value: string;
  options: { value: string; label: string }[];
  /** The first, empty choice. */
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const problem = useContext(DrawerContext).errorFor(path);
  return (
    <div>
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      <select id={id} value={value} aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${id}-error` : undefined} onChange={(e) => onChange(e.target.value)} className={inputClass}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <FieldError id={`${id}-error`} message={problem && t(problemKey(problem))} />
    </div>
  );
}

export function CheckField({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium text-[var(--omni-text-primary)]">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 accent-[var(--omni-primary)]" />
      {label}
    </label>
  );
}

const move = <T,>(items: T[], from: number, to: number) => {
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
};

interface ItemListProps<T extends { id: string }> {
  label: string;
  path: string;
  items: T[];
  onChange: (items: T[]) => void;
  create: () => T;
  /** Text of the add button; the list's name is added for screen readers. */
  addLabel: string;
  addName?: string;
  max?: number;
  info?: string;
  /** Items can be dragged and moved with the arrow buttons. */
  ordered?: boolean;
  render: (item: T, update: (patch: Partial<T>) => void, path: string, index: number) => ReactNode;
}

/** A counted list of cards, buttons, messages… each keeping its id. */
export function ItemList<T extends { id: string }>({
  label,
  path,
  items,
  onChange,
  create,
  addLabel,
  addName,
  max,
  info,
  ordered,
  render,
}: ItemListProps<T>) {
  const { t } = useTranslation();
  const [dragged, setDragged] = useState<number | null>(null);
  const problem = useContext(DrawerContext).errorFor(path);
  const { type } = useContext(DrawerContext);
  const full = items.length >= (max ?? maxItems(type, path));
  return (
    <fieldset className="space-y-2">
      <legend className="sr-only">{label}</legend>
      <div className="flex items-center gap-1.5">
        <span aria-hidden="true" className={`${labelClass} !mb-0`}>
          {label}
        </span>
        <span className="rounded-full bg-[var(--omni-tint-strong)] px-2 text-xs font-semibold text-[var(--omni-primary)]">{items.length}</span>
        {info && <InfoTip text={info} />}
      </div>
      <FieldError id={`${path}-error`} message={problem && t(problemKey(problem))} />
      {items.map((item, index) => (
        <div
          key={item.id}
          className="space-y-2 rounded-lg border border-[var(--omni-border)] bg-[#F9FAFB] p-2"
          onDragOver={ordered && dragged !== null ? (e) => e.preventDefault() : undefined}
          onDrop={
            ordered && dragged !== null
              ? (e) => {
                  e.preventDefault();
                  onChange(move(items, dragged, index));
                  setDragged(null);
                }
              : undefined
          }
        >
          <div className="flex items-center gap-1">
            {/* Only the number is a drag handle, so text in the fields stays selectable. */}
            <span
              draggable={ordered}
              onDragStart={(e) => {
                e.dataTransfer?.setData('text/plain', item.id);
                setDragged(index);
              }}
              onDragEnd={() => setDragged(null)}
              className={`me-auto px-1 text-xs font-semibold text-[var(--omni-text-secondary)] ${ordered ? 'cursor-grab' : ''}`}
            >
              #{index + 1}
            </span>
            {ordered && (
              <>
                <button
                  type="button"
                  className={smallButton}
                  disabled={index === 0}
                  aria-label={`${t('flowEditor.moveUp')} ${label} ${index + 1}`}
                  onClick={() => onChange(move(items, index, index - 1))}
                >
                  <ArrowUp size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={smallButton}
                  disabled={index === items.length - 1}
                  aria-label={`${t('flowEditor.moveDown')} ${label} ${index + 1}`}
                  onClick={() => onChange(move(items, index, index + 1))}
                >
                  <ArrowDown size={14} aria-hidden="true" />
                </button>
              </>
            )}
            <button
              type="button"
              className={smallButton}
              aria-label={`${t('flowEditor.delete')} ${label} ${index + 1}`}
              onClick={() => onChange(items.filter((other) => other !== item))}
            >
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </div>
          {render(
            item,
            (patch) => onChange(items.map((other) => (other === item ? { ...item, ...patch } : other))),
            `${path}.${index}`,
            index,
          )}
        </div>
      ))}
      <button type="button" className={addButton} disabled={full} aria-label={addName} onClick={() => onChange([...items, create()])}>
        <Plus size={14} aria-hidden="true" />
        {addLabel}
      </button>
    </fieldset>
  );
}

/** Key / value rows: query parameters, headers, payloads, item keys. */
export function KvGrid({
  label,
  path,
  rows,
  onChange,
  addLabel,
  addName,
  keyLabel,
  valueLabel,
}: {
  label: string;
  path: string;
  rows: Kv[];
  onChange: (rows: Kv[]) => void;
  addLabel: string;
  addName?: string;
  keyLabel: string;
  valueLabel: string;
}) {
  const { t } = useTranslation();
  const { errorFor } = useContext(DrawerContext);
  const problem = errorFor(path);
  return (
    <fieldset className="space-y-2">
      <legend className={labelClass}>{label}</legend>
      <FieldError id={`${path}-error`} message={problem && t(problemKey(problem))} />
      {rows.map((item, index) => {
        const set = (patch: Partial<Kv>) => onChange(rows.map((r) => (r === item ? { ...item, ...patch } : r)));
        const bad = errorFor(`${path}.${index}.key`) ?? errorFor(`${path}.${index}.value`);
        return (
          <div key={item.id}>
          <div className="flex gap-1">
            <input dir="auto" className={inputClass} aria-label={`${keyLabel} ${index + 1}`} aria-describedby={bad ? `${path}-${index}-error` : undefined} aria-invalid={errorFor(`${path}.${index}.key`) ? true : undefined} placeholder={keyLabel} value={item.key} onChange={(e) => set({ key: e.target.value })} />
            <input dir="auto" className={inputClass} aria-label={`${valueLabel} ${index + 1}`} aria-describedby={bad ? `${path}-${index}-error` : undefined} aria-invalid={errorFor(`${path}.${index}.value`) ? true : undefined} placeholder={valueLabel} value={item.value} onChange={(e) => set({ value: e.target.value })} />
            <button type="button" className={smallButton} aria-label={`${t('flowEditor.delete')} ${label} ${index + 1}`} onClick={() => onChange(rows.filter((r) => r !== item))}>
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </div>
          <FieldError id={`${path}-${index}-error`} message={bad && t(problemKey(bad))} />
          </div>
        );
      })}
      <button type="button" className={addButton} disabled={rows.length >= 100} aria-label={addName} onClick={() => onChange([...rows, kv()])}>
        <Plus size={14} aria-hidden="true" />
        {addLabel}
      </button>
    </fieldset>
  );
}

export function PayloadGrid({ path, rows, onChange }: { path: string; rows: Kv[]; onChange: (rows: Kv[]) => void }) {
  const { t } = useTranslation();
  return (
    <KvGrid
      label={t('flowEditor.payload')}
      path={path}
      rows={rows}
      onChange={onChange}
      addLabel={t('flowEditor.newPayload')}
      keyLabel={t('flowEditor.payloadKey')}
      valueLabel={t('flowEditor.payloadValue')}
    />
  );
}

/** Failure Messages and Intent List. */
export function MessageList({
  label,
  path,
  items,
  onChange,
  addLabel,
  itemLabel,
  placeholder,
}: {
  label: string;
  path: string;
  items: Msg[];
  onChange: (items: Msg[]) => void;
  addLabel: string;
  itemLabel: string;
  placeholder: string;
}) {
  return (
    <ItemList
      label={label}
      path={path}
      items={items}
      onChange={onChange}
      create={message}
      addLabel={addLabel}
      render={(item, update, itemPath) => (
        <TextField label={itemLabel} path={`${itemPath}.text`} value={item.text} onChange={(text) => update({ text })} placeholder={placeholder} rows={2} />
      )}
    />
  );
}

/** Retry counter, failure messages and intents: the tail of every choice step. */
export function ChoiceTail({
  settings,
  set,
  retryLabel,
}: {
  settings: Record<string, unknown>;
  set: (patch: Record<string, unknown>) => void;
  retryLabel?: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      <SliderField label={retryLabel ?? t('flowEditor.retryCounter')} value={Number(settings.retry_count ?? 0)} max={10} onChange={(retry_count) => set({ retry_count })} />
      <MessageList
        label={t('flowEditor.failureMessages')}
        path="failure_messages"
        items={(settings.failure_messages ?? []) as Msg[]}
        onChange={(failure_messages) => set({ failure_messages })}
        addLabel={t('flowEditor.newMessage')}
        itemLabel={t('flowEditor.failureMessage')}
        placeholder={t('flowEditor.enterMessage')}
      />
      <MessageList
        label={t('flowEditor.intentList')}
        path="intents"
        items={(settings.intents ?? []) as Msg[]}
        onChange={(intents) => set({ intents })}
        addLabel={t('flowEditor.newIntent')}
        itemLabel={t('flowEditor.intent')}
        placeholder={t('flowEditor.enterIntent')}
      />
    </>
  );
}

/** One button or row: title, description, (type and address), payload. */
export function OptionFields({
  option,
  update,
  path,
  titleLabel,
  descriptionLabel,
  typed,
}: {
  option: Option;
  update: (patch: Partial<Option>) => void;
  path: string;
  titleLabel: string;
  descriptionLabel: string;
  /** Carousel buttons: Flow Button or URL Button. */
  typed?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      <TextField label={titleLabel} path={`${path}.title`} value={option.title} onChange={(title) => update({ title })} />
      <TextField label={descriptionLabel} path={`${path}.description`} value={option.description} onChange={(description) => update({ description })} />
      {typed && (
        <>
          <SelectField
            label={t('flowEditor.buttonType')}
            path={`${path}.kind`}
            value={option.kind ?? 'flow'}
            options={[
              { value: 'flow', label: t('flowEditor.flowButton') },
              { value: 'url', label: t('flowEditor.urlButton') },
            ]}
            onChange={(kind) => update({ kind: kind as Option['kind'] })}
          />
          {option.kind === 'url' && (
            <TextField label={t('flowEditor.buttonUrl')} path={`${path}.url`} value={option.url ?? ''} onChange={(url) => update({ url })} placeholder={t('flowEditor.enterUrl')} />
          )}
        </>
      )}
      <PayloadGrid path={`${path}.payload`} rows={option.payload} onChange={(payload) => update({ payload })} />
    </>
  );
}
