/**
 * Synchronise the nested process panel by id, the way CC Connect updates its Feishu progress card.
 *
 * A collapsible_panel's open/closed value is client state. Re-sending a panel or its parent after the
 * reader opens it resets the click, so the live path keeps the tree mounted and only:
 *  - updates the outer/group header,
 *  - updates or appends leaf rows,
 *  - inserts/removes whole groups when a new category first appears.
 *
 * The cache below is a projection of the card after the last accepted write. A full patch is reserved
 * for adoption, an uncertain write or a cache from an older live-card record.
 *
 * @module src/channels/feishu/bridge/reply/process-slot
 */

import { partialElementOf } from '../../cards/stream/index.js';
import { FEED_PIN_BUTTON_ELEMENT_ID } from '../../cards/stream/context.js';

const CACHE_KEY = 'processNested';
const CACHE_VERSION = 5;

function childrenOf(element: any): any[] {
  return Array.isArray(element?.elements) ? element.elements.filter((child: any) => child?.element_id) : [];
}

function findElement(element: any, predicate: (candidate: any) => boolean): any | undefined {
  if (!element || typeof element !== 'object') return undefined;
  if (predicate(element)) return element;
  for (const value of Object.values(element)) {
    if (Array.isArray(value)) {
      for (const child of value) {
        const found = findElement(child, predicate);
        if (found) return found;
      }
    } else if (value && typeof value === 'object') {
      const found = findElement(value, predicate);
      if (found) return found;
    }
  }
  return undefined;
}

/** The collapsible panel still lives inside the left column; its id and client-owned state do not change. */
function panelOf(element: any): any {
  return findElement(element, (candidate) => candidate?.tag === 'collapsible_panel' && candidate?.element_id === 'process');
}

function summaryOf(element: any): any {
  return findElement(element, (candidate) => candidate?.element_id === 'process_summary');
}

function pinOf(element: any): any {
  return findElement(element, (candidate) => candidate?.element_id === FEED_PIN_BUTTON_ELEMENT_ID);
}

function without(element: any, keys: string[]): any {
  const partial = partialElementOf(element);
  for (const key of keys) delete partial[key];
  return partial;
}

function childEntry(child: any) {
  if (child?.tag === 'collapsible_panel') {
    return {
      kind: 'panel',
      header: JSON.stringify(child.header ?? {}),
      rows: Object.fromEntries(childrenOf(child).map((row) => [row.element_id, childEntry(row)])),
    };
  }
  return { kind: 'leaf', json: JSON.stringify(child) };
}

function snapshotOf(element: any) {
  const panel = panelOf(element) ?? summaryOf(element) ?? element;
  return {
    version: CACHE_VERSION,
    compact: panel.tag !== 'collapsible_panel',
    outer: JSON.stringify(without(panel, ['elements', 'expanded'])),
    pin: JSON.stringify(pinOf(element) ?? null),
    children: Object.fromEntries(childrenOf(panel).map((child) => [child.element_id, childEntry(child)])),
  };
}

export function rememberProcessSlot(state: any, element: any) {
  const panel = panelOf(element) ?? summaryOf(element) ?? element;
  state.pushed.panel = JSON.stringify(element);
  state.pushed.panelExpanded = panel.expanded;
  state.pushed[CACHE_KEY] = snapshotOf(element);
}

function fullPatch(actions: any[], element: any) {
  actions.push({
    action: 'partial_update_element',
    params: { element_id: element.element_id, partial_element: partialElementOf(element) },
  });
}

function patchElement(actions: any[], element: any, { keepExpanded = false }: { keepExpanded?: boolean } = {}) {
  const partial = keepExpanded ? without(element, ['expanded']) : partialElementOf(element);
  actions.push({
    action: 'partial_update_element',
    params: { element_id: element.element_id, partial_element: partial },
  });
}

function addElements(
  actions: any[],
  targetId: string,
  elements: any[],
  { before }: { before?: string } = {},
) {
  actions.push({
    action: 'add_elements',
    params: before
      ? { type: 'insert_before', target_element_id: before, elements }
      : { type: 'append', target_element_id: targetId, elements },
  });
}

/** Update a collapsible panel's header without touching its client-owned `expanded` value. */
function syncPanelHeader(actions: any[], panel: any, previous: any) {
  const nextHeader = JSON.stringify(panel.header ?? {});
  if (previous?.kind !== 'panel' || previous.header !== nextHeader) {
    actions.push({
      action: 'partial_update_element',
      params: { element_id: panel.element_id, partial_element: { header: panel.header } },
    });
  }
}

/** Recursively sync nested panels without re-sending any user-controlled `expanded` state. */
function syncChildren(actions: any[], panel: any, oldRows: Record<string, any>) {
  const desired = childrenOf(panel);
  const desiredIds = new Set(desired.map((row) => row.element_id));
  const removed = Object.keys(oldRows).filter((id) => !desiredIds.has(id));
  if (removed.length > 0) {
    actions.push({ action: 'delete_elements', params: { element_ids: removed } });
  }
  const existing = new Set(Object.keys(oldRows).filter((id) => desiredIds.has(id)));
  for (let index = 0; index < desired.length; index += 1) {
    const row = desired[index];
    const old = existing.has(row.element_id) ? oldRows[row.element_id] : undefined;
    if (!old) {
      const next = desired.slice(index + 1).find((candidate) => existing.has(candidate.element_id));
      addElements(actions, panel.element_id, [row], { before: next?.element_id });
      existing.add(row.element_id);
      continue;
    }
    if (row.tag === 'collapsible_panel') {
      syncPanelHeader(actions, row, old);
      syncChildren(actions, row, old?.kind === 'panel' ? old.rows ?? {} : {});
      continue;
    }
    if (old.kind !== 'leaf' || old.json !== JSON.stringify(row)) patchElement(actions, row);
  }
}

/**
 * Bring the process panel slot into line, returning `'drop'` when it must be removed.
 */
export function syncProcessSlot(
  actions: any[],
  state: any,
  { element, target }: { element: any | undefined; target: string },
): 'drop' | undefined {
  if (!element) {
    if (state.panelState === 'present') {
      delete state.pushed.panel;
      delete state.pushed.panelExpanded;
      delete state.pushed[CACHE_KEY];
      return 'drop';
    }
    return undefined;
  }

  if (state.panelState === 'absent') {
    state.panelState = 'present';
    actions.push({
      action: 'add_elements',
      params: { type: 'insert_before', target_element_id: target, elements: [element] },
    });
    rememberProcessSlot(state, element);
    return undefined;
  }

  const previous = state.pushed?.[CACHE_KEY];
  const compact = !panelOf(element);
  if (state.panelState === 'uncertain' || !previous || previous.version !== CACHE_VERSION || compact !== previous.compact) {
    // Swap the contents of the stable row only when the compact label becomes a fold or vice versa.
    fullPatch(actions, element);
    rememberProcessSlot(state, element);
    return undefined;
  }

  const panel = panelOf(element) ?? summaryOf(element) ?? element;
  const outer = JSON.stringify(without(panel, ['elements', 'expanded']));
  if (outer !== previous.outer) {
    actions.push({
      action: 'partial_update_element',
      params: {
        element_id: panel.element_id,
        partial_element: without(panel, ['elements', 'expanded']),
      },
    });
  }

  const pin = pinOf(element);
  if (pin && previous.pin !== JSON.stringify(pin)) patchElement(actions, pin);

  syncChildren(actions, panel, previous.children ?? {});

  rememberProcessSlot(state, element);
  return undefined;
}
