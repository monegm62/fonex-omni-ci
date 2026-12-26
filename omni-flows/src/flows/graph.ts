/** The S3 graph: what a Save accepts, and what a publish needs on top. */
import { safeRegex } from '../engine/match.js';
import { FlowFormatError } from '../http/errors.js';
import { assertSafe } from '../http/input.js';
import {
  allowedOn,
  emptyRequired,
  isObject,
  list,
  portsOf,
  settingsSchema,
  type FlowType,
  type Settings,
} from './catalogue.js';
import { MASK } from './transfer.js';
import { checkGraph, type Edge, type Graph, type Step } from './schemas.js';

export interface Problem {
  step_id: string | null;
  field: string;
  code:
    | 'required' | 'too_long' | 'invalid' | 'too_many' | 'not_reachable'
    | 'not_connected' | 'not_allowed' | 'not_found' | 'cycle';
}

interface SchemaError {
  keyword: string;
  instancePath: string;
  params: Record<string, unknown>;
}
/** Fastify's own validator compiler: `request.compileValidationSchema`. */
export type Compile = (schema: object) => {
  (data: unknown): boolean;
  errors?: SchemaError[] | null;
};

type Report = (step: string | null, field: string, code: Problem['code']) => void;

const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const settingsOf = (step: Step): Settings => (isObject(step.settings) ? step.settings : {});

/** Ids of every list entry inside settings: options, cards, messages, rows. */
function itemIds(value: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (isObject(entry) && entry.id !== undefined) out.push(entry.id);
      itemIds(entry, out);
    }
  } else if (isObject(value)) {
    for (const child of Object.values(value)) itemIds(child, out);
  }
  return out;
}

function checkSettings(step: Step, flowType: FlowType, compile: Compile, report: Report): boolean {
  if (step.settings === undefined) return true;
  const validate = compile(settingsSchema(step.type, flowType));
  if (!validate(step.settings)) {
    const [error] = validate.errors!;
    const extra = error.params.missingProperty ?? error.params.additionalProperty;
    const field = [...error.instancePath.split('/').slice(1), ...(extra ? [String(extra)] : [])];
    const code = { maxLength: 'too_long', maxItems: 'too_many' } as const;
    report(step.id, field.join('.') || 'settings', code[error.keyword as keyof typeof code] ?? 'invalid');
    return false;
  }
  const ids = itemIds(step.settings);
  if (new Set(ids).size !== ids.length) report(step.id, 'settings', 'invalid');
  return true;
}

function checkStep(step: Step, report: Report): void {
  const bad = (field: string) => report(step.id, field, 'invalid');
  const { name, position } = step;
  if (name !== undefined && typeof name !== 'string') bad('name');
  else if (typeof name === 'string' && [...name].length > 120) report(step.id, 'name', 'too_long');
  if (position !== undefined && !(isObject(position) && num(position.x) && num(position.y))) bad('position');
  for (const size of ['width', 'height']) {
    if (step[size] !== undefined && !(step.type === 'note' && num(step[size]))) bad(size);
  }
  if (step.type !== 'grouped' && (step.steps !== undefined || step.edges !== undefined)) bad('steps');
}

/**
 * Shape, limits, ids and ports of a graph `checkGraph` has passed. Unfinished steps are fine.
 */
export function draftProblems(graph: Graph, flowType: FlowType, compile: Compile): Problem[] {
  const problems: Problem[] = [];
  const report: Report = (step_id, field, code) => problems.push({ step_id, field, code });
  const edgeIds = new Set<unknown>();

  const view = graph.viewport;
  if (view !== undefined && !(isObject(view) && num(view.x) && num(view.y) && num(view.zoom))) {
    report(null, 'viewport', 'invalid');
  }

  const canvas = (level: Partial<Graph>) => {
    const ports = new Map<string, { type: string; out: Set<string> | null }>();
    let starts = 0;
    for (const step of level.steps ?? []) {
      checkStep(step, report);
      const settled = checkSettings(step, flowType, compile, report);
      // Ports of settings that are wrong are unknown; that step is reported already.
      ports.set(step.id, { type: step.type, out: settled ? new Set(portsOf(step.type, settingsOf(step))) : null });
      if (step.type === 'start' && ++starts > 1) report(step.id, 'type', 'invalid');
      if (step.type === 'grouped' && step.steps) canvas(step);
    }
    const used = new Set<string>();
    for (const edge of level.edges ?? []) {
      const { id, source, target, source_port: port = 'out' } = edge as Edge & { source_port?: unknown };
      const bad = () => report(source, 'edges', 'invalid');
      if (id !== undefined) {
        if (typeof id !== 'string' || id.length > 64 || edgeIds.has(id)) bad();
        edgeIds.add(id);
      }
      const into = ports.get(target)!.type;
      if (into === 'start' || into === 'note') bad();
      const out = ports.get(source)!.out;
      const key = JSON.stringify([source, port]);
      if (typeof port !== 'string' || (out && !out.has(port)) || used.has(key)) bad();
      used.add(key);
    }
  };
  canvas(graph);
  return problems;
}

/**
 * What Save and import accept. The channel is not known before the first query, so the widest
 * message limit applies here and the channel's own at publish.
 */
export function checkDraft(graph: unknown, compile: Compile): void {
  checkGraph(graph);
  const problems = draftProblems(graph, 'general', compile);
  const [first] = problems;
  if (first) {
    const where = first.step_id === null ? '' : ` of step ${first.step_id}`;
    const message = `The ${first.field}${where} is ${first.code.replace('_', ' ')}`;
    throw new FlowFormatError(problems, message);
  }
}

/** Publish takes only what the engine's regex engine can run. */
const isRegex = (pattern: string) => safeRegex(pattern) !== null;

const META_SCHEMA = { $ref: 'http://json-schema.org/draft-07/schema#' };

/** A JSON schema, checked as data against the metaschema: nothing of the user's is compiled. */
function isJsonSchema(text: string, compile: Compile): boolean {
  try {
    const schema = JSON.parse(text) as unknown;
    assertSafe(schema); // bounds the depth the validator will walk
    return isObject(schema) && compile(META_SCHEMA)(schema);
  } catch {
    return false;
  }
}

export interface FlowReference {
  step_id: string;
  flow_id: number;
}

/** What a flow needs to run, past what a Save checks. References to flows are the caller's. */
export function publishProblems(
  graph: Graph,
  flowType: FlowType,
  compile: Compile,
): { problems: Problem[]; references: FlowReference[] } {
  const problems = draftProblems(graph, flowType, compile);
  const report: Report = (step_id, field, code) => problems.push({ step_id, field, code });
  const references: FlowReference[] = [];

  const checkNode = (step: Step) => {
    const s = settingsOf(step);
    if (!allowedOn(step.type, flowType)) report(step.id, 'type', 'not_allowed');
    for (const field of emptyRequired(step.type, s)) report(step.id, field, 'required');
    // Three zero fields, one complaint: it goes on the last of them.
    if (step.type === 'set_timer' && !(Number(s.hours) || Number(s.minutes) || Number(s.seconds))) {
      report(step.id, 'seconds', 'required');
    }
    // An export hides secrets behind the mask; sending it on would not authenticate anyone.
    const masked = (value: unknown) => JSON.stringify(value ?? null).includes(MASK);
    list(s.headers).forEach((header, i) => {
      if (masked(header.value)) report(step.id, `headers.${i}.value`, 'required');
    });
    for (const [field, value] of Object.entries(s)) {
      if (field !== 'headers' && masked(value)) report(step.id, field, 'required');
    }
    if (step.type === 'api' && s.body && (s.method === 'GET' || s.method === 'HEAD')) {
      report(step.id, 'body', 'not_allowed');
    }
    if (step.type === 'user_input' && typeof s.regex === 'string' && !isRegex(s.regex)) {
      report(step.id, 'regex', 'invalid');
    }
    if (step.type === 'trigger_agent' && s.structured === true && typeof s.structured_schema === 'string') {
      if (s.structured_schema.trim() && !isJsonSchema(s.structured_schema, compile)) {
        report(step.id, 'structured_schema', 'invalid');
      }
    }
    if (step.type !== 'grouped') return;
    if (s.mode === 'canvas') canvas(step, step.id);
    else if (s.mode === 'flow' && typeof s.flow_id === 'number') {
      references.push({ step_id: step.id, flow_id: s.flow_id });
    }
  };

  const canvas = (level: Partial<Graph>, owner: string | null) => {
    const steps = level.steps ?? [];
    const next = new Map<string, string[]>();
    for (const { source, target } of level.edges ?? []) {
      next.set(source, [...(next.get(source) ?? []), target]);
    }
    const start = steps.find((step) => step.type === 'start');
    const reached = new Set<string>(start ? [start.id] : []);
    for (const id of reached) for (const target of next.get(id) ?? []) reached.add(target);

    if (!start) report(owner, 'start', 'required');
    else if (!next.has(start.id)) report(start.id, 'edges', 'not_connected');
    for (const step of steps) {
      if (step.type === 'note') continue;
      if (start && !reached.has(step.id)) report(step.id, 'edges', 'not_reachable');
      if (step.type !== 'start') checkNode(step);
    }
  };

  canvas(graph, null);
  return { problems, references };
}

/** Can a run of this graph give the customer to a person? Another flow, or an AI Agent, counts as a way. */
export function reachesPerson(graph: unknown): boolean {
  return list(isObject(graph) ? graph.steps : undefined).some((step) => {
    const s = isObject(step.settings) ? step.settings : {};
    if (step.type === 'action') return s.handover === true || String(s.code ?? '').includes('handover');
    if (step.type === 'grouped') return s.mode === 'flow' || reachesPerson(step);
    return step.type === 'trigger_agent';
  });
}

/** The flows a stored graph hands over to, in its groups too. */
export function referencedFlows(graph: unknown): number[] {
  return list(isObject(graph) ? graph.steps : undefined).flatMap((step) => {
    if (step.type !== 'grouped') return [];
    const s = isObject(step.settings) ? step.settings : {};
    if (s.mode === 'flow') return typeof s.flow_id === 'number' ? [s.flow_id] : [];
    return referencedFlows(step);
  });
}
