/**
 * 墨卷刷题主交互控制器
 */
(function () {
  'use strict';

  const TYPE_LABELS = {
    single: '单选题',
    multi: '多选题',
    judge: '判断题'
  };

  const MODE_LABELS = {
    sequential: '顺序刷题',
    random: '随机刷题',
    recite: '背题模式',
    exam: '模拟考试'
  };

  // 全局运行状态
  const state = {
    view: 'home', // home | practice | wrong | favorites
    session: null,
    data: null,
    cloudSyncTimer: null,

    // 导入预览状态
    pendingImport: null, // { title, sourceFile, questions, filter }

    // 刷题会话状态
    practice: {
      sourceType: 'bank', // bank | wrong | favorites
      bankId: null,
      title: '',
      mode: 'sequential', // sequential | random | recite | exam
      questions: [],      // [{ ...q, _bankId }]
      currentIndex: 0,
      optionOrders: {},   // { [qId]: ['C','A','D','B'] }
      answers: {},        // { [qId]: { selected: [], submitted: bool, isCorrect: bool } }
      examSubmitted: false,
      examStartAt: 0,
      examTimerHandle: null,
      sheetFilter: 'all',
      sheetCollapsed: false
    },

    // 当前正在编辑的题目上下文
    editingContext: null // { scope: 'preview' | 'bank', bankId, questionId, index }
  };

  /* ==================== 工具函数 ==================== */

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function arraysEqualSorted(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    const sa = a.slice().sort();
    const sb = b.slice().sort();
    return sa.every((v, idx) => v === sb[idx]);
  }

  function formatDuration(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function showToast(msg, durationMs) {
    const container = $('toastContainer');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, durationMs || 2400);
  }

  function ensureDeletedStore() {
    if (!state.data.deleted || typeof state.data.deleted !== 'object') {
      state.data.deleted = { wrongBook: {}, favorites: {}, banks: {} };
    }
    if (!state.data.deleted.wrongBook) state.data.deleted.wrongBook = {};
    if (!state.data.deleted.favorites) state.data.deleted.favorites = {};
    if (!state.data.deleted.banks) state.data.deleted.banks = {};
    return state.data.deleted;
  }

  function addWrongQuestion(qId, bankId) {
    const delMap = ensureDeletedStore().wrongBook;
    const prev = state.data.wrongBook[qId];
    const now = Math.max(Date.now(), (delMap[qId] || 0) + 1);
    state.data.wrongBook[qId] = {
      bankId,
      wrongCount: (prev ? prev.wrongCount : 0) + 1,
      lastWrongAt: now
    };
    delete delMap[qId];
  }

  function removeWrongQuestion(qId) {
    const delMap = ensureDeletedStore().wrongBook;
    const prev = state.data.wrongBook[qId];
    const now = Math.max(Date.now(), (prev && prev.lastWrongAt ? prev.lastWrongAt : 0) + 1);
    delete state.data.wrongBook[qId];
    delMap[qId] = now;
  }

  function addFavoriteQuestion(qId, bankId) {
    const delMap = ensureDeletedStore().favorites;
    const now = Math.max(Date.now(), (delMap[qId] || 0) + 1);
    state.data.favorites[qId] = {
      bankId,
      addedAt: now
    };
    delete delMap[qId];
  }

  function removeFavoriteQuestion(qId) {
    const delMap = ensureDeletedStore().favorites;
    const prev = state.data.favorites[qId];
    const now = Math.max(Date.now(), (prev && prev.addedAt ? prev.addedAt : 0) + 1);
    delete state.data.favorites[qId];
    delMap[qId] = now;
  }

  function persistData() {
    state.data = QuizStorage.saveData(state.data, state.session.accountId);
    updateNavBadges();
    scheduleAutoCloudSync();
  }

  function scheduleAutoCloudSync() {
    if (!state.session || state.session.mode !== 'cloud') return;
    if (state.cloudSyncTimer) clearTimeout(state.cloudSyncTimer);
    const dot = $('syncStatusDot');
    if (dot) dot.classList.add('syncing');
    state.cloudSyncTimer = setTimeout(async () => {
      try {
        const merged = await QuizAuthSync.syncCloudNow(state.data);
        state.data = QuizStorage.mergeAccountData(state.data, merged);
        state.data = QuizStorage.saveData(state.data, state.session.accountId);
        updateNavBadges();
        if (state.view === 'wrong') renderWrongView();
        else if (state.view === 'favorites') renderFavoritesView();
        if (dot) dot.classList.remove('syncing');
      } catch (err) {
        if (dot) dot.classList.remove('syncing');
        console.warn('自动云同步失败:', err);
      }
    }, 1500);
  }

  function findQuestionById(bankId, qId) {
    const bank = state.data.banks.find(b => b.id === bankId);
    if (!bank) return { bank: null, question: null };
    const question = bank.questions.find(q => q.id === qId) || null;
    return { bank, question };
  }

  /* ==================== 视图切换与顶部状态 ==================== */

  function switchView(viewName) {
    if (state.view === 'practice' && viewName !== 'practice') {
      stopExamTimer();
    }
    state.view = viewName;
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));

    if (viewName === 'home') {
      $('viewHome').classList.add('active');
      $('navHome').classList.add('active');
      renderHome();
    } else if (viewName === 'practice') {
      $('viewPractice').classList.add('active');
      renderPracticeAll();
    } else if (viewName === 'wrong') {
      $('viewWrong').classList.add('active');
      $('navWrong').classList.add('active');
      renderWrongView();
    } else if (viewName === 'favorites') {
      $('viewFavorites').classList.add('active');
      $('navFavorites').classList.add('active');
      renderFavoritesView();
    }
  }

  function updateNavBadges() {
    const validWrong = getValidWrongEntries().length;
    const validFav = getValidFavoriteEntries().length;
    $('badgeWrong').textContent = validWrong;
    $('badgeFav').textContent = validFav;
  }

  function updateAccountTopbar() {
    const btn = $('btnAccount');
    const label = $('accountBtnLabel');
    const dot = $('syncStatusDot');
    if (!state.session || state.session.mode === 'guest') {
      btn.classList.remove('logged-in');
      label.textContent = '登录 / 同步';
      dot.classList.add('hidden');
    } else {
      btn.classList.add('logged-in');
      const suffix = state.session.mode === 'cloud' ? ' · 云端' : '';
      label.textContent = state.session.displayName + suffix;
      dot.classList.toggle('hidden', state.session.mode !== 'cloud');
    }
  }

  /* ==================== 主题切换 ==================== */

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    QuizStorage.setTheme(theme);
    const isDark = theme === 'dark';
    $('themeIconMoon').classList.toggle('hidden', isDark);
    $('themeIconSun').classList.toggle('hidden', !isDark);
  }

  /* ==================== 首页：统计与题库卡片 ==================== */

  function renderHome() {
    const banks = state.data.banks || [];
    let totalQ = 0;
    let totalAnswered = 0;
    let totalCorrect = 0;

    for (const bank of banks) {
      totalQ += bank.questions.length;
      const prog = state.data.progress[bank.id];
      if (prog && prog.records) {
        const recs = Object.values(prog.records);
        totalAnswered += recs.length;
        totalCorrect += recs.filter(r => r.isCorrect).length;
      }
    }

    $('statBanks').textContent = banks.length;
    $('statQuestions').textContent = totalQ;
    $('statAnswered').textContent = totalAnswered;
    $('statAccuracy').textContent = totalAnswered > 0 ? Math.round((totalCorrect / totalAnswered) * 100) + '%' : '--';
    $('bankCountLabel').textContent = `共 ${banks.length} 个题库`;

    const listEl = $('bankList');
    if (!banks.length) {
      listEl.innerHTML = `
        <div class="empty-state" style="grid-column: 1 / -1;">
          <h3>还没有题库，先拖入一份文档试试吧</h3>
          <p class="small">支持 Word (.docx)、PDF、TXT 或直接粘贴题目，也可以点击上方「体验示例题库」立刻感受刷题与逐项解析效果。</p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = banks.map(bank => {
      const qs = bank.questions || [];
      const singleCnt = qs.filter(q => q.type === 'single').length;
      const multiCnt = qs.filter(q => q.type === 'multi').length;
      const judgeCnt = qs.filter(q => q.type === 'judge').length;
      const reviewCnt = qs.filter(q => q.needsReview || !q.answer || !q.answer.length).length;

      const prog = state.data.progress[bank.id] || { lastIndex: 0, records: {} };
      const doneCnt = Object.keys(prog.records || {}).length;
      const correctCnt = Object.values(prog.records || {}).filter(r => r.isCorrect).length;
      const pct = qs.length ? Math.round((doneCnt / qs.length) * 100) : 0;
      const acc = doneCnt ? Math.round((correctCnt / doneCnt) * 100) + '%' : '--';

      return `
        <article class="bank-card card" data-bank-id="${escapeHtml(bank.id)}">
          <div class="bank-card-top">
            <h3 class="bank-title">${escapeHtml(bank.title)}</h3>
            <div class="bank-menu-btns">
              <button class="mini-icon-btn" data-action="rename" title="重命名题库">✎</button>
              <button class="mini-icon-btn danger" data-action="delete" title="删除题库">🗑</button>
            </div>
          </div>

          <div class="bank-tags">
            <span class="tag-pill">共 ${qs.length} 题</span>
            ${singleCnt ? `<span class="tag-pill single">单选 ${singleCnt}</span>` : ''}
            ${multiCnt ? `<span class="tag-pill multi">多选 ${multiCnt}</span>` : ''}
            ${judgeCnt ? `<span class="tag-pill judge">判断 ${judgeCnt}</span>` : ''}
            ${reviewCnt ? `<span class="tag-pill warn">待补答案 ${reviewCnt}</span>` : ''}
          </div>

          <div>
            <div class="bank-progress-meta">
              <span>进度 ${doneCnt} / ${qs.length} (${pct}%)</span>
              <span>正确率 ${acc}</span>
            </div>
            <div class="mini-progress-track">
              <div class="mini-progress-fill" style="width: ${pct}%"></div>
            </div>
          </div>

          <div class="bank-actions-grid">
            <button class="btn btn-primary btn-sm" data-action="start-sequential">
              ${doneCnt > 0 && doneCnt < qs.length ? '继续刷题' : '开始顺序刷题'}
            </button>
            <button class="btn btn-secondary btn-sm" data-action="start-random">随机乱序</button>
            <button class="btn btn-secondary btn-sm" data-action="start-recite">背题模式</button>
            <button class="btn btn-secondary btn-sm" data-action="start-exam" style="grid-column: span 2;">模拟考试（交卷评分）</button>
          </div>
        </article>
      `;
    }).join('');
  }

  /* ==================== 文档导入与解析预览 ==================== */

  async function handleFileSelected(file) {
    if (!file) return;
    const statusEl = $('dropzoneStatus');
    const name = file.name || '未命名题库';
    const ext = name.split('.').pop().toLowerCase();

    if (ext === 'doc') {
      showToast('检测到老式 .doc 文件：请另存为 .docx / .pdf，或全选复制文字到「粘贴文本」导入', 4200);
      return;
    }

    statusEl.classList.remove('hidden');
    statusEl.textContent = '正在读取文档内容…';

    try {
      let text = '';
      let highlightedSnippets = [];

      if (ext === 'docx') {
        const res = await DocxReader.readDocxFile(file);
        text = res.text;
        highlightedSnippets = res.highlightedSnippets || [];
      } else if (ext === 'pdf') {
        const res = await PdfReader.readPdfFile(file, msg => {
          statusEl.textContent = msg;
        });
        text = res.text;
      } else if (ext === 'txt' || ext === 'md') {
        text = await file.text();
      } else {
        throw new Error('暂不支持 .' + ext + ' 格式，请上传 .docx、.pdf 或 .txt 文件');
      }

      statusEl.textContent = '正在智能识别题型、答案与逐项解析…';
      const title = name.replace(/\.[^.]+$/, '');
      openImportPreview(title, name, text, { highlightedSnippets });
    } catch (err) {
      showToast('解析失败：' + (err.message || err), 4500);
    } finally {
      statusEl.classList.add('hidden');
      $('fileInput').value = '';
    }
  }

  function openImportPreview(title, sourceFile, rawText, opts) {
    const parsed = QuizParser.parseDocumentText(rawText, opts);
    if (!parsed.questions.length) {
      showToast('未能识别出标准格式的题目，请检查文档是否包含题号（如 1、 / 1.）和选项', 4000);
      return;
    }

    state.pendingImport = {
      title: title || '新导入题库',
      sourceFile: sourceFile || '手动粘贴',
      questions: parsed.questions,
      filter: 'all'
    };

    $('previewBankName').value = state.pendingImport.title;
    document.querySelectorAll('#importModal .filter-chip').forEach(c => {
      c.classList.toggle('active', c.dataset.pfilter === 'all');
    });
    renderImportPreview();
    $('importModal').classList.remove('hidden');
  }

  function renderImportPreview() {
    const pi = state.pendingImport;
    if (!pi) return;

    const qs = pi.questions;
    const singleCnt = qs.filter(q => q.type === 'single').length;
    const multiCnt = qs.filter(q => q.type === 'multi').length;
    const judgeCnt = qs.filter(q => q.type === 'judge').length;
    const expCnt = qs.filter(q => q.explanation || Object.keys(q.optionExplanations || {}).length > 0).length;
    const reviewCnt = qs.filter(q => q.needsReview || !q.answer.length).length;

    $('previewStatPills').innerHTML = `
      <span class="tag-pill">共识别 ${qs.length} 题</span>
      <span class="tag-pill single">单选 ${singleCnt}</span>
      <span class="tag-pill multi">多选 ${multiCnt}</span>
      <span class="tag-pill judge">判断 ${judgeCnt}</span>
      <span class="tag-pill">含解析 ${expCnt}</span>
      ${reviewCnt ? `<span class="tag-pill warn">⚠ 待核对 ${reviewCnt} 题</span>` : `<span class="tag-pill" style="color:var(--success);">✓ 全部题目完整</span>`}
    `;

    const filtered = qs.map((q, idx) => ({ q, idx })).filter(({ q }) => {
      if (pi.filter === 'review') return q.needsReview || !q.answer.length;
      if (pi.filter === 'single') return q.type === 'single';
      if (pi.filter === 'multi') return q.type === 'multi';
      if (pi.filter === 'judge') return q.type === 'judge';
      return true;
    });

    const listEl = $('previewQuestionList');
    if (!filtered.length) {
      listEl.innerHTML = `<div class="empty-state"><p>当前筛选条件下没有题目</p></div>`;
      return;
    }

    listEl.innerHTML = filtered.map(({ q, idx }) => {
      const warn = q.needsReview || !q.answer.length;
      const optExpCount = Object.keys(q.optionExplanations || {}).length;
      const ansButtons = q.options.map(o => {
        const active = q.answer.includes(o.key) ? 'active' : '';
        const lbl = q.type === 'judge' ? (o.key === 'A' ? '正确' : '错误') : o.key;
        return `<button class="quick-ans-btn ${active}" data-pidx="${idx}" data-key="${o.key}">${lbl}</button>`;
      }).join('');

      return `
        <div class="preview-item ${warn ? 'needs-review' : ''}" data-pidx="${idx}">
          <div class="preview-item-head">
            <div class="q-badges">
              <span class="q-index-pill">#${idx + 1}</span>
              <span class="type-badge ${q.type}">${TYPE_LABELS[q.type]}</span>
              ${q.chapter ? `<span class="chapter-badge">${escapeHtml(q.chapter)}</span>` : ''}
              ${warn ? `<span class="warn-badge">${escapeHtml(q.reviewReason || '未检测到答案')}</span>` : ''}
              ${optExpCount ? `<span class="tag-pill">含 ${optExpCount} 条逐项解析</span>` : ''}
            </div>
            <div class="q-actions">
              <button class="btn btn-ghost btn-sm" data-paction="edit" data-pidx="${idx}">详细编辑</button>
              <button class="btn btn-ghost btn-sm danger-text" data-paction="remove" data-pidx="${idx}">删除</button>
            </div>
          </div>
          <div class="preview-item-stem">${escapeHtml(q.stem)}</div>
          <div class="preview-item-opts">
            ${q.options.map(o => `<span><strong>${o.key}.</strong> ${escapeHtml(o.text)}</span>`).join('')}
          </div>
          <div class="preview-ans-bar">
            <span class="muted">点选正确答案：</span>
            ${ansButtons}
            ${q.explanation ? `<span class="muted" style="margin-left:8px;">解析：${escapeHtml(q.explanation.slice(0, 48))}${q.explanation.length > 48 ? '…' : ''}</span>` : ''}
          </div>
        </div>
      `;
    }).join('');
  }

  function confirmPendingImport() {
    const pi = state.pendingImport;
    if (!pi || !pi.questions.length) return;
    const title = ($('previewBankName').value || '').trim() || pi.title;
    const newBank = {
      id: QuizParser.generateId('bank'),
      title,
      sourceFile: pi.sourceFile,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      questions: pi.questions
    };
    state.data.banks.unshift(newBank);
    persistData();
    $('importModal').classList.add('hidden');
    state.pendingImport = null;
    showToast(`已生成题库「${title}」（共 ${newBank.questions.length} 题）`);
    startPracticeBank(newBank.id, 'sequential');
  }

  /* ==================== 启动刷题会话 ==================== */

  function startPracticeBank(bankId, mode) {
    const bank = state.data.banks.find(b => b.id === bankId);
    if (!bank || !bank.questions.length) {
      showToast('该题库暂无题目');
      return;
    }

    stopExamTimer();
    const taggedQs = bank.questions.map(q => ({ ...q, _bankId: bank.id }));
    const orderedQs = mode === 'random' ? shuffleArray(taggedQs) : taggedQs;

    const p = state.practice;
    p.sourceType = 'bank';
    p.bankId = bank.id;
    p.title = bank.title;
    p.mode = mode || 'sequential';
    p.questions = orderedQs;
    p.optionOrders = {};
    p.answers = {};
    p.examSubmitted = false;
    p.sheetFilter = 'all';

    // 顺序模式自动恢复历史进度与上次位置
    if (p.mode === 'sequential') {
      const prog = state.data.progress[bank.id];
      if (prog && prog.records) {
        for (const [qid, rec] of Object.entries(prog.records)) {
          p.answers[qid] = {
            selected: rec.selected || [],
            submitted: true,
            isCorrect: Boolean(rec.isCorrect)
          };
        }
        p.currentIndex = Math.min(prog.lastIndex || 0, Math.max(0, orderedQs.length - 1));
      } else {
        p.currentIndex = 0;
      }
    } else {
      p.currentIndex = 0;
    }

    if (p.mode === 'exam') {
      startExamTimer();
    }

    $('chkShuffleOptions').checked = Boolean(state.data.settings.shuffleOptions);
    switchView('practice');
  }

  function startPracticeCollection(sourceType, mode) {
    const entries = sourceType === 'wrong' ? getFilteredWrongEntries() : getFilteredFavoriteEntries();
    if (!entries.length) {
      showToast(sourceType === 'wrong' ? '当前没有待重刷的错题' : '当前没有已收藏的题目');
      return;
    }

    stopExamTimer();
    let qs = entries.map(e => ({ ...e.question, _bankId: e.bank.id }));
    if (mode === 'random') qs = shuffleArray(qs);

    const p = state.practice;
    p.sourceType = sourceType;
    p.bankId = null;
    p.title = sourceType === 'wrong' ? '错题本专项重刷' : '收藏夹专项练习';
    p.mode = mode || 'sequential';
    p.questions = qs;
    p.currentIndex = 0;
    p.optionOrders = {};
    p.answers = {};
    p.examSubmitted = false;
    p.sheetFilter = 'all';

    if (p.mode === 'exam') {
      startExamTimer();
    }

    $('chkShuffleOptions').checked = Boolean(state.data.settings.shuffleOptions);
    switchView('practice');
  }

  function startExamTimer() {
    stopExamTimer();
    state.practice.examStartAt = Date.now();
    $('examTimer').textContent = '00:00';
    state.practice.examTimerHandle = setInterval(() => {
      const elapsed = Math.floor((Date.now() - state.practice.examStartAt) / 1000);
      $('examTimer').textContent = formatDuration(elapsed);
    }, 1000);
  }

  function stopExamTimer() {
    if (state.practice.examTimerHandle) {
      clearInterval(state.practice.examTimerHandle);
      state.practice.examTimerHandle = null;
    }
  }

  /* ==================== 渲染刷题工作台 ==================== */

  function getDisplayedOptions(q) {
    const p = state.practice;
    if (!state.data.settings.shuffleOptions || q.type === 'judge') {
      return q.options;
    }
    if (!p.optionOrders[q.id]) {
      p.optionOrders[q.id] = shuffleArray(q.options.map(o => o.key));
    }
    const order = p.optionOrders[q.id];
    const map = new Map(q.options.map(o => [o.key, o]));
    const ordered = order.map(k => map.get(k)).filter(Boolean);
    // 兜底以防编辑新增了选项
    for (const o of q.options) {
      if (!ordered.includes(o)) ordered.push(o);
    }
    return ordered;
  }

  function renderPracticeAll() {
    const p = state.practice;
    if (!p.questions.length) return;
    if (p.currentIndex >= p.questions.length) p.currentIndex = p.questions.length - 1;
    if (p.currentIndex < 0) p.currentIndex = 0;

    // 顶部栏状态
    $('practiceTitle').textContent = p.title;
    $('practiceSub').textContent = `${MODE_LABELS[p.mode]} · 第 ${p.currentIndex + 1} / ${p.questions.length} 题`;

    document.querySelectorAll('#practiceModePills .mode-pill').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === p.mode);
    });

    const isExam = p.mode === 'exam';
    $('examTimer').classList.toggle('hidden', !isExam);
    $('btnSubmitExam').classList.toggle('hidden', !isExam || p.examSubmitted);

    // 进度条
    const answeredCnt = Object.values(p.answers).filter(a => a.submitted || (isExam && a.selected && a.selected.length)).length;
    const pct = p.mode === 'recite'
      ? Math.round(((p.currentIndex + 1) / p.questions.length) * 100)
      : Math.round((answeredCnt / p.questions.length) * 100);
    $('practiceProgressBar').style.width = pct + '%';

    renderCurrentQuestion();
    renderAnswerSheet();
  }

  function renderCurrentQuestion() {
    const p = state.practice;
    const q = p.questions[p.currentIndex];
    if (!q) return;

    const rec = p.answers[q.id] || { selected: [], submitted: false, isCorrect: false };
    const isRecite = p.mode === 'recite';
    const isExamPending = p.mode === 'exam' && !p.examSubmitted;
    const showResult = isRecite || rec.submitted || (p.mode === 'exam' && p.examSubmitted);
    const hasAnswer = Array.isArray(q.answer) && q.answer.length > 0;

    // 题头
    $('qIndexPill').textContent = `第 ${p.currentIndex + 1} 题`;
    const typeBadge = $('qTypeBadge');
    typeBadge.textContent = TYPE_LABELS[q.type] || '选择题';
    typeBadge.className = 'type-badge ' + q.type;

    const chapBadge = $('qChapterBadge');
    if (q.chapter) {
      chapBadge.textContent = q.chapter;
      chapBadge.classList.remove('hidden');
    } else {
      chapBadge.classList.add('hidden');
    }

    $('qMissingAnsBadge').classList.toggle('hidden', hasAnswer);

    // 收藏按钮
    const isFav = Boolean(state.data.favorites[q.id]);
    $('btnFavCurrentQ').classList.toggle('starred', isFav);
    $('btnFavLabel').textContent = isFav ? '已收藏' : '收藏';

    // 题干
    $('qStem').textContent = q.stem;

    // 选项
    const displayOpts = getDisplayedOptions(q);
    const optExps = q.optionExplanations || {};
    const optionsEl = $('optionsList');

    optionsEl.innerHTML = displayOpts.map((opt, idx) => {
      const displayLetter = q.type === 'judge'
        ? (opt.key === 'A' ? '✓' : '✗')
        : (state.data.settings.shuffleOptions ? String.fromCharCode(65 + idx) : opt.key);

      const isSelected = rec.selected.includes(opt.key);
      const isRightAns = q.answer.includes(opt.key);

      let cls = 'option-item';
      let statusIcon = '';

      if (showResult) {
        cls += ' locked';
        if (isRightAns && (isSelected || isRecite || !rec.selected.length)) {
          cls += ' correct';
          statusIcon = '✓';
        } else if (isRightAns && !isSelected) {
          cls += ' missed';
          statusIcon = '✓ 正解';
        } else if (!isRightAns && isSelected) {
          cls += ' wrong';
          statusIcon = '✕';
        }
      } else if (isSelected) {
        cls += ' selected';
      }

      const inlineExp = showResult && optExps[opt.key]
        ? `<div class="option-inline-exp">${escapeHtml(optExps[opt.key])}</div>`
        : '';

      return `
        <button type="button" class="${cls}" data-opt-key="${opt.key}">
          <div class="option-main-row">
            <span class="option-key">${displayLetter}</span>
            <span class="option-text">${escapeHtml(opt.text)}</span>
            <span class="option-status-icon">${statusIcon}</span>
          </div>
          ${inlineExp}
        </button>
      `;
    }).join('');

    // 多选确认栏（非背题、非模拟考且未提交时显示）
    const showMultiBtn = q.type === 'multi' && !isRecite && !isExamPending && !rec.submitted;
    $('multiSubmitBar').classList.toggle('hidden', !showMultiBtn);
    $('btnConfirmMulti').disabled = rec.selected.length === 0;

    // 判题反馈与逐项解析面板
    const fbPanel = $('feedbackPanel');
    if (showResult) {
      fbPanel.classList.remove('hidden');
      const banner = $('feedbackBanner');

      const formatAnsText = (keys) => {
        if (!keys || !keys.length) return '未设置';
        if (q.type === 'judge') return keys[0] === 'A' ? '正确 (✓)' : '错误 (✗)';
        return keys.join('、');
      };

      if (!hasAnswer) {
        banner.className = 'feedback-banner neutral';
        banner.innerHTML = `<span>此题原文档未标注答案，可点击右上角「编辑/笔记」补填</span><span>你的选择：${formatAnsText(rec.selected)}</span>`;
      } else if (isRecite) {
        banner.className = 'feedback-banner neutral';
        banner.innerHTML = `<span>背题模式 · 正确答案：<strong>${formatAnsText(q.answer)}</strong></span>`;
      } else if (rec.isCorrect) {
        banner.className = 'feedback-banner correct';
        banner.innerHTML = `<span>✓ 回答正确！</span><span>正确答案：${formatAnsText(q.answer)}</span>`;
      } else {
        const missedHint = q.type === 'multi' && rec.selected.length > 0 && rec.selected.every(k => q.answer.includes(k))
          ? '（漏选）'
          : '';
        banner.className = 'feedback-banner wrong';
        banner.innerHTML = `<span>✕ 回答有误${missedHint} · 你的选择：${formatAnsText(rec.selected)}</span><span>正确答案：<strong>${formatAnsText(q.answer)}</strong></span>`;
      }

      // 错题移出提示条
      const inWrongBook = Boolean(state.data.wrongBook[q.id]);
      const showMasterBar = !isRecite && rec.isCorrect && inWrongBook;
      $('wrongMasterBar').classList.toggle('hidden', !showMasterBar);

      // 解析区渲染（总解析 + 结构化逐项解析）
      const generalEl = $('generalExp');
      const optListEl = $('optionExpsList');
      const emptyEl = $('emptyExp');

      const hasGeneral = Boolean(q.explanation && q.explanation.trim());
      const optExpKeys = q.options.map(o => o.key).filter(k => optExps[k] && optExps[k].trim());
      const hasOptExps = optExpKeys.length > 0;

      if (hasGeneral) {
        generalEl.textContent = q.explanation.trim();
        generalEl.classList.remove('hidden');
      } else {
        generalEl.classList.add('hidden');
      }

      if (hasOptExps) {
        optListEl.innerHTML = optExpKeys.map(k => {
          const isRight = q.answer.includes(k);
          const badgeLbl = q.type === 'judge' ? (k === 'A' ? '✓' : '✗') : k;
          return `
            <div class="exp-opt-row ${isRight ? 'is-right' : ''}">
              <span class="exp-opt-badge">${badgeLbl}</span>
              <div>${escapeHtml(optExps[k])}</div>
            </div>
          `;
        }).join('');
        optListEl.classList.remove('hidden');
      } else {
        optListEl.classList.add('hidden');
      }

      emptyEl.classList.toggle('hidden', hasGeneral || hasOptExps);
    } else {
      fbPanel.classList.add('hidden');
    }

    // 上/下一题按钮状态
    $('btnPrevQ').disabled = p.currentIndex === 0;
    $('btnNextQ').textContent = p.currentIndex === p.questions.length - 1
      ? (isExamPending ? '已到末题（点击上方交卷）' : '已是最后一题')
      : '下一题 →';
  }

  function renderAnswerSheet() {
    const p = state.practice;
    const isExamPending = p.mode === 'exam' && !p.examSubmitted;

    let correctCnt = 0;
    let wrongCnt = 0;
    let answeredCnt = 0;
    for (const q of p.questions) {
      const r = p.answers[q.id];
      if (!r) continue;
      if (isExamPending) {
        if (r.selected && r.selected.length) answeredCnt++;
      } else if (r.submitted) {
        answeredCnt++;
        if (r.isCorrect) correctCnt++;
        else wrongCnt++;
      }
    }

    $('sheetStats').innerHTML = isExamPending
      ? `<span>已答 ${answeredCnt} / ${p.questions.length}</span><span>未答 ${p.questions.length - answeredCnt}</span>`
      : `<span style="color:var(--success)">✓ 对 ${correctCnt}</span><span style="color:var(--danger)">✕ 错 ${wrongCnt}</span><span>未答 ${p.questions.length - answeredCnt}</span>`;

    const gridEl = $('sheetGrid');
    gridEl.innerHTML = p.questions.map((q, idx) => {
      const r = p.answers[q.id];
      const isFav = Boolean(state.data.favorites[q.id]);
      const isDone = isExamPending ? Boolean(r && r.selected && r.selected.length) : Boolean(r && r.submitted);
      const isWrong = !isExamPending && r && r.submitted && !r.isCorrect;

      if (p.sheetFilter === 'unanswered' && isDone) return '';
      if (p.sheetFilter === 'wrong' && !isWrong) return '';
      if (p.sheetFilter === 'fav' && !isFav) return '';

      let cls = 'sheet-cell';
      if (idx === p.currentIndex) cls += ' current';
      if (isFav) cls += ' starred';
      if (isExamPending) {
        if (isDone) cls += ' answered';
      } else if (r && r.submitted) {
        cls += r.isCorrect ? ' correct' : ' wrong';
      }

      return `<button type="button" class="${cls}" data-goto-idx="${idx}">${idx + 1}</button>`;
    }).join('');
  }

  /* ==================== 作答逻辑 ==================== */

  function handleOptionClick(optKey) {
    const p = state.practice;
    const q = p.questions[p.currentIndex];
    if (!q) return;
    if (p.mode === 'recite') return;

    const isExamPending = p.mode === 'exam' && !p.examSubmitted;
    const rec = p.answers[q.id] || { selected: [], submitted: false, isCorrect: false };

    if (!isExamPending && rec.submitted) return;

    if (q.type === 'multi') {
      const idx = rec.selected.indexOf(optKey);
      if (idx >= 0) rec.selected.splice(idx, 1);
      else rec.selected.push(optKey);
      p.answers[q.id] = rec;
      renderPracticeAll();
      return;
    }

    // 单选 / 判断
    rec.selected = [optKey];
    p.answers[q.id] = rec;

    if (isExamPending) {
      renderPracticeAll();
    } else {
      evaluateQuestion(q, rec);
    }
  }

  function confirmMultiSubmit() {
    const p = state.practice;
    const q = p.questions[p.currentIndex];
    if (!q || q.type !== 'multi') return;
    const rec = p.answers[q.id];
    if (!rec || !rec.selected.length) return;
    evaluateQuestion(q, rec);
  }

  function evaluateQuestion(q, rec) {
    const p = state.practice;
    const hasAnswer = Array.isArray(q.answer) && q.answer.length > 0;
    rec.submitted = true;
    rec.isCorrect = hasAnswer ? arraysEqualSorted(rec.selected, q.answer) : true;
    p.answers[q.id] = rec;

    // 持久化刷题进度
    const bid = q._bankId || p.bankId;
    if (bid) {
      if (!state.data.progress[bid]) {
        state.data.progress[bid] = { lastIndex: 0, records: {} };
      }
      state.data.progress[bid].records[q.id] = {
        selected: rec.selected.slice(),
        isCorrect: rec.isCorrect,
        updatedAt: Date.now()
      };
      if (p.sourceType === 'bank' && p.mode === 'sequential') {
        state.data.progress[bid].lastIndex = p.currentIndex;
      }
    }

    // 自动记录错题 / 自动移出错题本（开启开关后，无论从错题本还是原题库刷对，均自动移出）
    if (hasAnswer) {
      if (!rec.isCorrect) {
        addWrongQuestion(q.id, bid);
      } else if (state.data.settings.autoRemoveWrong && state.data.wrongBook[q.id]) {
        removeWrongQuestion(q.id);
        showToast('答对了！已自动移出错题本');
      }
    }

    persistData();
    renderPracticeAll();
  }

  function submitExam() {
    const p = state.practice;
    if (p.mode !== 'exam' || p.examSubmitted) return;

    const unanswered = p.questions.filter(q => {
      const r = p.answers[q.id];
      return !r || !r.selected || !r.selected.length;
    }).length;

    if (unanswered > 0 && !confirm(`还有 ${unanswered} 道题未作答，确定现在交卷评分吗？`)) {
      return;
    }

    stopExamTimer();
    p.examSubmitted = true;
    const elapsedSec = Math.floor((Date.now() - p.examStartAt) / 1000);

    let totalGradable = 0;
    let correctCnt = 0;
    let wrongCnt = 0;
    let unansCnt = 0;
    let autoRemovedCnt = 0;

    for (const q of p.questions) {
      const hasAns = Array.isArray(q.answer) && q.answer.length > 0;
      const rec = p.answers[q.id] || { selected: [], submitted: false, isCorrect: false };
      rec.submitted = true;
      if (!rec.selected.length) unansCnt++;

      if (hasAns) {
        totalGradable++;
        rec.isCorrect = arraysEqualSorted(rec.selected, q.answer);
        if (rec.isCorrect) {
          correctCnt++;
          if (state.data.settings.autoRemoveWrong && state.data.wrongBook[q.id]) {
            removeWrongQuestion(q.id);
            autoRemovedCnt++;
          }
        } else {
          wrongCnt++;
          addWrongQuestion(q.id, q._bankId || p.bankId);
        }
      } else {
        rec.isCorrect = true;
      }
      p.answers[q.id] = rec;
    }

    persistData();
    renderPracticeAll();

    const score = totalGradable ? Math.round((correctCnt / totalGradable) * 100) : 0;
    const removedHint = autoRemovedCnt > 0 ? ` · ${autoRemovedCnt} 道已答对自动移出错题本` : '';
    $('examResultBody').innerHTML = `
      <div class="exam-score-hero">
        <div class="exam-score-number">${score}<span style="font-size:20px;font-weight:600"> 分</span></div>
        <div class="exam-score-sub">用时 ${formatDuration(elapsedSec)} · 错题已自动收录至错题本${removedHint}</div>
      </div>
      <div class="exam-stat-grid">
        <div class="exam-stat-box">
          <div class="num" style="color:var(--success)">${correctCnt}</div>
          <div class="lbl">答对题数</div>
        </div>
        <div class="exam-stat-box">
          <div class="num" style="color:var(--danger)">${wrongCnt}</div>
          <div class="lbl">答错题数</div>
        </div>
        <div class="exam-stat-box">
          <div class="num">${unansCnt}</div>
          <div class="lbl">未作答</div>
        </div>
      </div>
    `;
    $('btnExamReviewWrong').classList.toggle('hidden', wrongCnt === 0);
    $('examResultModal').classList.remove('hidden');
  }

  function gotoQuestion(idx) {
    const p = state.practice;
    if (idx < 0 || idx >= p.questions.length) return;
    p.currentIndex = idx;
    if (p.sourceType === 'bank' && p.mode === 'sequential' && p.bankId) {
      if (!state.data.progress[p.bankId]) {
        state.data.progress[p.bankId] = { lastIndex: idx, records: {} };
      } else {
        state.data.progress[p.bankId].lastIndex = idx;
      }
      persistData();
    }
    renderPracticeAll();
    // 移动端点击答题卡后自动收起抽屉
    $('sheetSidebar').classList.remove('mobile-open');
  }

  function toggleFavoriteCurrent() {
    const q = state.practice.questions[state.practice.currentIndex];
    if (!q) return;
    if (state.data.favorites[q.id]) {
      removeFavoriteQuestion(q.id);
      showToast('已取消收藏');
    } else {
      addFavoriteQuestion(q.id, q._bankId || state.practice.bankId);
      showToast('已加入收藏夹 ★');
    }
    persistData();
    renderPracticeAll();
  }

  /* ==================== 错题本与收藏夹视图 ==================== */

  function getValidWrongEntries() {
    const list = [];
    for (const [qId, meta] of Object.entries(state.data.wrongBook || {})) {
      const { bank, question } = findQuestionById(meta.bankId, qId);
      if (bank && question) {
        list.push({ bank, question, meta });
      }
    }
    return list.sort((a, b) => (b.meta.lastWrongAt || 0) - (a.meta.lastWrongAt || 0));
  }

  function getValidFavoriteEntries() {
    const list = [];
    for (const [qId, meta] of Object.entries(state.data.favorites || {})) {
      const { bank, question } = findQuestionById(meta.bankId, qId);
      if (bank && question) {
        list.push({ bank, question, meta });
      }
    }
    return list.sort((a, b) => (b.meta.addedAt || 0) - (a.meta.addedAt || 0));
  }

  function populateBankSelect(selectId) {
    const sel = $(selectId);
    const prevVal = sel.value || 'all';
    sel.innerHTML = `<option value="all">全部题库</option>` +
      state.data.banks.map(b => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.title)}</option>`).join('');
    if (Array.from(sel.options).some(o => o.value === prevVal)) {
      sel.value = prevVal;
    }
  }

  function getFilteredWrongEntries() {
    const filter = $('wrongBankFilter').value || 'all';
    return getValidWrongEntries().filter(e => filter === 'all' || e.bank.id === filter);
  }

  function getFilteredFavoriteEntries() {
    const filter = $('favBankFilter').value || 'all';
    return getValidFavoriteEntries().filter(e => filter === 'all' || e.bank.id === filter);
  }

  function renderWrongView() {
    populateBankSelect('wrongBankFilter');
    $('chkAutoRemoveWrong').checked = Boolean(state.data.settings.autoRemoveWrong);
    const entries = getFilteredWrongEntries();
    const listEl = $('wrongList');

    if (!entries.length) {
      listEl.innerHTML = `
        <div class="empty-state">
          <h3>错题本空空如也 🎉</h3>
          <p class="small">继续保持！刷题时做错的题目会自动收集到这里。</p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = entries.map(({ bank, question, meta }) => renderCollectionCard(bank, question, {
      badgeHtml: `<span class="tag-pill warn">错 ${meta.wrongCount || 1} 次</span>`,
      actionHtml: `<button class="btn btn-ghost btn-sm" data-caction="remove-wrong" data-qid="${question.id}">移出错题本</button>`
    })).join('');
  }

  function renderFavoritesView() {
    populateBankSelect('favBankFilter');
    const entries = getFilteredFavoriteEntries();
    const listEl = $('favList');

    if (!entries.length) {
      listEl.innerHTML = `
        <div class="empty-state">
          <h3>收藏夹还没有题目</h3>
          <p class="small">刷题时点击右上角「★ 收藏」或按键盘 <code>S</code> 键，即可收藏重点与易错题。</p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = entries.map(({ bank, question }) => renderCollectionCard(bank, question, {
      badgeHtml: '',
      actionHtml: `<button class="btn btn-ghost btn-sm" data-caction="remove-fav" data-qid="${question.id}">取消收藏</button>`
    })).join('');
  }

  function renderCollectionCard(bank, q, extra) {
    const optExps = q.optionExplanations || {};
    const expParts = [];
    if (q.explanation) expParts.push(q.explanation);
    for (const o of q.options) {
      if (optExps[o.key]) {
        expParts.push(`${o.key}项：${optExps[o.key]}`);
      }
    }
    return `
      <article class="q-list-card card">
        <div class="q-list-head">
          <div class="q-badges">
            <span class="type-badge ${q.type}">${TYPE_LABELS[q.type]}</span>
            <span class="chapter-badge">${escapeHtml(bank.title)}</span>
            ${extra.badgeHtml || ''}
          </div>
          <div class="q-actions">
            <button class="btn btn-ghost btn-sm" data-caction="edit-q" data-bid="${bank.id}" data-qid="${q.id}">编辑/笔记</button>
            ${extra.actionHtml || ''}
          </div>
        </div>
        <div class="q-list-stem">${escapeHtml(q.stem)}</div>
        <div class="q-list-options">
          ${q.options.map(o => {
            const isAns = q.answer.includes(o.key);
            return `<div class="q-list-opt ${isAns ? 'is-ans' : ''}">${isAns ? '✓ ' : ''}${o.key}. ${escapeHtml(o.text)}</div>`;
          }).join('')}
        </div>
        ${expParts.length ? `<div class="q-list-exp">${escapeHtml(expParts.join('\n'))}</div>` : ''}
      </article>
    `;
  }

  /* ==================== 编辑题目与逐项解析弹窗 ==================== */

  function openEditQuestionModal(context, q) {
    state.editingContext = context;
    $('editQType').value = q.type || 'single';
    $('editQChapter').value = q.chapter || '';
    $('editQStem').value = q.stem || '';
    $('editQExplanation').value = q.explanation || '';

    renderEditOptionsForm(q.options || [], q.answer || [], q.optionExplanations || {}, q.type);
    $('editQuestionModal').classList.remove('hidden');
  }

  function renderEditOptionsForm(options, answer, optionExplanations, qType) {
    const container = $('editOptionsContainer');
    const isJudge = qType === 'judge';
    const opts = isJudge
      ? [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }]
      : (options.length ? options : [{ key: 'A', text: '' }, { key: 'B', text: '' }, { key: 'C', text: '' }, { key: 'D', text: '' }]);

    $('btnAddEditOption').classList.toggle('hidden', isJudge);

    container.innerHTML = opts.map((o, i) => {
      const checked = answer.includes(o.key) ? 'checked' : '';
      const inputType = qType === 'multi' ? 'checkbox' : 'radio';
      const expVal = (optionExplanations && optionExplanations[o.key]) || '';
      return `
        <div class="edit-opt-card" data-opt-index="${i}">
          <div class="edit-opt-row">
            <input type="${inputType}" name="editCorrectAns" value="${o.key}" ${checked} title="设为正确答案" />
            <strong style="width:20px;">${o.key}</strong>
            <input type="text" class="input edit-opt-text" value="${escapeHtml(o.text)}" ${isJudge ? 'readonly' : ''} placeholder="输入选项 ${o.key} 内容" />
            ${!isJudge && opts.length > 2 ? `<button type="button" class="mini-icon-btn danger" data-remove-opt="${i}" title="移除选项">✕</button>` : ''}
          </div>
          <input type="text" class="input edit-opt-exp" value="${escapeHtml(expVal)}" placeholder="可选：输入 ${o.key} 项专属解析（为什么对/错）" />
        </div>
      `;
    }).join('');
  }

  function collectEditOptionsFromForm() {
    const cards = Array.from($('editOptionsContainer').querySelectorAll('.edit-opt-card'));
    const options = [];
    const answer = [];
    const optionExplanations = {};

    cards.forEach((card, idx) => {
      const key = String.fromCharCode(65 + idx);
      const checked = card.querySelector('input[name="editCorrectAns"]').checked;
      const text = card.querySelector('.edit-opt-text').value.trim();
      const exp = card.querySelector('.edit-opt-exp').value.trim();
      options.push({ key, text });
      if (checked) answer.push(key);
      if (exp) optionExplanations[key] = exp;
    });

    return { options, answer, optionExplanations };
  }

  function saveEditedQuestion() {
    const ctx = state.editingContext;
    if (!ctx) return;

    const type = $('editQType').value;
    const chapter = $('editQChapter').value.trim();
    const stem = $('editQStem').value.trim();
    const explanation = $('editQExplanation').value.trim();
    const { options, answer, optionExplanations } = collectEditOptionsFromForm();

    if (!stem) {
      showToast('题干不能为空');
      return;
    }

    const updatedFields = {
      type,
      chapter,
      stem,
      options,
      answer,
      explanation,
      optionExplanations,
      needsReview: answer.length === 0,
      reviewReason: answer.length === 0 ? '未检测到答案' : ''
    };

    if (ctx.scope === 'preview' && state.pendingImport) {
      Object.assign(state.pendingImport.questions[ctx.index], updatedFields);
      renderImportPreview();
    } else if (ctx.scope === 'bank') {
      const { bank, question } = findQuestionById(ctx.bankId, ctx.questionId);
      if (question) {
        Object.assign(question, updatedFields);
        bank.updatedAt = Date.now();
        // 同步更新当前刷题列表里的副本
        const liveQ = state.practice.questions.find(q => q.id === question.id);
        if (liveQ) Object.assign(liveQ, updatedFields);
        persistData();
        if (state.view === 'practice') renderPracticeAll();
        else if (state.view === 'wrong') renderWrongView();
        else if (state.view === 'favorites') renderFavoritesView();
      }
    }

    $('editQuestionModal').classList.add('hidden');
    state.editingContext = null;
    showToast('题目与解析已保存');
  }

  /* ==================== 账号登录与云端同步弹窗 ==================== */

  function openAuthModal() {
    renderAuthModal();
    $('authModal').classList.remove('hidden');
  }

  function renderAuthModal() {
    const isLoggedIn = state.session && state.session.mode !== 'guest';
    $('authLoggedInPane').classList.toggle('hidden', !isLoggedIn);
    $('authFormPane').classList.toggle('hidden', isLoggedIn);

    const cfg = QuizAuthSync.getCloudConfig();
    $('cfgSupabaseUrl').value = cfg.url;
    $('cfgSupabaseKey').value = cfg.anonKey;
    $('sqlPreviewCode').textContent = QuizAuthSync.SUPABASE_SETUP_SQL;

    const banner = $('cloudConfigBanner');
    if (QuizAuthSync.isCloudConfigured()) {
      banner.className = 'cloud-status-banner ready';
      banner.textContent = '✓ 已连接云端服务：' + cfg.url;
    } else {
      banner.className = 'cloud-status-banner warn';
      banner.textContent = '尚未配置云端服务：请先展开下方「云端同步配置」填入免费 Supabase URL 与 Anon Key。';
    }

    if (isLoggedIn) {
      $('accountAvatarText').textContent = (state.session.displayName || 'U').slice(0, 1).toUpperCase();
      $('profileDisplayName').textContent = state.session.displayName;
      const tag = $('profileModeTag');
      if (state.session.mode === 'cloud') {
        tag.textContent = '云端同步账号';
        tag.className = 'tag-pill single';
        $('profileSubText').textContent = '刷题记录已关联云端，电脑与手机登录同一用户名自动同步';
        $('btnManualCloudSync').classList.remove('hidden');
      } else {
        tag.textContent = '本地账号';
        tag.className = 'tag-pill judge';
        $('profileSubText').textContent = '记录保存在本机当前账号空间中，可随时通过备份或云端同步共享';
        $('btnManualCloudSync').classList.add('hidden');
      }
    }
  }

  async function switchAccountSession(newSession, pullCloud) {
    state.session = newSession;
    state.data = QuizStorage.loadData(newSession.accountId);
    updateAccountTopbar();

    if (pullCloud && newSession.mode === 'cloud') {
      try {
        showToast('正在拉取云端同步记录…');
        state.data = await QuizAuthSync.syncCloudNow(state.data);
        showToast('云端记录同步完成！');
      } catch (err) {
        showToast('云端同步提示：' + (err.message || err), 4000);
      }
    }

    updateNavBadges();
    switchView('home');
    renderAuthModal();
  }

  /* ==================== 数据导出与导入备份 ==================== */

  function exportAllJson() {
    const payload = {
      app: '墨卷刷题',
      exportedAt: new Date().toISOString(),
      account: state.session.displayName,
      data: state.data
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `墨卷刷题备份_${state.session.displayName}_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出备份文件 (.json)');
  }

  async function importBackupJson(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const incoming = parsed.data && parsed.data.banks ? parsed.data : parsed;
      if (!incoming || !Array.isArray(incoming.banks)) {
        throw new Error('文件格式不正确，未找到题库数据');
      }
      state.data = QuizStorage.mergeAccountData(state.data, incoming);
      persistData();
      $('backupModal').classList.add('hidden');
      switchView('home');
      showToast(`备份导入成功！当前共有 ${state.data.banks.length} 个题库`);
    } catch (err) {
      showToast('导入失败：' + (err.message || err), 3500);
    } finally {
      $('importJsonInput').value = '';
    }
  }

  /* ==================== 事件绑定 ==================== */

  function bindEvents() {
    // 顶部导航
    $('brandHomeBtn').addEventListener('click', () => switchView('home'));
    document.querySelectorAll('.nav-tab').forEach(tab => {
      tab.addEventListener('click', () => switchView(tab.dataset.view));
    });

    // 主题切换
    $('btnTheme').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme') || 'light';
      applyTheme(cur === 'dark' ? 'light' : 'dark');
    });

    // 备份弹窗
    $('btnBackup').addEventListener('click', () => $('backupModal').classList.remove('hidden'));
    $('btnCloseBackupModal').addEventListener('click', () => $('backupModal').classList.add('hidden'));
    $('btnExportAllJson').addEventListener('click', exportAllJson);
    $('importJsonInput').addEventListener('change', e => importBackupJson(e.target.files[0]));

    // 账号弹窗
    $('btnAccount').addEventListener('click', openAuthModal);
    $('btnCloseAuthModal').addEventListener('click', () => $('authModal').classList.add('hidden'));
    document.querySelectorAll('#authModal [data-auth-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.authMode;
        document.querySelectorAll('#authModal [data-auth-mode]').forEach(b => b.classList.toggle('active', b === btn));
        $('localAuthPane').classList.toggle('active', mode === 'local');
        $('cloudAuthPane').classList.toggle('active', mode === 'cloud');
      });
    });

    $('btnLocalRegister').addEventListener('click', async () => {
      try {
        const session = await QuizAuthSync.registerLocalAccount(
          $('localUsername').value,
          $('localPassword').value,
          $('chkMigrateGuest').checked
        );
        $('localPassword').value = '';
        await switchAccountSession(session, false);
        $('authModal').classList.add('hidden');
        showToast(`欢迎，${session.displayName}！本地账号已创建并登录`);
      } catch (err) {
        showToast(err.message || String(err), 3200);
      }
    });

    $('btnLocalLogin').addEventListener('click', async () => {
      try {
        const session = await QuizAuthSync.loginLocalAccount(
          $('localUsername').value,
          $('localPassword').value
        );
        $('localPassword').value = '';
        await switchAccountSession(session, false);
        $('authModal').classList.add('hidden');
        showToast(`已登录本地账号：${session.displayName}`);
      } catch (err) {
        showToast(err.message || String(err), 3200);
      }
    });

    $('btnSaveCloudCfg').addEventListener('click', () => {
      QuizAuthSync.saveCloudConfig($('cfgSupabaseUrl').value, $('cfgSupabaseKey').value);
      renderAuthModal();
      showToast('云端服务配置已保存');
    });

    $('btnCopySetupSql').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(QuizAuthSync.SUPABASE_SETUP_SQL);
        showToast('建表 SQL 已复制到剪贴板');
      } catch (_) {
        showToast('请手动选中下方 SQL 复制');
      }
    });

    $('btnOpenCloudCfgFromProfile').addEventListener('click', () => {
      $('cloudConfigDetails').open = true;
    });

    $('btnCloudRegister').addEventListener('click', async () => {
      try {
        const res = await QuizAuthSync.registerCloudAccount($('cloudUsername').value, $('cloudPassword').value);
        if (res.needsEmailConfirm) {
          showToast('请先在 Supabase 后台 Authentication → Providers → Email 中关闭「Confirm email」，保存后再点注册即可秒登', 5500);
        } else if (res.session) {
          $('cloudPassword').value = '';
          // 把当前访客题库一并同步上去
          const guestData = QuizStorage.loadData('guest');
          if (guestData.banks.length) {
            QuizStorage.saveData(guestData, res.session.accountId);
          }
          await switchAccountSession(res.session, true);
          $('authModal').classList.add('hidden');
          showToast(`欢迎，${res.session.displayName}！云端账号已注册并同步`);
        }
      } catch (err) {
        showToast('注册失败：' + (err.message || err), 4800);
      }
    });

    $('btnCloudLogin').addEventListener('click', async () => {
      try {
        const session = await QuizAuthSync.loginCloudAccount($('cloudUsername').value, $('cloudPassword').value);
        $('cloudPassword').value = '';
        await switchAccountSession(session, true);
        $('authModal').classList.add('hidden');
      } catch (err) {
        showToast('登录失败：' + (err.message || err), 4200);
      }
    });

    $('btnManualCloudSync').addEventListener('click', async () => {
      try {
        showToast('正在同步云端记录…');
        state.data = await QuizAuthSync.syncCloudNow(state.data);
        updateNavBadges();
        renderHome();
        showToast('云端记录已是最新 ✓');
      } catch (err) {
        showToast('同步失败：' + (err.message || err), 3500);
      }
    });

    $('btnLogout').addEventListener('click', async () => {
      const guestSession = QuizAuthSync.logout();
      await switchAccountSession(guestSession, false);
      $('authModal').classList.add('hidden');
      showToast('已退出登录，切换回本地访客空间');
    });

    // 导入方式切换
    document.querySelectorAll('[data-import-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.importTab;
        document.querySelectorAll('[data-import-tab]').forEach(b => b.classList.toggle('active', b === btn));
        $('importFilePane').classList.toggle('active', tab === 'file');
        $('importPastePane').classList.toggle('active', tab === 'paste');
      });
    });

    // 拖拽上传
    const dropzone = $('dropzone');
    const fileInput = $('fileInput');
    dropzone.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', e => handleFileSelected(e.target.files[0]));
    dropzone.addEventListener('dragover', e => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', e => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      if (e.dataTransfer.files && e.dataTransfer.files[0]) {
        handleFileSelected(e.dataTransfer.files[0]);
      }
    });

    // 示例题库 & 粘贴解析
    $('btnLoadSample').addEventListener('click', () => {
      const sample = QuizSampleData.createSampleBank();
      state.data.banks.unshift(sample);
      persistData();
      renderHome();
      showToast('已载入示例题库（含单选、多选、判断与逐项解析）');
    });

    $('btnFillSamplePaste').addEventListener('click', () => {
      $('pasteBankTitle').value = '中国近现代史纲要（示例）';
      $('pasteTextarea').value = QuizSampleData.SAMPLE_PASTE_TEXT;
    });

    $('btnParsePaste').addEventListener('click', () => {
      const raw = $('pasteTextarea').value.trim();
      if (!raw) {
        showToast('请先粘贴题目文本');
        return;
      }
      const title = $('pasteBankTitle').value.trim() || '粘贴导入题库 ' + new Date().toLocaleDateString();
      openImportPreview(title, '粘贴文本', raw);
    });

    // 导入预览弹窗事件
    $('btnCloseImportModal').addEventListener('click', () => $('importModal').classList.add('hidden'));
    $('btnCancelImport').addEventListener('click', () => $('importModal').classList.add('hidden'));
    $('btnConfirmImport').addEventListener('click', confirmPendingImport);

    document.querySelectorAll('#importModal .filter-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        if (!state.pendingImport) return;
        state.pendingImport.filter = chip.dataset.pfilter;
        document.querySelectorAll('#importModal .filter-chip').forEach(c => c.classList.toggle('active', c === chip));
        renderImportPreview();
      });
    });

    $('previewQuestionList').addEventListener('click', e => {
      const ansBtn = e.target.closest('.quick-ans-btn');
      if (ansBtn && state.pendingImport) {
        const idx = parseInt(ansBtn.dataset.pidx, 10);
        const key = ansBtn.dataset.key;
        const q = state.pendingImport.questions[idx];
        if (!q) return;
        if (q.type === 'multi') {
          const pos = q.answer.indexOf(key);
          if (pos >= 0) q.answer.splice(pos, 1);
          else q.answer.push(key);
          q.answer.sort();
        } else {
          q.answer = [key];
        }
        q.needsReview = q.answer.length === 0;
        q.reviewReason = q.needsReview ? '未检测到答案' : '';
        renderImportPreview();
        return;
      }

      const actionBtn = e.target.closest('[data-paction]');
      if (actionBtn && state.pendingImport) {
        const idx = parseInt(actionBtn.dataset.pidx, 10);
        const act = actionBtn.dataset.paction;
        if (act === 'remove') {
          state.pendingImport.questions.splice(idx, 1);
          renderImportPreview();
        } else if (act === 'edit') {
          openEditQuestionModal({ scope: 'preview', index: idx }, state.pendingImport.questions[idx]);
        }
      }
    });

    // 题库卡片操作
    $('bankList').addEventListener('click', e => {
      const card = e.target.closest('.bank-card');
      const btn = e.target.closest('[data-action]');
      if (!card || !btn) return;
      const bankId = card.dataset.bankId;
      const action = btn.dataset.action;
      const bank = state.data.banks.find(b => b.id === bankId);
      if (!bank) return;

      if (action === 'start-sequential') startPracticeBank(bankId, 'sequential');
      else if (action === 'start-random') startPracticeBank(bankId, 'random');
      else if (action === 'start-recite') startPracticeBank(bankId, 'recite');
      else if (action === 'start-exam') startPracticeBank(bankId, 'exam');
      else if (action === 'rename') {
        const nextName = prompt('输入新的题库名称：', bank.title);
        if (nextName && nextName.trim()) {
          bank.title = nextName.trim();
          bank.updatedAt = Date.now();
          persistData();
          renderHome();
        }
      } else if (action === 'delete') {
        if (confirm(`确定要删除题库「${bank.title}」吗？该题库的进度和对应错题/收藏也会一并清理。`)) {
          const qIds = new Set(bank.questions.map(q => q.id));
          const delBanks = ensureDeletedStore().banks;
          delBanks[bankId] = Math.max(Date.now(), (bank.updatedAt || bank.createdAt || 0) + 1);
          state.data.banks = state.data.banks.filter(b => b.id !== bankId);
          delete state.data.progress[bankId];
          for (const qid of qIds) {
            if (state.data.wrongBook[qid]) removeWrongQuestion(qid);
            if (state.data.favorites[qid]) removeFavoriteQuestion(qid);
          }
          persistData();
          renderHome();
          showToast('题库已删除');
        }
      }
    });

    // 刷题工作台交互
    $('btnExitPractice').addEventListener('click', () => {
      if (state.practice.sourceType === 'wrong') switchView('wrong');
      else if (state.practice.sourceType === 'favorites') switchView('favorites');
      else switchView('home');
    });

    document.querySelectorAll('#practiceModePills .mode-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        const newMode = btn.dataset.mode;
        if (newMode === state.practice.mode) return;
        if (state.practice.sourceType === 'bank' && state.practice.bankId) {
          startPracticeBank(state.practice.bankId, newMode);
        } else {
          startPracticeCollection(state.practice.sourceType, newMode);
        }
      });
    });

    $('chkShuffleOptions').addEventListener('change', e => {
      state.data.settings.shuffleOptions = e.target.checked;
      state.data.settings.updatedAt = Date.now();
      state.practice.optionOrders = {};
      persistData();
      renderPracticeAll();
    });

    $('btnSubmitExam').addEventListener('click', submitExam);

    $('btnToggleSheet').addEventListener('click', () => {
      if (window.innerWidth <= 900) {
        $('sheetSidebar').classList.toggle('mobile-open');
      } else {
        state.practice.sheetCollapsed = !state.practice.sheetCollapsed;
        document.querySelector('.practice-layout').classList.toggle('sheet-collapsed', state.practice.sheetCollapsed);
      }
    });
    $('btnCloseSheet').addEventListener('click', () => $('sheetSidebar').classList.remove('mobile-open'));

    $('optionsList').addEventListener('click', e => {
      const optEl = e.target.closest('.option-item');
      if (!optEl) return;
      handleOptionClick(optEl.dataset.optKey);
    });

    $('btnConfirmMulti').addEventListener('click', confirmMultiSubmit);
    $('btnPrevQ').addEventListener('click', () => gotoQuestion(state.practice.currentIndex - 1));
    $('btnNextQ').addEventListener('click', () => gotoQuestion(state.practice.currentIndex + 1));
    $('btnFavCurrentQ').addEventListener('click', toggleFavoriteCurrent);

    const openCurrentEdit = () => {
      const q = state.practice.questions[state.practice.currentIndex];
      if (!q) return;
      openEditQuestionModal({ scope: 'bank', bankId: q._bankId || state.practice.bankId, questionId: q.id }, q);
    };
    $('btnEditCurrentQ').addEventListener('click', openCurrentEdit);
    $('btnQuickEditExp').addEventListener('click', openCurrentEdit);

    $('btnRemoveFromWrong').addEventListener('click', () => {
      const q = state.practice.questions[state.practice.currentIndex];
      if (q && state.data.wrongBook[q.id]) {
        removeWrongQuestion(q.id);
        persistData();
        renderPracticeAll();
        showToast('已移出错题本 ✓');
      }
    });

    $('sheetFilters').addEventListener('click', e => {
      const chip = e.target.closest('.filter-chip');
      if (!chip) return;
      state.practice.sheetFilter = chip.dataset.filter;
      document.querySelectorAll('#sheetFilters .filter-chip').forEach(c => c.classList.toggle('active', c === chip));
      renderAnswerSheet();
    });

    $('sheetGrid').addEventListener('click', e => {
      const cell = e.target.closest('.sheet-cell');
      if (!cell) return;
      gotoQuestion(parseInt(cell.dataset.gotoIdx, 10));
    });

    $('btnResetSession').addEventListener('click', () => {
      if (!confirm('确定要清空本轮作答状态重新开始刷吗？（不会删除错题本和收藏）')) return;
      const p = state.practice;
      p.answers = {};
      p.examSubmitted = false;
      p.currentIndex = 0;
      if (p.sourceType === 'bank' && p.bankId && p.mode === 'sequential') {
        state.data.progress[p.bankId] = { lastIndex: 0, records: {} };
        persistData();
      }
      if (p.mode === 'exam') startExamTimer();
      renderPracticeAll();
      showToast('已重置本轮作答进度');
    });

    // 模拟考成绩弹窗
    $('btnCloseExamModal').addEventListener('click', () => $('examResultModal').classList.add('hidden'));
    $('btnExamReviewAll').addEventListener('click', () => $('examResultModal').classList.add('hidden'));
    $('btnExamReviewWrong').addEventListener('click', () => {
      $('examResultModal').classList.add('hidden');
      const firstWrongIdx = state.practice.questions.findIndex(q => {
        const r = state.practice.answers[q.id];
        return r && !r.isCorrect;
      });
      state.practice.sheetFilter = 'wrong';
      document.querySelectorAll('#sheetFilters .filter-chip').forEach(c => c.classList.toggle('active', c.dataset.filter === 'wrong'));
      if (firstWrongIdx >= 0) gotoQuestion(firstWrongIdx);
      else renderPracticeAll();
    });

    // 错题本与收藏夹交互
    $('wrongBankFilter').addEventListener('change', renderWrongView);
    $('favBankFilter').addEventListener('change', renderFavoritesView);
    $('chkAutoRemoveWrong').addEventListener('change', e => {
      state.data.settings.autoRemoveWrong = e.target.checked;
      state.data.settings.updatedAt = Date.now();
      persistData();
      showToast(e.target.checked ? '已开启：答对自动移出错题本' : '已关闭：答对自动移出错题本');
    });

    $('btnPracticeWrong').addEventListener('click', () => startPracticeCollection('wrong', 'sequential'));
    $('btnClearWrong').addEventListener('click', () => {
      const filter = $('wrongBankFilter').value || 'all';
      const entries = getFilteredWrongEntries();
      const allKeys = filter === 'all' ? Object.keys(state.data.wrongBook || {}) : entries.map(e => e.question.id);
      if (!allKeys.length) {
        showToast('当前没有可清空的错题');
        return;
      }
      const displayCount = entries.length || allKeys.length;
      if (!confirm(`确定要清空当前筛选出的 ${displayCount} 道错题吗？`)) return;
      for (const qid of allKeys) {
        removeWrongQuestion(qid);
      }
      persistData();
      renderWrongView();
      showToast('错题已清空');
    });

    $('btnPracticeFav').addEventListener('click', () => startPracticeCollection('favorites', 'sequential'));
    $('btnReciteFav').addEventListener('click', () => startPracticeCollection('favorites', 'recite'));

    const handleCollectionClick = e => {
      const btn = e.target.closest('[data-caction]');
      if (!btn) return;
      const act = btn.dataset.caction;
      const qid = btn.dataset.qid;
      if (act === 'remove-wrong') {
        removeWrongQuestion(qid);
        persistData();
        renderWrongView();
        showToast('已移出错题本');
      } else if (act === 'remove-fav') {
        removeFavoriteQuestion(qid);
        persistData();
        renderFavoritesView();
        showToast('已取消收藏');
      } else if (act === 'edit-q') {
        const { question } = findQuestionById(btn.dataset.bid, qid);
        if (question) openEditQuestionModal({ scope: 'bank', bankId: btn.dataset.bid, questionId: qid }, question);
      }
    };
    $('wrongList').addEventListener('click', handleCollectionClick);
    $('favList').addEventListener('click', handleCollectionClick);

    // 编辑题目弹窗事件
    $('btnCloseEditModal').addEventListener('click', () => $('editQuestionModal').classList.add('hidden'));
    $('btnCancelEditQ').addEventListener('click', () => $('editQuestionModal').classList.add('hidden'));
    $('btnSaveEditQ').addEventListener('click', saveEditedQuestion);

    $('editQType').addEventListener('change', () => {
      const cur = collectEditOptionsFromForm();
      renderEditOptionsForm(cur.options, cur.answer, cur.optionExplanations, $('editQType').value);
    });

    $('btnAddEditOption').addEventListener('click', () => {
      const cur = collectEditOptionsFromForm();
      if (cur.options.length >= 8) return;
      const nextKey = String.fromCharCode(65 + cur.options.length);
      cur.options.push({ key: nextKey, text: '' });
      renderEditOptionsForm(cur.options, cur.answer, cur.optionExplanations, $('editQType').value);
    });

    $('editOptionsContainer').addEventListener('click', e => {
      const rem = e.target.closest('[data-remove-opt]');
      if (!rem) return;
      const idx = parseInt(rem.dataset.removeOpt, 10);
      const cur = collectEditOptionsFromForm();
      const removedKey = cur.options[idx].key;
      cur.options.splice(idx, 1);
      // 重新排布字母
      const nextOpts = [];
      const nextAns = [];
      const nextExps = {};
      cur.options.forEach((o, i) => {
        const k = String.fromCharCode(65 + i);
        nextOpts.push({ key: k, text: o.text });
        if (cur.answer.includes(o.key) && o.key !== removedKey) nextAns.push(k);
        if (cur.optionExplanations[o.key]) nextExps[k] = cur.optionExplanations[o.key];
      });
      renderEditOptionsForm(nextOpts, nextAns, nextExps, $('editQType').value);
    });

    // 点击遮罩关闭弹窗
    document.querySelectorAll('.modal-backdrop').forEach(bd => {
      bd.addEventListener('click', e => {
        if (e.target === bd) bd.classList.add('hidden');
      });
    });

    // 键盘快捷键（仅刷题页且无弹窗打开时生效）
    document.addEventListener('keydown', e => {
      if (state.view !== 'practice') return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
      const anyModalOpen = Array.from(document.querySelectorAll('.modal-backdrop')).some(m => !m.classList.contains('hidden'));
      if (anyModalOpen) return;

      const p = state.practice;
      const q = p.questions[p.currentIndex];
      if (!q) return;

      const key = e.key.toLowerCase();
      if (key === 'arrowleft') {
        e.preventDefault();
        gotoQuestion(p.currentIndex - 1);
      } else if (key === 'arrowright') {
        e.preventDefault();
        gotoQuestion(p.currentIndex + 1);
      } else if (key === 's') {
        e.preventDefault();
        toggleFavoriteCurrent();
      } else if (key === 'enter') {
        e.preventDefault();
        const rec = p.answers[q.id];
        if (q.type === 'multi' && p.mode !== 'recite' && p.mode !== 'exam' && rec && !rec.submitted && rec.selected.length > 0) {
          confirmMultiSubmit();
        } else {
          gotoQuestion(p.currentIndex + 1);
        }
      } else {
        const displayOpts = getDisplayedOptions(q);
        const idxMap = { a: 0, b: 1, c: 2, d: 3, e: 4, f: 5, '1': 0, '2': 1, '3': 2, '4': 3, '5': 4, '6': 5 };
        if (key in idxMap) {
          const opt = displayOpts[idxMap[key]];
          if (opt) {
            e.preventDefault();
            handleOptionClick(opt.key);
          }
        }
      }
    });
  }

  /* ==================== 初始化入口 ==================== */

  function init() {
    applyTheme(QuizStorage.getTheme());
    state.session = QuizStorage.getActiveSession();
    state.data = QuizStorage.loadData(state.session.accountId);
    updateAccountTopbar();
    updateNavBadges();
    bindEvents();
    renderHome();

    // 若已处于云端登录态，启动时静默同步一次
    if (state.session.mode === 'cloud') {
      QuizAuthSync.syncCloudNow(state.data).then(merged => {
        state.data = merged;
        updateNavBadges();
        if (state.view === 'home') renderHome();
      }).catch(() => {});
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
