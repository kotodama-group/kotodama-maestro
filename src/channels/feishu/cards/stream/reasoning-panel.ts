/**
 * The collapsible reasoning panel embedded in a streaming reply card.
 *
 * Native Feishu CoT messages are an optional mode. The default keeps reasoning and tool traces in
 * this card-local panel, bounded to the tail so a long thought cannot exhaust CardKit's component
 * content limits.
 */

import { sanitizeFeishuCardMarkdown } from '../../../../shared/render.js';
import { processPanelElement } from '../process/index.js';
import { formatElapsed } from '../process/shared.js';
import { muted } from '../design/primitives.js';
import { feedPinButton } from './context.js';
import { operationGroupElement, operationGroups, toolCallCount } from './operation-groups.js';

/** Top-level row that keeps the process fold full-width and the pin action at its right edge. */
export const PROCESS_SLOT_ELEMENT_ID = 'process_slot';

const MAX_DETAIL_BYTES = 2 * 1024;
const DETAIL_OMITTED = '…（较早的过程记录已省略）';
const WARNING_LINE = /^\s*(?:(?:warning|warn|警告|告警)\s*[:：]|⚠)/i;

function elapsedLabelOf(state: any): string {
  if (Number.isFinite(Number(state?.elapsedMs))) {
    return formatElapsed(Number(state.elapsedMs));
  }
  if (Number.isFinite(Number(state?.startedAt))) {
    return formatElapsed(Math.max(0, Date.now() - Number(state.startedAt)));
  }
  return '';
}

/** Keep the complete text when it fits; otherwise retain the newest bytes at a line boundary. */
function tailWindowParts(text: string, limit: number, notice: string): { notice: string; body: string } {
  if (Buffer.byteLength(text, 'utf8') <= limit) return { notice: '', body: text };
  const budget = Math.max(0, limit - Buffer.byteLength(notice, 'utf8'));
  const chars = Array.from(text);
  let bytes = 0;
  let start = chars.length;
  while (start > 0) {
    const width = Buffer.byteLength(chars[start - 1], 'utf8');
    if (bytes + width > budget) break;
    bytes += width;
    start -= 1;
  }
  let tail = chars.slice(start).join('');
  const newline = tail.indexOf('\n');
  if (newline >= 0 && newline < tail.length / 3) tail = tail.slice(newline + 1);
  return { notice, body: tail };
}

function tailWindowBytes(text: string, limit: number, notice: string): string {
  const parts = tailWindowParts(text, limit, notice);
  return parts.notice ? `${parts.notice}\n${parts.body}` : parts.body;
}

/** Only explicit warnings survive the raw-reasoning filter; ordinary chain-of-thought prose is never rendered. */
function warningsOf(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !WARNING_LINE.test(line) || seen.has(line)) continue;
    seen.add(line);
    found.push(line.length > 280 ? `${line.slice(0, 279)}…` : line);
    if (found.length >= 4) break;
  }
  return found;
}

function conciseLine(text: string): string {
  return String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#+\s+/, '')
    .replace(/^>\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+[.)、]\s*/, '')
    .replace(/[*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Keep the last few short, user-readable action hints without carrying the full reasoning stream. */
function briefStepsOf(state: any, reasoningSource: string): string[] {
  const mobile = state?.clientType === 'mobile';
  const maxSteps = mobile ? 2 : 3;
  const maxChars = mobile ? 54 : 110;
  const stored = Array.isArray(state?.thoughts)
    ? state.thoughts.map((thought: any) => conciseLine(thought?.text)).filter(Boolean)
    : [];
  const derived = String(reasoningSource ?? '')
    .split(/\r?\n|(?<=[.!?。！？])\s+/u)
    .map(conciseLine)
    .filter(Boolean);
  const seen = new Set<string>();
  const briefs: string[] = [];
  // Prefer the user-facing pre-tool narration the adapters already expose; keep only the newest
  // hidden-reasoning sentence as the live "what now" hint when it exists.
  const candidates = stored.length > 0 ? [...stored, ...derived.slice(-1)] : derived;
  for (const line of candidates) {
    if (line.length < 6 || WARNING_LINE.test(line) || /^[{[].*[}\]]$/.test(line)) continue;
    const clipped = [...line].length > maxChars ? `${[...line].slice(0, maxChars - 1).join('')}…` : line;
    if (seen.has(clipped)) continue;
    seen.add(clipped);
    briefs.push(clipped);
  }
  return briefs.slice(-maxSteps);
}

const setupLabels = { creating: '新建会话', restoring: '恢复会话', preparing: '准备会话' };

/** The gateway sees the adapter handshake and first useful output, not provider-internal steps. */
function stageLines(state: any): string[] {
  const { setupAt, adapterReadyAt, firstOutputAt, firstToolAt, turnEndedAt } = state.latency ?? {};
  const now = turnEndedAt ?? Date.now();
  const lines: string[] = [];
  const stage = (name: string, start: number, end?: number) => {
    const active = end == null && state.running !== false;
    const elapsed = formatElapsed(Math.max(0, (end ?? now) - start)) || '不足 1 秒';
    lines.push((active ? '正在' : '') + name + ' · ' + elapsed);
  };
  const setup = setupLabels[state.setupPhase];
  if (setup && setupAt != null) stage(setup, setupAt, adapterReadyAt);
  if (adapterReadyAt != null) {
    const first = [firstOutputAt, firstToolAt].filter(at => at >= adapterReadyAt);
    stage('等待模型响应', adapterReadyAt, first.length ? Math.min(...first) : undefined);
  }
  return lines;
}

/** Keep the fold mounted. Native CoT and hidden-detail mode get just the stage and tool summary. */
function processDetails(state: any) {
  const showDetails = state.showPanel !== false && !state.cot && !state.cotDelivered;
  const reasoningSource = showDetails
    ? String(state.thinkingDisplay ?? state.thinkingWindow ?? state.thinkingText ?? '').trim()
    : '';
  const warnings = warningsOf(reasoningSource);
  const briefSteps = showDetails ? briefStepsOf(state, reasoningSource) : [];
  const rawDetail = showDetails ? String(state.detailMarkdown ?? state.detail ?? '').trim() : '';
  const detail = rawDetail
    ? tailWindowBytes(
        sanitizeFeishuCardMarkdown(rawDetail).trim(),
        MAX_DETAIL_BYTES,
        DETAIL_OMITTED,
      )
    : '';
  const groups = showDetails ? operationGroups(state.tools ?? [], {
    cwd: state.cwd,
    clientType: state.clientType,
    iconKeys: state.iconKeys,
  }) : [];
  const calls = toolCallCount(state.tools);
  const lines = stageLines(state);
  if (!calls) lines.push(state.running === false ? '无工具调用' : '尚无工具调用');
  else if (!groups.length) lines.push(calls + ' 次工具调用');
  const timing = [
    ...lines.map(line => muted(line)),
    showDetails ? String(state.timingMarkdown ?? state.timing ?? '').trim() : '',
  ].filter(Boolean).join('\n');
  // The process fold is collapsed by default on every turn. Feishu owns the click state after it
  // is inserted, and the live patch path deliberately never re-sends `expanded`.
  const expanded = state?.panelExpanded === true;
  const elapsed = elapsedLabelOf(state);
  const isMobile = state?.clientType === 'mobile';
  const interactions = Array.isArray(state?.interactions) ? state.interactions.length : 0;
  const waiting = interactions > 0 && state.interactions.some((round: any) => round?.status === 'waiting');
  const summary = [
    elapsed ? `${state?.running === false ? '用时 ' : ''}${elapsed}` : '',
    calls ? (isMobile ? `${calls} 工具` : `${calls} 次工具调用`) : '',
    interactions ? (isMobile ? `${interactions} 交互` : `${interactions} 次人机交互`) : '',
    waiting ? '等待确认' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const panel = {
    ...processPanelElement({
      expanded,
      title: { lead: '思考过程', summary },
      warnings,
      briefSteps,
      detail,
      timing,
      groups: groups.map(operationGroupElement),
    }),
    margin: '0px',
  };
  return panel;
}

/** Keep pinning independent of tool use, including native CoT and direct replies. */
export function reasoningPanelForState(state: any) {
  const conversationKey = state?.conversationKey ?? state?.scope?.conversationKey;
  const panel = processDetails(state);
  if (!conversationKey) return panel;
  return {
    tag: 'column_set',
    element_id: PROCESS_SLOT_ELEMENT_ID,
    flex_mode: 'none',
    horizontal_spacing: '6px',
    vertical_align: 'top',
    margin: '0px 0px 2px 0px',
    columns: [
      {
        tag: 'column',
        width: 'weighted',
        weight: 1,
        vertical_align: 'top',
        elements: [panel],
      },
      {
        tag: 'column',
        width: 'auto',
        vertical_align: 'top',
        elements: [feedPinButton(state.feedPinned === true, conversationKey)],
      },
    ],
  };
}
