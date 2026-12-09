/**
 * Mikan Project (mikanani.me) HTTP client — ported for DSH by bigfatfish2026, 2026-11-01.
 *
 * 来源：https://github.com/iota9star/mikan_flutter 的 `api/src/mikan.ts` 与 `api/src/utils.ts`
 * 版权：Copyright the mikan_flutter contributors
 * 许可：Apache License 2.0（见同目录 LICENSE / NOTICE）
 *
 * 改动说明（依 Apache-2.0 §4(b) 声明）：
 *   - TypeScript → JavaScript（ESM），类型注解与 types.ts 的接口声明去掉。
 *   - 去掉 Flutter 侧的 `fjs.bridge_call` cookie 桥，换成本进程内的 cookie jar，
 *     落盘到 cookieFile（默认 ~/.dsh/mikan-cookies.json，0600）。
 *   - dayjs 换成原生 Date，`formatPublishAt` 输出格式保持一致。
 *   - 其余请求路径、表单字段、选择器与解析逻辑逐条照搬，未改语义。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { load } from 'cheerio';

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/113.0.0.0 Safari/537.36 MikanProject/1.0.0';

const BASE_URLS = ['https://mikanime.tv', 'https://mikanani.me'];
const REQUEST_TIMEOUT_MS = 15000;

// ── utils.ts 照搬 ─────────────────────────────────────────────

export function trim(v) {
  return typeof v === 'string' ? v.trim() : String(v ?? '');
}

export function isBlank(v) {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

const KEYWORDS = {
  '720p': '720P', '1080p': '1080P', '480p': '480P', big5: '繁', mp4: 'MP4', mkv: 'MKV',
  hevc: 'HEVC', '简日': '简日', '双语': '双语', chs: '简', gb: '简', 'web-dl': 'WEB-DL',
  avc: 'AVC', '繁体': '繁', cht: '繁', '简体': '简', '合集': '合集', '内封': '内嵌',
  '内挂': '内嵌', '内嵌': '内嵌', '繁日': '繁日', '10bit': '10bit', '外挂': '外挂',
  '简繁': '简繁', '搬运': '搬运', '简中': '简中', '繁中': '繁中', '国漫': '国漫',
  x264: 'x264', x265: 'x265', dvdrip: 'DVDRip', '8bit': '8bit', aac: 'AAC', flac: 'FLAC',
  '粤语': '粤语', tvb: 'TVB', srt: 'SRT', '2160p': '2160P', 'web-rip': 'WEB-Rip',
  webrip: 'WEB-Rip', opusx2: 'OPUSx2', opusx3: 'OPUSx3', opus: 'OPUS', 'opus 5.1': 'OPUS 5.1',
  h264: 'H264', 'h.264': 'H264', 'h.265': 'HEVC', ova: 'OVA', bd: 'BD', bdrip: 'BDrip',
  '无修版': '无修版', '无修正': '无修正', '怀旧老番': '怀旧老番', '剧场版': '剧场版',
  tvrip: 'TVrip', '国语': '国语', '60fps': '60FPS', sp: 'SP', hdr: 'HDR', ost: 'OST',
  oad: 'OAD', movie: 'Movie', ac3: 'AC3', 'hdtv-rip': 'HDTV-Rip', '3840x2160': '4K',
  '4k': '4K', truehd: 'TrueHD', main10p: 'Main10P', yuv420p8: 'YUV420P8', '重制版': '重制版',
  '50fps': '50FPS', 'tv未放送': 'TV未放送', '特别篇': '特别篇', '网盘': '网盘', '網盤': '网盘',
  baha: '巴哈', '1920x1080': '1080P', '1280x720': '720P', ass: 'ASS',
};

const WEEK_SECTION_NAMES = {
  '星期一': '星期一', '星期二': '星期二', '星期三': '星期三', '星期四': '星期四',
  '星期五': '星期五', '星期六': '星期六', '星期日': '星期日',
  '月': '星期一', '火': '星期二', '水': '星期三', '木': '星期四', '金': '星期五',
  '土': '星期六', '日': '星期日', '剧场版': '剧场版', '剧': '剧场版', ova: 'OVA', o: 'OVA',
};

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 原实现用 dayjs('YYYY/MM/DD HH:mm')，这里手写解析，输出 `M月D日周X HH:mm`。 */
export function formatPublishAt(dateStr) {
  if (!dateStr) return dateStr;
  const m = String(dateStr).match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})[ T](\d{1,2}):(\d{2})/);
  if (!m) return dateStr;
  const [, y, mo, d, hh, mm] = m;
  const dt = new Date(Number(y), Number(mo) - 1, Number(d));
  const wd = WEEKDAYS[dt.getDay()];
  return `${Number(mo)}月${Number(d)}日${wd} ${String(hh).padStart(2, '0')}:${mm}`;
}

export function parseTagsAndTitle(text) {
  const temp = String(text ?? '').replace(/【/g, '[').replace(/】/g, ']');
  const tags = new Set();
  const lower = temp.toLowerCase();
  for (const [k, v] of Object.entries(KEYWORDS)) {
    if (lower.includes(k)) tags.add(v);
  }
  return { title: temp, tags: Array.from(tags).sort((a, b) => b.localeCompare(a)) };
}

export function getWeekSectionName(name) {
  return WEEK_SECTION_NAMES[name] || name;
}

// ── cookie jar ───────────────────────────────────────────────

/** 极简 cookie 罐：只按 host 存 name=value，够蜜柑这种单站登录用。 */
class CookieJar {
  constructor(file) {
    this.file = file;
    this.store = {}; // host -> {name: value}
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const data = JSON.parse(raw);
      if (data && typeof data === 'object') this.store = data;
    } catch {
      this.store = {};
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.store), { mode: 0o600 });
      try {
        fs.chmodSync(this.file, 0o600);
      } catch {}
    } catch {}
  }

  header(host) {
    const jar = this.store[host] || {};
    return Object.entries(jar)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  absorb(response, host) {
    const headers =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : [response.headers.get('set-cookie')].filter(Boolean);
    if (!headers.length) return;
    const jar = this.store[host] || (this.store[host] = {});
    for (const line of headers) {
      for (const piece of String(line).split(/,(?=[^;]+=)/)) {
        const first = piece.split(';')[0];
        const eq = first.indexOf('=');
        if (eq <= 0) continue;
        const name = first.slice(0, eq).trim();
        const value = first.slice(eq + 1).trim();
        if (!name) continue;
        if (/expires=Thu, 01 Jan 1970/i.test(piece) || value === '') delete jar[name];
        else jar[name] = value;
      }
    }
    this.save();
  }

  clear(host) {
    if (host) delete this.store[host];
    else this.store = {};
    this.save();
  }

  count(host) {
    const jar = this.store[host] || {};
    return Object.keys(jar).length;
  }
}

// ── 客户端 ───────────────────────────────────────────────────

export class MikanClient {
  constructor(config = {}) {
    this.baseUrl = config.baseUrl || BASE_URLS[BASE_URLS.length - 1];
    this.timeoutMs = config.timeoutMs || REQUEST_TIMEOUT_MS;
    this.cookieFile =
      config.cookieFile || path.join(os.homedir(), '.dsh', 'mikan-cookies.json');
    this.jar = new CookieJar(this.cookieFile);
  }

  getBaseUrl() {
    return this.baseUrl;
  }

  setBaseUrl(url) {
    this.baseUrl = String(url || '').replace(/\/+$/, '');
  }

  getAvailableBaseUrls() {
    return [...BASE_URLS];
  }

  host() {
    try {
      return new URL(this.baseUrl).hostname;
    } catch {
      return 'mikanani.me';
    }
  }

  hasCookies() {
    return this.jar.count(this.host()) > 0;
  }

  clearCookies() {
    this.jar.clear(this.host());
  }

  // ==================== 接口方法 ====================

  async index(year, seasonStr) {
    const url =
      year && seasonStr
        ? `${this.baseUrl}/Home/BangumiCoverFlow?year=${year}&seasonStr=${encodeURIComponent(seasonStr)}`
        : this.baseUrl;
    const html = await this.fetchHtml(url);
    const $ = load(html);
    return this.parseIndex($);
  }

  async season(year, seasonStr) {
    const url = `${this.baseUrl}/Home/BangumiCoverFlowByDayOfWeek?year=${year}&seasonStr=${encodeURIComponent(seasonStr)}`;
    const html = await this.fetchHtml(url);
    return this.parseSeason(load(html));
  }

  async day(predate = 0, enddate = 1) {
    const url = `${this.baseUrl}/Home/EpisodeUpdateRows?predate=${predate}&enddate=${enddate}`;
    const html = await this.fetchHtml(url);
    return this.parseDay(load(html));
  }

  async ova() {
    return this.day(-1, -1);
  }

  async search(searchstr, subgroupid = '', page = 1) {
    const params = new URLSearchParams({ searchstr, page: String(page) });
    if (subgroupid) params.append('subgroupid', subgroupid);
    const url = `${this.baseUrl}/Home/Search?${params.toString()}`;
    const html = await this.fetchHtml(url);
    return this.parseSearch(load(html));
  }

  async list(page = 1) {
    const url = `${this.baseUrl}/Home/Classic/${page}`;
    const html = await this.fetchHtml(url);
    return this.parseList(load(html));
  }

  async subgroup(subgroupId) {
    const url = `${this.baseUrl}/Home/PublishGroup/${subgroupId}`;
    const html = await this.fetchHtml(url);
    return this.parseSubgroup(load(html));
  }

  async bangumi(bangumiId) {
    const url = `${this.baseUrl}/Home/Bangumi/${bangumiId}`;
    const html = await this.fetchHtml(url);
    return this.parseBangumi(load(html));
  }

  async bangumiMore(bangumiId, subtitleGroupId, take = 65) {
    const params = new URLSearchParams();
    params.append('bangumiId', String(bangumiId));
    if (subtitleGroupId != null && subtitleGroupId !== '') {
      params.append('subtitleGroupId', String(subtitleGroupId));
    }
    params.append('take', String(take));
    const url = `${this.baseUrl}/Home/ExpandEpisodeTable?${params.toString()}`;
    const html = await this.fetchHtml(url);
    return this.parseBangumiMore(load(html));
  }

  async details(episodeId) {
    const url = `${this.baseUrl}/Home/Episode/${episodeId}`;
    const html = await this.fetchHtml(url);
    return this.parseRecordDetail(load(html));
  }

  async getMySubscribed() {
    const url = `${this.baseUrl}/Home/MyBangumi`;
    const html = await this.fetchHtml(url);
    return this.parseMySubscribed(load(html));
  }

  async mySubscribedSeasonBangumi(year, seasonStr) {
    const params = new URLSearchParams({ year, seasonStr });
    const url = `${this.baseUrl}/Home/BangumiCoverFlow?${params.toString()}`;
    const html = await this.fetchHtml(url);
    return this.parseMySubscribed(load(html));
  }

  async getUser() {
    const html = await this.fetchHtml(this.baseUrl);
    return this.parseUser(load(html));
  }

  async logout() {
    const html = await this.fetchHtml(this.baseUrl);
    const $ = this.ensureAuthPageAvailable(html, '退出登录');
    const token = trim(
      $('#logoutForm input[name=__RequestVerificationToken], #mobileLogoutForm input[name=__RequestVerificationToken], #login input[name=__RequestVerificationToken]')
        .first()
        .attr('value') || '',
    );
    if (!token) {
      this.jar.clear(this.host());
      return true;
    }
    const logoutUrl = `${this.baseUrl}/Account/Logout`;
    const headers = {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': USER_AGENT,
      Referer: this.baseUrl,
      Origin: this.baseUrl,
    };
    const cookie = this.jar.header(this.host());
    if (cookie) headers.Cookie = cookie;
    const response = await this.fetchWithTimeout(logoutUrl, {
      method: 'POST',
      headers,
      body: new URLSearchParams({ __RequestVerificationToken: token }).toString(),
      redirect: 'manual',
    });
    this.jar.absorb(response, this.host());
    this.jar.clear(this.host());
    return true;
  }

  async login(userName, password, returnUrl = '') {
    const loginUrl = `${this.baseUrl}/Account/Login`;
    const html = await this.fetchHtml(loginUrl);
    const $ = this.ensureAuthPageAvailable(html, '登录');
    const loginForm = this.resolveLoginForm($);
    const token =
      trim(loginForm.find('input[name=__RequestVerificationToken]').first().attr('value') || '') ||
      this.parseRefreshLoginToken($);
    const action = trim(loginForm.attr('action') || '');
    const postUrl = this.resolveRedirectUrl(action || '/Account/Login');

    const params = new URLSearchParams();
    params.append('UserName', userName);
    params.append('Password', password);
    params.append('RememberMe', 'true');
    params.append('RememberMe', 'false');
    params.append('__RequestVerificationToken', token || '');
    if (returnUrl) params.append('ReturnUrl', returnUrl);

    const cookie = this.jar.header(this.host());
    const headers = {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': USER_AGENT,
      Referer: loginUrl,
      Origin: this.baseUrl,
    };
    if (cookie) headers.Cookie = cookie;

    const response = await this.fetchWithTimeout(postUrl, {
      method: 'POST',
      headers,
      body: params.toString(),
      redirect: 'manual',
    });
    this.jar.absorb(response, this.host());

    if (response.status === 302 || response.status === 301) {
      const location = response.headers.get('location');
      if (location) return await this.fetchHtml(this.resolveRedirectUrl(location));
    }

    const responseHtml = await response.text();
    this.validateLoginResponse(responseHtml);
    return responseHtml;
  }

  async subscribeBangumi(bangumiId, subtitleGroupId) {
    return await this.postJson('SubscribeBangumi', bangumiId, subtitleGroupId);
  }

  async unsubscribeBangumi(bangumiId, subtitleGroupId) {
    return await this.postJson('UnsubscribeBangumi', bangumiId, subtitleGroupId);
  }

  async postJson(action, bangumiId, subtitleGroupId) {
    const data = { BangumiID: bangumiId };
    if (subtitleGroupId) data.SubtitleGroupID = subtitleGroupId;
    const headers = { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT };
    const cookie = this.jar.header(this.host());
    if (cookie) headers.Cookie = cookie;
    const response = await this.fetchWithTimeout(`${this.baseUrl}/Home/${action}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(data),
    });
    this.jar.absorb(response, this.host());
    return await response.text();
  }

  // ==================== 解析（照搬原实现） ====================

  parseIndex($) {
    const bangumiRows = this.parseSeason($);
    const rss = this.parseDay($);
    const carousels = this.parseCarousel($);
    const years = this.parseYearSeason($);
    const user = this.parseUser($);
    const announcements = this.parseAnnouncement($);

    const groupedRss = {};
    for (const item of rss) {
      if (item.id && !groupedRss[item.id]) groupedRss[item.id] = [];
      if (item.id) groupedRss[item.id].push(item);
    }
    return { years, bangumiRows, rss: groupedRss, carousels, user: user || undefined, announcements };
  }

  parseSeason($) {
    const rows = [];
    $('div.sk-bangumi').each((_, rowEle) => {
      const $row = $(rowEle);
      const rowName = trim($row.children().first().text());
      const row = {
        name: rowName,
        sname: getWeekSectionName(rowName),
        num: 0,
        updatedNum: 0,
        subscribedNum: 0,
        subscribedUpdatedNum: 0,
        bangumis: [],
      };
      const bangumis = [];
      $row.find('li').each((_, ele) => {
        const $li = $(ele);
        const $span = $li.find('span').first();
        const dataSrc = ($span.attr('data-src') || '').split('?')[0].trim();
        const $anText = $li.find('.an-text');
        const $dateTextTitle = $li.find('.date-text[title]');
        const $dateTexts = $li.find('.date-text');
        let updateAt = '';
        if ($dateTexts.length > 0) updateAt = $dateTexts.first().text().trim() || '';
        bangumis.push({
          id: ($span.attr('data-bangumiid') || '').trim(),
          cover: this.baseUrl + dataSrc,
          name: trim($anText.attr('title') || $dateTextTitle.attr('title') || ''),
          subscribed: $li.find('.active').length > 0,
          num: parseInt($li.find('.num-node').text().trim() || '0', 10) || 0,
          grey: $li.find('span.greyout').length > 0,
          updateAt,
          week: row.name,
        });
      });
      row.num = bangumis.length;
      row.updatedNum = bangumis.filter((b) => (b.num ?? 0) > 0).length;
      row.subscribedNum = bangumis.filter((b) => b.subscribed).length;
      row.subscribedUpdatedNum = bangumis.filter((b) => b.subscribed && (b.num ?? 0) > 0).length;
      bangumis.sort((a, b) => {
        if (a.grey && b.grey) {
          if (a.subscribed && b.subscribed) return 0;
          return a.subscribed ? -1 : 1;
        }
        if (a.grey) return 1;
        if (b.grey) return -1;
        if (a.subscribed && b.subscribed) return 0;
        return a.subscribed ? -1 : 1;
      });
      row.bangumis = bangumis;
      rows.push(row);
    });
    return rows;
  }

  parseDay($) {
    const items = [];
    $('#an-list-res .my-rss-item').each((_, ele) => {
      const $item = $(ele);
      const record = {
        id: '', name: '', title: '', tags: [], cover: '',
        torrent: '', magnet: '', url: '', size: '', publishAt: '', groups: [],
      };
      const $thumb = $item.find('div.sk-col.rss-thumb');
      const style = $thumb.attr('style');
      if (style) {
        const match = style.match(/\((.*)\)/);
        if (match) record.cover = this.baseUrl + match[1];
      }
      const $nameLink = $item.find('div.sk-col.rss-name > div > a');
      if ($nameLink.length > 0) {
        record.name = trim($nameLink.text());
        const href = $nameLink.attr('href');
        if (href) record.id = href.substring(14).split('#')[0];
      }
      const $links = $item.find('div.sk-col.rss-name > a');
      if ($links.length > 0) {
        const $link0 = $links.eq(0);
        record.torrent = this.baseUrl + ($link0.attr('href') || '');
        const $span = $link0.find('span');
        let titleText = $link0.text();
        if ($span.length > 0) {
          record.size = $span.text().replace(/[\[\]]/g, '').trim();
          $span.remove();
          titleText = $link0.text();
        }
        if (titleText) {
          const result = parseTagsAndTitle(titleText);
          record.title = result.title;
          record.tags = result.tags;
        }
        record.magnet = $links.eq(1).attr('data-clipboard-text') || '';
        record.url = this.baseUrl + ($links.eq(2).attr('href') || '');
      }
      const publishAtText = $item.find('div.sk-col.pull-right').text() || '';
      record.publishAt = formatPublishAt(publishAtText.trim());
      items.push(record);
    });
    return items;
  }

  parseUser($) {
    const name = trim($('#user-name .text-right').first().text() || '');
    const avatar = trim($('#user-welcome #head-pic').attr('src') || '');
    const token = trim($('#login input[name=__RequestVerificationToken]').attr('value') || '');
    const rss = trim($('#an-episode-updates .mikan-rss').attr('href') || '');
    if (!name && !avatar && !token && !rss) return null;
    return {
      name: name || undefined,
      avatar: avatar ? this.baseUrl + avatar : undefined,
      token: token || undefined,
      rss: rss ? this.baseUrl + rss : undefined,
    };
  }

  parseRefreshLoginToken($) {
    return (
      trim(
        $('#loginForm input[name=__RequestVerificationToken], #mobileLoginForm input[name=__RequestVerificationToken], #login input[name=__RequestVerificationToken], form[action*="/Account/Login"] input[name=__RequestVerificationToken]')
          .first()
          .attr('value') || '',
      ) || null
    );
  }

  parseSearch($) {
    const subgroups = [];
    $('div.leftbar-container .leftbar-item .subgroup-longname').each((_, ele) => {
      const $ele = $(ele);
      const id = ($ele.attr('data-subgroupid') || '').trim();
      if (id) subgroups.push({ id, name: trim($ele.text()) });
    });

    const bangumis = [];
    $('div.central-container > ul > li').each((_, ele) => {
      const $ele = $(ele);
      const href = trim($ele.find('a').attr('href') || '');
      const dataSrc = ($ele.find('span').attr('data-src') || '').split('?')[0].trim();
      bangumis.push({
        id: href.replace('/Home/Bangumi/', ''),
        cover: this.baseUrl + dataSrc,
        name: trim($ele.find('.an-text').attr('title') || ''),
        subscribed: false,
        grey: false,
        updateAt: '',
        week: '',
        num: 0,
      });
    });

    const records = [];
    $('tr.js-search-results-row').each((_, ele) => {
      const $row = $(ele);
      const $tds = $row.find('td');
      if ($tds.length < 5) return;
      const $link = $tds.eq(1).children().first();
      const titleText = trim($link.text() || '');
      const result = parseTagsAndTitle(titleText);
      records.push({
        url: this.baseUrl + ($link.attr('href') || ''),
        title: result.title,
        tags: result.tags,
        size: trim($tds.eq(2).text() || ''),
        publishAt: formatPublishAt(trim($tds.eq(3).text() || '')),
        magnet: $tds.eq(1).children().eq(1).attr('data-clipboard-text') || '',
        torrent: this.baseUrl + ($tds.eq(4).children().first().attr('href') || ''),
      });
    });
    return { bangumis, subgroups, records };
  }

  parseList($) {
    const records = [];
    $('#sk-body > table > tbody > tr').each((_, ele) => {
      const $row = $(ele);
      const $tds = $row.children();
      if ($tds.length < 5) return;
      const record = { groups: [], title: '', tags: [], url: '', magnet: '', size: '', torrent: '', publishAt: '' };
      record.publishAt = formatPublishAt(trim($tds.eq(0).text() || ''));

      const $groupsTd = $tds.eq(1);
      const $lis = $groupsTd.find('li');
      const groups = [];
      if ($lis.length > 0) {
        $lis.each((_, li) => {
          const $a = $(li).children().first();
          groups.push({ id: ($a.attr('href') || '').substring(19), name: trim($a.text()) });
        });
      } else if ($groupsTd.children().length > 0) {
        const $a = $groupsTd.children().first();
        groups.push({ id: ($a.attr('href') || '').substring(19), name: trim($a.text()) });
      } else {
        groups.push({ name: trim($groupsTd.text()) });
      }
      record.groups = groups;

      const $link = $tds.eq(2).children().first();
      const titleText = trim($link.text() || '');
      if (titleText) {
        const result = parseTagsAndTitle(titleText);
        record.title = result.title;
        record.tags = result.tags;
      }
      record.url = this.baseUrl + ($link.attr('href') || '');
      record.magnet = $tds.eq(2).children().eq(1).attr('data-clipboard-text') || '';
      record.size = trim($tds.eq(3).text() || '');
      record.torrent = this.baseUrl + ($tds.eq(4).children().first().attr('href') || '');
      records.push(record);
    });
    return records;
  }

  parseCarousel($) {
    const carousels = [];
    $('#myCarousel > div.carousel-inner > div.item.carousel-bg').each((_, ele) => {
      const $ele = $(ele);
      const style = $ele.attr('style') || '';
      const coverMatch = style.match(/'([^']+)'/);
      const onClick = $ele.attr('onclick') || '';
      const idMatch = onClick.match(/'([^']+)'/);
      carousels.push({
        cover: this.baseUrl + (coverMatch ? coverMatch[1] : ''),
        id: idMatch ? idMatch[1].substring(idMatch[1].lastIndexOf('/') + 1) : '',
      });
    });
    return carousels;
  }

  parseYearSeason($) {
    const selected = trim($('#sk-data-nav .date-select div.date-text').text() || '');
    const yearSeasons = [];
    $('#sk-data-nav > div > ul.navbar-nav.date-select > li > ul > li').each((_, ele) => {
      const $li = $(ele);
      const year = { year: trim($li.children().first().text()), seasons: [] };
      $li.children()
        .eq(1)
        .children()
        .each((_, e) => {
          const $a = $(e).children().first();
          const y = trim($a.attr('data-year') || '');
          const s = $a.attr('data-season') || '';
          const title = `${y} ${trim($a.text())}`;
          year.seasons.push({ year: y, season: s, title, active: title === selected });
        });
      yearSeasons.push(year);
    });
    return yearSeasons;
  }

  parseSubgroup($) {
    const galleries = [];
    $('#js-sort-wrapper > div.pubgroup-timeline-item[data-index]').each((_, ele) => {
      const $item = $(ele);
      const title = `${trim($item.find('.pubgroup-date').text())} ${trim($item.find('.pubgroup-season').text())}`;
      const bangumis = [];
      $item.find('li[data-bangumiid]').each((_, e) => {
        const $e = $(e);
        bangumis.push({
          id: ($e.attr('data-bangumiid') || '').trim(),
          name: trim($e.find('div.an-info-group > a').attr('title') || ''),
          subscribed: $e.find('.an-info-icon.active').length > 0,
          grey: false,
          updateAt: '',
          week: '',
          cover:
            this.baseUrl +
            ((($e.find('span[data-bangumiid]').attr('data-src') || '')).split('?')[0].trim() || ''),
          num: 0,
        });
      });
      const uniqueBangumis = Array.from(new Map(bangumis.map((b) => [b.id, b])).values());
      uniqueBangumis.sort((a, b) => {
        if (a.subscribed && b.subscribed) return 0;
        return a.subscribed ? -1 : 1;
      });
      galleries.push({
        year: title.split(' ')[0] || '',
        season: title.split(' ').slice(1).join(' ') || '',
        title,
        active: $item.find('.pubgroup-season.current-season').length > 0,
        bangumis: uniqueBangumis,
      });
    });
    return galleries;
  }

  parseBangumi($) {
    const $link = $('#sk-container > div.pull-left.leftbar-container > p.bangumi-title > a');
    const id = ($link.attr('href') || '').split('=')[1] || '';
    const $poster = $('#sk-container > div.pull-left.leftbar-container > div.bangumi-poster');
    const coverMatch = ($poster.attr('style') || '').match(/'([^']+)'/);
    const cover = this.baseUrl + (coverMatch ? coverMatch[1].split('?')[0] : '');
    const name = trim($('#sk-container > div.pull-left.leftbar-container > p.bangumi-title').text() || '');
    let intro = trim($('#sk-container > div.central-container > p').text() || '');
    if (intro) intro = '\u3000\u3000' + intro.replace(/\n/g, '\n\u3000\u3000');

    const $subscribedBadge = $('#sk-container .subscribed-badge');
    const subscribed =
      $subscribedBadge.length > 0 ? ($subscribedBadge.attr('style') || '').trim().length === 0 : false;

    const more = {};
    $('#sk-container > div.pull-left.leftbar-container > p.bangumi-info').each((_, ele) => {
      const $ele = $(ele);
      const text = trim($ele.text());
      const parts = text.split('：');
      if (parts.length === 2) more[trim(parts[0].replace('番组计划链接', ''))] = trim(parts[1]);
    });

    const subgroupBangumis = {};
    const $tables = $('#sk-container > div.central-container > div.episode-table > table');
    const $subs = $('.subgroup-text');
    $tables.each((i, table) => {
      const $sub = $subs.eq(i);
      const subgroupBangumi = this.parseSubgroupBangumi($sub);
      const records = [];
      $(table)
        .find('tbody > tr')
        .each((_, tr) => {
          records.push(this.parseRecordItemFromRow($(tr)));
        });
      subgroupBangumi.records = records;
      subgroupBangumis[subgroupBangumi.dataId] = subgroupBangumi;
    });

    return { id, cover, name, intro, subscribed, more, subgroupBangumis };
  }

  parseSubgroupBangumi($sub) {
    const dataId = $sub.attr('id') || '';
    let name = '';
    const $firstNode = $sub.children().first();
    if ($firstNode.length > 0) {
      const contents = $firstNode.contents();
      let firstNodeText = '';
      for (let i = 0; i < contents.length; i++) {
        const node = contents[i];
        const nodeType = node.type;
        const nodeText = node.nodeValue || '';
        const trimmedText = nodeText.trim();
        if (!firstNodeText && nodeType === 'text' && trimmedText) {
          firstNodeText = trim(trimmedText);
          break;
        }
      }
      if (firstNodeText) name = firstNodeText;
      else {
        const $dropdown = $sub.find('.dropdown span');
        if ($dropdown.length > 0) name = trim($dropdown.text());
        else {
          const $firstChild = $firstNode.children().first();
          name = $firstChild.length > 0 ? trim($firstChild.text()) : trim($firstNode.text());
        }
      }
    }
    if (!name || name.trim() === '') name = '生肉/不明字幕';

    // 订阅判据：蜜柑在字幕组区块里给「订阅/修改订阅」按钮打 js-subscribe_bangumi_page，
    // 已订阅的那一组会多一个 active 类（按钮文字变成「修改订阅」）。
    // 旧判据看 span.subscribed 的 style 属性是否存在，站点只要换个隐藏方式（class/hidden）
    // 就会整页判成已订阅或整页判成未订阅；这里改成以 active 为准，旧的只做兜底。
    const $subele = $sub.find('.subscribed');
    const legacySubscribed = $subele.attr('style') === undefined;
    const $subscribeButtons = $sub.find('a.js-subscribe_bangumi_page');
    const subscribed =
      $subscribeButtons.length > 0
        ? $subscribeButtons.filter('.active').length > 0
        : legacySubscribed;
    const sublang = trim($subele.text() || '');

    let state = -1;
    if (subscribed) {
      if (sublang === '简中') state = 1;
      else if (sublang === '繁中') state = 2;
      else state = 0;
    }

    const $rss = $sub.find('.mikan-rss');
    const rssHref = $rss.attr('href');
    const rss = rssHref ? this.baseUrl + rssHref : undefined;

    const subgroups = [];
    $sub.find('a[href*="/Home/PublishGroup/"]').each((_, ele) => {
      const $a = load(ele);
      subgroups.push({
        id: ($a('a').attr('href') || '').split('/').pop(),
        name: trim($a('a').text()),
      });
    });

    return {
      dataId,
      name,
      subscribed,
      sublang: sublang || undefined,
      rss,
      state,
      subgroups,
      records: [],
    };
  }

  parseRecordItemFromRow($row) {
    const $td1 = $row.children().eq(1);
    const magnet = $td1.children().eq(1).attr('data-clipboard-text') || '';
    const $link = $td1.children().first();
    const titleText = trim($link.text() || '');
    const result = parseTagsAndTitle(titleText);
    const $td2 = $row.children().eq(2);
    const sizeText = trim($td2.text() || '');
    const $td3 = $row.children().eq(3);
    const publishAtText = trim($td3.text() || '');
    const $td4 = $row.children().eq(4);
    const torrentHref = $td4.children().first().attr('href') || '';
    return {
      magnet,
      title: result.title,
      tags: result.tags,
      url: this.baseUrl + ($link.attr('href') || ''),
      size: sizeText,
      publishAt: formatPublishAt(publishAtText),
      torrent: this.baseUrl + torrentHref,
    };
  }

  parseRecordItemFromRowAlt($row) {
    const $td0 = $row.children().eq(0);
    const magnet = $td0.find('input').attr('data-magnet') || '';
    const $td1 = $row.children().eq(1);
    const $link = $td1.find('a.magnet-link-wrap').first();
    const titleText = trim($link.text() || '');
    const result = parseTagsAndTitle(titleText);
    const $td2 = $row.children().eq(2);
    const size = trim($td2.text() || '');
    const $td3 = $row.children().eq(3);
    const publishAt = formatPublishAt(trim($td3.text() || ''));
    const $td4 = $row.children().eq(4);
    const torrent = this.baseUrl + ($td4.find('a').attr('href') || '');
    return {
      magnet,
      title: result.title,
      tags: result.tags,
      url: this.baseUrl + ($link.attr('href') || ''),
      size,
      publishAt,
      torrent,
    };
  }

  parseRecordDetail($) {
    const id =
      $('#sk-container > div.pull-left.leftbar-container > div.leftbar-nav > button').attr('data-bangumiid') || '';
    const $poster = $('#sk-container > div.pull-left.leftbar-container > div.bangumi-poster');
    const coverMatch = ($poster.attr('style') || '').match(/'([^']+)'/);
    const cover = this.baseUrl + (coverMatch ? coverMatch[1].split('?')[0] : '');
    const name = trim($('#sk-container > div.pull-left.leftbar-container > p.bangumi-title').text() || '');
    const title = trim($('#sk-container > div.central-container > div.episode-header > p').text() || '');
    let tags = [];
    let parsedTitle = '';
    if (title) {
      const result = parseTagsAndTitle(title);
      parsedTitle = result.title;
      tags = result.tags;
    }
    const $subscribedBadge = $('#sk-container .subscribed-badge');
    const subscribed =
      $subscribedBadge.length > 0 ? ($subscribedBadge.attr('style') || '').trim().length === 0 : false;

    const more = {};
    $('#sk-container > div.pull-left.leftbar-container > p.bangumi-info').each((_, ele) => {
      const $ele = $(ele);
      const parts = trim($ele.text()).split('：');
      if (parts.length === 2) more[trim(parts[0])] = trim(parts[1]);
    });

    let torrent = '';
    let magnet = '';
    $('#sk-container > div.pull-left.leftbar-container > div.leftbar-nav > a').each((_, ele) => {
      const $a = $(ele);
      const text = trim($a.text());
      if (text === '下载种子') torrent = this.baseUrl + ($a.attr('href') || '');
      else if (text === '磁力链接') magnet = $a.attr('href') || '';
    });

    const $desc = $('#sk-container > div.central-container > div.episode-desc');
    $desc.children().each((_, ele) => {
      const $ele = $(ele);
      if (($ele.attr('style') || '').trim() === 'margin-top: -10px; margin-bottom: 10px;') $ele.remove();
    });
    const intro = trim($desc.html() || '');

    return { id, cover, name, title: parsedTitle, tags, subscribed, more, torrent, magnet, intro };
  }

  parseBangumiMore($) {
    const records = [];
    $('tbody > tr').each((_, ele) => {
      records.push(this.parseRecordItemFromRowAlt($(ele)));
    });
    return records;
  }

  parseMySubscribed($) {
    const bangumis = [];
    $('li').each((_, ele) => {
      const $li = $(ele);
      const $span = $li.find('span').first();
      const bangumiId = $span.attr('data-bangumiid');
      if (!bangumiId) return;
      const $dateTexts = $li.find('.date-text');
      let updateAt = '';
      if ($dateTexts.length > 0) updateAt = $dateTexts.first().text().trim() || '';
      const name = trim($li.find('.an-text').attr('title') || $li.find('.date-text[title]').attr('title') || '');
      bangumis.push({
        id: bangumiId.trim(),
        cover: this.baseUrl + ((($span.attr('data-src') || '').split('?')[0] || '').trim()),
        name,
        subscribed: $li.find('.active').length > 0,
        num: parseInt($li.find('.num-node').text().trim() || '0', 10) || 0,
        grey: $li.find('span.greyout').length > 0,
        updateAt,
        week: '',
      });
    });
    return bangumis;
  }

  parseAnnouncement($) {
    const announcements = [];
    $('.announcement-popover-content > div').each((_, ele) => {
      const $div = $(ele);
      const $date = $div.find('.anndate');
      const date = trim($date.text() || '');
      $date.remove();
      const nodes = [];
      $div.contents().each((_, node) => {
        if (node.type === 'text') nodes.push({ text: trim(node.nodeValue || '') });
        else if (node.type === 'tag') {
          const $tag = $(node);
          if (node.tagName === 'a') {
            nodes.push({ text: `{${trim($tag.text())}}`, place: $tag.attr('href'), type: 'url' });
          } else if (node.tagName === 'b') {
            nodes.push({ text: `{${trim($tag.text())}}`, type: 'bold' });
          } else {
            nodes.push({ text: trim($tag.text()) });
          }
        }
      });
      announcements.push({ date, nodes });
    });
    return announcements;
  }

  // ==================== 内部工具（照搬） ====================

  normalizeText(text) {
    return trim(String(text).replace(/\s+/g, ' '));
  }

  isChallengePage($) {
    const title = this.normalizeText($('title').first().text() || '');
    const bodyText = this.normalizeText($('body').text() || '');
    return title.includes('Just a moment') || bodyText.includes('Enable JavaScript and cookies to continue');
  }

  ensureAuthPageAvailable(html, actionLabel) {
    const $ = load(html);
    if (this.isChallengePage($)) throw new Error(`${actionLabel}请求被站点验证拦截，请稍后重试`);
    return $;
  }

  collectAuthMessages($) {
    const selectors = [
      '.validation-summary-errors li', '.validation-summary-errors', '.field-validation-error',
      '.text-danger', '.js-login-error', '.m-login-error',
    ];
    const messages = [];
    for (const selector of selectors) {
      $(selector).each((_, ele) => {
        const text = this.normalizeText($(ele).text() || '');
        if (text) messages.push(text);
      });
    }
    return Array.from(new Set(messages));
  }

  buildAuthErrorMessage($, fallback) {
    const messages = this.collectAuthMessages($);
    return messages[0] || fallback;
  }

  resolveLoginForm($) {
    const forms = [
      $('form[action*="/Account/Login?ReturnUrl="]').first(),
      $('#loginForm').first(),
      $('#login').first(),
      $('#mobileLoginForm').first(),
      $('form[action*="/Account/Login"]').first(),
    ];
    for (const form of forms) if (form.length > 0) return form;
    return $('form[action*="/Account/Login"]').first();
  }

  isLoginPage($) {
    return (
      ($('#login').length > 0 ||
        $('#loginForm').length > 0 ||
        $('#mobileLoginForm').length > 0 ||
        $('form[action*="/Account/Login"]').length > 0) &&
      $('input[name="UserName"]').length > 0 &&
      $('input[name="Password"]').length > 0
    );
  }

  validateLoginResponse(html) {
    const $ = this.ensureAuthPageAvailable(html, '登录');
    if (this.isLoginPage($)) throw new Error(this.buildAuthErrorMessage($, '登录失败，请检查账号或密码'));
  }

  resolveRedirectUrl(location) {
    if (!location) return this.baseUrl;
    return location.startsWith('http') ? location : `${this.baseUrl}${location}`;
  }

  async fetchHtml(url) {
    const headers = { 'User-Agent': USER_AGENT };
    const cookie = this.jar.header(this.host());
    if (cookie) headers.Cookie = cookie;
    const response = await this.fetchWithTimeout(url, { headers });
    this.jar.absorb(response, this.host());
    return await response.text();
  }

  async fetchWithTimeout(input, init = {}, timeoutMs = this.timeoutMs) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(input, { ...init, signal: controller.signal });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw new Error('请求超时，请稍后重试');
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }
}

export { BASE_URLS, CookieJar };
