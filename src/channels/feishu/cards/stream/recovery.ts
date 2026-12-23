/* Temporary failures retry in place. Missing providers require an explicit recovery choice. */
import { extractActionableUrl } from '../../../../engines/diagnostics.js';
import { ACTION_SESSION, SESSION_NEW, withNonce } from '../design/actions.js';

/** Stable id for the recovery row, so it can be replaced in place. */
const RECOVERY_ELEMENT_ID = 'recovery';

/** Ask for the same prompt to be run again, in the same session. */
export const ACTION_RETRY = 'retry';

/** Hover text for the retry control. */
const HOVER_RETRY = '重试';

/**
 * The retry button.
 *
 * `q`, `sid` and `cid` ride in the callback value so the click can be acted on with no local state:
 * the click may arrive after a restart, when nothing about the original turn is in memory.
 *
 * The value goes through {@link withNonce} like every other control in the channel. It used to be the
 * one exception, and the SDK deduplicates clicks on `card:<messageId>:<operator>:<serialized value>`
 * over a twelve-hour window — so on a card whose retry failed the same way twice, the second click
 * was swallowed before this plugin ever saw it.
 *
 * @param {object} context
 * @param {string} [context.cardId]
 * @param {string} [context.sessionId]
 * @param {string} [context.prompt]
 * @param {{messageId?: string, fileKeys?: string[]}} [context.attachments] The images the question carried.
 */
function retryButton(context: any = {}) {
  const value = withNonce({
    action: ACTION_RETRY,
    cid: context.cardId ?? '',
    sid: context.sessionId ?? '',
    // Capped: the value travels in the callback payload, which Feishu bounds.
    q: String(context.prompt ?? '').slice(0, 600),
    // What the question carried, so pressing retry on an image message resends the image rather than
    // only the caption. Identifiers, not bytes — `onRetry` fetches them again.
    ...(context.attachments?.messageId && context.attachments.fileKeys?.length
      ? {
          mid: String(context.attachments.messageId).slice(0, 64),
          ik: context.attachments.fileKeys.slice(0, 4).map((key) => String(key).slice(0, 80)),
        }
      : {}),
  });
  return {
    tag: 'button',
    element_id: 'retry_button',
    text: { tag: 'plain_text', content: HOVER_RETRY },
    type: 'default',
    width: 'default',
    size: 'small',
    behaviors: [{ type: 'callback', value }],
  };
}

/**
 * The recovery row for a failed card.
 *
 * @param {object} context
 */
export function recoveryElements(context: any = {}, errorText?: string) {
  if (context.errorCode === 'modelProviderNotConfigured') {
    const help = {
      tag: 'collapsible_panel',
      expanded: false,
      header: { title: { tag: 'plain_text', content: '查看恢复方法' } },
      elements: [{
        tag: 'markdown',
        content: '若要保留原上下文，请在运行网关的电脑上恢复原服务商配置和登录状态，再回到原会话发送消息。仅切换默认模型无法恢复旧会话。请勿在聊天中发送密钥。',
      }],
    };
    if (!context.sessionId || !context.conversationKey) return [help];
    return [{
      tag: 'button',
      element_id: RECOVERY_ELEMENT_ID,
      text: { tag: 'plain_text', content: '新建会话' },
      type: 'primary_filled',
      size: 'small',
      confirm: {
        title: { tag: 'plain_text', content: '使用当前配置新建会话？' },
        text: { tag: 'plain_text', content: '此聊天将切换到新会话。旧记录保留，不会带入上下文或自动重发消息。' },
      },
      behaviors: [{ type: 'callback', value: withNonce({
        action: ACTION_SESSION, op: SESSION_NEW, cid: context.conversationKey, sid: context.sessionId, recovery: true,
      }) }],
    }, help];
  }
  const authLink = extractActionableUrl(errorText ?? context?.errorText);
  const columns: any[] = [];
  if (authLink) {
    columns.push({
      tag: 'column',
      width: 'auto',
      vertical_align: 'center',
      elements: [
        {
          tag: 'button',
          element_id: 'auth_open_btn',
          text: { tag: 'plain_text', content: authLink.label },
          type: 'primary_filled',
          width: 'default',
          size: 'small',
          behaviors: [{ type: 'open_url', default_url: authLink.url }],
        },
      ],
    });
  }
  columns.push({
    tag: 'column',
    width: 'auto',
    vertical_align: 'center',
    elements: [retryButton(context)],
  });
  return [
    {
      tag: 'column_set',
      element_id: RECOVERY_ELEMENT_ID,
      flex_mode: 'none',
      horizontal_spacing: '8px',
      horizontal_align: 'left',
      columns,
    },
  ];
}
