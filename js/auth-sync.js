/**
 * 账号登录与云端同步模块
 * 支持双模式：
 * 1) 本地账号模式（无需配置，开箱即用）：支持多用户注册/登录、密码校验与数据隔离，并支持迁移访客数据
 * 2) 云端账号模式（对接 Supabase Auth + REST，零第三方 SDK 依赖）：
 *    填入免费的 Supabase URL 和 Anon Key 后，即可在电脑和手机登录同一账号自动共享题库、进度、错题本与收藏！
 */
(function (global) {
  'use strict';

  const CLOUD_CFG_KEY = 'mojuan_quiz_v1_cloud_cfg';
  const CLOUD_TOKENS_KEY = 'mojuan_quiz_v1_cloud_tokens';

  // 默认云端同步配置（公开的 Project URL 与 Publishable Key，严格受 Postgres RLS 行级权限保护；
  // 其他自部署用户可在页面「云端同步配置」中直接覆盖为自己的 Supabase 项目）
  const FALLBACK_CLOUD_CONFIG = {
    url: 'https://uftkmwsoituovokbvghv.supabase.co',
    anonKey: 'sb_publishable_NoM_QQnV0AmHQzGpZXX06Q_xMCfdEZk'
  };

  const DEFAULT_CLOUD_CONFIG = (global.__MOJUAN_CLOUD_CONFIG__ && typeof global.__MOJUAN_CLOUD_CONFIG__ === 'object' && global.__MOJUAN_CLOUD_CONFIG__.url && global.__MOJUAN_CLOUD_CONFIG__.anonKey)
    ? {
        url: String(global.__MOJUAN_CLOUD_CONFIG__.url || '').trim().replace(/\/+$/, ''),
        anonKey: String(global.__MOJUAN_CLOUD_CONFIG__.anonKey || '').trim()
      }
    : FALLBACK_CLOUD_CONFIG;

  // 纯 JS 标准 SHA-256（兼容 file://、所有浏览器，保证不同设备对中文/英文用户名映射完全一致）
  function sha256Hex(str) {
    const bytes = new TextEncoder().encode(String(str));
    const K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;

    const bitLen = bytes.length * 8;
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLen);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const dv = new DataView(padded.buffer);
    dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    dv.setUint32(paddedLen - 4, bitLen >>> 0, false);

    const W = new Uint32Array(64);
    for (let i = 0; i < paddedLen; i += 64) {
      for (let t = 0; t < 16; t++) W[t] = dv.getUint32(i + t * 4, false);
      for (let t = 16; t < 64; t++) {
        const s0 = ((W[t - 15] >>> 7) | (W[t - 15] << 25)) ^ ((W[t - 15] >>> 18) | (W[t - 15] << 14)) ^ (W[t - 15] >>> 3);
        const s1 = ((W[t - 2] >>> 17) | (W[t - 2] << 15)) ^ ((W[t - 2] >>> 19) | (W[t - 2] << 13)) ^ (W[t - 2] >>> 10);
        W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let t = 0; t < 64; t++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map(v => v.toString(16).padStart(8, '0')).join('');
  }

  // 将用户名（支持中文/英文/数字）稳定映射为内部账号标识
  function usernameToInternalEmail(username) {
    const clean = String(username || '').trim();
    if (clean.includes('@')) return clean.toLowerCase();
    return 'u_' + sha256Hex(clean.toLowerCase()).slice(0, 32) + '@mojuan.app';
  }

  function friendlyAuthError(rawMsg) {
    const m = String(rawMsg || '');
    const low = m.toLowerCase();
    if (low.includes('invalid login credentials')) {
      return '用户名或密码错误，请检查后重试';
    }
    if (low.includes('user already registered') || low.includes('already been registered')) {
      return '该用户名已被注册，请直接点击「登录」或换一个名字';
    }
    if (low.includes('rate limit') || low.includes('over_email_send_rate_limit')) {
      return '触发了 Supabase 邮件发送限额：请先在 Supabase 控制台 Authentication → Providers → Email 中关闭「Confirm email」，保存后即可免邮箱直接注册登录。';
    }
    if (low.includes('email not confirmed')) {
      return '账号尚未确认：请在 Supabase 控制台关闭 Email 的「Confirm email」后重新注册，或在 Users 列表确认该用户。';
    }
    if (low.includes('password should be at least')) {
      return '密码长度至少需要 6 位';
    }
    return m || '请求失败，请稍后重试';
  }

  // 轻量前端密码摘要（仅用于本地多账号校验）
  async function hashPassword(password) {
    return sha256Hex('mojuan_salt_2026_' + String(password || ''));
  }

  function getCloudConfig() {
    try {
      const raw = localStorage.getItem(CLOUD_CFG_KEY);
      if (!raw) return { ...DEFAULT_CLOUD_CONFIG };
      const parsed = JSON.parse(raw);
      const url = (parsed.url || '').trim().replace(/\/+$/, '');
      const anonKey = (parsed.anonKey || '').trim();
      if (!url || !anonKey) return { ...DEFAULT_CLOUD_CONFIG };
      return { url, anonKey };
    } catch (_) {
      return { ...DEFAULT_CLOUD_CONFIG };
    }
  }

  function saveCloudConfig(url, anonKey) {
    const clean = {
      url: String(url || '').trim().replace(/\/+$/, ''),
      anonKey: String(anonKey || '').trim()
    };
    localStorage.setItem(CLOUD_CFG_KEY, JSON.stringify(clean));
    return clean;
  }

  function isCloudConfigured() {
    const cfg = getCloudConfig();
    return Boolean(cfg.url && cfg.anonKey);
  }

  function getCloudTokens() {
    try {
      return JSON.parse(localStorage.getItem(CLOUD_TOKENS_KEY) || 'null');
    } catch (_) {
      return null;
    }
  }

  function saveCloudTokens(tokens) {
    if (!tokens) {
      localStorage.removeItem(CLOUD_TOKENS_KEY);
    } else {
      localStorage.setItem(CLOUD_TOKENS_KEY, JSON.stringify(tokens));
    }
  }

  /* ==================== 本地账号认证 ==================== */

  async function registerLocalAccount(username, password, migrateGuestData) {
    const name = String(username || '').trim();
    if (!name || name.length < 2) throw new Error('用户名至少需要 2 个字符');
    if (!password || password.length < 4) throw new Error('密码至少需要 4 位');

    const accounts = global.QuizStorage.getLocalAccounts();
    if (accounts.some(a => a.username.toLowerCase() === name.toLowerCase())) {
      throw new Error('该用户名已存在，请直接登录或更换用户名');
    }

    const accountId = 'local_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    const passHash = await hashPassword(password);
    const newAcc = {
      id: accountId,
      username: name,
      passHash,
      createdAt: Date.now()
    };
    accounts.push(newAcc);
    global.QuizStorage.saveLocalAccounts(accounts);

    if (migrateGuestData) {
      const guestData = global.QuizStorage.loadData('guest');
      if (guestData.banks.length > 0) {
        global.QuizStorage.saveData(guestData, accountId);
      }
    }

    const session = {
      mode: 'local',
      accountId,
      displayName: name,
      email: ''
    };
    global.QuizStorage.setActiveSession(session);
    return session;
  }

  async function loginLocalAccount(username, password) {
    const name = String(username || '').trim();
    const accounts = global.QuizStorage.getLocalAccounts();
    const acc = accounts.find(a => a.username.toLowerCase() === name.toLowerCase());
    if (!acc) throw new Error('未找到该本地账号，请先注册');
    const passHash = await hashPassword(password);
    if (acc.passHash !== passHash) throw new Error('密码错误，请重试');

    const session = {
      mode: 'local',
      accountId: acc.id,
      displayName: acc.username,
      email: ''
    };
    global.QuizStorage.setActiveSession(session);
    return session;
  }

  function logout() {
    saveCloudTokens(null);
    const guestSession = {
      mode: 'guest',
      accountId: 'guest',
      displayName: '本地访客',
      email: ''
    };
    global.QuizStorage.setActiveSession(guestSession);
    return guestSession;
  }

  /* ==================== 云端账号认证与同步 (Supabase REST) ==================== */

  async function cloudFetch(path, options, useAuthToken) {
    const cfg = getCloudConfig();
    if (!cfg.url || !cfg.anonKey) {
      throw new Error('尚未配置云端服务（Supabase URL 与 Anon Key）');
    }
    const headers = {
      'apikey': cfg.anonKey,
      'Content-Type': 'application/json',
      ...(options && options.headers ? options.headers : {})
    };
    if (useAuthToken) {
      const tokens = getCloudTokens();
      if (!tokens || !tokens.access_token) {
        throw new Error('云端登录已过期，请重新登录');
      }
      headers['Authorization'] = 'Bearer ' + tokens.access_token;
    }

    const res = await fetch(cfg.url + path, {
      ...(options || {}),
      headers
    });

    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) {}

    if (!res.ok) {
      const msg = (json && (json.error_description || json.msg || json.message || json.error)) || ('HTTP ' + res.status);
      throw new Error(friendlyAuthError(msg));
    }
    return json;
  }

  async function registerCloudAccount(username, password) {
    const cleanName = String(username || '').trim();
    if (!cleanName || cleanName.length < 2) throw new Error('用户名至少需要 2 个字符');
    if (cleanName.length > 32) throw new Error('用户名请控制在 32 个字符以内');
    if (!password || password.length < 6) throw new Error('密码至少需要 6 位');

    const internalEmail = usernameToInternalEmail(cleanName);

    const res = await cloudFetch('/auth/v1/signup', {
      method: 'POST',
      body: JSON.stringify({
        email: internalEmail,
        password,
        data: { username: cleanName }
      })
    }, false);

    if (res && res.access_token && res.user) {
      saveCloudTokens({
        access_token: res.access_token,
        refresh_token: res.refresh_token,
        user_id: res.user.id
      });
      const displayName = (res.user.user_metadata && res.user.user_metadata.username) || cleanName;
      const session = {
        mode: 'cloud',
        accountId: 'cloud_' + res.user.id,
        cloudUserId: res.user.id,
        displayName,
        email: ''
      };
      global.QuizStorage.setActiveSession(session);
      return { session, needsEmailConfirm: false };
    }

    return { session: null, needsEmailConfirm: true };
  }

  async function loginCloudAccount(username, password) {
    const cleanName = String(username || '').trim();
    if (!cleanName || !password) throw new Error('请输入用户名和密码');

    const internalEmail = usernameToInternalEmail(cleanName);

    const res = await cloudFetch('/auth/v1/token?grant_type=password', {
      method: 'POST',
      body: JSON.stringify({ email: internalEmail, password })
    }, false);

    if (!res || !res.access_token || !res.user) {
      throw new Error('用户名或密码错误，请重试');
    }

    saveCloudTokens({
      access_token: res.access_token,
      refresh_token: res.refresh_token,
      user_id: res.user.id
    });

    const displayName = (res.user.user_metadata && res.user.user_metadata.username) || cleanName;
    const session = {
      mode: 'cloud',
      accountId: 'cloud_' + res.user.id,
      cloudUserId: res.user.id,
      displayName,
      email: ''
    };
    global.QuizStorage.setActiveSession(session);
    return session;
  }

  async function refreshCloudTokenIfNeeded() {
    const tokens = getCloudTokens();
    if (!tokens || !tokens.refresh_token) return false;
    try {
      const res = await cloudFetch('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        body: JSON.stringify({ refresh_token: tokens.refresh_token })
      }, false);
      if (res && res.access_token) {
        saveCloudTokens({
          access_token: res.access_token,
          refresh_token: res.refresh_token || tokens.refresh_token,
          user_id: (res.user && res.user.id) || tokens.user_id
        });
        return true;
      }
    } catch (_) {}
    return false;
  }

  /**
   * 拉取云端记录并与本地智能合并，再回写云端
   */
  async function syncCloudNow(localData) {
    const session = global.QuizStorage.getActiveSession();
    if (session.mode !== 'cloud' || !session.cloudUserId) {
      throw new Error('当前不是云端登录状态');
    }

    const doSync = async () => {
      const rows = await cloudFetch(
        '/rest/v1/user_quiz_data?user_id=eq.' + encodeURIComponent(session.cloudUserId) + '&select=payload,updated_at',
        { method: 'GET' },
        true
      );

      let merged = localData;
      if (Array.isArray(rows) && rows.length > 0 && rows[0].payload) {
        merged = global.QuizStorage.mergeAccountData(localData, rows[0].payload);
      }

      // 写回云端（UPSERT）
      await cloudFetch('/rest/v1/user_quiz_data?on_conflict=user_id', {
        method: 'POST',
        headers: {
          'Prefer': 'resolution=merge-duplicates,return=minimal'
        },
        body: JSON.stringify({
          user_id: session.cloudUserId,
          payload: merged,
          updated_at: new Date().toISOString()
        })
      }, true);

      global.QuizStorage.saveData(merged, session.accountId);
      return merged;
    };

    try {
      return await doSync();
    } catch (err) {
      // 如果 token 过期尝试自动刷新重试一次
      if (String(err.message || '').includes('JWT') || String(err.message || '').includes('401')) {
        const refreshed = await refreshCloudTokenIfNeeded();
        if (refreshed) return await doSync();
      }
      throw err;
    }
  }

  const SUPABASE_SETUP_SQL = `-- 已自动在云端项目执行（如需迁移到其他 Supabase 项目，可复制以下 SQL）：
create table if not exists public.user_quiz_data (
  user_id uuid primary key references auth.users(id) on delete cascade,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.user_quiz_data enable row level security;

revoke all on table public.user_quiz_data from public;
revoke all on table public.user_quiz_data from anon;
grant select, insert, update, delete on table public.user_quiz_data to authenticated;

create policy "Users can view their own quiz data"
on public.user_quiz_data for select to authenticated
using ((select auth.uid()) = user_id);

create policy "Users can insert their own quiz data"
on public.user_quiz_data for insert to authenticated
with check ((select auth.uid()) = user_id);

create policy "Users can update their own quiz data"
on public.user_quiz_data for update to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

create policy "Users can delete their own quiz data"
on public.user_quiz_data for delete to authenticated
using ((select auth.uid()) = user_id);`;

  global.QuizAuthSync = {
    sha256Hex,
    usernameToInternalEmail,
    getCloudConfig,
    saveCloudConfig,
    isCloudConfigured,
    registerLocalAccount,
    loginLocalAccount,
    registerCloudAccount,
    loginCloudAccount,
    logout,
    syncCloudNow,
    SUPABASE_SETUP_SQL
  };
})(typeof window !== 'undefined' ? window : globalThis);
