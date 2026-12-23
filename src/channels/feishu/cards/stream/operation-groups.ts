/**
 * Codex-style operation groups nested inside the reply's process panel.
 *
 * The outer panel answers "what happened?". Each group answers "which part of it?", and its body
 * lists the concrete calls in that part. Feishu Card JSON 2.0 supports nested collapsible panels
 * (up to five container levels); two levels is the useful limit here, because deeper nesting starts
 * consuming the narrow mobile card.
 *
 * Consecutive chronology is deliberately not the grouping rule. A Codex turn commonly reads, edits,
 * reads again, then runs a command; grouping by operation keeps the shape stable and lets the reader
 * inspect every read together, every edit together, and every command together.
 *
 * @module src/channels/feishu/cards/stream/operation-groups
 */

import { escapeMarkdown, truncatePlainText } from '../design/primitives.js';
import { duration } from '../process/shared.js';
import { activityOf, toolCallDetail, toolLabelOf } from './toolview.js';

export type OperationGroupKey = 'read' | 'search' | 'edit' | 'run' | 'web' | 'agents' | 'other';

const GROUP_DEFINITIONS: Record<OperationGroupKey, { id: string; label: string }> = {
  read: { id: 'process_op_read', label: '读取文件' },
  search: { id: 'process_op_search', label: '搜索内容' },
  edit: { id: 'process_op_edit', label: '修改文件' },
  run: { id: 'process_op_run', label: '运行命令' },
  web: { id: 'process_op_web', label: '访问网络' },
  agents: { id: 'process_op_agents', label: '子智能体' },
  other: { id: 'process_op_other', label: '其他操作' },
};

const GROUP_ICON: Partial<Record<OperationGroupKey, 'read' | 'search' | 'edit' | 'run' | 'web'>> = {
  read: 'read',
  search: 'search',
  edit: 'edit',
  run: 'run',
  web: 'web',
};

function codexIcon(iconKeys: Record<string, string> | undefined, name?: string) {
  const imgKey = name ? iconKeys?.[`codex-${name}`] : undefined;
  return imgKey ? { tag: 'custom_icon', img_key: imgKey, size: '14px 14px' } : undefined;
}

/** Never paint a serialized tool envelope into the card; structured data gets a human caption. */
function resultSummaryOf(tool: any): string {
  const raw = String(tool?.summary ?? '').trim();
  if (!raw) return '';
  if (!/^[{[]/.test(raw)) return raw;
  try {
    const parsed = JSON.parse(raw);
    if (String(tool?.name ?? '') === 'ask_user_question') {
      const answers = Array.isArray(parsed?.answers) ? parsed.answers : [];
      const answered = answers.filter((answer: any) => Array.isArray(answer?.selected) && answer.selected.length).length;
      return answered > 0 ? `已作答 ${answered} 题` : '未作答';
    }
    return '结构化结果已返回';
  } catch {
    return raw;
  }
}

/** Which visible group owns a wire tool name. */
function groupKeyOf(name: string): OperationGroupKey | undefined {
  const activity = activityOf(name);
  // A `think` tool is the reasoning the parent panel already carries. Repeating it as an operation
  // is a second copy of the same information, not a second event.
  if (activity === 'thinking') return undefined;
  if (activity === 'read' || activity === 'readImage') return 'read';
  if (activity === 'search') return 'search';
  if (activity === 'write' || activity === 'edit') return 'edit';
  if (activity === 'commands' || activity === 'code') return 'run';
  if (activity === 'webSearch' || activity === 'webFetch') return 'web';
  if (activity === 'subagents') return 'agents';
  return 'other';
}

/** Feishu standard-icon tokens borrowed as a design language from CC Connect. */
function toolIconToken(tool: any, detail = ''): string {
  const name = String(tool?.name ?? '').toLowerCase();
  if (name === 'read' || name === 'open' || name === 'read_image') return 'file-link-text_outlined';
  if (name === 'list_dir') return 'folder_outlined';
  if (['write', 'edit', 'multi_edit', 'notebook_edit', 'apply_patch', 'delete'].includes(name)) return 'edit_outlined';
  if (name === 'grep') return 'doc-search_outlined';
  if (name === 'glob') return 'folder_outlined';
  if (name === 'web_search') return 'search_outlined';
  if (name === 'web_fetch' || name === 'browser') return 'language_outlined';
  if (name.includes('subagent') || name.includes('agent') || ['workflow', 'job_list', 'job_output', 'job_kill'].includes(name)) {
    return 'robot_outlined';
  }
  if (['todo_write', 'create_goal', 'update_goal', 'exit_plan_mode', 'switch_mode'].includes(name)) {
    return 'list-check_outlined';
  }
  if (name === 'skill' || name === 'skills') return 'app-default_outlined';
  if (['bash', 'pwsh', 'exec_command', 'run_code', 'write_stdin'].includes(name)) {
    const command = String(detail ?? '').trim().toLowerCase();
    if (/^(?:git\b|gh\b)/.test(command)) return command.startsWith('gh') ? 'cloud_outlined' : 'code_outlined';
    if (/^(?:npm|pnpm|yarn|bun|go|pytest|cargo|swift|xcodebuild|make)\b/.test(command)) return 'list-check_outlined';
    if (/^(?:rg|grep|ag|ack)\b/.test(command) || /\s\|\s*(?:rg|grep)\b/.test(command)) return 'doc-search_outlined';
    if (/^(?:ls|stat|pwd|cat|sed|awk|head|tail|wc|find)\b/.test(command)) return 'file-link-text_outlined';
    if (/^(?:curl|wget|ssh|scp|rsync)\b/.test(command)) return 'cloud_outlined';
    if (/^(?:cp|mv|rm|mkdir|rmdir|chmod|chown|touch)\b/.test(command)) return 'folder_outlined';
    return 'command_outlined';
  }
  return 'app-default_outlined';
}

/** One readable row inside an operation group. */
function operationRow(
  tool: any,
  toolIndex: number,
  group: OperationGroupKey,
  { cwd, detailColumns, iconKeys }: { cwd?: string; detailColumns: number; iconKeys?: Record<string, string> },
) {
  const name = String(tool?.name ?? '');
  const label = truncatePlainText(toolLabelOf(name), 18);
  const rawDetail =
    String(tool?.detail ?? '').trim() ||
    toolCallDetail(name, tool?.args, { maxColumns: detailColumns, cwd }) ||
    '';
  const detail = rawDetail ? truncatePlainText(rawDetail, detailColumns) : '';
  const resultSummary = resultSummaryOf(tool);
  const summary = tool?.status === 'error' && resultSummary
    ? truncatePlainText(resultSummary, Math.max(16, detailColumns - 12))
    : '';
  const status = tool?.status === 'running' ? '进行中' : tool?.status === 'error' ? '失败' : '';
  const content = [
    label,
    detail ? `· ${detail}` : '',
    summary ? `· ${summary}` : '',
    status ? `· ${status}` : '',
  ].filter(Boolean).join(' ');
  const color = tool?.status === 'running' ? 'blue' : tool?.status === 'error' ? 'red' : 'grey';
  const icon = codexIcon(iconKeys, GROUP_ICON[group]) ?? {
    tag: 'standard_icon',
    token: toolIconToken(tool, rawDetail),
    color,
    size: '14px 14px',
  };
  const plainRow = {
    tag: 'div',
    element_id: `op_${group}_${toolIndex}`,
    margin: '0px',
    icon,
    text: {
      tag: 'plain_text',
      content,
      text_size: 'notation',
      text_color: 'grey',
      text_align: 'left',
    },
  };
  if (group === 'read' || group === 'search') return plainRow;

  // Commands and other rich operations are expandable at the individual-call level. Their parent
  // category already groups them; this second click reveals the complete command and its result.
  const fullDetail = truncatePlainText(
    toolCallDetail(name, tool?.args, { maxColumns: Math.max(detailColumns * 3, 180), cwd }) || rawDetail,
    Math.max(detailColumns * 3, 180),
  );
  const fullSummary = resultSummary
    ? truncatePlainText(resultSummary, Math.max(detailColumns * 2, 140))
    : '';
  const elapsed = Number(tool?.durationMs) > 0 ? duration(Number(tool.durationMs)) : '';
  const headerParts = [
    `**<font color='sc_muted'>${escapeMarkdown(label)}</font>**`,
    detail ? `<font color='sc_muted'>· ${escapeMarkdown(detail)}</font>` : '',
    summary ? `<font color='red'>· ${escapeMarkdown(summary)}</font>` : '',
    status
      ? `<font color='${tool?.status === 'error' ? 'red' : 'blue'}'>· ${escapeMarkdown(status)}</font>`
      : '',
  ].filter(Boolean);
  const body = [
    fullDetail && `完整操作：${fullDetail}`,
    fullSummary && `结果：${fullSummary}`,
    elapsed && `耗时：${elapsed}`,
  ].filter(Boolean);
  return {
    tag: 'collapsible_panel',
    element_id: `op_${group}_${toolIndex}`,
    expanded: false,
    header: {
      title: { tag: 'markdown', content: `${headerParts.join(' ')} <font color='sc_faint'>⌄</font>` },
      width: 'auto_when_fold',
      vertical_align: 'center',
      padding: '0px',
      icon,
      icon_position: 'left',
      icon_expanded_angle: 0,
    },
    vertical_spacing: '0px',
    padding: '0px 0px 2px 14px',
    margin: '0px',
    elements: body.length
      ? body.map((line) => ({
          tag: 'div',
          margin: '0px',
          text: {
            tag: 'plain_text',
            content: line,
            text_size: 'notation',
            text_color: 'grey',
            text_align: 'left',
          },
        }))
      : [{ tag: 'div', margin: '0px', text: { tag: 'plain_text', content: ' ', text_size: 'notation', text_color: 'grey' } }],
  };
}

/** The public shape consumed by the panel builder and by focused tests. */
export interface OperationGroup {
  key: OperationGroupKey;
  id: string;
  label: string;
  count: number;
  durationMs: number;
  running: boolean;
  failed: number;
  omitted: number;
  rows: any[];
  iconKey?: string;
}

/** One count per real tool invocation, never one per group or card update. */
export function toolCallCount(tools: any = []): number {
  return (Array.isArray(tools) ? tools : []).reduce(
    (count, tool) => count + Math.max(1, Number(tool?.count) || 1),
    0,
  );
}

/**
 * Turn the turn's tool calls into bounded, category-shaped operation groups.
 *
 * Bounds are per group, not just per card: one runaway tool category must not erase the others. The
 * newest calls win, and the omitted count says plainly that the group is a window rather than the
 * whole history.
 */
export function operationGroups(
  tools: any = [],
  options: { cwd?: string; clientType?: string; maxRows?: number; iconKeys?: Record<string, string> } = {},
): OperationGroup[] {
  const maxRows = options.maxRows ?? (options.clientType === 'mobile' ? 5 : options.clientType === 'pc' ? 10 : 8);
  const detailColumns = options.clientType === 'mobile' ? 30 : options.clientType === 'pc' ? 74 : 48;
  const byKey = new Map<OperationGroupKey, OperationGroup>();

  for (const [index, tool] of (Array.isArray(tools) ? tools : []).entries()) {
    const name = String(tool?.name ?? '').trim();
    const key = name ? groupKeyOf(name) : undefined;
    if (!key) continue;
    const definition = GROUP_DEFINITIONS[key];
    let group = byKey.get(key);
    if (!group) {
      group = {
        key,
        id: definition.id,
        label: definition.label,
        count: 0,
        durationMs: 0,
        running: false,
        failed: 0,
        omitted: 0,
        rows: [],
      };
      byKey.set(key, group);
    }
    group.count += Math.max(1, Number(tool?.count) || 1);
    group.durationMs += Math.max(0, Number(tool?.durationMs) || 0);
    group.running ||= tool?.status === 'running';
    if (tool?.status === 'error') group.failed += 1;
    group.rows.push(operationRow(tool, index + 1, key, { cwd: options.cwd, detailColumns, iconKeys: options.iconKeys }));
  }

  const order: OperationGroupKey[] = ['read', 'search', 'edit', 'run', 'web', 'agents', 'other'];
  return order.flatMap((key) => {
    const group = byKey.get(key);
    if (!group) return [];
    const overflow = Math.max(0, group.rows.length - maxRows);
    const rows = overflow > 0 ? group.rows.slice(-maxRows) : group.rows;
    return [{
      ...group,
      iconKey: options.iconKeys?.[`codex-${GROUP_ICON[key]}`],
      omitted: overflow,
      rows: [
        ...(overflow > 0
          ? [
              {
                tag: 'div',
                element_id: `op_n_${group.key}`,
                margin: '0px',
                text: {
                  tag: 'plain_text',
                  content: `… 较早的 ${overflow} 次操作已省略`,
                  text_size: 'notation',
                  text_color: 'grey',
                },
              },
            ]
          : []),
        ...rows,
      ],
    }];
  });
}

/** The group header, kept separate so a streaming row update never resets its client-side fold. */
function operationGroupHeader(group: OperationGroup) {
  const meta: string[] = [];
  if (group.running) meta.push("<font color='blue'>进行中</font>");
  if (group.failed > 0) meta.push(`<font color='red'>${group.failed} 失败</font>`);
  const elapsed = group.durationMs > 0 ? duration(group.durationMs) : '';
  const count = `${group.count} 次${elapsed ? ` · ${elapsed}` : ''}`;
  meta.push(`<font color='sc_faint'>${count}</font>`);
  return {
    title: {
      tag: 'markdown',
      content: `**<font color='sc_muted'>${group.label}</font>** ${meta.join(' · ')}${group.iconKey ? " <font color='sc_faint'>⌄</font>" : ''}`,
    },
    width: 'auto_when_fold',
    vertical_align: 'center',
    padding: '1px 4px 1px 4px',
    icon: group.iconKey
      ? { tag: 'custom_icon', img_key: group.iconKey, size: '14px 14px' }
      : { tag: 'standard_icon', token: 'down-small-ccm_outlined', color: 'grey', size: '12px 12px' },
    icon_position: group.iconKey ? 'left' : 'follow_text',
    icon_expanded_angle: group.iconKey ? 0 : -180,
  };
}

/**
 * One nested collapsible panel. It deliberately has no fill or border, matching the surrounding
 * process panel and leaving indentation plus the chevron to express the hierarchy.
 */
export function operationGroupElement(group: OperationGroup) {
  return {
    tag: 'collapsible_panel',
    element_id: group.id,
    // The unified "工具调用" parent opens; each concrete category stays compact until the reader asks
    // for it. The live updater keeps this client-owned state after the first insert.
    expanded: false,
    header: operationGroupHeader(group),
    vertical_spacing: '0px',
    padding: '0px 4px 2px 8px',
    margin: '0px',
    elements: group.rows.length
      ? group.rows
      : [{ tag: 'div', margin: '0px', text: { tag: 'plain_text', content: ' ', text_size: 'notation', text_color: 'grey' } }],
  };
}
