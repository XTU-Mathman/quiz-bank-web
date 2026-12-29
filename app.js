(() => {
  const STORAGE_KEYS = {
    questions: "qb_questions_v2",
    progress: "qb_progress_v1",
    settings: "qb_settings_v1",
    resume: "qb_resume_v1",
    theme: "qb_theme_v1"
  };

  const LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"];
  const TYPE_LABELS = {
    single: "单选题",
    multi: "多选题",
    judge: "判断题",
    short: "简答/填空"
  };

  // ---------- 状态 ----------
  let questions = loadQuestions();
  let progress = loadProgress();
  let settings = loadSettings();
  let resumeState = loadResume();

  // 当前刷题会话
  let session = {
    mode: "sequential", // sequential | random | exam | wrong | bookmark | category | filter | study | review
    title: "顺序练习",
    items: [],          // 题目对象数组
    index: 0,
    answers: {},        // { [qId]: { value: string | string[], checked: boolean, correct: boolean | null } }
    optionOrders: {},   // { [qId]: number[] } 打乱选项后的原始索引排列
    isExam: false,
    isStudy: false,
    examSubmitted: false,
    timerId: null,
    timeLeft: 0,
    examStartAt: 0,
    lastExamWrongIds: []
  };

  let currentListMode = "wrong"; // wrong | bookmarks
  let manageLimit = 80;
  let quickSearchLimit = 40;
  let toastTimer = null;
  let autoNextTimer = null;

  // ---------- 存储 ----------
  function loadQuestions() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.questions);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
    return structuredCloneSafe(window.DEFAULT_QUESTIONS || []);
  }

  function saveQuestions() {
    localStorage.setItem(STORAGE_KEYS.questions, JSON.stringify(questions));
  }

  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.progress);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          answered: parsed.answered || {},
          wrongIds: Array.isArray(parsed.wrongIds) ? parsed.wrongIds : [],
          wrongMeta: parsed.wrongMeta && typeof parsed.wrongMeta === "object" ? parsed.wrongMeta : {},
          bookmarkIds: Array.isArray(parsed.bookmarkIds) ? parsed.bookmarkIds : []
        };
      }
    } catch {}
    return { answered: {}, wrongIds: [], wrongMeta: {}, bookmarkIds: [] };
  }

  function saveProgress() {
    localStorage.setItem(STORAGE_KEYS.progress, JSON.stringify(progress));
  }

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.settings);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          autoNext: !!p.autoNext,
          shuffleOptions: !!p.shuffleOptions,
          wrongClearThreshold: Number.isFinite(Number(p.wrongClearThreshold)) ? Number(p.wrongClearThreshold) : 2
        };
      }
    } catch {}
    return { autoNext: false, shuffleOptions: false, wrongClearThreshold: 2 };
  }

  function saveSettings() {
    localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(settings));
  }

  function loadResume() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.resume);
      if (raw) return JSON.parse(raw);
    } catch {}
    return null;
  }

  function saveResume() {
    if (session.isExam || !session.items || session.items.length === 0) return;
    const q = session.items[session.index];
    resumeState = {
      mode: session.mode,
      title: session.title,
      isStudy: !!session.isStudy,
      ids: session.items.map((x) => x.id),
      index: session.index,
      qid: q ? q.id : null,
      total: session.items.length,
      timestamp: Date.now()
    };
    try {
      localStorage.setItem(STORAGE_KEYS.resume, JSON.stringify(resumeState));
    } catch {}
  }

  function clearResume() {
    resumeState = null;
    localStorage.removeItem(STORAGE_KEYS.resume);
  }

  function clearAutoNext() {
    if (autoNextTimer) {
      clearTimeout(autoNextTimer);
      autoNextTimer = null;
    }
  }

  function structuredCloneSafe(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  // ---------- DOM 引用 ----------
  const $ = (id) => document.getElementById(id);

  function showView(name) {
    document.querySelectorAll(".view").forEach((el) => el.classList.remove("active"));
    document.querySelectorAll(".nav-btn").forEach((el) => el.classList.remove("active"));

    if (name === "home") {
      $("viewHome").classList.add("active");
      document.querySelector('.nav-btn[data-view="home"]').classList.add("active");
      stopTimer();
      clearAutoNext();
      renderHome();
    } else if (name === "quiz") {
      $("viewQuiz").classList.add("active");
    } else if (name === "result") {
      $("viewResult").classList.add("active");
      stopTimer();
      clearAutoNext();
    } else if (name === "wrong" || name === "bookmarks") {
      currentListMode = name;
      $("viewList").classList.add("active");
      document.querySelector(`.nav-btn[data-view="${name}"]`).classList.add("active");
      stopTimer();
      clearAutoNext();
      renderListView();
    } else if (name === "manage") {
      $("viewManage").classList.add("active");
      document.querySelector('.nav-btn[data-view="manage"]').classList.add("active");
      stopTimer();
      clearAutoNext();
      renderManage();
    }
    updateNavBadges();
  }

  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2200);
  }

  // ---------- 主题 ----------
  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.theme) || "light";
    document.documentElement.setAttribute("data-theme", saved);
    $("btnTheme").textContent = saved === "dark" ? "☀️" : "🌙";
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem(STORAGE_KEYS.theme, next);
    $("btnTheme").textContent = next === "dark" ? "☀️" : "🌙";
  }

  // ---------- 工具函数 ----------
  function getCategories() {
    const map = new Map();
    questions.forEach((q) => {
      const cat = (q.category || "未分类").trim();
      map.set(cat, (map.get(cat) || 0) + 1);
    });
    return map;
  }

  function shuffle(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function normalizeAnswerLetters(ans, type) {
    if (type === "judge") {
      const s = String(ans || "").trim().toUpperCase();
      if (["A", "正确", "对", "TRUE", "T", "YES", "1"].includes(s)) return "A";
      if (["B", "错误", "错", "FALSE", "F", "NO", "0"].includes(s)) return "B";
      return s;
    }
    const letters = String(ans || "")
      .toUpperCase()
      .replace(/[^A-H]/g, "")
      .split("");
    return Array.from(new Set(letters)).sort().join("");
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function highlightText(text, kw) {
    const safe = escapeHtml(text);
    const k = String(kw || "").trim();
    if (!k) return safe;
    const escapedKw = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return safe.replace(new RegExp(escapedKw, "gi"), (m) => `<mark class="hl">${m}</mark>`);
  }

  function getWrongMeta(qid) {
    if (!progress.wrongMeta) progress.wrongMeta = {};
    if (!progress.wrongMeta[qid]) {
      progress.wrongMeta[qid] = { wrongCount: 1, streak: 0, lastWrongAt: Date.now() };
    }
    return progress.wrongMeta[qid];
  }

  function getSortedWrongItems() {
    const sortMode = $("wrongSort") ? $("wrongSort").value : "most";
    const items = progress.wrongIds
      .map((id) => questions.find((q) => q.id === id))
      .filter(Boolean);
    if (sortMode === "most") {
      items.sort((a, b) => {
        const ma = progress.wrongMeta[a.id] || { wrongCount: 1, lastWrongAt: 0 };
        const mb = progress.wrongMeta[b.id] || { wrongCount: 1, lastWrongAt: 0 };
        if (mb.wrongCount !== ma.wrongCount) return mb.wrongCount - ma.wrongCount;
        return (mb.lastWrongAt || 0) - (ma.lastWrongAt || 0);
      });
    } else if (sortMode === "recent") {
      items.sort((a, b) => {
        const ma = progress.wrongMeta[a.id] || { lastWrongAt: 0 };
        const mb = progress.wrongMeta[b.id] || { lastWrongAt: 0 };
        return (mb.lastWrongAt || 0) - (ma.lastWrongAt || 0);
      });
    }
    return items;
  }

  function formatTime(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function downloadFile(filename, content, mime = "text/plain;charset=utf-8") {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function updateNavBadges() {
    const validIds = new Set(questions.map((q) => q.id));
    progress.wrongIds = progress.wrongIds.filter((id) => validIds.has(id));
    progress.bookmarkIds = progress.bookmarkIds.filter((id) => validIds.has(id));
    $("navWrongCount").textContent = progress.wrongIds.length;
    $("navBookmarkCount").textContent = progress.bookmarkIds.length;
  }

  // ---------- 首页渲染 ----------
  function renderHome() {
    updateNavBadges();
    const total = questions.length;
    const validIds = new Set(questions.map((q) => q.id));
    const answeredEntries = Object.entries(progress.answered).filter(([id]) => validIds.has(id));
    const answeredCount = answeredEntries.length;
    const correctCount = answeredEntries.filter(([, rec]) => rec.correct === true).length;
    const acc = answeredCount ? Math.round((correctCount / answeredCount) * 100) : 0;

    $("statTotal").textContent = total;
    $("statAnswered").textContent = answeredCount;
    $("statAccuracy").textContent = `${acc}%`;
    $("statWrong").textContent = progress.wrongIds.length;

    // 断点续刷提示
    const quickBtn = $("btnQuickStart");
    const heroSub = $("heroSubtitle");
    if (resumeState && Array.isArray(resumeState.ids) && resumeState.ids.length > 0) {
      const validSet = new Set(questions.map((q) => q.id));
      const alive = resumeState.ids.filter((id) => validSet.has(id)).length;
      if (alive > 0) {
        const pos = Math.min(resumeState.index + 1, alive);
        quickBtn.textContent = `继续上次：${resumeState.title}（${pos}/${alive}）`;
        heroSub.textContent = `已保存断点进度 · 点击“继续上次”可直接回到第 ${pos} 题`;
      } else {
        quickBtn.textContent = "开始顺序刷题";
        heroSub.textContent = "导论 + 第一章～第七章 · 含标准答案与难易度 · 进度自动保存在本地浏览器";
      }
    } else {
      quickBtn.textContent = "开始顺序刷题";
      heroSub.textContent = "导论 + 第一章～第七章 · 含标准答案与难易度 · 进度自动保存在本地浏览器";
    }

    // 组合筛选章节下拉
    const fltCat = $("fltCategory");
    const prevFltCat = fltCat.value;
    const catKeys = Array.from(getCategories().keys());
    fltCat.innerHTML = `<option value="">全部章节</option>` + catKeys.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
    if (catKeys.includes(prevFltCat)) fltCat.value = prevFltCat;
    updateFilterCount();

    const cats = getCategories();
    const grid = $("categoryGrid");
    grid.innerHTML = "";
    if (cats.size === 0) {
      grid.innerHTML = `<div class="empty-state">暂无题目，请先前往“题库管理”新增或导入。</div>`;
      return;
    }

    cats.forEach((count, cat) => {
      const catQs = questions.filter((q) => (q.category || "未分类").trim() === cat);
      const done = catQs.filter((q) => progress.answered[q.id]).length;
      const pct = count ? Math.round((done / count) * 100) : 0;
      const card = document.createElement("button");
      card.className = "cat-card";
      card.innerHTML = `
        <div class="cat-top">
          <span class="cat-name">${escapeHtml(cat)}</span>
          <span class="cat-count">${done} / ${count}</span>
        </div>
        <div class="mini-bar"><div class="mini-fill" style="width:${pct}%"></div></div>
      `;
      card.addEventListener("click", () => startSession("category", catQs, `专项：${cat}`));
      grid.appendChild(card);
    });
  }

  function getFilteredPool() {
    const cat = $("fltCategory").value;
    const type = $("fltType").value;
    const diff = $("fltDifficulty").value;
    const onlyUnanswered = $("fltUnanswered").checked;
    return questions.filter((q) => {
      if (cat && (q.category || "未分类").trim() !== cat) return false;
      if (type && q.type !== type) return false;
      if (diff && !(q.difficulty || "").includes(diff)) return false;
      if (onlyUnanswered && progress.answered[q.id]) return false;
      return true;
    });
  }

  function updateFilterCount() {
    const pool = getFilteredPool();
    $("fltMatchCount").textContent = `匹配 ${pool.length} 题`;
    $("btnFilterStart").disabled = pool.length === 0;
    $("btnFilterStudy").disabled = pool.length === 0;
  }

  // ---------- 刷题会话 ----------
  function startSession(mode, list, title, opts = {}) {
    if (!list || list.length === 0) {
      toast("该模式下暂时没有可练习的题目");
      return;
    }
    stopTimer();
    clearAutoNext();
    const startIdx = Math.max(0, Math.min(opts.startIndex || 0, list.length - 1));
    const isStudy = !!opts.isStudy || mode === "study";
    session = {
      mode,
      title,
      items: list.slice(),
      index: startIdx,
      answers: {},
      optionOrders: {},
      isExam: mode === "exam",
      isStudy,
      examSubmitted: false,
      timerId: null,
      timeLeft: (opts.minutes || 10) * 60,
      examStartAt: Date.now(),
      lastExamWrongIds: []
    };

    // 同步顶部开关状态
    $("chkStudyMode").checked = session.isStudy;
    $("chkAutoNext").checked = settings.autoNext;
    $("chkShuffleOpts").checked = settings.shuffleOptions;
    $("wrapStudyToggle").classList.toggle("hidden", session.isExam);
    $("wrapAutoNext").classList.toggle("hidden", session.isExam);

    if (session.isExam) {
      $("quizTimer").classList.remove("hidden");
      $("btnSubmitExam").classList.remove("hidden");
      $("quizTimer").textContent = formatTime(session.timeLeft);
      session.timerId = setInterval(() => {
        session.timeLeft--;
        $("quizTimer").textContent = formatTime(Math.max(0, session.timeLeft));
        if (session.timeLeft <= 0) {
          stopTimer();
          toast("时间到，已自动交卷！");
          submitExam();
        }
      }, 1000);
    } else {
      $("quizTimer").classList.add("hidden");
      $("btnSubmitExam").classList.add("hidden");
      saveResume();
    }

    $("quizModeLabel").textContent = session.isStudy && !title.includes("背题") ? `${title} · 背题` : title;
    showView("quiz");
    renderQuestion();
  }

  function getOptionOrder(q) {
    const opts = q.options || [];
    if (!settings.shuffleOptions || q.type === "judge" || q.type === "short" || opts.length <= 1) {
      return opts.map((_, i) => i);
    }
    if (!session.optionOrders[q.id] || session.optionOrders[q.id].length !== opts.length) {
      const idxs = opts.map((_, i) => i);
      session.optionOrders[q.id] = shuffle(idxs);
    }
    return session.optionOrders[q.id];
  }

  function stopTimer() {
    if (session.timerId) {
      clearInterval(session.timerId);
      session.timerId = null;
    }
  }

  function recordResult(q, isCorrect, userVal) {
    if (isCorrect === null) return;
    if (!progress.wrongMeta) progress.wrongMeta = {};
    progress.answered[q.id] = {
      correct: isCorrect,
      userAnswer: userVal,
      timestamp: Date.now()
    };
    const inWrong = progress.wrongIds.includes(q.id);
    if (!isCorrect) {
      if (!inWrong) progress.wrongIds.push(q.id);
      const prev = progress.wrongMeta[q.id] || { wrongCount: 0, streak: 0, lastWrongAt: 0 };
      progress.wrongMeta[q.id] = {
        wrongCount: (prev.wrongCount || 0) + 1,
        streak: 0,
        lastWrongAt: Date.now()
      };
    } else if (inWrong) {
      const meta = getWrongMeta(q.id);
      meta.streak = (meta.streak || 0) + 1;
      const threshold = settings.wrongClearThreshold;
      if (threshold > 0 && meta.streak >= threshold) {
        progress.wrongIds = progress.wrongIds.filter((id) => id !== q.id);
        delete progress.wrongMeta[q.id];
        toast(`连续答对 ${threshold} 次，已自动移出错题本！`);
      }
    }
    saveProgress();
    updateNavBadges();
  }

  function evaluateQuestion(q, value) {
    if (q.type === "single" || q.type === "judge") {
      const target = normalizeAnswerLetters(q.answer, q.type);
      return value === target;
    }
    if (q.type === "multi") {
      const target = normalizeAnswerLetters(q.answer, "multi");
      const user = Array.isArray(value) ? value.slice().sort().join("") : "";
      return user === target;
    }
    // 简答题：如果完全忽略空白/大小写后匹配则判对，否则返回 null（待自评/参考）
    const clean = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, "");
    if (!clean(value)) return false;
    return clean(value) === clean(q.answer) ? true : null;
  }

  function renderQuestion() {
    const q = session.items[session.index];
    if (!q) return;

    const total = session.items.length;
    const state = session.answers[q.id] || { value: q.type === "multi" ? [] : "", checked: false, correct: null };
    const isStudy = session.isStudy && !session.isExam;
    const showFeedback = isStudy || session.examSubmitted || (!session.isExam && state.checked);

    $("quizModeLabel").textContent = isStudy && !session.title.includes("背题") ? `${session.title} · 背题` : session.title;
    $("quizCounter").textContent = `${session.index + 1} / ${total}`;
    $("quizProgressFill").style.width = `${((session.index + 1) / total) * 100}%`;
    if (!session.isExam) saveResume();
    $("qTypeTag").textContent = TYPE_LABELS[q.type] || q.type;
    $("qCategoryTag").textContent = q.category || "未分类";
    const diffTag = $("qDiffTag");
    if (q.difficulty) {
      diffTag.textContent = `难易度：${q.difficulty}`;
      diffTag.className = "tag diff";
      if (q.difficulty.includes("易")) diffTag.classList.add("diff-easy");
      else if (q.difficulty.includes("难")) diffTag.classList.add("diff-hard");
    } else {
      diffTag.className = "tag diff hidden";
    }
    $("qStem").textContent = q.question;

    // 收藏按钮
    const bookmarked = progress.bookmarkIds.includes(q.id);
    $("btnBookmark").classList.toggle("active", bookmarked);
    $("bookmarkIcon").textContent = bookmarked ? "★" : "☆";
    $("bookmarkText").textContent = bookmarked ? "已收藏" : "收藏";

    // 选项区
    const body = $("qBody");
    body.innerHTML = "";
    const btnCheck = $("btnCheckAnswer");

    if (q.type === "single" || q.type === "judge" || q.type === "multi") {
      const opts = q.type === "judge"
        ? (q.options && q.options.length >= 2 ? q.options : ["正确", "错误"])
        : (q.options || []);
      const order = getOptionOrder(q);
      const targetLetters = normalizeAnswerLetters(q.answer, q.type);
      const displayedCorrectLetters = [];
      const wrap = document.createElement("div");
      wrap.className = "options-list";

      order.forEach((origIdx, dispPos) => {
        const optText = opts[origIdx];
        const origLetter = LETTERS[origIdx];
        const dispLetter = LETTERS[dispPos];
        const btn = document.createElement("button");
        btn.className = "option";
        const isSelected = q.type === "multi"
          ? (Array.isArray(state.value) && state.value.includes(origLetter))
          : state.value === origLetter;
        const isRightOpt = targetLetters.includes(origLetter);
        if (isRightOpt) displayedCorrectLetters.push(dispLetter);

        if (showFeedback) {
          btn.disabled = true;
          if (isRightOpt) btn.classList.add("correct");
          else if (isSelected && !isRightOpt) btn.classList.add("wrong");
        } else if (isSelected) {
          btn.classList.add("selected");
        }

        btn.innerHTML = `<span class="opt-key">${dispLetter}</span><span class="opt-text">${escapeHtml(optText)}</span>`;
        btn.addEventListener("click", () => handleOptionClick(q, origLetter));
        wrap.appendChild(btn);
      });
      body.appendChild(wrap);
      body.dataset.dispCorrect = displayedCorrectLetters.join("");

      if (q.type === "multi" && !session.isExam && !isStudy && !state.checked) {
        btnCheck.classList.remove("hidden");
        btnCheck.textContent = "提交答案";
      } else {
        btnCheck.classList.add("hidden");
      }
    } else {
      // 简答/填空
      const ta = document.createElement("textarea");
      ta.className = "short-input";
      ta.placeholder = "在这里输入你的答案（也可以直接点击“查看参考答案”）...";
      ta.value = state.value || "";
      ta.disabled = showFeedback;
      ta.addEventListener("input", () => {
        session.answers[q.id] = { ...state, value: ta.value };
        renderSheet();
      });
      body.appendChild(ta);

      if (!session.isExam && !state.checked) {
        btnCheck.classList.remove("hidden");
        btnCheck.textContent = "核对 / 查看解析";
      } else {
        btnCheck.classList.add("hidden");
      }
    }

    // 解析区
    const exp = $("qExplanation");
    if (showFeedback) {
      exp.classList.remove("hidden", "is-correct", "is-wrong", "is-study");
      const header = $("expHeader");
      if (isStudy && !state.checked) {
        exp.classList.add("is-study");
        header.textContent = "背题模式 · 已高亮正确答案";
      } else if (q.type === "short" && state.correct === null) {
        header.textContent = "请对照参考答案自评";
      } else if (state.correct === true) {
        exp.classList.add("is-correct");
        header.textContent = "✓ 回答正确";
      } else {
        exp.classList.add("is-wrong");
        header.textContent = state.value && (!Array.isArray(state.value) || state.value.length)
          ? "✕ 回答错误"
          : "未作答";
      }
      let displayAns = q.answer;
      if (q.type === "single" || q.type === "multi" || q.type === "judge") {
        const origAns = normalizeAnswerLetters(q.answer, q.type);
        const dispAns = body.dataset.dispCorrect || origAns;
        if (q.type === "judge") {
          displayAns = origAns === "A" ? "正确" : "错误";
        } else if (settings.shuffleOptions && dispAns !== origAns) {
          displayAns = `${dispAns}（原 ${origAns}）`;
        } else {
          displayAns = dispAns;
        }
      }
      $("expAnswer").textContent = `正确答案：${displayAns}`;
      $("expText").textContent = q.explanation ? `解析：${q.explanation}` : "暂无解析。";

      const showWrongAction = !session.isExam && progress.wrongIds.includes(q.id);
      const isShortSelf = q.type === "short" && state.checked && state.correct === null && !session.examSubmitted;
      const expActions = $("expWrongActions");
      expActions.innerHTML = "";
      if (isShortSelf) {
        expActions.classList.remove("hidden");
        const okBtn = document.createElement("button");
        okBtn.className = "btn sm";
        okBtn.textContent = "✓ 我答对了";
        okBtn.onclick = () => {
          session.answers[q.id].correct = true;
          recordResult(q, true, session.answers[q.id].value);
          renderQuestion();
        };
        const noBtn = document.createElement("button");
        noBtn.className = "btn sm";
        noBtn.style.marginLeft = "8px";
        noBtn.textContent = "✕ 记入错题本";
        noBtn.onclick = () => {
          session.answers[q.id].correct = false;
          recordResult(q, false, session.answers[q.id].value);
          renderQuestion();
        };
        expActions.append(okBtn, noBtn);
      } else if (showWrongAction) {
        expActions.classList.remove("hidden");
        const meta = progress.wrongMeta[q.id] || { wrongCount: 1, streak: 0 };
        const threshold = settings.wrongClearThreshold;
        const info = document.createElement("span");
        info.className = "muted small";
        info.style.marginRight = "10px";
        info.textContent = threshold > 0
          ? `错 ${meta.wrongCount} 次 · 连对 ${meta.streak}/${threshold} 次自动移出`
          : `错 ${meta.wrongCount} 次`;
        const rmBtn = document.createElement("button");
        rmBtn.className = "btn sm";
        rmBtn.textContent = "✓ 我已掌握，移出错题本";
        rmBtn.onclick = () => {
          progress.wrongIds = progress.wrongIds.filter((id) => id !== q.id);
          delete progress.wrongMeta[q.id];
          saveProgress();
          updateNavBadges();
          toast("已移出错题本");
          renderQuestion();
        };
        expActions.append(info, rmBtn);
      } else {
        expActions.classList.add("hidden");
      }
    } else {
      exp.classList.add("hidden");
    }

    // 底部导航按钮
    $("btnPrevQ").disabled = session.index === 0;
    if (session.index === total - 1) {
      $("btnNextQ").textContent = session.isExam && !session.examSubmitted ? "去交卷" : "完成练习";
    } else {
      $("btnNextQ").textContent = "下一题";
    }

    renderSheet();
  }

  function scheduleAutoNext() {
    clearAutoNext();
    if (!settings.autoNext || session.isExam || session.isStudy) return;
    if (session.index >= session.items.length - 1) return;
    autoNextTimer = setTimeout(() => {
      autoNextTimer = null;
      if ($("viewQuiz").classList.contains("active") && session.index < session.items.length - 1) {
        session.index++;
        renderQuestion();
      }
    }, 550);
  }

  function handleOptionClick(q, origLetter) {
    const cur = session.answers[q.id] || { value: q.type === "multi" ? [] : "", checked: false, correct: null };
    if (session.examSubmitted || (session.isStudy && !session.isExam) || (!session.isExam && cur.checked)) return;

    if (q.type === "single" || q.type === "judge") {
      cur.value = origLetter;
      if (!session.isExam) {
        cur.checked = true;
        cur.correct = evaluateQuestion(q, origLetter);
        recordResult(q, cur.correct, origLetter);
        if (cur.correct === true) scheduleAutoNext();
      }
    } else if (q.type === "multi") {
      const arr = Array.isArray(cur.value) ? cur.value.slice() : [];
      const idx = arr.indexOf(origLetter);
      if (idx >= 0) arr.splice(idx, 1);
      else arr.push(origLetter);
      cur.value = arr.sort();
    }
    session.answers[q.id] = cur;
    renderQuestion();
  }

  function checkCurrentAnswer() {
    const q = session.items[session.index];
    if (!q) return;
    const cur = session.answers[q.id] || { value: q.type === "multi" ? [] : "", checked: false, correct: null };
    if (q.type === "multi" && (!Array.isArray(cur.value) || cur.value.length === 0)) {
      toast("请先选择至少一个选项");
      return;
    }
    cur.checked = true;
    cur.correct = evaluateQuestion(q, cur.value);
    session.answers[q.id] = cur;
    if (cur.correct !== null) {
      recordResult(q, cur.correct, cur.value);
      if (cur.correct === true) scheduleAutoNext();
    }
    renderQuestion();
  }

  function renderSheet() {
    const grid = $("sheetGrid");
    grid.innerHTML = "";
    let answeredCount = 0;

    session.items.forEach((q, idx) => {
      const st = session.answers[q.id];
      const hasVal = st && (Array.isArray(st.value) ? st.value.length > 0 : String(st.value || "").trim() !== "");
      if (hasVal || (st && st.checked)) answeredCount++;

      const btn = document.createElement("button");
      btn.className = "sheet-num";
      btn.textContent = idx + 1;
      if (idx === session.index) btn.classList.add("current");

      if (session.examSubmitted || (!session.isExam && st && st.checked)) {
        if (st && st.correct === true) btn.classList.add("correct");
        else if (st && st.correct === false) btn.classList.add("wrong");
        else if (hasVal) btn.classList.add("answered");
      } else if (hasVal) {
        btn.classList.add("answered");
      }

      btn.addEventListener("click", () => {
        clearAutoNext();
        session.index = idx;
        renderQuestion();
      });
      grid.appendChild(btn);
    });

    $("sheetStats").textContent = `${answeredCount} / ${session.items.length}`;
  }

  function submitExam() {
    stopTimer();
    session.examSubmitted = true;
    let right = 0, wrong = 0, unanswered = 0;
    const wrongIds = [];

    session.items.forEach((q) => {
      const st = session.answers[q.id] || { value: q.type === "multi" ? [] : "", checked: false, correct: null };
      const hasVal = Array.isArray(st.value) ? st.value.length > 0 : String(st.value || "").trim() !== "";
      if (!hasVal) {
        unanswered++;
        st.correct = false;
        st.checked = true;
        wrongIds.push(q.id);
      } else {
        const res = evaluateQuestion(q, st.value);
        st.checked = true;
        st.correct = res === null ? false : res;
        if (res === true) {
          right++;
          recordResult(q, true, st.value);
        } else {
          wrong++;
          wrongIds.push(q.id);
          recordResult(q, false, st.value);
        }
      }
      session.answers[q.id] = st;
    });

    session.lastExamWrongIds = wrongIds;
    const total = session.items.length;
    const score = total ? Math.round((right / total) * 100) : 0;
    const durationSec = Math.max(1, Math.round((Date.now() - session.examStartAt) / 1000));

    $("resultScore").textContent = score;
    $("resultTitle").textContent = score >= 80 ? "表现很棒！" : score >= 60 ? "顺利过关，继续巩固！" : "再接再厉，重点看错题解析";
    $("resultSubtitle").textContent = `本次共 ${total} 题，未答与错题已自动收录到错题本`;
    $("resCorrect").textContent = right;
    $("resWrong").textContent = wrong;
    $("resUnanswered").textContent = unanswered;
    $("resDuration").textContent = formatTime(durationSec);
    $("btnRetryWrongExam").classList.toggle("hidden", wrongIds.length === 0);

    showView("result");
  }

  // ---------- 错题本 & 收藏夹视图 ----------
  function renderListView() {
    const isWrong = currentListMode === "wrong";
    $("listTitle").textContent = isWrong ? "智能错题本" : "收藏夹";
    $("listDesc").textContent = isWrong
      ? "自动统计每题错误次数与连对进度；连续答对达标后自动移出错题本。"
      : "你在刷题时点击 ☆ 收藏的重点题目都会保存在这里。";
    $("wrongToolbar").classList.toggle("hidden", !isWrong);
    if (isWrong) {
      $("wrongThreshold").value = String(settings.wrongClearThreshold);
    }

    const items = isWrong
      ? getSortedWrongItems()
      : progress.bookmarkIds.map((id) => questions.find((q) => q.id === id)).filter(Boolean);
    const container = $("listContainer");
    container.innerHTML = "";

    $("btnPracticeList").disabled = items.length === 0;
    $("btnClearList").disabled = items.length === 0;

    if (items.length === 0) {
      container.innerHTML = `<div class="empty-state">${isWrong ? "太棒了，当前没有错题！" : "还没有收藏任何题目。"}</div>`;
      return;
    }

    const threshold = settings.wrongClearThreshold;
    items.forEach((q) => {
      const div = document.createElement("div");
      div.className = "q-item";
      let wrongBadges = "";
      if (isWrong) {
        const meta = progress.wrongMeta[q.id] || { wrongCount: 1, streak: 0 };
        wrongBadges = `<span class="tag wrong-stat">错 ${meta.wrongCount} 次</span>` +
          (threshold > 0 ? `<span class="tag streak-stat">连对 ${meta.streak}/${threshold}</span>` : "");
      }
      div.innerHTML = `
        <div class="q-item-main">
          <div class="q-tags">
            <span class="tag type">${TYPE_LABELS[q.type] || q.type}</span>
            <span class="tag">${escapeHtml(q.category || "未分类")}</span>
            ${wrongBadges}
          </div>
          <div class="q-item-title">${escapeHtml(q.question)}</div>
          <div class="q-item-meta">答案：${escapeHtml(q.answer)} ${q.explanation ? " · " + escapeHtml(q.explanation.slice(0, 50)) : ""}</div>
        </div>
        <div class="q-item-actions">
          <button class="btn sm ghost" data-act="practice">单题练习</button>
          <button class="btn sm ghost" data-act="remove">移出</button>
        </div>
      `;
      div.querySelector('[data-act="practice"]').onclick = () => startSession("review", [q], isWrong ? "错题重练" : "收藏练习");
      div.querySelector('[data-act="remove"]').onclick = () => {
        if (isWrong) {
          progress.wrongIds = progress.wrongIds.filter((id) => id !== q.id);
          delete progress.wrongMeta[q.id];
        } else {
          progress.bookmarkIds = progress.bookmarkIds.filter((id) => id !== q.id);
        }
        saveProgress();
        updateNavBadges();
        renderListView();
      };
      container.appendChild(div);
    });
  }

  // ---------- 快速搜题弹窗 ----------
  function openSearchModal() {
    $("searchModal").classList.remove("hidden");
    quickSearchLimit = 40;
    renderQuickSearch();
    setTimeout(() => $("quickSearchInput").focus(), 40);
  }

  function closeSearchModal() {
    $("searchModal").classList.add("hidden");
  }

  function renderQuickSearch() {
    const kw = $("quickSearchInput").value.trim();
    const typeFilter = $("quickSearchType").value;
    const kwLower = kw.toLowerCase();
    const container = $("quickSearchResults");
    const moreWrap = $("quickSearchMoreWrap");

    if (!kw && !typeFilter) {
      $("quickSearchMeta").textContent = `当前题库共 ${questions.length} 题，输入关键词即可查看相关题目与标准答案`;
      container.innerHTML = `<div class="empty-state">试试搜索：<code>剩余价值</code>、<code>主要矛盾</code>、<code>巴黎公社</code>、<code>唯物史观</code></div>`;
      moreWrap.classList.add("hidden");
      return;
    }

    const matches = questions.filter((q) => {
      if (typeFilter && q.type !== typeFilter) return false;
      if (!kwLower) return true;
      const hay = `${q.question} ${(q.options || []).join(" ")} ${q.explanation || ""} ${q.category || ""} ${q.answer || ""}`.toLowerCase();
      return hay.includes(kwLower);
    });

    $("quickSearchMeta").textContent = `找到 ${matches.length} 道相关题目`;
    container.innerHTML = "";
    if (matches.length === 0) {
      container.innerHTML = `<div class="empty-state">没有找到包含 “${escapeHtml(kw)}” 的题目。</div>`;
      moreWrap.classList.add("hidden");
      return;
    }

    matches.slice(0, quickSearchLimit).forEach((q) => {
      const div = document.createElement("div");
      div.className = "sr-item";
      const origAns = (q.type === "single" || q.type === "multi" || q.type === "judge")
        ? normalizeAnswerLetters(q.answer, q.type)
        : q.answer;
      let optsHtml = "";
      if (q.type === "single" || q.type === "multi") {
        optsHtml = `<div class="sr-opts">` + (q.options || []).map((opt, i) => {
          const ltr = LETTERS[i];
          const isRight = origAns.includes(ltr);
          return `<div class="sr-opt ${isRight ? "right" : ""}">${ltr}. ${highlightText(opt, kw)}</div>`;
        }).join("") + `</div>`;
      }
      const displayAns = q.type === "judge" ? (origAns === "A" ? "正确" : "错误") : origAns;
      const diffHtml = q.difficulty ? `<span class="tag diff ${q.difficulty.includes("易") ? "diff-easy" : q.difficulty.includes("难") ? "diff-hard" : ""}">${escapeHtml(q.difficulty)}</span>` : "";
      const isBm = progress.bookmarkIds.includes(q.id);

      div.innerHTML = `
        <div class="sr-head">
          <div class="q-tags">
            <span class="tag type">${TYPE_LABELS[q.type] || q.type}</span>
            <span class="tag">${highlightText(q.category || "未分类", kw)}</span>
            ${diffHtml}
          </div>
          <div class="sr-actions">
            <button class="btn sm ghost" data-act="bm">${isBm ? "★ 已收藏" : "☆ 收藏"}</button>
            <button class="btn sm" data-act="go">单题练习</button>
          </div>
        </div>
        <div class="sr-stem">${highlightText(q.question, kw)}</div>
        ${optsHtml}
        <div class="sr-ans">标准答案：${escapeHtml(displayAns)}${q.explanation ? ` ｜ 解析：${highlightText(q.explanation, kw)}` : ""}</div>
      `;
      div.querySelector('[data-act="bm"]').onclick = (e) => {
        const idx = progress.bookmarkIds.indexOf(q.id);
        if (idx >= 0) {
          progress.bookmarkIds.splice(idx, 1);
          e.target.textContent = "☆ 收藏";
        } else {
          progress.bookmarkIds.push(q.id);
          e.target.textContent = "★ 已收藏";
        }
        saveProgress();
        updateNavBadges();
      };
      div.querySelector('[data-act="go"]').onclick = () => {
        closeSearchModal();
        startSession("review", [q], "搜题练习");
      };
      container.appendChild(div);
    });

    if (matches.length > quickSearchLimit) {
      moreWrap.classList.remove("hidden");
      $("btnQuickSearchMore").textContent = `显示更多（剩余 ${matches.length - quickSearchLimit} 题）`;
    } else {
      moreWrap.classList.add("hidden");
    }
  }

  // ---------- 题库管理视图 ----------
  function renderManage() {
    const catSelect = $("manageCategory");
    const prevCat = catSelect.value;
    const cats = Array.from(getCategories().keys());
    catSelect.innerHTML = `<option value="">全部分类</option>` + cats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
    if (cats.includes(prevCat)) catSelect.value = prevCat;

    const kw = $("manageSearch").value.trim().toLowerCase();
    const catFilter = catSelect.value;
    const typeFilter = $("manageType").value;

    const filtered = questions.filter((q) => {
      if (catFilter && (q.category || "未分类").trim() !== catFilter) return false;
      if (typeFilter && q.type !== typeFilter) return false;
      if (kw) {
        const hay = `${q.question} ${(q.options || []).join(" ")} ${q.explanation || ""} ${q.category || ""}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    $("manageCount").textContent = `共 ${filtered.length} / ${questions.length} 题`;
    const list = $("manageList");
    list.innerHTML = "";
    const moreWrap = $("manageLoadMoreWrap");
    if (filtered.length === 0) {
      list.innerHTML = `<div class="empty-state">没有匹配的题目。</div>`;
      moreWrap.classList.add("hidden");
      return;
    }

    const slice = filtered.slice(0, manageLimit);
    slice.forEach((q) => {
      const div = document.createElement("div");
      div.className = "q-item";
      const diffCls = q.difficulty
        ? (q.difficulty.includes("易") ? "diff-easy" : q.difficulty.includes("难") ? "diff-hard" : "")
        : "";
      const diffHtml = q.difficulty ? `<span class="tag diff ${diffCls}">${escapeHtml(q.difficulty)}</span>` : "";
      div.innerHTML = `
        <div class="q-item-main">
          <div class="q-tags">
            <span class="tag type">${TYPE_LABELS[q.type] || q.type}</span>
            <span class="tag">${escapeHtml(q.category || "未分类")}</span>
            ${diffHtml}
          </div>
          <div class="q-item-title">${highlightText(q.question, kw)}</div>
          <div class="q-item-meta">答案：${escapeHtml(q.answer)}</div>
        </div>
        <div class="q-item-actions">
          <button class="btn sm ghost" data-act="edit">编辑</button>
          <button class="btn sm ghost" data-act="delete">删除</button>
        </div>
      `;
      div.querySelector('[data-act="edit"]').onclick = () => openQuestionModal(q);
      div.querySelector('[data-act="delete"]').onclick = () => {
        if (!confirm("确定删除这道题目吗？")) return;
        questions = questions.filter((x) => x.id !== q.id);
        saveQuestions();
        updateNavBadges();
        renderManage();
        toast("已删除题目");
      };
      list.appendChild(div);
    });

    if (filtered.length > manageLimit) {
      moreWrap.classList.remove("hidden");
      $("btnManageLoadMore").textContent = `加载更多（剩余 ${filtered.length - manageLimit} 题）`;
    } else {
      moreWrap.classList.add("hidden");
    }
  }

  // ---------- 新增/编辑弹窗 ----------
  function openQuestionModal(q = null) {
    $("modalTitle").textContent = q ? "编辑题目" : "新增题目";
    $("fId").value = q ? q.id : "";
    $("fType").value = q ? q.type : "single";
    $("fCategory").value = q ? (q.category || "") : "";
    $("fStem").value = q ? q.question : "";
    $("fOptions").value = q ? (q.options || []).join("\n") : "";
    $("fAnswer").value = q ? q.answer : "";
    $("fExplanation").value = q ? (q.explanation || "") : "";
    syncOptionsWrapVisibility();
    $("addModal").classList.remove("hidden");
  }

  function syncOptionsWrapVisibility() {
    const t = $("fType").value;
    $("fOptionsWrap").classList.toggle("hidden", t === "judge" || t === "short");
  }

  function closeQuestionModal() {
    $("addModal").classList.add("hidden");
  }

  // ---------- 导入解析（CSV / JSON） ----------
  function parseCsvLine(line) {
    const res = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === "," && !inQuotes) {
        res.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    res.push(cur.trim());
    return res;
  }

  function normalizeType(raw) {
    const s = String(raw || "").trim().toLowerCase();
    if (["multi", "multiple", "多选", "多选题"].includes(s)) return "multi";
    if (["judge", "tf", "bool", "判断", "判断题"].includes(s)) return "judge";
    if (["short", "fill", "简答", "简答题", "填空", "填空题"].includes(s)) return "short";
    return "single";
  }

  function parseCsvQuestions(text) {
    const clean = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const lines = clean.split("\n").filter((l) => l.trim() !== "");
    if (lines.length < 2) return [];

    const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
    const findIdx = (...names) => headers.findIndex((h) => names.some((n) => h.includes(n)));

    const iType = findIdx("type", "题型");
    const iCat = findIdx("category", "分类", "章节");
    const iQ = findIdx("question", "stem", "题目", "题干");
    const iOpts = findIdx("options", "选项");
    const iAns = findIdx("answer", "答案");
    const iExp = findIdx("explanation", "解析");

    const out = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const question = iQ >= 0 ? cols[iQ] : cols[2];
      if (!question) continue;
      const type = normalizeType(iType >= 0 ? cols[iType] : "single");
      const category = (iCat >= 0 ? cols[iCat] : "导入题库") || "导入题库";
      const rawOpts = iOpts >= 0 ? cols[iOpts] : "";
      const options = type === "judge"
        ? ["正确", "错误"]
        : type === "short"
          ? []
          : rawOpts.split("|").map((s) => s.trim()).filter(Boolean);
      const answer = iAns >= 0 ? cols[iAns] : "";
      const explanation = iExp >= 0 ? cols[iExp] : "";

      out.push({
        id: "imp_" + Date.now() + "_" + i + "_" + Math.random().toString(36).slice(2, 6),
        type,
        category,
        question,
        options,
        answer,
        explanation
      });
    }
    return out;
  }

  function handleImportFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || "");
      let imported = [];
      try {
        if (file.name.toLowerCase().endsWith(".json")) {
          const parsed = JSON.parse(text);
          if (Array.isArray(parsed)) {
            imported = parsed.map((q, idx) => ({
              id: q.id || ("imp_" + Date.now() + "_" + idx),
              type: normalizeType(q.type),
              category: q.category || "导入题库",
              question: String(q.question || q.stem || "").trim(),
              options: Array.isArray(q.options) ? q.options : [],
              answer: String(q.answer ?? "").trim(),
              explanation: String(q.explanation || "").trim()
            })).filter((q) => q.question);
          }
        } else {
          imported = parseCsvQuestions(text);
        }
      } catch (err) {
        toast("解析失败，请检查文件格式");
        return;
      }

      if (imported.length === 0) {
        toast("未识别到有效题目，请参考模板格式");
        return;
      }

      const mode = document.querySelector('input[name="importMode"]:checked').value;
      if (mode === "replace") {
        questions = imported;
      } else {
        questions = questions.concat(imported);
      }
      saveQuestions();
      renderManage();
      updateNavBadges();
      toast(`成功导入 ${imported.length} 道题目`);
    };
    reader.readAsText(file, "utf-8");
  }

  // ---------- 模拟考试弹窗 ----------
  function openExamModal() {
    const sel = $("examCategory");
    const cats = Array.from(getCategories().keys());
    sel.innerHTML = `<option value="">全部题目（共 ${questions.length} 题）</option>` +
      cats.map((c) => {
        const cnt = getCategories().get(c);
        return `<option value="${escapeHtml(c)}">${escapeHtml(c)}（${cnt} 题）</option>`;
      }).join("");
    $("examCount").value = Math.min(10, Math.max(1, questions.length));
    $("examModal").classList.remove("hidden");
  }

  // ---------- 事件绑定 ----------
  function bindEvents() {
    $("btnHome").onclick = () => showView("home");
    $("btnTheme").onclick = toggleTheme;
    $("btnOpenSearch").onclick = openSearchModal;
    $("btnCloseSearch").onclick = closeSearchModal;
    $("searchModal").addEventListener("click", (e) => {
      if (e.target === $("searchModal")) closeSearchModal();
    });
    $("quickSearchInput").oninput = () => { quickSearchLimit = 40; renderQuickSearch(); };
    $("quickSearchType").onchange = () => { quickSearchLimit = 40; renderQuickSearch(); };
    $("btnQuickSearchMore").onclick = () => { quickSearchLimit += 40; renderQuickSearch(); };

    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.onclick = () => showView(btn.dataset.view);
    });

    $("btnQuickStart").onclick = () => {
      if (resumeState && Array.isArray(resumeState.ids) && resumeState.ids.length > 0) {
        const byId = new Map(questions.map((q) => [q.id, q]));
        const restored = resumeState.ids.map((id) => byId.get(id)).filter(Boolean);
        if (restored.length > 0) {
          let idx = resumeState.index || 0;
          if (resumeState.qid) {
            const found = restored.findIndex((q) => q.id === resumeState.qid);
            if (found >= 0) idx = found;
          }
          startSession(resumeState.mode || "sequential", restored, resumeState.title || "顺序练习", {
            startIndex: idx,
            isStudy: !!resumeState.isStudy
          });
          toast(`已恢复到第 ${idx + 1} 题`);
          return;
        }
      }
      startSession("sequential", questions, "顺序练习");
    };
    $("btnStartStudy").onclick = () => startSession("study", questions, "背题模式", { isStudy: true });
    $("btnOpenImport").onclick = () => showView("manage");

    // 组合筛选开刷
    ["fltCategory", "fltType", "fltDifficulty", "fltUnanswered"].forEach((id) => {
      $(id).addEventListener("change", updateFilterCount);
    });
    const startFiltered = (isStudy) => {
      let pool = getFilteredPool();
      if (pool.length === 0) {
        toast("没有符合当前筛选条件的题目");
        return;
      }
      if ($("fltOrder").value === "random") pool = shuffle(pool);
      const parts = [];
      if ($("fltCategory").value) parts.push($("fltCategory").value);
      if ($("fltType").value) parts.push(TYPE_LABELS[$("fltType").value] || $("fltType").value);
      if ($("fltDifficulty").value) parts.push($("fltDifficulty").value + "题");
      if ($("fltUnanswered").checked) parts.push("未做");
      const title = parts.length ? `筛选：${parts.join("·")}` : "全部题目";
      startSession(isStudy ? "study" : "filter", pool, title, { isStudy });
    };
    $("btnFilterStart").onclick = () => startFiltered(false);
    $("btnFilterStudy").onclick = () => startFiltered(true);

    document.querySelectorAll(".mode-card").forEach((card) => {
      card.onclick = () => {
        const mode = card.dataset.mode;
        if (mode === "sequential") startSession("sequential", questions, "顺序练习");
        else if (mode === "random") startSession("random", shuffle(questions), "随机练习");
        else if (mode === "exam") openExamModal();
        else if (mode === "study") startSession("study", questions, "背题模式", { isStudy: true });
        else if (mode === "wrong") {
          const wrongQs = getSortedWrongItems();
          startSession("wrong", wrongQs, "错题重练");
        }
      };
    });

    $("btnResetProgress").onclick = () => {
      if (!confirm("确定清空所有刷题记录、错题本、收藏夹和断点进度吗？（不会删除题库）")) return;
      progress = { answered: {}, wrongIds: [], wrongMeta: {}, bookmarkIds: [] };
      saveProgress();
      clearResume();
      renderHome();
      toast("刷题进度已重置");
    };

    // 答题页
    $("btnExitQuiz").onclick = () => showView("home");
    $("chkStudyMode").onchange = (e) => {
      clearAutoNext();
      session.isStudy = e.target.checked;
      saveResume();
      renderQuestion();
      toast(session.isStudy ? "已切换为背题模式" : "已切换为刷题模式");
    };
    $("chkAutoNext").onchange = (e) => {
      settings.autoNext = e.target.checked;
      saveSettings();
      if (!settings.autoNext) clearAutoNext();
      toast(settings.autoNext ? "已开启：答对自动下一题" : "已关闭：答对自动下一题");
    };
    $("chkShuffleOpts").onchange = (e) => {
      settings.shuffleOptions = e.target.checked;
      saveSettings();
      session.optionOrders = {};
      renderQuestion();
      toast(settings.shuffleOptions ? "已开启：随机打乱选项" : "已恢复原始选项顺序");
    };
    $("btnBookmark").onclick = () => {
      const q = session.items[session.index];
      if (!q) return;
      const idx = progress.bookmarkIds.indexOf(q.id);
      if (idx >= 0) {
        progress.bookmarkIds.splice(idx, 1);
        toast("已取消收藏");
      } else {
        progress.bookmarkIds.push(q.id);
        toast("已加入收藏夹");
      }
      saveProgress();
      updateNavBadges();
      renderQuestion();
    };
    $("btnCheckAnswer").onclick = checkCurrentAnswer;
    $("btnPrevQ").onclick = () => {
      clearAutoNext();
      if (session.index > 0) {
        session.index--;
        renderQuestion();
      }
    };
    $("btnNextQ").onclick = () => {
      clearAutoNext();
      if (session.index < session.items.length - 1) {
        session.index++;
        renderQuestion();
      } else if (session.isExam && !session.examSubmitted) {
        if (confirm("已到最后一题，是否立即交卷？")) submitExam();
      } else {
        toast("已完成本组全部题目！");
        showView("home");
      }
    };
    $("btnSubmitExam").onclick = () => {
      if (confirm("确定要提交试卷并查看成绩吗？")) submitExam();
    };

    // 考试结果页
    $("btnReviewExam").onclick = () => {
      session.index = 0;
      $("btnSubmitExam").classList.add("hidden");
      showView("quiz");
      renderQuestion();
    };
    $("btnRetryWrongExam").onclick = () => {
      const wrongQs = session.lastExamWrongIds.map((id) => questions.find((q) => q.id === id)).filter(Boolean);
      startSession("wrong", wrongQs, "本次错题重练");
    };
    $("btnResultHome").onclick = () => showView("home");

    // 错题本 / 收藏夹
    $("wrongSort").onchange = renderListView;
    $("wrongThreshold").onchange = (e) => {
      settings.wrongClearThreshold = parseInt(e.target.value, 10) || 0;
      saveSettings();
      renderListView();
      toast(settings.wrongClearThreshold > 0 ? `已设为连续答对 ${settings.wrongClearThreshold} 次自动移出` : "已关闭自动移出");
    };
    $("btnPracticeList").onclick = () => {
      const list = currentListMode === "wrong"
        ? getSortedWrongItems()
        : progress.bookmarkIds.map((id) => questions.find((q) => q.id === id)).filter(Boolean);
      const sortLabel = currentListMode === "wrong" && $("wrongSort").value === "most" ? "（错得最多优先）" : "";
      startSession(currentListMode, list, currentListMode === "wrong" ? `错题重练${sortLabel}` : "收藏练习");
    };
    $("btnClearList").onclick = () => {
      const label = currentListMode === "wrong" ? "错题本" : "收藏夹";
      if (!confirm(`确定清空${label}吗？`)) return;
      if (currentListMode === "wrong") {
        progress.wrongIds = [];
        progress.wrongMeta = {};
      } else {
        progress.bookmarkIds = [];
      }
      saveProgress();
      updateNavBadges();
      renderListView();
      toast(`已清空${label}`);
    };

    // 题库管理
    $("btnShowAddModal").onclick = () => openQuestionModal();
    $("btnCloseModal").onclick = closeQuestionModal;
    $("btnCancelModal").onclick = closeQuestionModal;
    $("fType").onchange = syncOptionsWrapVisibility;
    $("questionForm").onsubmit = (e) => {
      e.preventDefault();
      const id = $("fId").value || ("q_" + Date.now());
      const type = $("fType").value;
      const options = type === "judge"
        ? ["正确", "错误"]
        : type === "short"
          ? []
          : $("fOptions").value.split("\n").map((s) => s.trim()).filter(Boolean);
      const item = {
        id,
        type,
        category: $("fCategory").value.trim() || "未分类",
        question: $("fStem").value.trim(),
        options,
        answer: $("fAnswer").value.trim(),
        explanation: $("fExplanation").value.trim()
      };
      const existingIdx = questions.findIndex((x) => x.id === id);
      if (existingIdx >= 0) questions[existingIdx] = item;
      else questions.unshift(item);
      saveQuestions();
      closeQuestionModal();
      renderManage();
      toast(existingIdx >= 0 ? "题目已更新" : "已添加新题目");
    };

    $("btnRestoreDefault").onclick = () => {
      if (!confirm("恢复默认示例题库会覆盖当前题库，确定继续吗？")) return;
      questions = structuredCloneSafe(window.DEFAULT_QUESTIONS || []);
      saveQuestions();
      renderManage();
      updateNavBadges();
      toast("已恢复示例题库");
    };

    $("btnTriggerImport").onclick = () => $("importFile").click();
    $("importFile").onchange = (e) => {
      handleImportFile(e.target.files[0]);
      e.target.value = "";
    };

    $("btnDownloadCsvTpl").onclick = () => {
      const csv = "\uFEFF题型,分类,题目,选项,答案,解析\n" +
        "单选,示例章节,1+1等于几？,1|2|3|4,B,基础加法运算\n" +
        "多选,示例章节,以下哪些是偶数？,1|2|3|4,BD,2和4能被2整除\n" +
        "判断,示例章节,地球是圆的。,,正确,常识判断\n" +
        "简答,示例章节,中国的首都是哪里？,,北京,地理常识\n";
      downloadFile("题库导入模板.csv", csv, "text/csv;charset=utf-8");
    };
    $("btnDownloadJsonTpl").onclick = () => {
      downloadFile("题库导入模板.json", JSON.stringify((window.DEFAULT_QUESTIONS || []).slice(0, 3), null, 2), "application/json");
    };

    $("btnExportJson").onclick = () => {
      downloadFile("questions.json", JSON.stringify(questions, null, 2), "application/json");
      toast("已导出 questions.json");
    };
    $("btnExportJs").onclick = () => {
      const js = "window.DEFAULT_QUESTIONS = " + JSON.stringify(questions, null, 2) + ";\n";
      downloadFile("questions.js", js, "application/javascript;charset=utf-8");
      toast("已导出 questions.js，替换项目同名文件即可上线");
    };
    $("btnExportProgress").onclick = () => {
      downloadFile("quiz-progress-backup.json", JSON.stringify(progress, null, 2), "application/json");
      toast("已导出进度备份");
    };
    $("btnImportProgress").onclick = () => $("importProgressFile").click();
    $("importProgressFile").onchange = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result || "{}"));
          progress = {
            answered: parsed.answered || {},
            wrongIds: Array.isArray(parsed.wrongIds) ? parsed.wrongIds : [],
            wrongMeta: parsed.wrongMeta && typeof parsed.wrongMeta === "object" ? parsed.wrongMeta : {},
            bookmarkIds: Array.isArray(parsed.bookmarkIds) ? parsed.bookmarkIds : []
          };
          saveProgress();
          updateNavBadges();
          toast("刷题进度已恢复");
        } catch {
          toast("进度文件格式不正确");
        }
      };
      reader.readAsText(file, "utf-8");
      e.target.value = "";
    };

    $("manageSearch").oninput = () => { manageLimit = 80; renderManage(); };
    $("manageCategory").onchange = () => { manageLimit = 80; renderManage(); };
    $("manageType").onchange = () => { manageLimit = 80; renderManage(); };
    $("btnManageLoadMore").onclick = () => { manageLimit += 80; renderManage(); };

    // 模拟考试弹窗
    $("btnCloseExamModal").onclick = () => $("examModal").classList.add("hidden");
    $("btnCancelExamModal").onclick = () => $("examModal").classList.add("hidden");
    $("btnStartExam").onclick = () => {
      const cat = $("examCategory").value;
      const count = Math.max(1, parseInt($("examCount").value, 10) || 10);
      const minutes = Math.max(1, parseInt($("examMinutes").value, 10) || 10);
      const pool = cat ? questions.filter((q) => (q.category || "未分类").trim() === cat) : questions;
      const picked = shuffle(pool).slice(0, Math.min(count, pool.length));
      $("examModal").classList.add("hidden");
      startSession("exam", picked, cat ? `模拟考试：${cat}` : "模拟考试", { minutes });
    };

    // 键盘快捷键
    document.addEventListener("keydown", (e) => {
      // 全局搜索快捷键：Ctrl+K / Cmd+K 或 /，Esc 关闭弹窗
      if (e.key === "Escape" && !$("searchModal").classList.contains("hidden")) {
        closeSearchModal();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openSearchModal();
        return;
      }
      if (e.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) {
        e.preventDefault();
        openSearchModal();
        return;
      }
      if (!$("searchModal").classList.contains("hidden")) return;
      if (!$("viewQuiz").classList.contains("active")) return;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;

      const q = session.items[session.index];
      if (!q) return;

      const key = e.key.toUpperCase();
      if (key === "ARROWRIGHT") {
        $("btnNextQ").click();
      } else if (key === "ARROWLEFT") {
        $("btnPrevQ").click();
      } else if (key === "S") {
        $("btnBookmark").click();
      } else if (key === "ENTER") {
        if (!$("btnCheckAnswer").classList.contains("hidden")) $("btnCheckAnswer").click();
        else $("btnNextQ").click();
      } else if (["single", "multi", "judge"].includes(q.type)) {
        const idx = LETTERS.indexOf(key);
        const order = getOptionOrder(q);
        if (idx >= 0 && idx < order.length) handleOptionClick(q, LETTERS[order[idx]]);
      }
    });
  }

  // ---------- 初始化 ----------
  initTheme();
  bindEvents();
  renderHome();
})();
