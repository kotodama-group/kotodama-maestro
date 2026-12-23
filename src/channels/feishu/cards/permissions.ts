/**
 * The bot permission report: the default bind list, event subscriptions, and the custom-menu setup
 * guide. Drawn inside the Feishu CLI card, where the app's permissions live.
 *
 * @module src/channels/feishu/cards/permissions
 */

import { DEFAULT_ADDONS, DEFAULT_EVENT_ITEMS, DEFAULT_PERMISSION_GROUPS } from '../bind/session.js';
import { chipRow, ink, md, muted, panel, themeButton, tone } from './design/primitives.js';

/**
 * The check button's label, once a report is on screen.
 *
 * @param {Record<string, any>|undefined} perms
 * @param {boolean} shown
 */
export function permissionsChipLabel(perms: any, shown: boolean) {
  const inspected = perms?.inspected === true;
  if (shown && inspected && perms.allDefaultGranted) return '重新检测机器人权限';
  if (shown && inspected) return '重新检测 / 开通权限';
  return '检测机器人权限';
}

/**
 * @param {object} input
 * @param {Record<string, any>} [input.permissions] Result of `inspectBotPermissions`; absent before a check.
 * @param {string} [input.permUrl] Feishu's incremental grant link, when one was created.
 */
export function permissionsPanel({ permissions, permUrl }: any = {}) {
  const perms = permissions ?? {};
  const inspected = perms.inspected === true;
  const defaultTotal = perms.defaultTotal ?? DEFAULT_ADDONS.scopes.tenant.length;
  const defaultGranted = perms.defaultGrantedCount ?? 0;
  const extraScopes = inspected && Array.isArray(perms.extraGrantedScopes) ? perms.extraGrantedScopes : [];
  const defaultGroups = Array.isArray(perms.groups)
    ? perms.groups
    : DEFAULT_PERMISSION_GROUPS.map((g) => ({
        ...g,
        totalCount: g.scopes.length,
        scopes: g.scopes,
      }));
  const permHeader = inspected
    ? perms.allDefaultGranted
      ? `**${ink('机器人权限清单与状态')}**  ·  ${tone('sc_green', `● 基础权限已全部开通（${defaultGranted}/${defaultTotal}）`)}${extraScopes.length ? ` · ${tone('sc_green', `另有 ${extraScopes.length} 项已开通`)}` : ''}`
      : `**${ink('机器人权限清单与状态')}**  ·  ${tone('sc_red', `已开通 ${defaultGranted}/${defaultTotal}（未开通 ${perms.defaultMissingScopes?.length ?? 0} 项）`)}`
    : `**${ink('机器人权限清单与状态')}**  ·  ${muted(`共 ${defaultTotal} 项`)}`;

  const groupLines: any[] = [];
  for (const group of defaultGroups) {
    const badge =
      group.allGranted === true
        ? tone('sc_green', `● ${group.grantedCount}/${group.totalCount} 已开通`)
        : group.allGranted === false
          ? tone('sc_red', `○ ${group.grantedCount}/${group.totalCount} 已开通`)
          : muted(`◌ 共 ${group.totalCount} 项`);
    const scopeNames = (group.scopes ?? []).map((s) => `\`${s.scope}\``).join('、');
    groupLines.push(`${badge}  **${group.title}**：${scopeNames}`);
    if (Array.isArray(group.missingItems) && group.missingItems.length > 0) {
      groupLines.push(
        tone(
          'sc_red',
          `   ↳ 未开通：${group.missingItems.map((m) => `\`${m.scope}\`（${m.name}）`).join('、')}`,
        ),
      );
    }
  }

  const eventItems = Array.isArray(perms.eventItems) ? perms.eventItems : DEFAULT_EVENT_ITEMS;
  if (eventItems.length > 0) {
    const eventBadge = permUrl
      ? tone('sc_green', `● 共 ${eventItems.length} 项默认订阅（可一键同步）`)
      : tone('sc_green', `● 共 ${eventItems.length} 项默认订阅`);
    const eventNames = eventItems.map((e) => `\`${e.event}\`（${e.name}）`).join('、');
    groupLines.push(`${eventBadge}  **事件订阅与回调（含消息撤回）**：${eventNames}`);
  }

  const cleanAppId = typeof perms.appId === 'string' && perms.appId.trim() ? perms.appId.trim() : '';
  const openHost = perms.domain === 'lark' ? 'open.larksuite.com' : 'open.feishu.cn';
  const botMenuConsoleUrl = cleanAppId
    ? `https://${openHost}/app/${encodeURIComponent(cleanAppId)}/bot`
    : `https://${openHost}/app`;
  const botMenuNumber = extraScopes.length > 0 ? '三' : '二';
  const botMenuGuide =
    `**${ink(`${botMenuNumber}、单聊机器人自定义菜单（按钮事件配置说明）`)}**\n` +
    `${muted('网关已默认订阅 `application.bot.menu_v6` 菜单点击事件，无需额外申请接口权限，可直接在飞书后台配置菜单按钮：')}\n` +
    `1. 打开 [开放平台 · 机器人配置页](${botMenuConsoleUrl}) → 开启 **「机器人自定义菜单」**（支持可切换菜单或悬浮菜单）。\n` +
    `2. 添加菜单项，响应动作选择 **「推送事件」**，事件 Key 填入以下标识（点击即刻弹出对应卡片）：\n` +
    `   · \`menu\`（控制台） · \`workspace\`（工作区与会话） · \`engine\`（切换引擎） · \`model\`（切换模型）\n` +
    `   · \`mode\`（运行模式） · \`skills\`（技能管理） · \`env\`（环境与自检） · \`update\`（版本与权限）\n` +
    `3. 保存后前往左侧 **「版本管理与发布」** 创建版本并提交发布即可生效。`;

  const permPanelLines: any[] = [
    md(permHeader, { size: 'notation' }),
    md(
      muted(
        `说明：以下 ${defaultTotal} 项为首次扫码绑定默认包含的基础权限；清单外权限是当前应用额外开通的权限，仅用于核对，不影响默认绑定。`,
      ),
      { size: 'notation' },
    ),
    md(
      `**${ink(inspected ? `一、清单内权限（默认绑定清单 · 已开通 ${defaultGranted}/${defaultTotal} 项 · 含 ${perms.eventsCount || 8} 项事件订阅与卡片回调）` : `一、清单内权限（默认绑定清单 · 共 ${defaultTotal} 项 · 含 ${perms.eventsCount || 8} 项事件订阅与卡片回调）`)}**\n${groupLines.join('\n')}`,
      { size: 'notation' },
    ),
    ...(extraScopes.length > 0
      ? [
          md(
            `**${ink(`二、其他清单外权限（已开通 ${extraScopes.length} 项）`)}**\n${tone('sc_green', '● 已开通')}  ${extraScopes.map((scope: string) => `\`${scope}\``).join('、')}`,
            { size: 'notation' },
          ),
        ]
      : []),
    md(botMenuGuide, { size: 'notation' }),
  ];

  const permButtons: any[] = [];
  if (permUrl) {
    permButtons.push(
      themeButton(
        perms.allDefaultGranted ? '打开清单内权限与事件确认页' : '一键开通缺失的清单内权限',
        [{ type: 'open_url', default_url: permUrl }],
        {
          variant: perms.allDefaultGranted ? 'secondary' : 'primary',
          hoverTip: `打开飞书官方授权确认页，对比并开通清单内权限与 ${perms.eventsCount || 7} 项事件订阅`,
        },
      ),
    );
  } else if (perms.missingDefaultConsoleUrl) {
    permButtons.push(
      themeButton(
        '前往开放平台开通缺失的清单内权限',
        [{ type: 'open_url', default_url: perms.missingDefaultConsoleUrl }],
        {
          variant: 'primary',
          hoverTip: '在飞书开放平台直接开通缺失的清单内权限',
        },
      ),
    );
  }
  if (permButtons.length > 0) {
    permPanelLines.push(chipRow(permButtons, '4px 0px 0px 0px', 'flow'));
  }

  const permBorder =
    permUrl
      ? 'sc_purple'
      : inspected && !perms.allDefaultGranted
        ? 'sc_red'
        : undefined;
  return panel(permPanelLines, { border: permBorder });
}
