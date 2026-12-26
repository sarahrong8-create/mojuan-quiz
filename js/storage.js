/**
 * 本地持久化存储模块（支持多账号隔离、题库管理、进度、错题本、收藏夹、JSON 备份与云端合并）
 */
(function (global) {
  'use strict';

  const KEY_PREFIX = 'mojuan_quiz_v1_';
  const KEY_META = KEY_PREFIX + 'meta';
  const KEY_THEME = KEY_PREFIX + 'theme';
  const KEY_ACCOUNTS = KEY_PREFIX + 'local_accounts';
  const KEY_SESSION = KEY_PREFIX + 'active_session';

  function defaultAccountData() {
    return {
      version: 1,
      updatedAt: Date.now(),
      banks: [],
      progress: {},     // { [bankId]: { lastIndex, records: { [qId]: { selected, isCorrect, updatedAt } } } }
      wrongBook: {},    // { [qId]: { bankId, wrongCount, lastWrongAt } }
      favorites: {},    // { [qId]: { bankId, addedAt } }
      settings: {
        autoRemoveWrong: false,
        shuffleOptions: false
      }
    };
  }

  function safeParse(str, fallback) {
    try {
      return str ? JSON.parse(str) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function getActiveSession() {
    return safeParse(localStorage.getItem(KEY_SESSION), {
      mode: 'guest', // guest | local | cloud
      accountId: 'guest',
      displayName: '本地访客',
      email: ''
    });
  }

  function setActiveSession(session) {
    localStorage.setItem(KEY_SESSION, JSON.stringify(session));
  }

  function dataKeyForAccount(accountId) {
    return KEY_PREFIX + 'data_' + (accountId || 'guest');
  }

  function loadData(accountId) {
    const id = accountId || getActiveSession().accountId || 'guest';
    const raw = safeParse(localStorage.getItem(dataKeyForAccount(id)), null);
    const base = defaultAccountData();
    if (!raw || typeof raw !== 'object') return base;
    return {
      ...base,
      ...raw,
      banks: Array.isArray(raw.banks) ? raw.banks : [],
      progress: raw.progress && typeof raw.progress === 'object' ? raw.progress : {},
      wrongBook: raw.wrongBook && typeof raw.wrongBook === 'object' ? raw.wrongBook : {},
      favorites: raw.favorites && typeof raw.favorites === 'object' ? raw.favorites : {},
      settings: { ...base.settings, ...(raw.settings || {}) }
    };
  }

  function saveData(data, accountId) {
    const id = accountId || getActiveSession().accountId || 'guest';
    const payload = {
      ...data,
      version: 1,
      updatedAt: Date.now()
    };
    localStorage.setItem(dataKeyForAccount(id), JSON.stringify(payload));
    return payload;
  }

  /**
   * 智能合并两份账号数据（用于云端同步或导入合并，按 updatedAt 取较新记录，不丢失题库）
   */
  function mergeAccountData(localData, remoteData) {
    if (!remoteData || typeof remoteData !== 'object') return localData;
    if (!localData || typeof localData !== 'object') return remoteData;

    // 1. 合并题库（按 bank.id 去重，较新的优先）
    const bankMap = new Map();
    for (const b of (localData.banks || [])) bankMap.set(b.id, b);
    for (const b of (remoteData.banks || [])) {
      const prev = bankMap.get(b.id);
      if (!prev || (b.updatedAt || b.createdAt || 0) >= (prev.updatedAt || prev.createdAt || 0)) {
        bankMap.set(b.id, b);
      }
    }
    const mergedBanks = Array.from(bankMap.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    // 2. 合并刷题进度
    const mergedProgress = {};
    const allBankIds = new Set([
      ...Object.keys(localData.progress || {}),
      ...Object.keys(remoteData.progress || {})
    ]);
    for (const bid of allBankIds) {
      const lp = (localData.progress && localData.progress[bid]) || { lastIndex: 0, records: {} };
      const rp = (remoteData.progress && remoteData.progress[bid]) || { lastIndex: 0, records: {} };
      const records = { ...(lp.records || {}) };
      for (const [qid, rec] of Object.entries(rp.records || {})) {
        const cur = records[qid];
        if (!cur || (rec.updatedAt || 0) >= (cur.updatedAt || 0)) {
          records[qid] = rec;
        }
      }
      mergedProgress[bid] = {
        lastIndex: Math.max(lp.lastIndex || 0, rp.lastIndex || 0),
        records
      };
    }

    // 3. 合并错题本（保留较高错题次数与最新时间）
    const mergedWrong = { ...(localData.wrongBook || {}) };
    for (const [qid, item] of Object.entries(remoteData.wrongBook || {})) {
      const cur = mergedWrong[qid];
      if (!cur) {
        mergedWrong[qid] = item;
      } else {
        mergedWrong[qid] = {
          bankId: item.bankId || cur.bankId,
          wrongCount: Math.max(cur.wrongCount || 1, item.wrongCount || 1),
          lastWrongAt: Math.max(cur.lastWrongAt || 0, item.lastWrongAt || 0)
        };
      }
    }

    // 4. 合并收藏夹
    const mergedFav = { ...(localData.favorites || {}), ...(remoteData.favorites || {}) };

    return {
      version: 1,
      updatedAt: Math.max(localData.updatedAt || 0, remoteData.updatedAt || 0, Date.now()),
      banks: mergedBanks,
      progress: mergedProgress,
      wrongBook: mergedWrong,
      favorites: mergedFav,
      settings: {
        ...(localData.settings || {}),
        ...(remoteData.settings || {})
      }
    };
  }

  function getTheme() {
    return localStorage.getItem(KEY_THEME) || 'light';
  }

  function setTheme(theme) {
    localStorage.setItem(KEY_THEME, theme);
  }

  function getLocalAccounts() {
    return safeParse(localStorage.getItem(KEY_ACCOUNTS), []);
  }

  function saveLocalAccounts(accounts) {
    localStorage.setItem(KEY_ACCOUNTS, JSON.stringify(accounts));
  }

  global.QuizStorage = {
    defaultAccountData,
    getActiveSession,
    setActiveSession,
    loadData,
    saveData,
    mergeAccountData,
    getTheme,
    setTheme,
    getLocalAccounts,
    saveLocalAccounts,
    KEY_META
  };
})(typeof window !== 'undefined' ? window : globalThis);
