/* eslint-disable react-refresh/only-export-components -- the module exports the table of drawer bodies, not single components */
/** One settings body per node type, with the reference's fields (design section 7). */
import { useEffect, useState, type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { getAiApi } from '@/app/aiApi';
import { useAuthStore } from '@/stores/auth.store';
import { FlowCodeField } from '../functions/FlowCodeField';
import { SwaggerLoader } from '../functions/SwaggerLoader';
import { CheckField, ChoiceTail, ItemList, KvGrid, NumberField, OptionFields, PayloadGrid, SelectField, SliderField, TextField } from './fields';
import {
  OPERATORS,
  card,
  flowButton,
  option,
  row,
  textItem,
  type Card,
  type Kv,
  type Option,
  type Row,
  type TextItem,
} from './graph';

export interface BodyProps {
  s: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- settings differ by node type
  set: (patch: Record<string, unknown>) => void;
  flowId: number;
}

const FIRE_TRIGGERS = ['INTENT', 'NEW_MESSAGE', 'SYSTEM_EVENT', 'WEBHOOK'];
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const HEADER_TYPES = ['image', 'video', 'document', 'text'] as const;
/** Mustache examples are code, so they stay out of the translation files. */
const MESSAGE_EXAMPLE = '{{context.lastMessage}}';
const RESULT_EXAMPLE = '{{params.agentResult.response}}';

const plain = (values: string[]) => values.map((value) => ({ value, label: value }));

/** A settings key bound to a text field. */
function Text({ props, name, label, placeholder, ...rest }: { props: BodyProps; name: string; label: string; placeholder?: string; rows?: number; code?: boolean }) {
  return (
    <TextField label={label} path={name} value={String(props.s[name] ?? '')} placeholder={placeholder} onChange={(value) => props.set({ [name]: value })} {...rest} />
  );
}

/** Bot Response (Text) and Variations (Random Text): message plus delay. */
function Responses({ items, path, label, addLabel, onChange }: { items: TextItem[]; path: string; label: string; addLabel: string; onChange: (items: TextItem[]) => void }) {
  const { t } = useTranslation();
  return (
    <ItemList
      label={label}
      path={path}
      items={items}
      onChange={onChange}
      create={textItem}
      addLabel={addLabel}
      info={t('flowEditor.charLimits')}
      render={(item, update, itemPath, index) => (
        <>
          <TextField
            label={`${t('flowEditor.botResponse')} ${index + 1}`}
            path={`${itemPath}.text`}
            value={item.text}
            onChange={(text) => update({ text })}
            placeholder={t('flowEditor.enterBotResponse')}
            rows={3}
          />
          <SliderField label={t('flowEditor.delay')} value={item.delay} max={15} onChange={(delay) => update({ delay })} />
        </>
      )}
    />
  );
}

const TextBody: FC<BodyProps> = ({ s, set }) => {
  const { t } = useTranslation();
  return <Responses label={t('flowEditor.botResponse')} path="responses" addLabel={t('flowEditor.addText')} items={s.responses ?? []} onChange={(responses) => set({ responses })} />;
};

const RandomTextBody: FC<BodyProps> = ({ s, set }) => {
  const { t } = useTranslation();
  return <Responses label={t('flowEditor.variations')} path="variations" addLabel={t('flowEditor.addOption')} items={s.variations ?? []} onChange={(variations) => set({ variations })} />;
};

const UserInput: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  return (
    <>
      <Text props={props} name="question" label={t('flowEditor.questionMessage')} placeholder={t('flowEditor.enterUserMessage')} rows={3} />
      <Text props={props} name="parameter" label={t('flowEditor.parameter')} placeholder={t('flowEditor.enterParameter')} />
      <Text props={props} name="regex" label={t('flowEditor.validationRegex')} placeholder={t('flowEditor.enterRegex')} />
      <Text props={props} name="error_message" label={t('flowEditor.errorMessage')} placeholder={t('flowEditor.enterErrorMessage')} />
      <SliderField label={t('flowEditor.retryCounter')} value={props.s.retry_count ?? 0} max={10} onChange={(retry_count) => props.set({ retry_count })} />
    </>
  );
};

const Condition: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  const { s, set } = props;
  const code = s.mode === 'code';
  return (
    <>
      {code ? (
        <FlowCodeField label={t('flowEditor.condition')} path="code" value={s.code ?? ''} placeholder={t('flowEditor.enterCondition')} onChange={(code) => set({ code })} />
      ) : (
        <ItemList<Row>
          label={t('flowEditor.condition')}
          path="rows"
          items={s.rows ?? []}
          onChange={(rows) => set({ rows })}
          create={row}
          addLabel={t('flowEditor.or')}
          render={(item, update, path) => (
            <>
              <TextField label={t('flowEditor.property')} path={`${path}.property`} value={item.property} onChange={(property) => update({ property })} placeholder={t('flowEditor.enterProperty')} />
              <SelectField label={t('flowEditor.operator')} path={`${path}.operator`} value={item.operator} placeholder={t('flowEditor.chooseOperator')} options={plain(OPERATORS)} onChange={(operator) => update({ operator })} />
              <TextField label={t('flowEditor.value')} path={`${path}.value`} value={item.value} onChange={(value) => update({ value })} placeholder={t('flowEditor.enterValueCapital')} />
            </>
          )}
        />
      )}
      <CheckField label={t('flowEditor.openCodeEditor')} checked={code} onChange={(on) => set({ mode: on ? 'code' : 'rows' })} />
    </>
  );
};

const Action: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  const handover = Boolean(props.s.handover);
  return (
    <>
      <CheckField label={t('flowEditor.handover')} checked={handover} onChange={(on) => props.set({ handover: on })} />
      {!handover && (
        <>
          <FlowCodeField label={t('flowEditor.action')} path="code" value={props.s.code ?? ''} placeholder={t('flowEditor.enterAction')} onChange={(code) => props.set({ code })} />
          <CheckField label={t('flowEditor.isAtomic')} checked={Boolean(props.s.atomic)} onChange={(atomic) => props.set({ atomic })} />
          <NumberField label={t('flowEditor.maxLockTime')} path="max_lock_seconds" value={props.s.max_lock_seconds ?? 10} onChange={(max_lock_seconds) => props.set({ max_lock_seconds })} />
        </>
      )}
    </>
  );
};

const Api: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  const { s, set } = props;
  const grid = (name: 'query' | 'headers', label: string) => (
    <KvGrid
      label={label}
      path={name}
      rows={(s[name] ?? []) as Kv[]}
      onChange={(rows) => set({ [name]: rows })}
      addLabel={t('flowEditor.addRow')}
      addName={`${t('flowEditor.addRow')} ${label}`}
      keyLabel={t('flowEditor.key')}
      valueLabel={t('flowEditor.value')}
    />
  );
  const bodyRefused = (s.method === 'GET' || s.method === 'HEAD') && Boolean(s.body);
  return (
    <>
      <SwaggerLoader current={s} set={set} />
      <TextField label={t('flowEditor.url')} path="url" value={s.url ?? ''} onChange={(url) => set({ url })} placeholder={t('flowEditor.enterUrl')} error={s.url?.startsWith('/') ? t('flowEditor.problem.required') : undefined} />
      {grid('query', t('flowEditor.queryParams'))}
      <SelectField label={t('flowEditor.apiMethod')} path="method" value={s.method ?? ''} placeholder={t('flowEditor.selectMethod')} options={plain(METHODS)} onChange={(method) => set({ method })} />
      {grid('headers', t('flowEditor.headers'))}
      <TextField label={t('flowEditor.body')} path="body" value={s.body ?? ''} onChange={(body) => set({ body })} error={bodyRefused ? t('flowEditor.bodyNotAllowed') : undefined} code />
      <Text props={props} name="response_parameter" label={t('flowEditor.responseParameter')} placeholder={t('flowEditor.enterParameter')} />
    </>
  );
};

const Fire: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  return (
    <>
      <SelectField label={t('flowEditor.trigger')} path="trigger_key" value={props.s.trigger_key ?? ''} placeholder={t('flowEditor.chooseTrigger')} options={plain(FIRE_TRIGGERS)} onChange={(trigger_key) => props.set({ trigger_key })} />
      <Text props={props} name="trigger_value" label={t('flowEditor.value')} placeholder={t('flowEditor.enterValue')} />
    </>
  );
};

const SetVariable: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  return (
    <>
      <Text props={props} name="variable" label={t('flowEditor.variableName')} placeholder={t('flowEditor.enterVariableName')} />
      <Text props={props} name="value" label={t('flowEditor.variableValue')} placeholder={t('flowEditor.enterVariableValue')} />
    </>
  );
};

const SetTimer: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  const { s, set } = props;
  const time = { hours: s.hours ?? 0, minutes: s.minutes ?? 0, seconds: s.seconds ?? 0 };
  return (
    <>
      <Text props={props} name="identifier" label={t('flowEditor.identifier')} placeholder={t('flowEditor.enterIdentifier')} />
      <div className="grid grid-cols-3 gap-2">
        {(['hours', 'minutes', 'seconds'] as const).map((part) => (
          <NumberField key={part} label={t(`flowEditor.${part}`)} path={part} value={time[part]} onChange={(value) => set({ [part]: value })} />
        ))}
      </div>
      <p className="text-sm font-medium">{t('flowEditor.timerSummary', time)}</p>
    </>
  );
};

const CancelTimer: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  return <Text props={props} name="identifier" label={t('flowEditor.identifier')} placeholder={t('flowEditor.enterTimerIdentifier')} />;
};

const InitializeConversation: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  return (
    <>
      <CheckField label={t('flowEditor.createConversation')} checked={Boolean(props.s.create)} onChange={(create) => props.set({ create })} />
      <Text props={props} name="conversation_id" label={t('flowEditor.conversationId')} placeholder={t('flowEditor.enterConversationId')} />
      <div className="text-center text-xs font-semibold text-[var(--omni-text-secondary)]">{t('flowEditor.or')}</div>
      <Text props={props} name="customer_id" label={t('flowEditor.customerId')} placeholder={t('flowEditor.enterCustomerId')} />
      <Text props={props} name="channel_id" label={t('flowEditor.channelId')} placeholder={t('flowEditor.enterChannelId')} />
      <Text props={props} name="channel_type" label={t('flowEditor.channelType')} placeholder={t('flowEditor.enterChannelType')} />
    </>
  );
};

/** Every page of the workspace's flows. */
async function allFlows() {
  const api = useAuthStore.getState().api;
  const flows: { id: number; name: string }[] = [];
  for (let page = 1; ; page += 1) {
    const res = await api.listAutomationFlows({ page });
    flows.push(...res.items);
    if (res.items.length === 0 || flows.length >= res.total) return flows;
  }
}

const Grouped: FC<BodyProps> = ({ s, set, flowId }) => {
  const { t } = useTranslation();
  const built = s.mode === 'flow';
  const [flows, setFlows] = useState<{ id: number; name: string }[]>([]);
  useEffect(() => {
    if (built) void allFlows().then(setFlows, () => setFlows([]));
  }, [built]);
  const choices = flows.filter((f) => f.id !== flowId).map((f) => ({ value: String(f.id), label: f.name }));
  if (s.flow_id != null && !choices.some((c) => c.value === String(s.flow_id))) {
    choices.push({ value: String(s.flow_id), label: `#${s.flow_id}` });
  }
  return (
    <>
      <CheckField label={t('flowEditor.selectBuiltFlow')} checked={built} onChange={(on) => set({ mode: on ? 'flow' : 'canvas', flow_id: on ? s.flow_id : null })} />
      {built && (
        <SelectField label={t('flowEditor.selectFlow')} path="flow_id" value={s.flow_id == null ? '' : String(s.flow_id)} placeholder={t('flowEditor.selectFlow')} options={choices} onChange={(id) => set({ flow_id: id ? Number(id) : null })} />
      )}
    </>
  );
};

const TriggerAgent: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  const { s, set } = props;
  const [agents, setAgents] = useState<{ id: number; name: string }[] | null>(null);
  useEffect(() => {
    void getAiApi()
      .listAgents()
      .then((res) => setAgents(res.items), () => setAgents([]));
  }, []);
  const choices = (agents ?? []).map((a) => ({ value: String(a.id), label: a.name }));
  const chosen = s.agent_id == null ? '' : String(s.agent_id);
  if (chosen && !choices.some((c) => c.value === chosen)) choices.push({ value: chosen, label: `#${chosen}` });
  if (agents === null) choices.push({ value: 'loading', label: t('flowEditor.loadingAgents') });
  else if (choices.length === 0) choices.push({ value: 'none', label: t('flowEditor.noAgents') });
  return (
    <>
      <SelectField label={t('flowEditor.agent')} path="agent_id" value={chosen} placeholder={t('flowEditor.chooseAgent')} options={choices} onChange={(id) => set({ agent_id: Number(id) || null })} />
      <Text props={props} name="message" label={t('flowEditor.message')} placeholder={t('flowEditor.messagePlaceholder', { example: MESSAGE_EXAMPLE })} rows={3} />
      <Text props={props} name="response_parameter" label={t('flowEditor.responseParameter')} placeholder={t('flowEditor.resultPlaceholder', { example: RESULT_EXAMPLE })} />
      <CheckField label={t('flowEditor.structuredOutput')} checked={Boolean(s.structured)} onChange={(structured) => set({ structured })} />
      {s.structured && <Text props={props} name="structured_schema" label={t('flowEditor.structuredSchema')} code />}
    </>
  );
};

/** The Buttons list of carousels, quick replies and interactive buttons, and the rows of a list. */
function Buttons({
  props,
  name,
  path = name,
  items,
  onChange,
  typed,
  max,
  descriptionLabel,
}: {
  props?: BodyProps;
  name: string;
  path?: string;
  items: Option[];
  onChange?: (items: Option[]) => void;
  typed?: boolean;
  max?: number;
  descriptionLabel?: string;
}) {
  const { t } = useTranslation();
  const rows = name === 'rows';
  return (
    <ItemList<Option>
      label={t('flowEditor.buttons')}
      path={path}
      items={items}
      onChange={onChange ?? ((next) => props!.set({ [name]: next }))}
      create={typed ? flowButton : option}
      addLabel={t('flowEditor.add')}
      addName={`${t('flowEditor.add')} ${t('flowEditor.buttons')}`}
      max={max}
      info={t('flowEditor.dragButtons')}
      ordered
      render={(item, update, itemPath) => (
        <OptionFields
          option={item}
          update={update}
          path={itemPath}
          titleLabel={t(rows ? 'flowEditor.title' : 'flowEditor.buttonTitle')}
          descriptionLabel={descriptionLabel ?? t(rows ? 'flowEditor.description' : 'flowEditor.buttonDescription')}
          typed={typed}
        />
      )}
    />
  );
}

const Carousel: FC<BodyProps> = ({ s, set }) => {
  const { t } = useTranslation();
  return (
    <>
      <ItemList<Card>
        label={t('flowEditor.carouselCards')}
        path="cards"
        items={s.cards ?? []}
        onChange={(cards) => set({ cards })}
        create={card}
        addLabel={t('flowEditor.addNewItem')}
        info={t('flowEditor.dragCards')}
        ordered
        render={(item, update, path) => (
          <>
            <TextField label={t('flowEditor.title')} path={`${path}.title`} value={item.title} onChange={(title) => update({ title })} />
            <TextField label={t('flowEditor.subTitle')} path={`${path}.subtitle`} value={item.subtitle} onChange={(subtitle) => update({ subtitle })} />
            <TextField label={t('flowEditor.mediaUrl')} path={`${path}.media_url`} value={item.media_url} onChange={(media_url) => update({ media_url })} placeholder={t('flowEditor.enterUrl')} />
            <Buttons name="buttons" path={`${path}.buttons`} items={item.buttons} onChange={(buttons) => update({ buttons })} typed />
          </>
        )}
      />
      <ChoiceTail settings={s} set={set} />
    </>
  );
};

function ItemData({ props }: { props: BodyProps }) {
  const { t } = useTranslation();
  return (
    <fieldset className="space-y-3 rounded-lg border border-[var(--omni-border)] p-2">
      <legend className="px-1 text-sm font-semibold">{t('flowEditor.itemData')}</legend>
      <Text props={props} name="item_intent" label={t('flowEditor.intent')} placeholder={t('flowEditor.enterIntent')} />
      <Text props={props} name="item_service" label={t('flowEditor.service')} />
      <KvGrid
        label={t('flowEditor.itemKeys')}
        path="item_keys"
        rows={props.s.item_keys ?? []}
        onChange={(item_keys) => props.set({ item_keys })}
        addLabel={t('flowEditor.addKey')}
        keyLabel={t('flowEditor.key')}
        valueLabel={t('flowEditor.value')}
      />
    </fieldset>
  );
}

const DynamicCarousel: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  return (
    <>
      <Text props={props} name="title" label={t('flowEditor.title')} />
      <Text props={props} name="subtitle" label={t('flowEditor.subtitle')} />
      <Text props={props} name="media_url" label={t('flowEditor.mediaUrl')} />
      <Text props={props} name="path" label={t('flowEditor.path')} placeholder={t('flowEditor.enterPath')} />
      <Buttons props={props} name="buttons" items={props.s.buttons ?? []} typed descriptionLabel={t('flowEditor.description')} />
      <ItemData props={props} />
      <ChoiceTail settings={props.s} set={props.set} retryLabel={t('flowEditor.retryCount')} />
    </>
  );
};

const QuickReplies: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  return (
    <>
      <TextField label={t('flowEditor.botResponse')} path="message" value={props.s.message ?? ''} onChange={(message) => props.set({ message })} placeholder={t('flowEditor.enterBotResponse')} rows={3} info={t('flowEditor.charLimits')} />
      <Buttons props={props} name="buttons" items={props.s.buttons ?? []} />
      <ChoiceTail settings={props.s} set={props.set} />
    </>
  );
};

/** The single button template of the dynamic lists. */
function ButtonTemplate({ props, label, titleLabel, withId }: { props: BodyProps; label: string; titleLabel: string; withId?: boolean }) {
  const { t } = useTranslation();
  const button = props.s.button ?? { id: '', title: '', description: '', payload: [] };
  const update = (patch: Record<string, unknown>) => props.set({ button: { ...button, ...patch } });
  return (
    <fieldset className="space-y-3 rounded-lg border border-[var(--omni-border)] p-2">
      <legend className="px-1 text-sm font-semibold">{label}</legend>
      {withId && <TextField label={t('flowEditor.buttonId')} path="button.id" value={button.id} onChange={(id) => update({ id })} />}
      <TextField label={titleLabel} path="button.title" value={button.title} onChange={(title) => update({ title })} />
      <TextField label={t('flowEditor.description')} path="button.description" value={button.description} onChange={(description) => update({ description })} />
      <PayloadGrid path="button.payload" rows={button.payload} onChange={(payload) => update({ payload })} />
    </fieldset>
  );
}

const DynamicQuickReply: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  return (
    <>
      <Text props={props} name="path" label={t('flowEditor.path')} placeholder={t('flowEditor.enterPath')} />
      <TextField label={t('flowEditor.message')} path="message" value={props.s.message ?? ''} onChange={(message) => props.set({ message })} placeholder={t('flowEditor.enterMessage')} rows={3} info={t('flowEditor.charLimits')} />
      <ButtonTemplate props={props} label={t('flowEditor.quickReplyTemplate')} titleLabel={t('flowEditor.buttonTitleCapital')} />
      <ChoiceTail settings={props.s} set={props.set} />
    </>
  );
};

function Headed({ props, actionLabel }: { props: BodyProps; actionLabel: string }) {
  const { t } = useTranslation();
  return (
    <>
      <Text props={props} name="body" label={t('flowEditor.body')} rows={3} />
      <Text props={props} name="footer" label={t('flowEditor.footer')} />
      <Text props={props} name="action_title" label={actionLabel} />
    </>
  );
}

const InteractiveList: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  return (
    <>
      <Text props={props} name="header" label={t('flowEditor.header')} />
      <Headed props={props} actionLabel={t('flowEditor.actionTitle')} />
      <Buttons props={props} name="rows" items={props.s.rows ?? []} />
      <ChoiceTail settings={props.s} set={props.set} />
    </>
  );
};

const DynamicInteractiveList: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  return (
    <>
      <Text props={props} name="header" label={t('flowEditor.header')} />
      <Text props={props} name="body" label={t('flowEditor.body')} rows={3} />
      <Text props={props} name="footer" label={t('flowEditor.footer')} />
      <Text props={props} name="path" label={t('flowEditor.path')} placeholder={t('flowEditor.enterPath')} />
      <Text props={props} name="action_title" label={t('flowEditor.actionTitleSpaced')} />
      <ButtonTemplate props={props} label={t('flowEditor.button')} titleLabel={t('flowEditor.buttonTitle')} withId />
      <ItemData props={props} />
      <ChoiceTail settings={props.s} set={props.set} />
    </>
  );
};

const InteractiveButton: FC<BodyProps> = (props) => {
  const { t } = useTranslation();
  return (
    <>
      <SelectField
        label={t('flowEditor.headerType')}
        path="header_type"
        value={props.s.header_type ?? 'text'}
        options={HEADER_TYPES.map((value) => ({ value, label: t(`flowEditor.headerTypes.${value}`) }))}
        onChange={(header_type) => props.set({ header_type })}
      />
      <Text props={props} name="header_link" label={t('flowEditor.headerLink')} placeholder={t('flowEditor.writeHeaderLink')} />
      <Headed props={props} actionLabel={t('flowEditor.actionTitle')} />
      <Buttons props={props} name="buttons" items={props.s.buttons ?? []} max={3} />
      <ChoiceTail settings={props.s} set={props.set} />
    </>
  );
};

export const BODIES: Record<string, FC<BodyProps>> = {
  user_input: UserInput,
  text: TextBody,
  random_text: RandomTextBody,
  condition: Condition,
  action: Action,
  api: Api,
  fire: Fire,
  set_variable: SetVariable,
  set_timer: SetTimer,
  cancel_timer: CancelTimer,
  initialize_conversation: InitializeConversation,
  grouped: Grouped,
  trigger_agent: TriggerAgent,
  carousel: Carousel,
  dynamic_carousel: DynamicCarousel,
  quick_replies: QuickReplies,
  dynamic_quick_reply: DynamicQuickReply,
  interactive_list: InteractiveList,
  dynamic_interactive_list: DynamicInteractiveList,
  interactive_button: InteractiveButton,
};
