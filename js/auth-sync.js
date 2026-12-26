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

  // 可选从本地忽略文件 js/cloud-config.local.js 读取预置配置，未配置时默认留空（支持在界面内填写）
  const DEFAULT_CLOUD_CONFIG = (global.__MOJUAN_CLOUD_CONFIG__ && typeof global.__MOJUAN_CLOUD_CONFIG__ === 'object')
    ? {
        url: String(global.__MOJUAN_CLOUD_CONFIG__.url || '').trim().replace(/\/+$/, ''),
        anonKey: String(global.__MOJUAN_CLOUD_CONFIG__.anonKey || '').trim()
      }
    : { url: '', anonKey: '' };

  // 轻量前端密码摘要（仅用于本地多账号校验）
  async function hashPassword(password) {
    const text = 'mojuan_salt_2026_' + String(password || '');
    if (global.crypto && global.crypto.subtle) {
      const buf = new TextEncoder().encode(text);
      const hashBuf = await global.crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    // 降级哈希（非安全上下文 file:// 部分旧浏览器兼容）
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return 'fnv_' + (h >>> 0).toString(16);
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
      throw new Error(msg);
    }
    return json;
  }

  async function registerCloudAccount(email, password) {
    const cleanEmail = String(email || '').trim();
    if (!cleanEmail.includes('@')) throw new Error('请输入有效的邮箱地址');
    if (!password || password.length < 6) throw new Error('云端账号密码至少 6 位');

    const res = await cloudFetch('/auth/v1/signup', {
      method: 'POST',
      body: JSON.stringify({ email: cleanEmail, password })
    }, false);

    if (res && res.access_token && res.user) {
      saveCloudTokens({
        access_token: res.access_token,
        refresh_token: res.refresh_token,
        user_id: res.user.id
      });
      const session = {
        mode: 'cloud',
        accountId: 'cloud_' + res.user.id,
        cloudUserId: res.user.id,
        displayName: cleanEmail.split('@')[0],
        email: cleanEmail
      };
      global.QuizStorage.setActiveSession(session);
      return { session, needsEmailConfirm: false };
    }

    return { session: null, needsEmailConfirm: true };
  }

  async function loginCloudAccount(email, password) {
    const cleanEmail = String(email || '').trim();
    if (!cleanEmail || !password) throw new Error('请输入邮箱和密码');

    const res = await cloudFetch('/auth/v1/token?grant_type=password', {
      method: 'POST',
      body: JSON.stringify({ email: cleanEmail, password })
    }, false);

    if (!res || !res.access_token || !res.user) {
      throw new Error('登录失败，请检查邮箱和密码');
    }

    saveCloudTokens({
      access_token: res.access_token,
      refresh_token: res.refresh_token,
      user_id: res.user.id
    });

    const session = {
      mode: 'cloud',
      accountId: 'cloud_' + res.user.id,
      cloudUserId: res.user.id,
      displayName: cleanEmail.split('@')[0],
      email: cleanEmail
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
