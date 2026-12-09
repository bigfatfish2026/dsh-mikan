/**
 * dsh-mikan — 把蜜柑计划（mikanani.me）的账号操作做成工具：
 * 登录 / 周表 / 更新流 / 最新资源 / 搜索 / 番剧详情 / 展开集数 / 单集详情 / 订阅 / 取消订阅。
 *
 * 网络与解析逻辑在 ./mikan.js，抄自 iota9star/mikan_flutter（Apache-2.0），详见 NOTICE。
 * 只加「人要看」的渲染和参数校验；不改上游的请求语义。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { MikanClient } from './mikan.js';

export const name = 'dsh-mikan';
export const inject = ['tools'];

const DEFAULT_CREDENTIAL_FILE = path.join(os.homedir(), '.dsh', 'credentials', 'mikan.env');

/** 配置里可以写 ~/...（仓库不留家目录绝对路径），用的时候现展开。 */
function expandHome(p) {
  return typeof p === 'string' && p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}

export const Config = z.object({
  baseUrl: z.string().default('https://mikanani.me'),
  credentialFile: z.string().default(DEFAULT_CREDENTIAL_FILE),
  usernameKey: z.string().default('MIKAN_USERNAME'),
  passwordKey: z.string().default('MIKAN_PASSWORD'),
  username: z.string().default(''),
  password: z.string().default(''),
  cookieFile: z.string().default(path.join(os.homedir(), '.dsh', 'mikan-cookies.json')),
  timeoutMs: z.number().step(500).min(1000).default(15000),
});

const errText = (err) => (err && err.message ? err.message : String(err));

const SEASON_OF_MONTH = (m) => (m <= 3 ? '冬' : m <= 6 ? '春' : m <= 9 ? '夏' : '秋');

/**
 * 凭据从 ~/.dsh/credentials/mikan.env 读（KEY=VALUE，0600），键名 MIKAN_USERNAME / MIKAN_PASSWORD。
 * 也兼容老格式：credentialFile 指向「第一行用户名、第二行密码」的文件。
 * 优先级：config 里的 username/password > credentialFile（默认 .env）。
 */
function readFileSafe(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function envKey(raw, key) {
  if (!key) return '';
  const m = raw.match(new RegExp('^' + key + '=(.*)$', 'm'));
  if (!m) return '';
  return m[1].trim().replace(/^["']|["']$/g, '');
}

function readCredentialFrom(cfg) {
  if (cfg.username && cfg.password) return { username: cfg.username, password: cfg.password };
  const wanted = cfg.credentialFile || DEFAULT_CREDENTIAL_FILE;
  let file = wanted;
  let raw = readFileSafe(file);
  if (!raw && wanted !== DEFAULT_CREDENTIAL_FILE) {
    // 配置漂移容忍：旧 patch 指的文件没了，就落到统一凭据文件
    file = DEFAULT_CREDENTIAL_FILE;
    raw = readFileSafe(file);
  }
  if (!raw) throw new Error(`读不到凭据文件：${file}`);
  let username = envKey(raw, cfg.usernameKey || 'MIKAN_USERNAME');
  let password = envKey(raw, cfg.passwordKey || 'MIKAN_PASSWORD');
  if ((!username || !password) && file !== DEFAULT_CREDENTIAL_FILE) {
    const alt = readFileSafe(DEFAULT_CREDENTIAL_FILE);
    if (alt) {
      username = username || envKey(alt, cfg.usernameKey || 'MIKAN_USERNAME');
      password = password || envKey(alt, cfg.passwordKey || 'MIKAN_PASSWORD');
    }
  }
  if (username && password) return { username, password };
  const lines = raw.split(/\r?\n/).map((s) => s.trim()).filter((s) => s !== '');
  if (lines.length >= 2) return { username: lines[0], password: lines[1] };
  throw new Error(`${file} 里没有 ${cfg.usernameKey || 'MIKAN_USERNAME'} / ${cfg.passwordKey || 'MIKAN_PASSWORD'}`);
}

const subBadge = (b) => (b.subscribed ? '★' : '·');

function bangumiLine(b, n) {
  const bits = [`${n}. ${subBadge(b)} ${b.name || '(无名)'}`];
  if (b.id) bits.push(`#${b.id}`);
  const tail = [];
  if (b.num) tail.push(`新 ${b.num} 集`);
  if (b.updateAt) tail.push(b.updateAt);
  if (b.grey) tail.push('已完结');
  return tail.length ? `${bits.join(' ')}（${tail.join(' · ')}）` : bits.join(' ');
}

function recordLine(r, n) {
  const bits = [`${n}. ${r.title || '(无题)'}`];
  const tail = [];
  if (r.size) tail.push(r.size);
  if (r.publishAt) tail.push(r.publishAt);
  if (r.tags && r.tags.length) tail.push(r.tags.slice(0, 4).join('/'));
  return tail.length ? `${bits.join(' ')}（${tail.join(' · ')}）` : bits.join(' ');
}

export function apply(ctx, config) {
  const cfg = {
    ...config,
    credentialFile: expandHome(config.credentialFile),
    cookieFile: expandHome(config.cookieFile),
  };
  let client = null;
  const mk = () => (client ??= new MikanClient(cfg));

  // ── 1. 登录 ──────────────────────────────────────────────────
  ctx.tools.register(
    defineTool({
      name: 'mikan_login',
      description:
        '用 ~/mikan.txt 里的账号登录蜜柑计划，拿到 cookie 存到本地。订阅/取消订阅之前必须先登录。',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean', required: true },
            username: { type: 'string' },
            subscribedCount: { type: 'number' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) =>
          v.ok
            ? [{ type: 'text', text: `登录成功：${v.username}，名下 ${v.subscribedCount} 部订阅。` }]
            : [{ type: 'text', text: `登录没成：${v.error}` }],
      },
      async execute() {
        try {
          const { username, password } = readCredentialFrom(cfg);
          if (!username || !password) return { ok: false, error: '账号文件里用户名或密码是空的' };
          await mk().login(username, password);
          const user = await mk().getUser();
          let count = 0;
          try {
            count = (await mk().getMySubscribed()).length;
          } catch {}
          return { ok: true, username: user?.name || username, subscribedCount: count };
        } catch (err) {
          return { ok: false, error: errText(err) };
        }
      },
    }),
  );

  // ── 2. 当前身份 ──────────────────────────────────────────────
  ctx.tools.register(
    defineTool({
      name: 'mikan_me',
      description: '看蜜柑这边当前登录的是谁、本地有没有 cookie、名下几部订阅。',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean', required: true },
            loggedIn: { type: 'boolean' },
            username: { type: 'string' },
            rss: { type: 'string' },
            subscribedCount: { type: 'number' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (!v.ok) return [{ type: 'text', text: `查不动：${v.error}` }];
          if (!v.loggedIn) return [{ type: 'text', text: '现在没登录，cookie 里没有有效身份。' }];
          return [
            {
              type: 'text',
              text: `登录中：${v.username || '(未取到用户名)'}，订阅 ${v.subscribedCount} 部。`,
            },
          ];
        },
      },
      async execute() {
        try {
          const user = await mk().getUser();
          if (!user?.name) return { ok: true, loggedIn: false, subscribedCount: 0 };
          let count = 0;
          try {
            count = (await mk().getMySubscribed()).length;
          } catch {}
          return { ok: true, loggedIn: true, username: user.name, rss: user.rss, subscribedCount: count };
        } catch (err) {
          return { ok: false, loggedIn: false, subscribedCount: 0, error: errText(err) };
        }
      },
    }),
  );

  // ── 3. 各种列表 ──────────────────────────────────────────────
  ctx.tools.register(
    defineTool({
      name: 'mikan_lists',
      description:
        '蜜柑的列表入口。kind=season 看某年某季的周表；day 看这两天更新的资源；list 看最新资源流；ova 看 OVA/剧场版更新；subscribed 看我订阅的番。',
      parameters: {
        kind: {
          type: 'string',
          required: true,
          description: 'season / day / list / ova / subscribed，五选一',
        },
        year: { type: 'string', description: 'kind=season 用，比如 2026；不填按今年' },
        season: { type: 'string', description: 'kind=season 用，冬/春/夏/秋；不填按当前月份' },
        page: { type: 'number', description: 'kind=list 用，第几页，默认 1' },
        limit: { type: 'number', description: '最多显示多少条，默认 40' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean', required: true },
            kind: { type: 'string' },
            title: { type: 'string' },
            count: { type: 'number' },
            rows: { type: 'array' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (!v.ok) return [{ type: 'text', text: `拿不到列表：${v.error}` }];
          if (!v.count) return [{ type: 'text', text: `${v.title}：一条都没有。` }];
          return [{ type: 'text', text: `${v.title}（${v.count} 条）\n${v.rows.join('\n')}` }];
        },
      },
      async execute(args = {}) {
        const kind = String(args.kind || '').trim();
        const limit = Math.max(1, Math.min(120, Number(args.limit) || 40));
        const now = new Date();
        const year = String(args.year || now.getFullYear());
        const season = String(args.season || SEASON_OF_MONTH(now.getMonth() + 1));
        try {
          if (kind === 'season') {
            const rows = await mk().season(year, season);
            const lines = [];
            for (const row of rows) {
              const picked = row.bangumis.slice(0, limit);
              lines.push(`【${row.sname}】${picked.map((b) => b.name).join('、') || '空'}`);
              if (row.bangumis.length > picked.length) lines.push(`  …还有 ${row.bangumis.length - picked.length} 部`);
            }
            const total = rows.reduce((n, r) => n + r.bangumis.length, 0);
            return { ok: true, kind, title: `${year} 年${season}季周表`, count: total, rows: lines };
          }
          if (kind === 'day') {
            const items = await mk().day();
            const picked = items.slice(0, limit);
            return {
              ok: true,
              kind,
              title: '今天更新的资源',
              count: items.length,
              rows: picked.map((r, i) => recordLine(r, i + 1)),
            };
          }
          if (kind === 'ova') {
            const items = await mk().ova();
            const picked = items.slice(0, limit);
            return {
              ok: true,
              kind,
              title: 'OVA / 剧场版更新',
              count: items.length,
              rows: picked.map((r, i) => recordLine(r, i + 1)),
            };
          }
          if (kind === 'list') {
            const page = Math.max(1, Number(args.page) || 1);
            const items = await mk().list(page);
            const picked = items.slice(0, limit);
            return {
              ok: true,
              kind,
              title: `最新资源 第 ${page} 页`,
              count: items.length,
              rows: picked.map((r, i) => recordLine(r, i + 1)),
            };
          }
          if (kind === 'subscribed') {
            const items = await mk().getMySubscribed();
            const picked = items.slice(0, limit);
            return {
              ok: true,
              kind,
              title: '我订阅的番',
              count: items.length,
              rows: picked.map((b, i) => bangumiLine(b, i + 1)),
            };
          }
          return { ok: false, kind, title: '', count: 0, rows: [], error: `不认识的 kind：${kind}` };
        } catch (err) {
          return { ok: false, kind, title: '', count: 0, rows: [], error: errText(err) };
        }
      },
    }),
  );

  // ── 4. 搜索 ──────────────────────────────────────────────────
  ctx.tools.register(
    defineTool({
      name: 'mikan_search',
      description: '在蜜柑里搜番剧和资源，按标题关键词。番剧给 id，资源带磁力和种子链接。',
      parameters: {
        query: { type: 'string', required: true, description: '关键词，番名或字幕组名都行' },
        page: { type: 'number', description: '第几页，默认 1' },
        subgroupId: { type: 'string', description: '限定某个字幕组的 id，可空' },
        limit: { type: 'number', description: '每类最多显示多少条，默认 20' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean', required: true },
            query: { type: 'string' },
            bangumiCount: { type: 'number' },
            recordCount: { type: 'number' },
            rows: { type: 'array' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (!v.ok) return [{ type: 'text', text: `搜索失败：${v.error}` }];
          if (!v.bangumiCount && !v.recordCount) return [{ type: 'text', text: `「${v.query}」什么都没搜到。` }];
          return [{ type: 'text', text: `「${v.query}」：番 ${v.bangumiCount} 部、资源 ${v.recordCount} 条\n${v.rows.join('\n')}` }];
        },
      },
      async execute(args = {}) {
        const query = String(args.query || '').trim();
        const limit = Math.max(1, Math.min(60, Number(args.limit) || 20));
        if (!query) return { ok: false, query, bangumiCount: 0, recordCount: 0, rows: [], error: 'query 不能是空的' };
        try {
          const r = await mk().search(query, String(args.subgroupId || ''), Math.max(1, Number(args.page) || 1));
          const rows = [];
          r.bangumis.slice(0, limit).forEach((b, i) => rows.push(`[番] ${bangumiLine(b, i + 1)}`));
          r.records.slice(0, limit).forEach((x, i) => rows.push(`[资源] ${recordLine(x, i + 1)}`));
          return {
            ok: true,
            query,
            bangumiCount: r.bangumis.length,
            recordCount: r.records.length,
            rows,
          };
        } catch (err) {
          return { ok: false, query, bangumiCount: 0, recordCount: 0, rows: [], error: errText(err) };
        }
      },
    }),
  );

  // ── 5. 番剧详情 ──────────────────────────────────────────────
  ctx.tools.register(
    defineTool({
      name: 'mikan_bangumi',
      description:
        '看一部番剧的详情：简介、放送信息、有哪些字幕组、每个字幕组最近几集、是否已订阅。订阅前先看这个拿字幕组 id。',
      parameters: {
        bangumiId: { type: 'string', required: true, description: '番剧 id，比如 3883' },
        episodes: { type: 'number', description: '每个字幕组列几集，默认 3' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean', required: true },
            id: { type: 'string' },
            name: { type: 'string' },
            subscribed: { type: 'boolean' },
            info: { type: 'array' },
            groups: { type: 'array' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (!v.ok) return [{ type: 'text', text: `打不开这部番：${v.error}` }];
          const head = `${v.name || '(无名)'} #${v.id}　${v.subscribed ? '已订阅 ★' : '未订阅'}`;
          const info = v.info.length ? `\n${v.info.join(' · ')}` : '';
          const groups = v.groups.length ? `\n\n${v.groups.join('\n')}` : '\n\n没有字幕组信息';
          return [{ type: 'text', text: head + info + groups }];
        },
      },
      async execute(args = {}) {
        const bangumiId = String(args.bangumiId || '').trim();
        if (!bangumiId) return { ok: false, id: '', name: '', subscribed: false, info: [], groups: [], error: 'bangumiId 不能是空的' };
        const per = Math.max(1, Math.min(20, Number(args.episodes) || 3));
        try {
          const d = await mk().bangumi(bangumiId);
          const info = Object.entries(d.more || {}).map(([k, x]) => `${k}：${x}`);
          const groups = [];
          for (const g of Object.values(d.subgroupBangumis || {})) {
            const head = `${g.subscribed ? '★' : '·'} ${g.name}${g.sublang ? `（${g.sublang}）` : ''}　id=${g.dataId}`;
            const eps = (g.records || []).slice(0, per).map((r) => `    ${r.title}　${r.size || ''}　${r.publishAt || ''}`);
            groups.push([head, ...eps].join('\n'));
          }
          return { ok: true, id: d.id || bangumiId, name: d.name, subscribed: !!d.subscribed, info, groups };
        } catch (err) {
          return { ok: false, id: bangumiId, name: '', subscribed: false, info: [], groups: [], error: errText(err) };
        }
      },
    }),
  );

  // ── 6. 展开集数 ──────────────────────────────────────────────
  ctx.tools.register(
    defineTool({
      name: 'mikan_episodes',
      description: '把某部番某个字幕组的集数摊开，一次最多 65 集，带磁力。找「最新一集发没发」时用。',
      parameters: {
        bangumiId: { type: 'string', required: true, description: '番剧 id' },
        subtitleGroupId: { type: 'string', description: '字幕组 id，可空（空就按站点默认）' },
        take: { type: 'number', description: '取多少集，默认 65' },
        limit: { type: 'number', description: '最多显示几条，默认 25' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean', required: true },
            count: { type: 'number' },
            rows: { type: 'array' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (!v.ok) return [{ type: 'text', text: `摊不开：${v.error}` }];
          if (!v.count) return [{ type: 'text', text: '这个字幕组下面一集都没有。' }];
          return [{ type: 'text', text: `共 ${v.count} 集\n${v.rows.join('\n')}` }];
        },
      },
      async execute(args = {}) {
        const bangumiId = String(args.bangumiId || '').trim();
        if (!bangumiId) return { ok: false, count: 0, rows: [], error: 'bangumiId 不能是空的' };
        const take = Math.max(1, Math.min(65, Number(args.take) || 65));
        const limit = Math.max(1, Math.min(65, Number(args.limit) || 25));
        try {
          const items = await mk().bangumiMore(bangumiId, args.subtitleGroupId ? String(args.subtitleGroupId) : '', take);
          return {
            ok: true,
            count: items.length,
            rows: items.slice(0, limit).map((r, i) => recordLine(r, i + 1)),
          };
        } catch (err) {
          return { ok: false, count: 0, rows: [], error: errText(err) };
        }
      },
    }),
  );

  // ── 7. 单集详情 ──────────────────────────────────────────────
  ctx.tools.register(
    defineTool({
      name: 'mikan_episode',
      description: '看一集资源的详情：种子直链、磁力链接、字幕组、文件信息。要下载时拿这两个链接。',
      parameters: {
        episodeId: { type: 'string', required: true, description: '单集 id（资源列表链接末尾那串数字）' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean', required: true },
            title: { type: 'string' },
            bangumi: { type: 'string' },
            tags: { type: 'array' },
            info: { type: 'array' },
            torrent: { type: 'string' },
            magnet: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (!v.ok) return [{ type: 'text', text: `打不开这一集：${v.error}` }];
          const lines = [`${v.title || '(无题)'}`];
          if (v.bangumi) lines.push(`出自：${v.bangumi}`);
          if (v.tags.length) lines.push(`标签：${v.tags.join('/')}`);
          if (v.info.length) lines.push(v.info.join(' · '));
          if (v.magnet) lines.push(`磁力：${v.magnet}`);
          if (v.torrent) lines.push(`种子：${v.torrent}`);
          return [{ type: 'text', text: lines.join('\n') }];
        },
      },
      async execute(args = {}) {
        const episodeId = String(args.episodeId || '').trim();
        if (!episodeId) return { ok: false, title: '', bangumi: '', tags: [], info: [], torrent: '', magnet: '', error: 'episodeId 不能是空的' };
        try {
          const d = await mk().details(episodeId);
          return {
            ok: true,
            title: d.title,
            bangumi: d.name,
            tags: d.tags || [],
            info: Object.entries(d.more || {}).map(([k, x]) => `${k}：${x}`),
            torrent: d.torrent || '',
            magnet: d.magnet || '',
          };
        } catch (err) {
          return { ok: false, title: '', bangumi: '', tags: [], info: [], torrent: '', magnet: '', error: errText(err) };
        }
      },
    }),
  );

  // ── 8. 订阅 ──────────────────────────────────────────────────
  ctx.tools.register(
    defineTool({
      name: 'mikan_subscribe',
      description:
        '订阅一部番。只管某一部，也可以用 subtitleGroupId 只订某个字幕组的版本；不填字幕组就整部订上。',
      parameters: {
        bangumiId: { type: 'string', required: true, description: '番剧 id' },
        subtitleGroupId: { type: 'string', description: '字幕组 id，可空' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean', required: true },
            bangumiId: { type: 'string' },
            raw: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) =>
          v.ok
            ? [{ type: 'text', text: `订阅 #${v.bangumiId} 提交了，站点回：${v.raw || '(空)'}` }]
            : [{ type: 'text', text: `没订上：${v.error}` }],
      },
      async execute(args = {}) {
        const bangumiId = String(args.bangumiId || '').trim();
        if (!bangumiId) return { ok: false, bangumiId: '', raw: '', error: 'bangumiId 不能是空的' };
        try {
          const raw = await mk().subscribeBangumi(bangumiId, args.subtitleGroupId ? String(args.subtitleGroupId) : '');
          return { ok: true, bangumiId, raw: String(raw || '').slice(0, 200) };
        } catch (err) {
          return { ok: false, bangumiId, raw: '', error: errText(err) };
        }
      },
    }),
  );

  // ── 9. 取消订阅 ──────────────────────────────────────────────
  ctx.tools.register(
    defineTool({
      name: 'mikan_unsubscribe',
      description: '取消订阅一部番（或只取消某个字幕组那份）。',
      parameters: {
        bangumiId: { type: 'string', required: true, description: '番剧 id' },
        subtitleGroupId: { type: 'string', description: '字幕组 id，可空' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean', required: true },
            bangumiId: { type: 'string' },
            raw: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) =>
          v.ok
            ? [{ type: 'text', text: `取消 #${v.bangumiId} 的订阅提交了，站点回：${v.raw || '(空)'}` }]
            : [{ type: 'text', text: `没退掉：${v.error}` }],
      },
      async execute(args = {}) {
        const bangumiId = String(args.bangumiId || '').trim();
        if (!bangumiId) return { ok: false, bangumiId: '', raw: '', error: 'bangumiId 不能是空的' };
        try {
          const raw = await mk().unsubscribeBangumi(bangumiId, args.subtitleGroupId ? String(args.subtitleGroupId) : '');
          return { ok: true, bangumiId, raw: String(raw || '').slice(0, 200) };
        } catch (err) {
          return { ok: false, bangumiId, raw: '', error: errText(err) };
        }
      },
    }),
  );

  // ── 10. 退出 ─────────────────────────────────────────────────
  ctx.tools.register(
    defineTool({
      name: 'mikan_logout',
      description: '退出蜜柑登录，顺手把本地 cookie 清掉。',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean', required: true },
            error: { type: 'string' },
          },
        },
        render: (_a, v) =>
          v.ok ? [{ type: 'text', text: '退了，本地 cookie 也清了。' }] : [{ type: 'text', text: `退不掉：${v.error}` }],
      },
      async execute() {
        try {
          await mk().logout();
          mk().clearCookies();
          return { ok: true };
        } catch (err) {
          try {
            mk().clearCookies();
          } catch {}
          return { ok: false, error: errText(err) };
        }
      },
    }),
  );
}
