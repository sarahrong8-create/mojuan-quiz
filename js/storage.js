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

  function normalizeDeleted(deleted) {
    const d = deleted && typeof deleted === 'object' ? deleted : {};
    return {
      wrongBook: d.wrongBook && typeof d.wrongBook === 'object' ? { ...d.wrongBook } : {},
      favorites: d.favorites && typeof d.favorites === 'object' ? { ...d.favorites } : {},
      banks: d.banks && typeof d.banks === 'object' ? { ...d.banks } : {}
    };
  }

  function defaultAccountData() {
    return {
      version: 1,
      updatedAt: Date.now(),
      banks: [],
      progress: {},     // { [bankId]: { lastIndex, records: { [qId]: { selected, isCorrect, updatedAt } } } }
      wrongBook: {},    // { [qId]: { bankId, wrongCount, lastWrongAt } }
      favorites: {},    // { [qId]: { bankId, addedAt } }
      deleted: {        // 删除墓碑时间戳（防止云同步合并时已删除记录复活）
        wrongBook: {},  // { [qId]: deletedAt }
        favorites: {},  // { [qId]: deletedAt }
        banks: {}       // { [bankId]: deletedAt }
      },
      settings: {
        autoRemoveWrong: false,
        shuffleOptions: false,
        updatedAt: 0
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
      deleted: normalizeDeleted(raw.deleted),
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

  function mergeTimestampMaps(a, b) {
    const out = { ...(a || {}) };
    for (const [k, ts] of Object.entries(b || {})) {
      const n = Number(ts) || 0;
      if (!out[k] || n > out[k]) out[k] = n;
    }
    return out;
  }

  /**
   * 智能合并两份账号数据（用于云端同步或导入合并，按 updatedAt 取较新记录，并尊重删除墓碑）
   */
  function mergeAccountData(localData, remoteData) {
    if (!remoteData || typeof remoteData !== 'object') return localData;
    if (!localData || typeof localData !== 'object') return remoteData;

    // 0. 合并删除墓碑（取较新的删除时间）
    const localDel = normalizeDeleted(localData.deleted);
    const remoteDel = normalizeDeleted(remoteData.deleted);
    const mergedDeleted = {
      wrongBook: mergeTimestampMaps(localDel.wrongBook, remoteDel.wrongBook),
      favorites: mergeTimestampMaps(localDel.favorites, remoteDel.favorites),
      banks: mergeTimestampMaps(localDel.banks, remoteDel.banks)
    };

    // 1. 合并题库（按 bank.id 去重，较新的优先，同时尊重删除墓碑）
    const bankMap = new Map();
    for (const b of (localData.banks || [])) bankMap.set(b.id, b);
    for (const b of (remoteData.banks || [])) {
      const prev = bankMap.get(b.id);
      if (!prev || (b.updatedAt || b.createdAt || 0) >= (prev.updatedAt || prev.createdAt || 0)) {
        bankMap.set(b.id, b);
      }
    }
    const mergedBanks = [];
    for (const b of bankMap.values()) {
      const delAt = mergedDeleted.banks[b.id] || 0;
      const bankTs = b.updatedAt || b.createdAt || 0;
      if (delAt && delAt >= bankTs) continue;
      if (delAt && bankTs > delAt) delete mergedDeleted.banks[b.id];
      mergedBanks.push(b);
    }
    mergedBanks.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    // 2. 合并刷题进度
    const mergedProgress = {};
    const validBankIds = new Set(mergedBanks.map(b => b.id));
    const allBankIds = new Set([
      ...Object.keys(localData.progress || {}),
      ...Object.keys(remoteData.progress || {})
    ]);
    for (const bid of allBankIds) {
      if (mergedDeleted.banks[bid] && !validBankIds.has(bid)) continue;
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

    // 3. 合并错题本（尊重删除墓碑：若删除时间 >= 最近错题时间则不再复活）
    const candidateWrong = { ...(localData.wrongBook || {}) };
    for (const [qid, item] of Object.entries(remoteData.wrongBook || {})) {
      const cur = candidateWrong[qid];
      if (!cur) {
        candidateWrong[qid] = { ...item };
      } else {
        candidateWrong[qid] = {
          bankId: item.bankId || cur.bankId,
          wrongCount: Math.max(cur.wrongCount || 1, item.wrongCount || 1),
          lastWrongAt: Math.max(cur.lastWrongAt || 0, item.lastWrongAt || 0)
        };
      }
    }
    const mergedWrong = {};
    for (const [qid, item] of Object.entries(candidateWrong)) {
      const delAt = mergedDeleted.wrongBook[qid] || 0;
      const wrongAt = item.lastWrongAt || 0;
      if (delAt && delAt >= wrongAt) continue;
      if (delAt && wrongAt > delAt) delete mergedDeleted.wrongBook[qid];
      mergedWrong[qid] = item;
    }

    // 4. 合并收藏夹（同样尊重删除墓碑）
    const candidateFav = { ...(localData.favorites || {}) };
    for (const [qid, item] of Object.entries(remoteData.favorites || {})) {
      const cur = candidateFav[qid];
      if (!cur || (item.addedAt || 0) >= (cur.addedAt || 0)) {
        candidateFav[qid] = { ...item };
      }
    }
    const mergedFav = {};
    for (const [qid, item] of Object.entries(candidateFav)) {
      const delAt = mergedDeleted.favorites[qid] || 0;
      const addedAt = item.addedAt || 0;
      if (delAt && delAt >= addedAt) continue;
      if (delAt && addedAt > delAt) delete mergedDeleted.favorites[qid];
      mergedFav[qid] = item;
    }

    // 5. 合并设置（按 settings.updatedAt 较新者优先，避免云端旧设置覆盖本地新开关）
    const localSettings = localData.settings || {};
    const remoteSettings = remoteData.settings || {};
    const lSetTs = Number(localSettings.updatedAt) || 0;
    const rSetTs = Number(remoteSettings.updatedAt) || 0;
    let mergedSettings;
    if (lSetTs || rSetTs) {
      mergedSettings = lSetTs >= rSetTs
        ? { ...remoteSettings, ...localSettings }
        : { ...localSettings, ...remoteSettings };
    } else {
      mergedSettings = (localData.updatedAt || 0) >= (remoteData.updatedAt || 0)
        ? { ...remoteSettings, ...localSettings }
        : { ...localSettings, ...remoteSettings };
    }

    return {
      version: 1,
      updatedAt: Math.max(localData.updatedAt || 0, remoteData.updatedAt || 0, Date.now()),
      banks: mergedBanks,
      progress: mergedProgress,
      wrongBook: mergedWrong,
      favorites: mergedFav,
      deleted: mergedDeleted,
      settings: mergedSettings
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
