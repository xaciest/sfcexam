(function () {
  "use strict";

  const DATA = window.HKSI_DATA;
  if (!DATA) {
    document.getElementById("main-content").innerHTML =
      '<div class="card"><h2>题库数据加载失败</h2><p>请确认 data/hksi_data.js 文件存在且完整。</p></div>';
    return;
  }

  const STORAGE_KEY = "hksi_paper1_state_v1";
  const APP_UPDATED_AT = "2026-12-23 17:53";
  const QMAP = new Map(DATA.questions.map((q) => [q.id, q]));
  const FCMAP = new Map(DATA.flashcards.map((f) => [f.id, f]));
  const CHMAP = new Map(DATA.chapters.map((c) => [c.id, c]));
  const MANUAL_SECTIONS = DATA.manualSections || {};

  // Persistent user progress
  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          answered: parsed.answered || {}, // { qid: { lastChoice, correct, attempts, wrongCount, updatedAt } }
          wrongIds: Array.isArray(parsed.wrongIds) ? parsed.wrongIds : [],
          bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
          flashBookmarks: Array.isArray(parsed.flashBookmarks) ? parsed.flashBookmarks : [],
          examHistory: Array.isArray(parsed.examHistory) ? parsed.examHistory : [],
          flashMastered: Array.isArray(parsed.flashMastered) ? parsed.flashMastered : [],
          theme: parsed.theme || "light",
          langMode: parsed.langMode || "both", // zh | both | en (for bilingual official questions)
        };
      }
    } catch (e) {
      console.warn("Failed to parse saved state", e);
    }
    return {
      answered: {},
      wrongIds: [],
      bookmarks: [],
      flashBookmarks: [],
      examHistory: [],
      flashMastered: [],
      theme: "light",
      langMode: "both",
    };
  }

  let progress = loadProgress();

  function saveProgress() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
    } catch (e) {
      console.warn("Could not persist progress:", e);
    }
  }

  // Runtime App State
  const state = {
    view: "dashboard", // dashboard | chapters | mock | flashcards | wrong | bookmarks | history | search | quiz | report
    chapterTab: "practice", // practice | flashcards
    quiz: null, // Active quiz/exam session
    report: null, // Active report object
    timerHandle: null,
    searchQuery: "",
    searchChapter: "all",
    searchSource: "all",
    searchPage: 1,
    wrongChapterFilter: "all",
    flashChapterFilter: "all",
    flashOnlyUnmastered: false,
    flashIndex: 0,
    flashFlipped: false,
    bookmarkTab: "all", // all | questions | flashcards
    reviewFilter: "all", // all | wrong | flagged
    navFilter: "all", // all | unanswered | flagged
    listHideAnswers: false, // Hide answers/marks in wrong book, bookmarks, search & report review
    listRevealed: new Set(), // Individually revealed qids while listHideAnswers is true
    listSelfChoices: {}, // { qid: 'A'|'B'|'C'|'D' } temporary self-test choice while hidden
  };

  // Helpers (Auto-generated exact Apple ICU Traditional->Simplified char map from hksi_data.js)
  const T2S_FROM = (DATA.t2s && DATA.t2s.from) || "";
  const T2S_TO = (DATA.t2s && DATA.t2s.to) || "";
  const T2S_MAP = new Map();
  for (let i = 0; i < Math.min(T2S_FROM.length, T2S_TO.length); i++) {
    T2S_MAP.set(T2S_FROM[i], T2S_TO[i]);
  }
  function normZh(str) {
    let out = "";
    const lower = String(str ?? "").toLowerCase();
    for (let i = 0; i < lower.length; i++) {
      out += T2S_MAP.get(lower[i]) || lower[i];
    }
    return out;
  }

  function renderEvidenceBlocks(q, { showFallbackLine = false } = {}) {
    const ms = q.manualKey ? MANUAL_SECTIONS[q.manualKey] : null;
    const verifyLabel =
      q.manualVerifyMode === "exact" ? "✅ 节号+内容双重验证" : "✅ 3.5版手册条款匹配";
    const alertCls = q.outdatedAnswer ? "outdated" : q.legacyAnswer ? "corrected" : "";
    const alertPrefix = q.outdatedAnswer
      ? "🚫 <strong>3.5 版旧规过时警告：</strong>"
      : q.legacyAnswer
      ? "✅ <strong>已按 3.5 版校正答案：</strong>"
      : "⚠️ <strong>3.5 版法规变动提示：</strong>";
    return `
      <div class="source-meta-bar">
        <span>📄 <strong>题目出处：</strong>${esc(q.exactSource || q.sourceLabel)}</span>
      </div>
      ${
        q.explanation
          ? `<div class="exp-body" style="margin-top:6px;"><strong>解析：</strong>${esc(q.explanation)}</div>`
          : showFallbackLine && !ms
          ? `<div class="exp-body" style="margin-top:6px;">请对照《Paper 1 温习手册（第 3.5 版）》${esc(q.ref || CHMAP.get(q.chapter).title)} 核对相关法规条文。正确答案选 <strong>${q.answer}</strong>。</div>`
          : ""
      }
      ${
        ms
          ? `<div class="manual-quote-box">
              <div class="manual-quote-header">
                <span>📘 2026年4月 3.5 版官方温习手册原文 · 第 ${ms.ch} 章 ${esc(ms.secId)} 节（手册 p.${esc(ms.manualPage)} / PDF 第 ${ms.pdfPage} 页）</span>
                <span class="badge badge-success" style="font-size:11px;">${verifyLabel}</span>
              </div>
              <div style="font-size:12px;color:var(--text-muted);margin-bottom:5px;">${esc(ms.heading)}</div>
              <div class="manual-quote-text">${esc(ms.text)}</div>
            </div>`
          : ""
      }
      ${
        q.ruleAlert
          ? `<div class="rule-alert-box ${alertCls}">${alertPrefix}${esc(q.ruleAlert)}</div>`
          : ""
      }
    `;
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
  }

  function formatDate(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function toast(msg) {
    const root = document.getElementById("toast-root");
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    root.innerHTML = "";
    root.appendChild(el);
    setTimeout(() => {
      if (el.parentNode) el.remove();
    }, 2400);
  }

  function applyTheme() {
    document.documentElement.setAttribute("data-theme", progress.theme);
    const btn = document.getElementById("btn-theme");
    const btnM = document.getElementById("btn-theme-mobile");
    if (btn) btn.textContent = progress.theme === "dark" ? "☀️ 浅色" : "🌙 深色";
    if (btnM) btnM.textContent = progress.theme === "dark" ? "☀️" : "🌙";
  }

  function toggleTheme() {
    progress.theme = progress.theme === "dark" ? "light" : "dark";
    saveProgress();
    applyTheme();
  }

  function recordAnswer(qid, choice, isCorrect) {
    const prev = progress.answered[qid] || { attempts: 0, wrongCount: 0 };
    progress.answered[qid] = {
      lastChoice: choice,
      correct: isCorrect,
      attempts: prev.attempts + 1,
      wrongCount: prev.wrongCount + (isCorrect ? 0 : 1),
      updatedAt: Date.now(),
    };
    if (!isCorrect) {
      if (!progress.wrongIds.includes(qid)) progress.wrongIds.unshift(qid);
    }
    saveProgress();
  }

  function toggleBookmark(qid) {
    const idx = progress.bookmarks.indexOf(qid);
    if (idx >= 0) {
      progress.bookmarks.splice(idx, 1);
      toast("已取消收藏");
    } else {
      progress.bookmarks.unshift(qid);
      toast("已加入收藏夹");
    }
    saveProgress();
  }

  function toggleFlashBookmark(fcId) {
    const idx = progress.flashBookmarks.indexOf(fcId);
    if (idx >= 0) {
      progress.flashBookmarks.splice(idx, 1);
      toast("已取消收藏闪卡");
    } else {
      progress.flashBookmarks.unshift(fcId);
      toast("已收藏本张闪卡");
    }
    saveProgress();
  }

  function removeFromWrong(qid) {
    progress.wrongIds = progress.wrongIds.filter((id) => id !== qid);
    saveProgress();
    toast("已移出错题本");
  }

  function getChapterStats(chId) {
    const qs = DATA.questions.filter((q) => q.chapter === chId);
    const bankQs = qs.filter((q) => q.source === "chapter_bank");
    let attempted = 0;
    let correct = 0;
    let wrongInBook = 0;
    for (const q of qs) {
      const rec = progress.answered[q.id];
      if (rec) {
        attempted++;
        if (rec.correct) correct++;
      }
      if (progress.wrongIds.includes(q.id)) wrongInBook++;
    }
    return {
      total: qs.length,
      bankTotal: bankQs.length,
      attempted,
      correct,
      wrongInBook,
      accuracy: attempted ? Math.round((correct / attempted) * 100) : null,
      coverage: qs.length ? Math.round((attempted / qs.length) * 100) : 0,
    };
  }

  function getGlobalStats() {
    const total = DATA.questions.length;
    let attempted = 0;
    let correct = 0;
    for (const q of DATA.questions) {
      const rec = progress.answered[q.id];
      if (rec) {
        attempted++;
        if (rec.correct) correct++;
      }
    }
    const passedExams = progress.examHistory.filter((h) => h.passed).length;
    return {
      total,
      attempted,
      correct,
      accuracy: attempted ? Math.round((correct / attempted) * 100) : 0,
      wrongCount: progress.wrongIds.length,
      bookmarkCount: progress.bookmarks.length + progress.flashBookmarks.length,
      examCount: progress.examHistory.length,
      passedExams,
    };
  }

  // =========================================================================
  // Quiz & Exam Session Engine
  // =========================================================================
  function stopTimer() {
    if (state.timerHandle) {
      clearInterval(state.timerHandle);
      state.timerHandle = null;
    }
  }

  function startSession({ title, subtitle, mode, questions, durationSec, passPct = 70, instantFeedback = false, paperId = null }) {
    if (!questions.length) {
      toast("没有符合条件的题目，请调整筛选条件");
      return;
    }
    stopTimer();
    state.quiz = {
      title,
      subtitle,
      mode, // "exam" | "chapter" | "wrong" | "bookmark"
      paperId,
      questions,
      index: 0,
      answers: {}, // { qid: 'A'|'B'|'C'|'D' }
      flagged: new Set(),
      struck: {}, // { qid: Set(['A']) }
      hideHints: false, // Temporarily hide checked marks, flags, strikes & answer hints for repeated practice
      retestAnswers: {}, // Temporary answers while hideHints is ON (preserves original answers & flags!)
      instantFeedback,
      durationSec: durationSec || 0,
      remainingSec: durationSec || 0,
      elapsedSec: 0,
      paused: false,
      passPct,
      startedAt: Date.now(),
    };
    state.navFilter = "all";
    state.view = "quiz";

    if (mode === "exam" && durationSec > 0) {
      state.timerHandle = setInterval(() => {
        if (!state.quiz || state.quiz.paused) return;
        state.quiz.elapsedSec++;
        state.quiz.remainingSec--;
        const el = document.getElementById("quiz-timer-display");
        if (el) {
          el.textContent = `⏱ ${formatTime(state.quiz.remainingSec)}`;
          el.classList.toggle("urgent", state.quiz.remainingSec <= 600);
        }
        if (state.quiz.remainingSec <= 0) {
          stopTimer();
          toast("考试时间到，系统已自动交卷！");
          finishSession(true);
        }
      }, 1000);
    } else {
      state.timerHandle = setInterval(() => {
        if (!state.quiz || state.quiz.paused) return;
        state.quiz.elapsedSec++;
        const el = document.getElementById("quiz-timer-display");
        if (el) el.textContent = `⏱ ${formatTime(state.quiz.elapsedSec)}`;
      }, 1000);
    }

    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function buildWeightedMockQuestions(count = 60, strategy = "balanced", excludeOutdated = true) {
    // Strictly proportional to HKSI Paper 1 Official v3.5 chapter weights
    const totalWeight = DATA.chapters.reduce((s, c) => s + c.examWeight, 0);
    const quotas = DATA.chapters.map((c) => ({
      ch: c.id,
      need: Math.max(1, Math.round((c.examWeight / totalWeight) * count)),
    }));
    // Adjust rounding so exact sum === count
    let diff = count - quotas.reduce((s, x) => s + x.need, 0);
    const orderByWeight = quotas.slice().sort((a, b) => b.need - a.need);
    let idx = 0;
    while (diff !== 0) {
      const target = orderByWeight[idx % orderByWeight.length];
      if (diff > 0) {
        target.need++;
        diff--;
      } else if (target.need > 1) {
        target.need--;
        diff++;
      }
      idx++;
    }

    const picked = [];
    for (const { ch, need } of quotas) {
      let pool = DATA.questions.filter((q) => q.chapter === ch && (!excludeOutdated || !q.outdatedAnswer));
      if (strategy === "explained") {
        const expPool = pool.filter((q) => q.explanation && q.explanation.length > 10);
        const rest = shuffle(pool.filter((q) => !q.explanation || q.explanation.length <= 10));
        pool = [...shuffle(expPool), ...rest];
      } else if (strategy === "smart") {
        const wrong = shuffle(pool.filter((q) => progress.wrongIds.includes(q.id)));
        const unseen = shuffle(pool.filter((q) => !progress.answered[q.id] && !progress.wrongIds.includes(q.id)));
        const seen = shuffle(pool.filter((q) => progress.answered[q.id] && !progress.wrongIds.includes(q.id)));
        pool = [...wrong, ...unseen, ...seen];
      } else {
        pool = shuffle(pool);
      }
      picked.push(...pool.slice(0, need));
    }
    return shuffle(picked);
  }

  function finishSession(forced = false) {
    const qz = state.quiz;
    if (!qz) return;

    if (!forced) {
      const answeredCount = Object.keys(qz.answers).length;
      const unanswered = qz.questions.length - answeredCount;
      const flaggedCount = qz.flagged.size;
      if (unanswered > 0 || flaggedCount > 0) {
        openConfirmSubmitModal(unanswered, flaggedCount);
        return;
      }
    }

    stopTimer();
    const total = qz.questions.length;
    let correct = 0;
    const chapterBreakdown = {};
    for (const c of DATA.chapters) {
      chapterBreakdown[c.id] = { id: c.id, title: c.shortTitle, total: 0, correct: 0 };
    }

    const items = qz.questions.map((q, i) => {
      const chosen = qz.answers[q.id] || null;
      const isCorrect = chosen === q.answer;
      if (isCorrect) correct++;
      chapterBreakdown[q.chapter].total++;
      if (isCorrect) chapterBreakdown[q.chapter].correct++;
      // Persist to learning history if answered (or in exam mode record unanswered as wrong in report, only update answered records if answered)
      if (chosen) {
        recordAnswer(q.id, chosen, isCorrect);
      } else if (qz.mode === "exam") {
        // Record missed exam question in wrong book so user can review it
        if (!progress.wrongIds.includes(q.id)) {
          progress.wrongIds.unshift(q.id);
        }
      }
      return {
        num: i + 1,
        qid: q.id,
        chosen,
        answer: q.answer,
        correct: isCorrect,
        flagged: qz.flagged.has(q.id),
        chapter: q.chapter,
      };
    });

    const pct = total ? Math.round((correct / total) * 1000) / 10 : 0;
    const passed = pct >= qz.passPct;
    const report = {
      id: "R-" + Date.now(),
      title: qz.title,
      mode: qz.mode,
      paperId: qz.paperId,
      createdAt: Date.now(),
      total,
      correct,
      wrong: total - correct,
      pct,
      passPct: qz.passPct,
      passed,
      elapsedSec: qz.elapsedSec,
      chapterStats: Object.values(chapterBreakdown).filter((c) => c.total > 0),
      items,
    };

    if (qz.mode === "exam") {
      progress.examHistory.unshift(report);
      if (progress.examHistory.length > 50) progress.examHistory.length = 50;
    }
    saveProgress();

    state.quiz = null;
    state.report = report;
    state.reviewFilter = "all";
    state.view = "report";
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // =========================================================================
  // Navigation & Sidebar
  // =========================================================================
  function renderSidebar() {
    const g = getGlobalStats();
    const navItems = [
      { id: "dashboard", icon: "📊", label: "学习总览" },
      { id: "chapters", icon: "📚", label: "按章节练习", count: "9章" },
      { id: "mock", icon: "🎯", label: "全真模拟考试", count: "60题" },
      { id: "flashcards", icon: "🗂️", label: "手册知识闪卡", count: DATA.flashcards.length },
      { id: "wrong", icon: "❌", label: "错题本", count: g.wrongCount, danger: g.wrongCount > 0 },
      { id: "bookmarks", icon: "⭐", label: "收藏夹", count: g.bookmarkCount },
      { id: "history", icon: "📈", label: "模考记录", count: g.examCount },
      { id: "search", icon: "🔍", label: "题库检索", count: DATA.questions.length },
    ];

    const list = document.getElementById("nav-list");
    list.innerHTML = navItems
      .map((item) => {
        const active =
          state.view === item.id ||
          (state.view === "quiz" && state.quiz && (
            (item.id === "mock" && state.quiz.mode === "exam") ||
            (item.id === "chapters" && state.quiz.mode === "chapter") ||
            (item.id === "wrong" && state.quiz.mode === "wrong") ||
            (item.id === "bookmarks" && state.quiz.mode === "bookmark")
          ));
        return `
          <button class="nav-item ${active ? "active" : ""}" data-nav="${item.id}">
            <span class="nav-icon">${item.icon}</span>
            <span>${item.label}</span>
            ${item.count !== undefined ? `<span class="nav-count ${item.danger ? "danger" : ""}">${item.count}</span>` : ""}
          </button>
        `;
      })
      .join("");

    list.querySelectorAll("[data-nav]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.getAttribute("data-nav");
        navigateTo(target);
        document.getElementById("sidebar").classList.remove("open");
      });
    });
  }

  function navigateTo(targetView) {
    if (state.view === "quiz" && state.quiz && targetView !== "quiz") {
      openLeaveQuizModal(targetView);
      return;
    }
    state.view = targetView;
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // =========================================================================
  // Views
  // =========================================================================
  function renderDashboard() {
    const g = getGlobalStats();
    const recentExams = progress.examHistory.slice(0, 4);
    const chRows = DATA.chapters
      .map((ch) => {
        const st = getChapterStats(ch.id);
        const acc = st.accuracy;
        const barClass = acc === null ? "" : acc >= 70 ? "good" : acc >= 50 ? "warn" : "bad";
        return `
          <div class="ch-report-row" style="cursor:pointer;" data-open-ch="${ch.id}">
            <div>
              <strong style="font-size:13.5px;">第 ${ch.id} 章 · ${esc(ch.shortTitle)}</strong>
              <div style="font-size:11.5px;color:var(--text-muted);">3.5版官方比重 ${esc(ch.examWeightBand || "")}（组卷 ${ch.examWeight}/60 题）· 共 ${st.total} 题</div>
            </div>
            <div>
              <div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--text-muted);margin-bottom:4px;">
                <span>已做 ${st.attempted}/${st.total} (${st.coverage}%)</span>
                <span>${acc !== null ? `正确率 ${acc}%` : "未开始"}</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill ${barClass}" style="width:${acc !== null ? acc : st.coverage}%"></div>
              </div>
            </div>
            <div class="hide-sm" style="text-align:right;">
              ${st.wrongInBook > 0 ? `<span class="badge badge-danger">错题 ${st.wrongInBook}</span>` : `<span class="badge">无错题</span>`}
            </div>
            <div style="text-align:right;">
              <button class="btn btn-sm btn-soft" data-open-ch="${ch.id}">去练习</button>
            </div>
          </div>
        `;
      })
      .join("");

    return `
      <div class="hero-banner">
        <div>
          <h2>HKSI Paper 1 香港证券及期货从业员资格考试（卷一）</h2>
          <div class="hero-updated">最近更新：${esc(APP_UPDATED_AT)}</div>
          <p>已全面核对并升级至 2026年4月第 3.5 版官方温习手册（2026年6月30日起生效）：涵盖 9 章专项题库（793 题）、3.5 版新考纲精编专题（20 题）、官方模拟卷（60 题）、官方往届样题（60 题）、7 套仿真试卷（356 题）及 ${DATA.flashcards.length} 张手册知识测验闪卡。</p>
          <div class="hero-pills">
            <span class="hero-pill">📝 实际考试：60 题单选题</span>
            <span class="hero-pill">⏱ 考试时长：90 分钟</span>
            <span class="hero-pill">✅ 合格标准：70%（42/60 题）</span>
          </div>
        </div>
        <div class="hero-actions">
          <button class="btn btn-white" id="dash-start-mock">🎯 开始全真 60 题模拟考</button>
          <button class="btn btn-ghost-white" id="dash-start-v35">🆕 3.5版新规专题 (20题)</button>
          <button class="btn btn-ghost-white" id="dash-start-official">🏛️ 官方模拟 60 题</button>
        </div>
      </div>

      <div class="stats-grid">
        <div class="stat-card">
          <div class="stat-label">累计刷题进度</div>
          <div class="stat-value">${g.attempted} <span style="font-size:14px;color:var(--text-muted);font-weight:500;">/ ${g.total}</span></div>
          <div class="stat-sub">覆盖率 ${Math.round((g.attempted / g.total) * 100)}%</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">综合正确率</div>
          <div class="stat-value" style="color:${g.attempted ? (g.accuracy >= 70 ? "var(--success)" : "var(--warning)") : "var(--text)"}">
            ${g.attempted ? g.accuracy + "%" : "--"}
          </div>
          <div class="stat-sub">${g.attempted ? (g.accuracy >= 70 ? "已达 70% 合格线" : "距离 70% 合格线还需加油") : "完成首题后统计"}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">全真模考通过次数</div>
          <div class="stat-value">${g.passedExams} <span style="font-size:14px;color:var(--text-muted);font-weight:500;">/ ${g.examCount} 场</span></div>
          <div class="stat-sub">${g.examCount ? `最近一次：${progress.examHistory[0].pct}%` : "尚未完成模拟考试"}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">待攻克错题</div>
          <div class="stat-value" style="color:${g.wrongCount > 0 ? "var(--danger)" : "var(--success)"}">${g.wrongCount}</div>
          <div class="stat-sub">${g.wrongCount > 0 ? "建议及时清空错题本" : "当前没有待复习错题"}</div>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr;gap:18px;">
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:10px;">
            <div>
              <h3 style="font-size:16px;font-weight:700;">各章节掌握度总览（第 1–9 章）</h3>
              <p style="font-size:12.5px;color:var(--text-muted);">点击任意章节配置小节练习、数量与学习/测验模式</p>
            </div>
            <div style="display:flex;gap:8px;">
              ${g.wrongCount > 0 ? `<button class="btn btn-sm btn-danger" id="dash-go-wrong">❌ 专攻错题 (${g.wrongCount})</button>` : ""}
              <button class="btn btn-sm" id="dash-go-chapters">全部章节 →</button>
            </div>
          </div>
          <div>${chRows}</div>
        </div>

        ${
          recentExams.length
            ? `<div class="card">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
                  <h3 style="font-size:16px;font-weight:700;">最近模拟考记录</h3>
                  <button class="btn btn-sm" id="dash-go-history">查看全部 →</button>
                </div>
                <div style="display:grid;gap:10px;">
                  ${recentExams
                    .map(
                      (h) => `
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;border:1px solid var(--border);border-radius:10px;flex-wrap:wrap;">
                      <div>
                        <strong style="font-size:14px;">${esc(h.title)}</strong>
                        <div style="font-size:12px;color:var(--text-muted);">${formatDate(h.createdAt)} · 用时 ${formatTime(h.elapsedSec)}</div>
                      </div>
                      <div style="display:flex;align-items:center;gap:10px;">
                        <span class="badge ${h.passed ? "badge-success" : "badge-danger"}">${h.passed ? "合格" : "不合格"} · ${h.correct}/${h.total} (${h.pct}%)</span>
                        <button class="btn btn-sm" data-view-report="${h.id}">查看报告</button>
                      </div>
                    </div>
                  `
                    )
                    .join("")}
                </div>
              </div>`
            : ""
        }
      </div>
    `;
  }

  function renderChapters() {
    const cards = DATA.chapters
      .map((ch) => {
        const st = getChapterStats(ch.id);
        const subs = Object.entries(ch.subchapters)
          .map(([k, v]) => `${ch.id}.${k} ${v}`)
          .join(" · ");
        const barClass = st.accuracy === null ? "" : st.accuracy >= 70 ? "good" : st.accuracy >= 50 ? "warn" : "bad";
        return `
          <div class="card card-hover chapter-card" data-open-ch="${ch.id}">
            <div class="chapter-card-top">
              <div style="display:flex;gap:10px;align-items:flex-start;">
                <span class="chapter-num">${ch.id}</span>
                <div>
                  <div class="chapter-title">${esc(ch.shortTitle)}</div>
                  <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">3.5版官方比重 ${esc(ch.examWeightBand || "")}（约 ${ch.examWeight} 题）</div>
                </div>
              </div>
              <span class="badge badge-primary">${st.total} 题</span>
            </div>
            <div class="chapter-sublist">${esc(subs)}</div>
            <div>
              <div class="chapter-meta" style="margin-bottom:5px;">
                <span>已练习 ${st.attempted}/${st.total}</span>
                <span>${st.accuracy !== null ? `正确率 ${st.accuracy}%` : "未开始"}</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill ${barClass}" style="width:${st.coverage}%"></div>
              </div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:auto;padding-top:4px;">
              <span style="font-size:12px;color:var(--text-muted);">含章节题库 ${st.bankTotal} 题</span>
              <div style="display:flex;gap:6px;">
                ${st.wrongInBook > 0 ? `<button class="btn btn-xs btn-danger" data-quick-wrong="${ch.id}">错题 ${st.wrongInBook}</button>` : ""}
                <button class="btn btn-xs btn-primary" data-open-ch="${ch.id}">配置练习</button>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    return `
      <div class="page-header">
        <div>
          <h2 class="page-title">按学习资料章节练习</h2>
          <p class="page-subtitle">完全同步《Paper 1 温习手册（2026年4月 第 3.5 版 · 6月30日起生效）》9 大章节结构与官方考试比重，支持按小节精细刷题、即时解析与 3.5 版新规专攻。</p>
        </div>
        <button class="btn btn-soft" id="btn-goto-flash">🗂️ 温习手册知识测验闪卡 (${DATA.flashcards.length} 题)</button>
      </div>
      <div class="chapters-grid">${cards}</div>
    `;
  }

  function renderMockView() {
    const outdatedCount = DATA.questions.filter((q) => q.outdatedAnswer).length;
    const validPoolCount = DATA.questions.length - outdatedCount;
    const weightPills = DATA.chapters
      .map((c) => `<span class="badge">第${c.id}章: ${c.examWeight}题 (${esc(c.examWeightBand || "")})</span>`)
      .join("");

    const papersHtml = DATA.papers
      .map((p) => {
        const best = progress.examHistory
          .filter((h) => h.paperId === p.id)
          .sort((a, b) => b.pct - a.pct)[0];
        return `
          <div class="card card-hover paper-card ${p.official ? "official" : ""}">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
              <span class="badge ${p.official ? "badge-primary" : ""}">${esc(p.badge)}</span>
              ${best ? `<span class="badge ${best.passed ? "badge-success" : "badge-warning"}">最高 ${best.pct}%</span>` : `<span class="badge">未作答</span>`}
            </div>
            <h3 style="font-size:16px;font-weight:700;line-height:1.4;">${esc(p.title)}</h3>
            <p style="font-size:13px;color:var(--text-secondary);flex:1;">${esc(p.description)}</p>
            <div style="display:flex;justify-content:space-between;align-items:center;padding-top:8px;border-top:1px solid var(--border);gap:8px;flex-wrap:wrap;">
              <span style="font-size:12px;color:var(--text-muted);">📝 ${p.questionIds.length} 题 · ⏱ ${p.durationMin} 分钟 · ✅ ${p.passRate}% 合格</span>
              <div style="display:flex;gap:6px;">
                <button class="btn btn-sm" data-paper-study="${p.id}">学习模式</button>
                <button class="btn btn-sm btn-primary" data-paper-exam="${p.id}">模拟考</button>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    return `
      <div class="page-header">
        <div>
          <h2 class="page-title">全真模拟考试</h2>
          <p class="page-subtitle">严格还原 HKSI Paper 1 电脑应考模式：60 条多项选择题、限时 90 分钟、70%（42 题）合格，交卷后自动生成分章节表现分析报告。</p>
        </div>
      </div>

      <div class="card" style="margin-bottom:20px;border-color:var(--primary-border);">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;margin-bottom:14px;">
          <div>
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
              <span class="badge badge-primary">推荐 · 智能组卷</span>
              <span class="badge badge-success">每次组卷不重样</span>
            </div>
            <h3 style="font-size:18px;font-weight:700;">按 3.5 版官方考试比重 · 智能仿真随机组卷</h3>
            <p style="font-size:13px;color:var(--text-secondary);margin-top:4px;">严格依据 3.5 版官方手册（p.xi–xii）9 大章节题目分布比重，从全库 ${DATA.questions.length} 题（现行有效 ${validPoolCount} 题）中分层抽题：</p>
          </div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:16px;">${weightPills}</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;margin-bottom:16px;">
          <div class="form-group" style="margin:0;">
            <label class="form-label">考试规格</label>
            <select id="mock-spec" class="select" style="width:100%;">
              <option value="60:90">标准全真考试（60 题 / 90 分钟 / 70% 合格）</option>
              <option value="30:45">快速半程模考（30 题 / 45 分钟 / 70% 合格）</option>
              <option value="20:30">考前热身冲刺（20 题 / 30 分钟 / 70% 合格）</option>
            </select>
          </div>
          <div class="form-group" style="margin:0;">
            <label class="form-label">抽题策略</label>
            <select id="mock-strategy" class="select" style="width:100%;">
              <option value="balanced">标准全库随机抽题（${validPoolCount} 题现行有效池）</option>
              <option value="smart">智能查漏补缺（优先抽未做题与错题）</option>
              <option value="explained">优先抽取带官方/详尽解析题目</option>
            </select>
          </div>
        </div>
        <div style="margin-bottom:14px;">
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--text-secondary);cursor:pointer;">
            <input type="checkbox" id="mock-exclude-outdated" checked />
            自动排除 ${outdatedCount} 道旧版法规过时题（推荐，确保模考完全贴合 3.5 版现行法例）
          </label>
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button class="btn btn-primary" id="btn-launch-smart-mock">🚀 开始限时全真模拟考</button>
          <button class="btn" id="btn-launch-smart-study">📖 组卷并用学习模式练习（即时看解析）</button>
        </div>
      </div>

      <h3 style="font-size:16px;font-weight:700;margin-bottom:12px;">官方模拟／往届样题 & 全真模拟套卷（共 ${DATA.papers.length} 套）</h3>
      <div class="papers-grid">${papersHtml}</div>
    `;
  }

  function renderFlashcards() {
    let cards = DATA.flashcards.slice();
    if (state.flashChapterFilter === "v35") {
      cards = cards.filter((c) => c.id.startsWith("FC-V35-"));
    } else if (state.flashChapterFilter === "bookmarked") {
      cards = cards.filter((c) => progress.flashBookmarks.includes(c.id));
    } else if (state.flashChapterFilter !== "all") {
      cards = cards.filter((c) => c.chapter === Number(state.flashChapterFilter));
    }
    if (state.flashOnlyUnmastered) {
      cards = cards.filter((c) => !progress.flashMastered.includes(c.id));
    }
    if (state.flashIndex >= cards.length) state.flashIndex = 0;

    const current = cards[state.flashIndex] || null;
    const isMastered = current && progress.flashMastered.includes(current.id);
    const isFcBookmarked = current && progress.flashBookmarks.includes(current.id);
    const totalMastered = progress.flashMastered.length;

    return `
      <div class="page-header">
        <div>
          <h2 class="page-title">官方温习手册 · 章节知识测验闪卡</h2>
          <p class="page-subtitle">完整提取自《Paper 1 温习手册（第 3.5 版 · 2026年4月）》第 1–9 章每章末尾官方“知识测验”（94 题，附第 8 章第 12 题第 13 类勘误）并新增 8 张 3.5 版新规速记卡。</p>
        </div>
        <span class="badge badge-success">已掌握 ${totalMastered} / ${DATA.flashcards.length}</span>
      </div>

      <div class="search-bar" style="align-items:center;">
        <select id="fc-ch-filter" class="select">
          <option value="all">全部章节（${DATA.flashcards.length} 张）</option>
          <option value="bookmarked" ${state.flashChapterFilter === "bookmarked" ? "selected" : ""}>⭐ 已收藏闪卡（${progress.flashBookmarks.length} 张）</option>
          <option value="v35" ${state.flashChapterFilter === "v35" ? "selected" : ""}>🆕 3.5 版新增考点速记卡（${DATA.flashcards.filter((f) => f.id.startsWith("FC-V35-")).length} 张）</option>
          ${DATA.chapters
            .map((c) => {
              const cnt = DATA.flashcards.filter((f) => f.chapter === c.id).length;
              return `<option value="${c.id}" ${String(state.flashChapterFilter) === String(c.id) ? "selected" : ""}>第 ${c.id} 章：${esc(c.shortTitle)}（${cnt}）</option>`;
            })
            .join("")}
        </select>
        <label style="display:inline-flex;align-items:center;gap:6px;font-size:13.5px;cursor:pointer;">
          <input type="checkbox" id="fc-unmastered" ${state.flashOnlyUnmastered ? "checked" : ""} />
          仅看未掌握
        </label>
        <button class="btn btn-sm" id="fc-reset-mastered" style="margin-left:auto;">重置掌握记录</button>
      </div>

      ${
        !current
          ? `<div class="card empty-state"><div class="empty-icon">${state.flashChapterFilter === "bookmarked" ? "⭐" : "🎉"}</div><h3>${state.flashChapterFilter === "bookmarked" ? "当前还没有收藏任何知识闪卡" : "当前筛选下的知识闪卡已全部掌握！"}</h3><p style="margin-top:6px;">${state.flashChapterFilter === "bookmarked" ? "切换回全部章节，点击卡片右上角「☆ 收藏」即可加入收藏夹。" : "取消勾选“仅看未掌握”可重新复习全部内容。"}</p></div>`
          : `
          <div class="flashcard-stage has-bottom-dock">
            <div class="flashcard-box" id="fc-card">
              <div class="flashcard-top-row">
                <span class="badge badge-primary">${esc(CHMAP.get(current.chapter).title)}</span>
                <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                  <span class="flashcard-counter">${state.flashIndex + 1} / ${cards.length} ${isMastered ? "· ✅ 已掌握" : ""}</span>
                  <button class="btn btn-xs bm-btn-fixed ${isFcBookmarked ? "btn-soft" : ""}" id="fc-bm" title="收藏或取消收藏本张闪卡 (快捷键 S)">${isFcBookmarked ? "⭐ 已收藏" : "☆ 收藏"}</button>
                </div>
              </div>
              <div class="flashcard-q" id="fc-q-click">${esc(current.q)}</div>
              <div class="flashcard-body-pane">
                ${
                  state.flashFlipped
                    ? (() => {
                        const ms = current.manualKey ? MANUAL_SECTIONS[current.manualKey] : null;
                        return `<div class="flashcard-a">
                          <strong>官方参考答案与要点解析：</strong>
                          <div class="flashcard-a-body">${esc(current.a)}</div>
                          ${
                            ms
                              ? `<div class="manual-quote-box" style="margin-top:12px;">
                                  <div class="manual-quote-header">
                                    <span>📘 对应温习手册原文 · 第 ${ms.ch} 章 ${esc(ms.secId)} 节（手册 p.${esc(ms.manualPage)} / PDF 第 ${ms.pdfPage} 页）</span>
                                  </div>
                                  <div style="font-size:12px;color:var(--text-muted);margin-bottom:5px;">${esc(ms.heading)}</div>
                                  <div class="manual-quote-text">${esc(ms.text)}</div>
                                </div>`
                              : ""
                          }
                          ${current.exactSource ? `<div style="margin-top:10px;font-size:12px;color:var(--text-muted);">📄 题目出处：${esc(current.exactSource)}</div>` : ""}
                        </div>`;
                      })()
                    : `<div class="flashcard-prompt" id="fc-prompt-click">👆 点击卡片或按 <kbd>Space</kbd> 查看完整答案与官方温习手册详解</div>`
                }
              </div>
            </div>
          </div>

          <div class="fixed-bottom-dock">
            <div class="dock-inner">
              <div class="dock-left">
                <button class="btn dock-btn-nav" id="fc-prev" ${state.flashIndex === 0 ? "disabled" : ""}>← 上一张</button>
              </div>
              <div class="dock-center">
                <button class="btn btn-soft dock-btn-flip" id="fc-flip">${state.flashFlipped ? "隐藏答案" : "显示答案"}</button>
                <button class="btn dock-btn-master ${isMastered ? "" : "btn-accent"}" id="fc-toggle-master">${isMastered ? "取消已掌握" : "✅ 标记已掌握"}</button>
              </div>
              <div class="dock-right">
                <button class="btn btn-primary dock-btn-nav" id="fc-next" ${state.flashIndex >= cards.length - 1 ? "disabled" : ""}>下一张 →</button>
              </div>
            </div>
            <div class="dock-kbd">快捷键：<kbd>Space</kbd> 翻转卡片 · <kbd>←</kbd> / <kbd>→</kbd> 切换 · <kbd>M</kbd> 标记已掌握 · <kbd>S</kbd> 收藏</div>
          </div>
          `
      }
    `;
  }

  function renderWrongBook() {
    let wrongQs = progress.wrongIds.map((id) => QMAP.get(id)).filter(Boolean);
    if (state.wrongChapterFilter !== "all") {
      wrongQs = wrongQs.filter((q) => q.chapter === Number(state.wrongChapterFilter));
    }

    return `
      <div class="page-header">
        <div>
          <h2 class="page-title">错题本</h2>
          <p class="page-subtitle">自动收录你在章节练习和模拟考试中答错或漏答的题目，支持按章节筛选与专项重刷。</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${wrongQs.length ? `<button class="btn ${state.listHideAnswers ? "btn-warning-soft" : ""}" data-toggle-list-hide>${state.listHideAnswers ? "👁️ 恢复显示答案" : "🙈 隐藏答案自测"}</button>` : ""}
          ${wrongQs.length ? `<button class="btn btn-primary" id="wrong-practice-all">🎯 重刷当前错题 (${wrongQs.length} 题)</button>` : ""}
          ${progress.wrongIds.length ? `<button class="btn" id="wrong-clear-all">清空错题本</button>` : ""}
        </div>
      </div>

      <div class="search-bar">
        <select id="wrong-ch-select" class="select">
          <option value="all">全部章节（${progress.wrongIds.length} 题）</option>
          ${DATA.chapters
            .map((c) => {
              const cnt = progress.wrongIds.filter((id) => QMAP.get(id)?.chapter === c.id).length;
              return `<option value="${c.id}" ${String(state.wrongChapterFilter) === String(c.id) ? "selected" : ""}>第 ${c.id} 章：${esc(c.shortTitle)}（${cnt}）</option>`;
            })
            .join("")}
        </select>
      </div>

      <div class="${wrongQs.length ? "has-bottom-dock" : ""}">
      ${
        !wrongQs.length
          ? `<div class="card empty-state"><div class="empty-icon">✨</div><h3>太棒了，当前没有错题！</h3><p style="margin-top:6px;">去章节练习或模拟考试挑战一下吧。</p></div>`
          : wrongQs
              .map((q) => {
                const rec = progress.answered[q.id];
                return renderStaticQuestionCard(q, {
                  extraBadge: rec ? `<span class="badge badge-danger">累计错 ${rec.wrongCount || 1} 次</span>` : "",
                  actionsHtml: `
                    <button class="btn btn-xs ${progress.bookmarks.includes(q.id) ? "btn-soft" : ""}" data-bm="${q.id}">${progress.bookmarks.includes(q.id) ? "⭐ 已收藏" : "☆ 收藏"}</button>
                    <button class="btn btn-xs btn-soft" data-rm-wrong="${q.id}">✓ 已掌握·移出</button>
                  `,
                });
              })
              .join("")
      }
      </div>
      ${
        wrongQs.length
          ? `<div class="fixed-bottom-dock">
              <div class="dock-inner">
                <div class="dock-left">
                  <button class="btn dock-btn-nav" data-scroll-top>⬆ 返回顶部</button>
                </div>
                <div class="dock-center">
                  <button class="btn dock-btn-mask ${state.listHideAnswers ? "btn-warning-soft" : ""}" data-toggle-list-hide>${state.listHideAnswers ? "👁️ 恢复显示答案" : "🙈 隐藏答案自测"}</button>
                </div>
                <div class="dock-right">
                  <button class="btn btn-primary dock-btn-nav" data-wrong-practice-trigger>🎯 重刷 (${wrongQs.length})</button>
                </div>
              </div>
            </div>`
          : ""
      }
    `;
  }

  function renderBookmarks() {
    const bmQs = progress.bookmarks.map((id) => QMAP.get(id)).filter(Boolean);
    const bmFcs = progress.flashBookmarks.map((id) => FCMAP.get(id)).filter(Boolean);
    const totalBm = bmQs.length + bmFcs.length;
    const showQs = state.bookmarkTab !== "flashcards" ? bmQs : [];
    const showFcs = state.bookmarkTab !== "questions" ? bmFcs : [];

    const fcCardsHtml = showFcs
      .map((fc) => {
        const isHidden = state.listHideAnswers && !state.listRevealed.has(fc.id);
        const ms = fc.manualKey ? MANUAL_SECTIONS[fc.manualKey] : null;
        return `
          <div class="review-item" data-review-qid="${fc.id}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                <span class="badge badge-primary">第 ${fc.chapter} 章</span>
                <span class="badge badge-success">🗂️ 知识闪卡</span>
                ${progress.flashMastered.includes(fc.id) ? `<span class="badge">✅ 已掌握</span>` : ""}
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                ${
                  state.listHideAnswers
                    ? !isHidden
                      ? `<button class="btn btn-xs btn-warning-soft" data-list-rehide="${fc.id}">🙈 再隐藏</button>`
                      : `<button class="btn btn-xs btn-soft" data-list-reveal="${fc.id}">👁️ 显示答案</button>`
                    : ""
                }
                <button class="btn btn-xs bm-btn-fixed btn-soft" data-fc-bm="${fc.id}">⭐ 已收藏</button>
              </div>
            </div>
            <div style="font-size:15.5px;font-weight:600;line-height:1.65;margin-bottom:10px;">${esc(fc.q)}</div>
            ${
              !isHidden
                ? `<div class="flashcard-a" style="margin-top:0;">
                    <strong>官方参考答案与要点解析：</strong>
                    <div class="flashcard-a-body">${esc(fc.a)}</div>
                    ${
                      ms
                        ? `<div class="manual-quote-box" style="margin-top:10px;">
                            <div class="manual-quote-header">
                              <span>📘 2026年4月 3.5 版官方温习手册原文 · 第 ${ms.ch} 章 ${esc(ms.secId)} 节（手册 p.${esc(ms.manualPage)}）</span>
                            </div>
                            <div class="manual-quote-text">${esc(ms.text)}</div>
                          </div>`
                        : ""
                    }
                    ${fc.exactSource ? `<div style="margin-top:8px;font-size:12px;color:var(--text-muted);">📄 题目出处：${esc(fc.exactSource)}</div>` : ""}
                  </div>`
                : `<div style="font-size:12px;color:var(--text-muted);">💡 答案已隐藏，点右上角「👁️ 显示答案」核对。</div>`
            }
          </div>
        `;
      })
      .join("");

    return `
      <div class="page-header">
        <div>
          <h2 class="page-title">收藏夹</h2>
          <p class="page-subtitle">随时收藏重点考题与手册知识闪卡，考前集中巩固复习。</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${totalBm ? `<button class="btn ${state.listHideAnswers ? "btn-warning-soft" : ""}" data-toggle-list-hide>${state.listHideAnswers ? "👁️ 恢复显示答案" : "🙈 隐藏答案自测"}</button>` : ""}
          ${bmQs.length ? `<button class="btn btn-primary" id="bm-practice-all">⭐ 专项练习收藏题 (${bmQs.length} 题)</button>` : ""}
          ${bmFcs.length ? `<button class="btn btn-soft" id="bm-review-fc">🗂️ 复习收藏闪卡 (${bmFcs.length} 张)</button>` : ""}
        </div>
      </div>

      ${
        totalBm
          ? `<div class="tabs" style="margin-bottom:14px;">
              <button class="tab-btn ${state.bookmarkTab === "all" ? "active" : ""}" data-bmtab="all">全部收藏 (${totalBm})</button>
              <button class="tab-btn ${state.bookmarkTab === "questions" ? "active" : ""}" data-bmtab="questions">考题 (${bmQs.length})</button>
              <button class="tab-btn ${state.bookmarkTab === "flashcards" ? "active" : ""}" data-bmtab="flashcards">知识闪卡 (${bmFcs.length})</button>
            </div>`
          : ""
      }

      <div class="${totalBm ? "has-bottom-dock" : ""}">
      ${
        !totalBm
          ? `<div class="card empty-state"><div class="empty-icon">⭐</div><h3>还没有收藏考题或知识闪卡</h3><p style="margin-top:6px;">在任意刷题页、错题本、检索页或知识闪卡页点击「☆ 收藏」即可加入这里。</p></div>`
          : !showQs.length && !showFcs.length
          ? `<div class="card empty-state"><div class="empty-icon">⭐</div><h3>当前分类下暂无收藏</h3></div>`
          : `${showQs
              .map((q) =>
                renderStaticQuestionCard(q, {
                  actionsHtml: `<button class="btn btn-xs bm-btn-fixed btn-soft" data-bm="${q.id}">⭐ 已收藏</button>`,
                })
              )
              .join("")}${fcCardsHtml}`
      }
      </div>
      ${
        totalBm
          ? `<div class="fixed-bottom-dock">
              <div class="dock-inner">
                <div class="dock-left">
                  <button class="btn dock-btn-nav" data-scroll-top>⬆ 返回顶部</button>
                </div>
                <div class="dock-center">
                  <button class="btn dock-btn-mask ${state.listHideAnswers ? "btn-warning-soft" : ""}" data-toggle-list-hide>${state.listHideAnswers ? "👁️ 恢复显示答案" : "🙈 隐藏答案自测"}</button>
                </div>
                <div class="dock-right">
                  ${
                    bmQs.length
                      ? `<button class="btn btn-primary dock-btn-nav" data-bm-practice-trigger>⭐ 练收藏题 (${bmQs.length})</button>`
                      : `<button class="btn btn-primary dock-btn-nav" id="bm-review-fc-dock">🗂️ 看收藏卡 (${bmFcs.length})</button>`
                  }
                </div>
              </div>
            </div>`
          : ""
      }
    `;
  }

  function renderHistory() {
    const list = progress.examHistory;
    return `
      <div class="page-header">
        <div>
          <h2 class="page-title">模拟考试记录</h2>
          <p class="page-subtitle">完整保留你的历次模拟考成绩、合格状态、用时及分章节薄弱点分析报告。</p>
        </div>
        ${list.length ? `<button class="btn btn-sm" id="btn-clear-history">清空记录</button>` : ""}
      </div>
      ${
        !list.length
          ? `<div class="card empty-state"><div class="empty-icon">📈</div><h3>还没有模拟考记录</h3><p style="margin-top:6px;">完成一次限时全真模拟考后，成绩报告会自动保存在这里。</p><button class="btn btn-primary" style="margin-top:14px;" id="hist-go-mock">去参加模拟考</button></div>`
          : `<div style="display:grid;gap:12px;">
              ${list
                .map(
                  (h) => `
                <div class="card" style="display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;">
                  <div>
                    <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;flex-wrap:wrap;">
                      <span class="badge ${h.passed ? "badge-success" : "badge-danger"}">${h.passed ? "合格" : "不合格"}</span>
                      <strong style="font-size:15px;">${esc(h.title)}</strong>
                    </div>
                    <div style="font-size:12.5px;color:var(--text-muted);">
                      ${formatDate(h.createdAt)} · 答对 ${h.correct}/${h.total} 题（${h.pct}%） · 用时 ${formatTime(h.elapsedSec)}
                    </div>
                  </div>
                  <div style="display:flex;gap:8px;">
                    <button class="btn btn-sm btn-primary" data-view-report="${h.id}">查看成绩报告与解析</button>
                  </div>
                </div>
              `
                )
                .join("")}
            </div>`
      }
    `;
  }

  function renderSearch() {
    const kw = normZh(state.searchQuery.trim());
    let results = DATA.questions.filter((q) => {
      if (state.searchChapter !== "all" && q.chapter !== Number(state.searchChapter)) return false;
      if (state.searchSource !== "all") {
        if (state.searchSource === "v35_new" && q.source !== "v35_new") return false;
        if (state.searchSource === "alerts" && !q.ruleAlert) return false;
        if (state.searchSource === "outdated" && !q.outdatedAnswer) return false;
        if (state.searchSource === "explained" && (!q.explanation || q.explanation.length < 5)) return false;
        if (state.searchSource === "official" && q.source !== "official_mock" && q.source !== "official_past") return false;
        if (state.searchSource === "chapter_bank" && q.source !== "chapter_bank") return false;
      }
      if (!kw) return true;
      const hay = normZh(
        q.stem +
          " " +
          Object.values(q.options).join(" ") +
          " " +
          (q.explanation || "") +
          " " +
          (q.ref || "")
      );
      return hay.includes(kw);
    });

    const pageSize = 20;
    const totalPages = Math.max(1, Math.ceil(results.length / pageSize));
    if (state.searchPage > totalPages) state.searchPage = 1;
    const slice = results.slice((state.searchPage - 1) * pageSize, state.searchPage * pageSize);

    return `
      <div class="page-header">
        <div>
          <h2 class="page-title">全库关键词检索</h2>
          <p class="page-subtitle">在全部 ${DATA.questions.length} 道题目中快速搜索法规条款、概念或考点，支持将搜索结果直接组卷练习。</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn ${state.listHideAnswers ? "btn-warning-soft" : ""}" data-toggle-list-hide>${state.listHideAnswers ? "👁️ 恢复显示答案" : "🙈 隐藏答案自测"}</button>
          ${results.length && results.length <= 200 ? `<button class="btn btn-primary" id="search-start-quiz">🎯 将这 ${results.length} 题组卷练习</button>` : ""}
        </div>
      </div>

      <div class="search-bar">
        <input id="search-input" class="input" type="text" placeholder="输入关键词，例如：速动资金、内幕交易、第 9 类、专业投资者、主板..." value="${esc(state.searchQuery)}" />
        <select id="search-ch" class="select">
          <option value="all">全部章节</option>
          ${DATA.chapters.map((c) => `<option value="${c.id}" ${String(state.searchChapter) === String(c.id) ? "selected" : ""}>第 ${c.id} 章：${esc(c.shortTitle)}</option>`).join("")}
        </select>
        <select id="search-src" class="select">
          <option value="all" ${state.searchSource === "all" ? "selected" : ""}>全部来源 (${DATA.questions.length})</option>
          <option value="v35_new" ${state.searchSource === "v35_new" ? "selected" : ""}>🆕 3.5版新考纲精编 (${DATA.questions.filter((q) => q.source === "v35_new").length})</option>
          <option value="alerts" ${state.searchSource === "alerts" ? "selected" : ""}>⚠️ 含3.5版变动／旧规提示 (${DATA.questions.filter((q) => q.ruleAlert).length})</option>
          <option value="outdated" ${state.searchSource === "outdated" ? "selected" : ""}>🚫 旧规过时题参考 (${DATA.questions.filter((q) => q.outdatedAnswer).length})</option>
          <option value="official" ${state.searchSource === "official" ? "selected" : ""}>官方模拟／往届样题 (120)</option>
          <option value="explained" ${state.searchSource === "explained" ? "selected" : ""}>含详细解析题目</option>
          <option value="chapter_bank" ${state.searchSource === "chapter_bank" ? "selected" : ""}>海量章节题库 (793)</option>
        </select>
      </div>

      <div style="font-size:13px;color:var(--text-muted);margin-bottom:12px;">
        共匹配 <strong>${results.length}</strong> 道题（第 ${state.searchPage} / ${totalPages} 页）
      </div>

      <div class="${results.length ? "has-bottom-dock" : ""}">
      ${
        !slice.length
          ? `<div class="card empty-state"><div class="empty-icon">🔍</div><h3>没有找到匹配的题目</h3><p>试试更短的关键词，或切换繁体/简体写法（如「證監會」「証監會」「內幕交易」）。</p></div>`
          : slice
              .map((q) =>
                renderStaticQuestionCard(q, {
                  actionsHtml: `<button class="btn btn-xs ${progress.bookmarks.includes(q.id) ? "btn-soft" : ""}" data-bm="${q.id}">${progress.bookmarks.includes(q.id) ? "⭐ 已收藏" : "☆ 收藏"}</button>`,
                })
              )
              .join("")
      }
      </div>

      ${
        results.length
          ? `<div class="fixed-bottom-dock">
              <div class="dock-inner">
                <div class="dock-left">
                  <button class="btn dock-btn-nav" id="search-prev" ${state.searchPage <= 1 ? "disabled" : ""}>← 上一页</button>
                </div>
                <div class="dock-center">
                  <span class="dock-page-info">第 ${state.searchPage} / ${totalPages} 页</span>
                  <button class="btn btn-sm dock-btn-mask ${state.listHideAnswers ? "btn-warning-soft" : ""}" data-toggle-list-hide>${state.listHideAnswers ? "👁️ 恢复显示答案" : "🙈 隐藏答案自测"}</button>
                </div>
                <div class="dock-right">
                  <button class="btn btn-primary dock-btn-nav" id="search-next" ${state.searchPage >= totalPages ? "disabled" : ""}>下一页 →</button>
                </div>
              </div>
            </div>`
          : ""
      }
    `;
  }

  function renderStaticQuestionCard(q, { extraBadge = "", actionsHtml = "" } = {}) {
    const isHidden = state.listHideAnswers && !state.listRevealed.has(q.id);
    const selfChoice = state.listSelfChoices[q.id] || null;
    const showAnswer = !isHidden;

    return `
      <div class="review-item" data-review-qid="${q.id}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <span class="badge badge-primary">第 ${q.chapter} 章</span>
            <span class="badge">${esc(q.sourceLabel)}</span>
            ${showAnswer ? `<span class="badge badge-success">正确答案：${q.answer}</span>` : `<span class="badge badge-warning">🙈 答案已隐藏（点击选项自测）</span>`}
            ${showAnswer && selfChoice ? `<span class="badge ${selfChoice === q.answer ? "badge-success" : "badge-danger"}">本次自测：${selfChoice === q.answer ? "答对" : "选了 " + selfChoice}</span>` : ""}
            ${!state.listHideAnswers ? extraBadge : ""}
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${
              state.listHideAnswers
                ? showAnswer
                  ? `<button class="btn btn-xs btn-warning-soft" data-list-rehide="${q.id}">🙈 再隐藏重测</button>`
                  : `<button class="btn btn-xs btn-soft" data-list-reveal="${q.id}">👁️ 显示答案</button>`
                : ""
            }
            ${actionsHtml}
          </div>
        </div>
        <div style="font-size:15px;font-weight:500;white-space:pre-line;margin-bottom:10px;">${esc(q.stem)}</div>
        <div style="display:grid;gap:6px;margin-bottom:10px;">
          ${["A", "B", "C", "D"]
            .map((L) => {
              let styleStr = "";
              if (showAnswer) {
                if (L === q.answer) {
                  styleStr = "border-color:var(--success-border);background:var(--success-soft);";
                } else if (selfChoice && L === selfChoice) {
                  styleStr = "border-color:var(--danger-border);background:var(--danger-soft);";
                }
              }
              return `<div class="static-opt ${!showAnswer ? "clickable" : ""}" style="${styleStr}" ${!showAnswer ? `data-list-choose="${q.id}:${L}"` : ""}>
                <strong>${L}.</strong> ${esc(q.options[L])}
              </div>`;
            })
            .join("")}
        </div>
        ${
          showAnswer
            ? renderEvidenceBlocks(q, { showFallbackLine: false })
            : `<div style="font-size:12px;color:var(--text-muted);">💡 直接点击上方 A/B/C/D 选项即可原地自测判分，或点右上角「👁️ 显示答案」。</div>`
        }
      </div>
    `;
  }

  // =========================================================================
  // Active Quiz / Exam Runner View
  // =========================================================================
  function renderQuizRunner() {
    const qz = state.quiz;
    const q = qz.questions[qz.index];
    const total = qz.questions.length;
    const isMasked = Boolean(qz.hideHints);
    const chosen = isMasked ? (qz.retestAnswers[q.id] || null) : (qz.answers[q.id] || null);
    const isInstantRevealed = (qz.instantFeedback || isMasked) && chosen !== null;
    const isFlagged = isMasked ? false : qz.flagged.has(q.id);
    const isBookmarked = progress.bookmarks.includes(q.id);
    const struckSet = isMasked ? new Set() : (qz.struck[q.id] || new Set());
    const answeredCount = isMasked ? Object.keys(qz.retestAnswers).length : Object.keys(qz.answers).length;
    const hasAnyOriginal = Object.keys(qz.answers).length > 0 || qz.flagged.size > 0;

    const navDots = qz.questions
      .map((item, i) => {
        const ans = isMasked ? qz.retestAnswers[item.id] : qz.answers[item.id];
        const flg = isMasked ? false : qz.flagged.has(item.id);
        if (state.navFilter === "unanswered" && ans) return "";
        if (state.navFilter === "flagged" && !flg) return "";
        let cls = "nav-dot";
        if (i === qz.index) cls += " current";
        if (flg) cls += " flagged";
        if (ans) {
          if (qz.instantFeedback || isMasked) {
            cls += ans === item.answer ? " correct" : " wrong";
          } else {
            cls += " answered";
          }
        }
        return `<button class="${cls}" data-jump="${i}">${i + 1}</button>`;
      })
      .join("");

    const optionsHtml = ["A", "B", "C", "D"]
      .map((L) => {
        let cls = "option-item";
        if (isInstantRevealed) {
          cls += " locked";
          if (L === q.answer) cls += " correct";
          else if (L === chosen) cls += " wrong";
        } else if (L === chosen) {
          cls += " selected";
        }
        if (struckSet.has(L) && !isInstantRevealed) cls += " struck";

        return `
          <div class="${cls}" data-choose="${L}" role="button" tabindex="0">
            <span class="option-letter">${L}</span>
            <div class="option-text">
              ${esc(q.options[L])}
            </div>
            ${!isInstantRevealed && !isMasked ? `<button class="strike-btn" data-strike="${L}" title="划线排除该干扰项">排除</button>` : ""}
          </div>
        `;
      })
      .join("");

    return `
      <div class="quiz-topbar">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <button class="btn btn-sm" id="quiz-exit">← 返回</button>
          <div>
            <div style="font-size:14.5px;font-weight:700;">${esc(qz.title)}</div>
            <div style="font-size:12px;color:var(--text-muted);">${esc(qz.subtitle || "")} · ${isMasked ? `重练遮罩中 (${answeredCount}/${total})` : `已答 ${answeredCount}/${total}`}</div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-sm ${isMasked ? "btn-warning-soft" : ""}" id="quiz-toggle-mask" title="暂时隐藏已勾选标记和答案提示，方便重复练习 (快捷键 H)">
            ${isMasked ? "👁️ 恢复原标记与答案" : "🙈 隐藏标记与答案"}
          </button>
          ${
            isMasked && Object.keys(qz.retestAnswers).length > 0
              ? `<button class="btn btn-sm" id="quiz-clear-retest" title="清空当前重测勾选">🔄 清空重测</button>`
              : qz.mode !== "exam" && hasAnyOriginal && !isMasked
              ? `<button class="btn btn-sm" id="quiz-reset-session" title="清空本轮作答从头重刷">🔄 重刷本轮</button>`
              : ""
          }
          <span id="quiz-timer-display" class="quiz-timer ${qz.mode === "exam" && qz.remainingSec <= 600 ? "urgent" : ""}">
            ⏱ ${qz.mode === "exam" ? formatTime(qz.remainingSec) : formatTime(qz.elapsedSec)}
          </span>
          <button class="btn btn-sm" id="quiz-pause">${qz.paused ? "▶ 继续" : "⏸ 暂停"}</button>
          <button class="btn btn-sm btn-primary" id="quiz-submit">交卷评分</button>
        </div>
      </div>

      ${
        qz.paused
          ? `<div class="card empty-state" style="padding:64px 20px;">
              <div class="empty-icon">⏸️</div>
              <h3>测验已暂停</h3>
              <p style="margin:8px 0 18px;">计时已暂停，准备好后点击下方按钮继续作答。</p>
              <button class="btn btn-primary" id="quiz-resume-big">▶ 继续答题</button>
            </div>`
          : `
          <div class="quiz-shell has-bottom-dock">
            <div class="question-card">
              <div class="q-header">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span class="q-index">第 ${qz.index + 1} / ${total} 题</span>
                  <span class="badge badge-primary">第 ${q.chapter} 章 · ${esc(CHMAP.get(q.chapter).shortTitle)}</span>
                  <span class="badge">${esc(q.sourceLabel)}</span>
                </div>
                <div class="q-actions">
                  ${
                    !isMasked
                      ? `<button class="btn btn-xs ${isFlagged ? "btn-soft" : ""}" id="quiz-flag" title="标记待复查 (快捷键 F)">
                          ${isFlagged ? "🚩 已标记" : "🏳️ 标记"}
                        </button>`
                      : `<button class="btn btn-xs btn-warning-soft" disabled title="重练遮罩中，原标记已安全保留">🙈 遮罩中</button>`
                  }
                  <button class="btn btn-xs bm-btn-fixed ${isBookmarked ? "btn-soft" : ""}" id="quiz-bm" title="收藏或取消收藏本题 (快捷键 S)">
                    ${isBookmarked ? "⭐ 已收藏" : "☆ 收藏"}
                  </button>
                </div>
              </div>

              <div class="q-stem">${esc(q.stem)}</div>

              <div class="options-list">${optionsHtml}</div>

              ${
                isInstantRevealed
                  ? `<div class="explanation-box ${chosen === q.answer ? "is-correct" : "is-wrong"}">
                      <div class="exp-title">
                        ${chosen === q.answer ? "✅ 回答正确！" : `❌ 回答错误（你的选择：${chosen}，正确答案：${q.answer}）`}
                        ${isMasked ? `<span class="badge badge-warning" style="margin-left:auto;">重测判分</span>` : ""}
                      </div>
                      <div class="exp-ref">📖 考纲归属：${esc(q.ref || CHMAP.get(q.chapter).title)}</div>
                      ${renderEvidenceBlocks(q, { showFallbackLine: true })}
                    </div>`
                  : ""
              }
            </div>

            <aside class="nav-panel">
              <div class="nav-panel-header">
                <strong style="font-size:14px;">${isMasked ? "重测答题卡" : "答题卡"} (${answeredCount}/${total})</strong>
                ${!isMasked ? `<span style="font-size:12px;color:var(--warning);font-weight:600;">🚩 ${qz.flagged.size}</span>` : `<span style="font-size:11.5px;color:var(--warning);font-weight:600;">🙈 遮罩中</span>`}
              </div>
              <div class="chip-group" style="margin-bottom:10px;">
                <button class="chip ${state.navFilter === "all" ? "active" : ""}" data-navfilter="all">全部</button>
                <button class="chip ${state.navFilter === "unanswered" ? "active" : ""}" data-navfilter="unanswered">未答(${total - answeredCount})</button>
                ${!isMasked ? `<button class="chip ${state.navFilter === "flagged" ? "active" : ""}" data-navfilter="flagged">标记(${qz.flagged.size})</button>` : ""}
              </div>
              <div class="nav-grid">${navDots || '<div style="grid-column:1/-1;text-align:center;font-size:12px;color:var(--text-muted);padding:16px 0;">无符合筛选题目</div>'}</div>
              <div class="nav-legend">
                <span class="legend-item"><span class="legend-swatch" style="background:var(--surface);"></span>未答</span>
                ${
                  qz.instantFeedback || isMasked
                    ? `<span class="legend-item"><span class="legend-swatch" style="background:var(--success-soft);border-color:var(--success);"></span>答对</span>
                       <span class="legend-item"><span class="legend-swatch" style="background:var(--danger-soft);border-color:var(--danger);"></span>答错</span>`
                    : `<span class="legend-item"><span class="legend-swatch" style="background:var(--primary-soft);border-color:var(--primary);"></span>已答</span>`
                }
                ${!isMasked ? `<span class="legend-item"><span class="legend-swatch" style="background:#f59e0b;border-color:#f59e0b;border-radius:50%;"></span>已标记</span>` : ""}
              </div>
            </aside>
          </div>

          <div class="fixed-bottom-dock">
            <div class="dock-inner">
              <div class="dock-left">
                <button class="btn dock-btn-nav" id="quiz-prev" ${qz.index === 0 ? "disabled" : ""}>← 上一题</button>
                ${isInstantRevealed ? `<button class="btn btn-sm btn-warning-soft" id="quiz-redo-one" title="清除本题当前勾选与答案提示，立即重做本题">🔄 重做</button>` : ""}
              </div>
              <div class="dock-center">
                <button class="btn btn-sm dock-btn-mask ${isMasked ? "btn-warning-soft" : ""}" id="quiz-toggle-mask-dock" title="暂时隐藏已勾选标记和答案提示 (快捷键 H)">
                  ${isMasked ? "👁️ 恢复原标记与答案" : "🙈 隐藏标记与答案"}
                </button>
              </div>
              <div class="dock-right">
                ${qz.mode === "wrong" && isInstantRevealed && chosen === q.answer ? `<button class="btn btn-sm btn-accent" id="quiz-master-wrong">✓ 移出</button>` : ""}
                ${
                  qz.index < total - 1
                    ? `<button class="btn btn-primary dock-btn-nav" id="quiz-next">下一题 →</button>`
                    : `<button class="btn btn-accent dock-btn-nav" id="quiz-finish-last">完成并交卷 ✓</button>`
                }
              </div>
            </div>
            <div class="dock-kbd">快捷键：<kbd>A</kbd><kbd>B</kbd><kbd>C</kbd><kbd>D</kbd> 或 <kbd>1</kbd>-<kbd>4</kbd> 选答案 · <kbd>←</kbd>/<kbd>→</kbd> 切题 · <kbd>F</kbd> 标记 · <kbd>S</kbd> 收藏 · <kbd>H</kbd> 隐藏/恢复答案提示</div>
          </div>
          `
      }
    `;
  }

  // =========================================================================
  // Exam / Practice Report View (HKSI Performance Analysis Report)
  // =========================================================================
  function renderReport() {
    const r = state.report;
    if (!r) return "";

    const weakChapters = r.chapterStats.filter((c) => c.total > 0 && (c.correct / c.total) * 100 < 70);
    const filteredItems = r.items.filter((it) => {
      if (state.reviewFilter === "wrong") return !it.correct;
      if (state.reviewFilter === "flagged") return it.flagged;
      return true;
    });

    return `
      <div class="report-hero ${r.passed ? "pass" : "fail"}">
        <div style="display:flex;align-items:center;gap:20px;flex-wrap:wrap;">
          <div class="score-circle ${r.passed ? "pass" : "fail"}">
            <span class="score-pct">${r.pct}%</span>
            <span class="score-tag">${r.passed ? "合格" : "不合格"}</span>
          </div>
          <div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:4px;">
              <span class="badge ${r.passed ? "badge-success" : "badge-danger"}">成绩及表现分析报告</span>
              <span style="font-size:12.5px;color:var(--text-muted);">${formatDate(r.createdAt)}</span>
            </div>
            <h2 style="font-size:20px;font-weight:700;">${esc(r.title)}</h2>
            <p style="font-size:13.5px;color:var(--text-secondary);margin-top:4px;">
              答对 <strong>${r.correct}</strong> / ${r.total} 题 · 答错/未答 <strong>${r.wrong}</strong> 题 · 合格线 ${r.passPct}% · 用时 ${formatTime(r.elapsedSec)}
            </p>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${r.wrong > 0 ? `<button class="btn btn-danger" id="report-retry-wrong">🎯 重练本次错题 (${r.wrong} 题)</button>` : ""}
          <button class="btn btn-primary" id="report-new-mock">再考一次</button>
          <button class="btn" id="report-back-home">返回首页</button>
        </div>
      </div>

      <div class="card" style="margin-bottom:20px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
          <div>
            <h3 style="font-size:16px;font-weight:700;">分章节表现分析（对应 HKSI 表现分析报告）</h3>
            <p style="font-size:12.5px;color:var(--text-muted);">
              ${
                weakChapters.length
                  ? `检测到 ${weakChapters.length} 个薄弱章节（正确率低于 70%），建议优先专项强化。`
                  : "所有涉及章节均达到 70% 以上合格水平，表现非常出色！"
              }
            </p>
          </div>
        </div>
        ${r.chapterStats
          .map((c) => {
            const pct = Math.round((c.correct / c.total) * 100);
            const cls = pct >= 70 ? "good" : pct >= 50 ? "warn" : "bad";
            return `
              <div class="ch-report-row">
                <div><strong>第 ${c.id} 章 · ${esc(c.title)}</strong></div>
                <div>
                  <div class="progress-track">
                    <div class="progress-fill ${cls}" style="width:${pct}%"></div>
                  </div>
                </div>
                <div style="font-weight:700;color:${pct >= 70 ? "var(--success)" : "var(--danger)"};text-align:right;">
                  ${c.correct}/${c.total} (${pct}%)
                </div>
                <div style="text-align:right;">
                  <button class="btn btn-xs ${pct < 70 ? "btn-danger" : "btn-soft"}" data-open-ch="${c.id}">
                    ${pct < 70 ? "强化本章" : "巩固本章"}
                  </button>
                </div>
              </div>
            `;
          })
          .join("")}
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:10px;">
        <h3 style="font-size:16px;font-weight:700;">逐题答案与详细解析复盘</h3>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-sm ${state.listHideAnswers ? "btn-warning-soft" : ""}" data-toggle-list-hide>
            ${state.listHideAnswers ? "👁️ 恢复显示原答与答案" : "🙈 隐藏答案与标记自测"}
          </button>
          <div class="tabs" style="margin:0;">
            <button class="tab-btn ${state.reviewFilter === "all" ? "active" : ""}" data-revfilter="all">全部 (${r.total})</button>
            <button class="tab-btn ${state.reviewFilter === "wrong" ? "active" : ""}" data-revfilter="wrong">仅看错题 (${r.wrong})</button>
            <button class="tab-btn ${state.reviewFilter === "flagged" ? "active" : ""}" data-revfilter="flagged">仅看标记 (${r.items.filter((x) => x.flagged).length})</button>
          </div>
        </div>
      </div>

      <div class="has-bottom-dock">
      ${
        !filteredItems.length
          ? `<div class="card empty-state"><div class="empty-icon">🎉</div><h3>该筛选条件下没有题目</h3></div>`
          : filteredItems
              .map((it) => {
                const q = QMAP.get(it.qid);
                if (!q) return "";
                const isHidden = state.listHideAnswers && !state.listRevealed.has(q.id);
                const selfChoice = state.listSelfChoices[q.id] || null;
                const showAnswer = !isHidden;
                return `
                  <div class="review-item" data-review-qid="${q.id}" style="border-left:4px solid ${showAnswer ? (it.correct ? "var(--success)" : "var(--danger)") : "var(--border-strong)"};">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
                      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                        <strong>第 ${it.num} 题</strong>
                        ${
                          showAnswer
                            ? `<span class="badge ${it.correct ? "badge-success" : "badge-danger"}">${it.correct ? "✅ 正确" : `❌ 错误（原选：${it.chosen || "未答"}｜正解：${it.answer}）`}</span>`
                            : `<span class="badge badge-warning">🙈 答案与原选已隐藏（点击选项自测）</span>`
                        }
                        ${showAnswer && selfChoice ? `<span class="badge ${selfChoice === q.answer ? "badge-success" : "badge-danger"}">本次自测：${selfChoice === q.answer ? "答对" : "选了 " + selfChoice}</span>` : ""}
                        <span class="badge badge-primary">第 ${q.chapter} 章</span>
                        ${showAnswer && it.flagged ? `<span class="badge badge-warning">🚩 已标记</span>` : ""}
                      </div>
                      <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        ${
                          state.listHideAnswers
                            ? showAnswer
                              ? `<button class="btn btn-xs btn-warning-soft" data-list-rehide="${q.id}">🙈 再隐藏重测</button>`
                              : `<button class="btn btn-xs btn-soft" data-list-reveal="${q.id}">👁️ 显示答案</button>`
                            : ""
                        }
                        <button class="btn btn-xs ${progress.bookmarks.includes(q.id) ? "btn-soft" : ""}" data-bm="${q.id}">${progress.bookmarks.includes(q.id) ? "⭐ 已收藏" : "☆ 收藏"}</button>
                      </div>
                    </div>
                    <div style="font-size:15px;font-weight:500;white-space:pre-line;margin-bottom:10px;">${esc(q.stem)}</div>
                    <div style="display:grid;gap:6px;margin-bottom:10px;">
                      ${["A", "B", "C", "D"]
                        .map((L) => {
                          let styleStr = "";
                          if (showAnswer) {
                            const activeWrong = selfChoice ? (selfChoice !== q.answer ? selfChoice : null) : (!it.correct ? it.chosen : null);
                            if (L === q.answer) {
                              styleStr = "border-color:var(--success-border);background:var(--success-soft);";
                            } else if (L === activeWrong) {
                              styleStr = "border-color:var(--danger-border);background:var(--danger-soft);";
                            }
                          }
                          return `<div class="static-opt ${!showAnswer ? "clickable" : ""}" style="${styleStr}" ${!showAnswer ? `data-list-choose="${q.id}:${L}"` : ""}>
                            <strong>${L}.</strong> ${esc(q.options[L])}
                          </div>`;
                        })
                        .join("")}
                    </div>
                    ${
                      showAnswer
                        ? renderEvidenceBlocks(q, { showFallbackLine: false })
                        : `<div style="font-size:12px;color:var(--text-muted);">💡 直接点击上方 A/B/C/D 选项即可原地自测判分，或点右上角「👁️ 显示答案」。</div>`
                    }
                  </div>
                `;
              })
              .join("")
      }
      </div>

      <div class="fixed-bottom-dock">
        <div class="dock-inner">
          <div class="dock-left">
            <button class="btn dock-btn-nav" data-scroll-top>⬆ 返回顶部</button>
          </div>
          <div class="dock-center">
            <button class="btn dock-btn-mask ${state.listHideAnswers ? "btn-warning-soft" : ""}" data-toggle-list-hide>
              ${state.listHideAnswers ? "👁️ 恢复显示原答与答案" : "🙈 隐藏答案与标记自测"}
            </button>
          </div>
          <div class="dock-right">
            <button class="btn btn-soft dock-btn-nav" data-revfilter="${state.reviewFilter === "wrong" ? "all" : "wrong"}">
              ${state.reviewFilter === "wrong" ? `查看全部 (${r.total})` : `仅看错题 (${r.wrong})`}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  // =========================================================================
  // Modals (Chapter Practice Config, Confirm Submit, Leave Quiz, Backup)
  // =========================================================================
  function closeModal() {
    document.getElementById("modal-root").innerHTML = "";
  }

  function openChapterConfigModal(chId) {
    const ch = CHMAP.get(chId);
    const chAll = DATA.questions.filter((q) => q.chapter === chId);
    const chBank = chAll.filter((q) => q.source === "chapter_bank");
    const subCounts = {};
    for (const q of chBank) {
      const k = q.subchapter || "other";
      subCounts[k] = (subCounts[k] || 0) + 1;
    }

    let cfg = {
      source: "all", // all | chapter_bank | explained
      subchapter: "all",
      scope: "all", // all | unseen | wrong
      count: "20", // 10 | 20 | 30 | 50 | all
      order: "random", // sequential | random
      instant: true,
    };

    function getFilteredPool() {
      let pool = chAll.slice();
      if (cfg.source === "chapter_bank") {
        pool = pool.filter((q) => q.source === "chapter_bank");
      } else if (cfg.source === "v35_new") {
        pool = pool.filter((q) => q.source === "v35_new");
      } else if (cfg.source === "explained") {
        pool = pool.filter((q) => q.explanation && q.explanation.length > 5);
      }
      if (cfg.subchapter !== "all") {
        pool = pool.filter((q) => String(q.subchapter) === String(cfg.subchapter));
      }
      if (cfg.scope === "unseen") {
        pool = pool.filter((q) => !progress.answered[q.id]);
      } else if (cfg.scope === "wrong") {
        pool = pool.filter((q) => progress.wrongIds.includes(q.id));
      }
      return pool;
    }

    function renderModal() {
      const pool = getFilteredPool();
      const finalCount = cfg.count === "all" ? pool.length : Math.min(Number(cfg.count), pool.length);
      const subs = Object.entries(ch.subchapters).filter(([k]) => subCounts[k] > 0);
      const v35Cnt = chAll.filter((q) => q.source === "v35_new").length;

      document.getElementById("modal-root").innerHTML = `
        <div class="modal-backdrop" id="modal-bg">
          <div class="modal">
            <div class="modal-header">
              <div>
                <div class="modal-title">${esc(ch.title)}</div>
                <div style="font-size:12.5px;color:var(--text-muted);">3.5版官方比重 ${esc(ch.examWeightBand || "")}（组卷 ${ch.examWeight}/60 题）· 本章共收录 ${chAll.length} 题</div>
              </div>
              <button class="btn btn-sm" id="modal-close">✕</button>
            </div>

            <div class="form-group">
              <label class="form-label">1. 题目来源</label>
              <div class="chip-group">
                <button class="chip ${cfg.source === "all" ? "active" : ""}" data-cfg="source:all">全部来源 (${chAll.length})</button>
                <button class="chip ${cfg.source === "chapter_bank" ? "active" : ""}" data-cfg="source:chapter_bank">章节专练题库 (${chBank.length})</button>
                ${v35Cnt > 0 ? `<button class="chip ${cfg.source === "v35_new" ? "active" : ""}" data-cfg="source:v35_new">🆕 3.5版新规 (${v35Cnt})</button>` : ""}
                <button class="chip ${cfg.source === "explained" ? "active" : ""}" data-cfg="source:explained">仅含详细解析 (${chAll.filter((q) => q.explanation && q.explanation.length > 5).length})</button>
              </div>
            </div>

            ${
              subs.length
                ? `<div class="form-group">
                    <label class="form-label">2. 细分小节（按温习手册目录）</label>
                    <select id="cfg-sub" class="select" style="width:100%;">
                      <option value="all" ${cfg.subchapter === "all" ? "selected" : ""}>整章全部小节</option>
                      ${subs
                        .map(([k, title]) => `<option value="${k}" ${cfg.subchapter === k ? "selected" : ""}>${ch.id}.${k} ${esc(title)}（${subCounts[k]} 题）</option>`)
                        .join("")}
                    </select>
                  </div>`
                : ""
            }

            <div class="form-group">
              <label class="form-label">3. 刷题范围</label>
              <div class="chip-group">
                <button class="chip ${cfg.scope === "all" ? "active" : ""}" data-cfg="scope:all">全部题目</button>
                <button class="chip ${cfg.scope === "unseen" ? "active" : ""}" data-cfg="scope:unseen">仅未做题</button>
                <button class="chip ${cfg.scope === "wrong" ? "active" : ""}" data-cfg="scope:wrong">仅错题</button>
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">4. 题量与顺序</label>
              <div class="chip-group" style="margin-bottom:8px;">
                ${["10", "20", "30", "50", "all"]
                  .map((v) => `<button class="chip ${cfg.count === v ? "active" : ""}" data-cfg="count:${v}">${v === "all" ? "全部" : v + " 题"}</button>`)
                  .join("")}
              </div>
              <div class="chip-group">
                <button class="chip ${cfg.order === "random" ? "active" : ""}" data-cfg="order:random">🎲 随机抽题</button>
                <button class="chip ${cfg.order === "sequential" ? "active" : ""}" data-cfg="order:sequential">📋 按序刷题</button>
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">5. 判分模式</label>
              <div class="chip-group">
                <button class="chip ${cfg.instant ? "active" : ""}" data-cfg="instant:true">💡 学习模式（选完即时判分与解析）</button>
                <button class="chip ${!cfg.instant ? "active" : ""}" data-cfg="instant:false">📝 测验模式（答完统一交卷出报告）</button>
              </div>
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;padding-top:14px;border-top:1px solid var(--border);margin-top:8px;">
              <span style="font-size:13px;color:var(--text-muted);">当前匹配 <strong>${pool.length}</strong> 题，将抽取 <strong>${finalCount}</strong> 题</span>
              <div style="display:flex;gap:8px;">
                <button class="btn" id="modal-cancel">取消</button>
                <button class="btn btn-primary" id="modal-start" ${finalCount === 0 ? "disabled" : ""}>开始练习 →</button>
              </div>
            </div>
          </div>
        </div>
      `;

      document.getElementById("modal-close").onclick = closeModal;
      document.getElementById("modal-cancel").onclick = closeModal;
      document.getElementById("modal-bg").onclick = (e) => {
        if (e.target.id === "modal-bg") closeModal();
      };
      document.querySelectorAll("[data-cfg]").forEach((btn) => {
        btn.onclick = () => {
          const [k, v] = btn.getAttribute("data-cfg").split(":");
          if (k === "instant") cfg.instant = v === "true";
          else cfg[k] = v;
          if (k === "source" && v !== "chapter_bank" && cfg.subchapter !== "all") {
            cfg.subchapter = "all";
          }
          renderModal();
        };
      });
      const subSel = document.getElementById("cfg-sub");
      if (subSel) {
        subSel.onchange = () => {
          cfg.subchapter = subSel.value;
          if (cfg.subchapter !== "all") cfg.source = "chapter_bank";
          renderModal();
        };
      }
      document.getElementById("modal-start").onclick = () => {
        let poolNow = getFilteredPool();
        if (cfg.order === "random") poolNow = shuffle(poolNow);
        if (cfg.count !== "all") poolNow = poolNow.slice(0, Number(cfg.count));
        const subTitle =
          cfg.subchapter !== "all"
            ? `${ch.id}.${cfg.subchapter} ${ch.subchapters[cfg.subchapter] || ""}`
            : cfg.instant
            ? "学习模式 · 即时判分"
            : "章节测验 · 交卷判分";
        closeModal();
        startSession({
          title: ch.title,
          subtitle: subTitle,
          mode: "chapter",
          questions: poolNow,
          durationSec: 0,
          passPct: 70,
          instantFeedback: cfg.instant,
        });
      };
    }

    renderModal();
  }

  function openConfirmSubmitModal(unanswered, flaggedCount) {
    document.getElementById("modal-root").innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal" style="max-width:440px;">
          <div class="modal-header">
            <div class="modal-title">确认交卷？</div>
            <button class="btn btn-sm" id="modal-close">✕</button>
          </div>
          <p style="font-size:14px;color:var(--text-secondary);margin-bottom:16px;">
            ${unanswered > 0 ? `你还有 <strong style="color:var(--danger);">${unanswered} 题未作答</strong>。` : "全部题目均已作答。"}
            ${flaggedCount > 0 ? `共有 <strong style="color:var(--warning);">${flaggedCount} 题标记了待复查</strong>。` : ""}
            交卷后将立即计算得分并生成分章节表现分析报告。
          </p>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button class="btn" id="modal-cancel">继续检查</button>
            <button class="btn btn-primary" id="modal-confirm">确认交卷</button>
          </div>
        </div>
      </div>
    `;
    document.getElementById("modal-close").onclick = closeModal;
    document.getElementById("modal-cancel").onclick = closeModal;
    document.getElementById("modal-bg").onclick = (e) => { if (e.target.id === "modal-bg") closeModal(); };
    document.getElementById("modal-confirm").onclick = () => {
      closeModal();
      finishSession(true);
    };
  }

  function openLeaveQuizModal(targetView) {
    document.getElementById("modal-root").innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal" style="max-width:440px;">
          <div class="modal-header">
            <div class="modal-title">离开当前测验？</div>
            <button class="btn btn-sm" id="modal-close">✕</button>
          </div>
          <p style="font-size:14px;color:var(--text-secondary);margin-bottom:16px;">
            当前测验尚未交卷，直接离开不会生成本次考试报告（学习模式下已作答的题目已自动记录进度）。
          </p>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button class="btn" id="modal-cancel">留下继续</button>
            <button class="btn btn-danger" id="modal-leave">确定离开</button>
          </div>
        </div>
      </div>
    `;
    document.getElementById("modal-close").onclick = closeModal;
    document.getElementById("modal-cancel").onclick = closeModal;
    document.getElementById("modal-bg").onclick = (e) => { if (e.target.id === "modal-bg") closeModal(); };
    document.getElementById("modal-leave").onclick = () => {
      closeModal();
      stopTimer();
      state.quiz = null;
      state.view = targetView;
      render();
    };
  }

  function openBackupModal() {
    document.getElementById("modal-root").innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal" style="max-width:480px;">
          <div class="modal-header">
            <div class="modal-title">学习进度备份与恢复</div>
            <button class="btn btn-sm" id="modal-close">✕</button>
          </div>
          <p style="font-size:13.5px;color:var(--text-secondary);margin-bottom:16px;">
            你的刷题记录、错题本、收藏夹、闪卡掌握进度和模拟考历史均自动保存在本地浏览器。你也可以随时导出 JSON 文件备份，或在其他浏览器中导入恢复。
          </p>
          <div style="display:grid;gap:10px;">
            <button class="btn btn-primary" id="btn-export-json">⬇️ 导出学习进度备份（JSON）</button>
            <label class="btn" style="cursor:pointer;">
              ⬆️ 导入备份文件恢复进度
              <input type="file" id="input-import-json" accept="application/json" style="display:none;" />
            </label>
            <button class="btn btn-danger" id="btn-reset-all" style="margin-top:8px;">🗑️ 清空所有本地学习数据</button>
          </div>
        </div>
      </div>
    `;
    document.getElementById("modal-close").onclick = closeModal;
    document.getElementById("modal-bg").onclick = (e) => { if (e.target.id === "modal-bg") closeModal(); };
    document.getElementById("btn-export-json").onclick = () => {
      const blob = new Blob([JSON.stringify(progress, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `HKSI_Paper1_学习进度_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast("已导出学习进度备份");
    };
    document.getElementById("input-import-json").onchange = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(reader.result);
          if (!parsed || typeof parsed !== "object") throw new Error("invalid");
          progress = {
            answered: parsed.answered || {},
            wrongIds: Array.isArray(parsed.wrongIds) ? parsed.wrongIds : [],
            bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
            flashBookmarks: Array.isArray(parsed.flashBookmarks) ? parsed.flashBookmarks : [],
            examHistory: Array.isArray(parsed.examHistory) ? parsed.examHistory : [],
            flashMastered: Array.isArray(parsed.flashMastered) ? parsed.flashMastered : [],
            theme: parsed.theme || progress.theme,
            langMode: parsed.langMode || "both",
          };
          saveProgress();
          applyTheme();
          closeModal();
          render();
          toast("已成功恢复学习进度！");
        } catch {
          toast("备份文件格式无效");
        }
      };
      reader.readAsText(file);
    };
    document.getElementById("btn-reset-all").onclick = () => {
      if (confirm("确定要清空所有刷题进度、错题本和模拟考记录吗？此操作不可撤销。")) {
        localStorage.removeItem(STORAGE_KEY);
        progress = loadProgress();
        applyTheme();
        closeModal();
        render();
        toast("已清空本地学习数据");
      }
    };
  }

  // =========================================================================
  // Master Render & Event Wiring
  // =========================================================================
  function render() {
    renderSidebar();
    const main = document.getElementById("main-content");
    switch (state.view) {
      case "dashboard": main.innerHTML = renderDashboard(); break;
      case "chapters": main.innerHTML = renderChapters(); break;
      case "mock": main.innerHTML = renderMockView(); break;
      case "flashcards": main.innerHTML = renderFlashcards(); break;
      case "wrong": main.innerHTML = renderWrongBook(); break;
      case "bookmarks": main.innerHTML = renderBookmarks(); break;
      case "history": main.innerHTML = renderHistory(); break;
      case "search": main.innerHTML = renderSearch(); break;
      case "quiz": main.innerHTML = renderQuizRunner(); break;
      case "report": main.innerHTML = renderReport(); break;
    }
    bindViewEvents();
  }

  function bindViewEvents() {
    const main = document.getElementById("main-content");

    // Shared buttons
    main.querySelectorAll("[data-open-ch]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        openChapterConfigModal(Number(el.getAttribute("data-open-ch")));
      });
    });

    main.querySelectorAll("[data-quick-wrong]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const chId = Number(el.getAttribute("data-quick-wrong"));
        const qs = progress.wrongIds.map((id) => QMAP.get(id)).filter((q) => q && q.chapter === chId);
        startSession({
          title: `第 ${chId} 章错题专攻`,
          subtitle: `${CHMAP.get(chId).shortTitle} · 即时判分`,
          mode: "wrong",
          questions: shuffle(qs),
          instantFeedback: true,
        });
      });
    });

    main.querySelectorAll("[data-bm]").forEach((el) => {
      el.addEventListener("click", () => {
        const qid = el.getAttribute("data-bm");
        toggleBookmark(qid);
        if (state.view === "bookmarks") render();
        else renderAnchoredToCard(qid);
      });
    });

    main.querySelectorAll("[data-fc-bm]").forEach((el) => {
      el.addEventListener("click", () => {
        const fcId = el.getAttribute("data-fc-bm");
        toggleFlashBookmark(fcId);
        render();
      });
    });

    main.querySelectorAll("[data-bmtab]").forEach((btn) => {
      btn.onclick = () => {
        state.bookmarkTab = btn.getAttribute("data-bmtab");
        render();
      };
    });

    main.querySelectorAll("[data-rm-wrong]").forEach((el) => {
      el.addEventListener("click", () => {
        removeFromWrong(el.getAttribute("data-rm-wrong"));
        render();
      });
    });

    // Scroll-to-top buttons inside fixed bottom docks
    main.querySelectorAll("[data-scroll-top]").forEach((btn) => {
      btn.onclick = () => window.scrollTo({ top: 0, behavior: "smooth" });
    });

    // Helper: keep the currently viewed question card anchored at the exact same vertical viewport position across re-renders
    function renderAnchoredToCard(targetQid) {
      let anchorId = targetQid || null;
      let oldTop = null;
      if (anchorId) {
        const el = main.querySelector(`[data-review-qid="${anchorId}"]`);
        if (el) oldTop = el.getBoundingClientRect().top;
      } else {
        const cards = Array.from(main.querySelectorAll("[data-review-qid]"));
        const visible = cards.find((c) => c.getBoundingClientRect().bottom > 80) || cards[0];
        if (visible) {
          anchorId = visible.getAttribute("data-review-qid");
          oldTop = visible.getBoundingClientRect().top;
        }
      }
      render();
      if (anchorId && oldTop !== null) {
        const nextEl = main.querySelector(`[data-review-qid="${anchorId}"]`);
        if (nextEl) {
          const delta = nextEl.getBoundingClientRect().top - oldTop;
          if (Math.abs(delta) > 0.5) window.scrollBy(0, delta);
        }
      }
    }

    // Global Hide/Show Answers toggle & per-card self-test handlers (Wrong Book, Bookmarks, Search, Report)
    main.querySelectorAll("[data-toggle-list-hide]").forEach((btn) => {
      btn.onclick = () => {
        state.listHideAnswers = !state.listHideAnswers;
        state.listRevealed.clear();
        state.listSelfChoices = {};
        toast(state.listHideAnswers ? "已隐藏答案与标记，可直接点击选项自测" : "已恢复显示全部答案与标记");
        renderAnchoredToCard(null);
      };
    });

    main.querySelectorAll("[data-list-reveal]").forEach((btn) => {
      btn.onclick = () => {
        const qid = btn.getAttribute("data-list-reveal");
        state.listRevealed.add(qid);
        renderAnchoredToCard(qid);
      };
    });

    main.querySelectorAll("[data-list-rehide]").forEach((btn) => {
      btn.onclick = () => {
        const qid = btn.getAttribute("data-list-rehide");
        state.listRevealed.delete(qid);
        delete state.listSelfChoices[qid];
        renderAnchoredToCard(qid);
      };
    });

    main.querySelectorAll("[data-list-choose]").forEach((optEl) => {
      optEl.onclick = () => {
        const [qid, letter] = optEl.getAttribute("data-list-choose").split(":");
        const q = QMAP.get(qid);
        if (!q) return;
        state.listSelfChoices[qid] = letter;
        state.listRevealed.add(qid);
        recordAnswer(qid, letter, letter === q.answer);
        renderAnchoredToCard(qid);
      };
    });

    main.querySelectorAll("[data-view-report]").forEach((el) => {
      el.addEventListener("click", () => {
        const id = el.getAttribute("data-view-report");
        const rep = progress.examHistory.find((h) => h.id === id);
        if (rep) {
          state.report = rep;
          state.reviewFilter = "all";
          state.view = "report";
          render();
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
      });
    });

    // Dashboard actions
    const dashMock = document.getElementById("dash-start-mock");
    if (dashMock) {
      dashMock.onclick = () => {
        startSession({
          title: "HKSI Paper 1 全真随机模拟考试（60 题）",
          subtitle: "按官方 9 章考纲权重分层抽题 · 限时 90 分钟 · 70% 合格",
          mode: "exam",
          questions: buildWeightedMockQuestions(60, "balanced"),
          durationSec: 90 * 60,
          passPct: 70,
          instantFeedback: false,
        });
      };
    }
    const dashV35 = document.getElementById("dash-start-v35");
    if (dashV35) {
      dashV35.onclick = () => launchPaper("v35_updates_2026", "study");
    }
    const dashOfficial = document.getElementById("dash-start-official");
    if (dashOfficial) {
      dashOfficial.onclick = () => launchPaper("official_mock_2023", "exam");
    }
    const dashWrong = document.getElementById("dash-go-wrong");
    if (dashWrong) dashWrong.onclick = () => navigateTo("wrong");
    const dashCh = document.getElementById("dash-go-chapters");
    if (dashCh) dashCh.onclick = () => navigateTo("chapters");
    const dashHist = document.getElementById("dash-go-history");
    if (dashHist) dashHist.onclick = () => navigateTo("history");

    // Chapters actions
    const gotoFlash = document.getElementById("btn-goto-flash");
    if (gotoFlash) gotoFlash.onclick = () => navigateTo("flashcards");

    // Mock view actions
    const launchSmart = document.getElementById("btn-launch-smart-mock");
    if (launchSmart) {
      launchSmart.onclick = () => {
        const [cnt, mins] = document.getElementById("mock-spec").value.split(":").map(Number);
        const strat = document.getElementById("mock-strategy").value;
        const excludeOutdated = document.getElementById("mock-exclude-outdated")?.checked ?? true;
        const stratLabel = strat === "smart" ? "智能查漏补缺" : strat === "explained" ? "精选带解析题" : "全库均衡抽题";
        startSession({
          title: `HKSI Paper 1 智能仿真模拟考（${cnt} 题）`,
          subtitle: `${stratLabel} · 按 3.5 版 9 章官方比重配比 · 限时 ${mins} 分钟`,
          mode: "exam",
          questions: buildWeightedMockQuestions(cnt, strat, excludeOutdated),
          durationSec: mins * 60,
          passPct: 70,
          instantFeedback: false,
        });
      };
    }
    const launchSmartStudy = document.getElementById("btn-launch-smart-study");
    if (launchSmartStudy) {
      launchSmartStudy.onclick = () => {
        const [cnt] = document.getElementById("mock-spec").value.split(":").map(Number);
        const strat = document.getElementById("mock-strategy").value;
        const excludeOutdated = document.getElementById("mock-exclude-outdated")?.checked ?? true;
        startSession({
          title: `HKSI Paper 1 综合练习卷（${cnt} 题）`,
          subtitle: "学习模式 · 3.5 版官方比重 · 选完即时判分与解析",
          mode: "chapter",
          questions: buildWeightedMockQuestions(cnt, strat, excludeOutdated),
          durationSec: 0,
          passPct: 70,
          instantFeedback: true,
        });
      };
    }
    main.querySelectorAll("[data-paper-exam]").forEach((btn) => {
      btn.onclick = () => launchPaper(btn.getAttribute("data-paper-exam"), "exam");
    });
    main.querySelectorAll("[data-paper-study]").forEach((btn) => {
      btn.onclick = () => launchPaper(btn.getAttribute("data-paper-study"), "study");
    });

    // Flashcards actions
    const fcCh = document.getElementById("fc-ch-filter");
    if (fcCh) {
      fcCh.onchange = () => {
        state.flashChapterFilter = fcCh.value;
        state.flashIndex = 0;
        state.flashFlipped = false;
        render();
      };
    }
    const fcUnm = document.getElementById("fc-unmastered");
    if (fcUnm) {
      fcUnm.onchange = () => {
        state.flashOnlyUnmastered = fcUnm.checked;
        state.flashIndex = 0;
        state.flashFlipped = false;
        render();
      };
    }
    const fcReset = document.getElementById("fc-reset-mastered");
    if (fcReset) {
      fcReset.onclick = () => {
        progress.flashMastered = [];
        saveProgress();
        render();
        toast("已重置闪卡掌握状态");
      };
    }
    const fcQClick = document.getElementById("fc-q-click");
    if (fcQClick) fcQClick.onclick = () => { state.flashFlipped = !state.flashFlipped; render(); };
    const fcPromptClick = document.getElementById("fc-prompt-click");
    if (fcPromptClick) fcPromptClick.onclick = () => { state.flashFlipped = true; render(); };
    const fcFlip = document.getElementById("fc-flip");
    if (fcFlip) fcFlip.onclick = () => { state.flashFlipped = !state.flashFlipped; render(); };
    const fcPrev = document.getElementById("fc-prev");
    if (fcPrev) fcPrev.onclick = () => { state.flashIndex = Math.max(0, state.flashIndex - 1); state.flashFlipped = false; render(); if (window.scrollY > 120) window.scrollTo({ top: 0 }); };
    const fcNext = document.getElementById("fc-next");
    if (fcNext) fcNext.onclick = () => { state.flashIndex++; state.flashFlipped = false; render(); if (window.scrollY > 120) window.scrollTo({ top: 0 }); };
    const fcBm = document.getElementById("fc-bm");
    if (fcBm) {
      fcBm.onclick = (e) => {
        e.stopPropagation();
        const cards = getActiveFlashcards();
        const cur = cards[state.flashIndex];
        if (!cur) return;
        toggleFlashBookmark(cur.id);
        render();
      };
    }
    const fcToggle = document.getElementById("fc-toggle-master");
    if (fcToggle) {
      fcToggle.onclick = () => {
        const cards = getActiveFlashcards();
        const cur = cards[state.flashIndex];
        if (!cur) return;
        const i = progress.flashMastered.indexOf(cur.id);
        if (i >= 0) progress.flashMastered.splice(i, 1);
        else progress.flashMastered.push(cur.id);
        saveProgress();
        render();
      };
    }

    // Wrong book actions
    const wrongChSel = document.getElementById("wrong-ch-select");
    if (wrongChSel) {
      wrongChSel.onchange = () => {
        state.wrongChapterFilter = wrongChSel.value;
        render();
      };
    }
    const launchWrongPractice = () => {
      let qs = progress.wrongIds.map((id) => QMAP.get(id)).filter(Boolean);
      if (state.wrongChapterFilter !== "all") {
        qs = qs.filter((q) => q.chapter === Number(state.wrongChapterFilter));
      }
      startSession({
        title: "错题本专项重练",
        subtitle: "即时判分 · 答对后可一键移出错题本",
        mode: "wrong",
        questions: shuffle(qs),
        instantFeedback: true,
      });
    };
    const wrongPrac = document.getElementById("wrong-practice-all");
    if (wrongPrac) wrongPrac.onclick = launchWrongPractice;
    main.querySelectorAll("[data-wrong-practice-trigger]").forEach((el) => { el.onclick = launchWrongPractice; });
    const wrongClear = document.getElementById("wrong-clear-all");
    if (wrongClear) {
      wrongClear.onclick = () => {
        if (confirm("确定清空错题本吗？")) {
          progress.wrongIds = [];
          saveProgress();
          render();
          toast("已清空错题本");
        }
      };
    }

    // Bookmarks actions
    const launchBmPractice = () => {
      const qs = progress.bookmarks.map((id) => QMAP.get(id)).filter(Boolean);
      startSession({
        title: "收藏夹专项练习",
        subtitle: "即时判分模式",
        mode: "bookmark",
        questions: qs,
        instantFeedback: true,
      });
    };
    const bmPrac = document.getElementById("bm-practice-all");
    if (bmPrac) bmPrac.onclick = launchBmPractice;
    main.querySelectorAll("[data-bm-practice-trigger]").forEach((el) => { el.onclick = launchBmPractice; });
    const goReviewFc = () => {
      state.flashChapterFilter = "bookmarked";
      state.flashOnlyUnmastered = false;
      state.flashIndex = 0;
      state.flashFlipped = false;
      navigateTo("flashcards");
    };
    const bmReviewFc = document.getElementById("bm-review-fc");
    if (bmReviewFc) bmReviewFc.onclick = goReviewFc;
    const bmReviewFcDock = document.getElementById("bm-review-fc-dock");
    if (bmReviewFcDock) bmReviewFcDock.onclick = goReviewFc;

    // History actions
    const clearHist = document.getElementById("btn-clear-history");
    if (clearHist) {
      clearHist.onclick = () => {
        if (confirm("确定清空所有模拟考历史记录吗？")) {
          progress.examHistory = [];
          saveProgress();
          render();
        }
      };
    }
    const histGoMock = document.getElementById("hist-go-mock");
    if (histGoMock) histGoMock.onclick = () => navigateTo("mock");

    // Search actions
    const searchInput = document.getElementById("search-input");
    if (searchInput) {
      searchInput.oninput = () => {
        state.searchQuery = searchInput.value;
        state.searchPage = 1;
        // Keep focus cleanly
        const pos = searchInput.selectionStart;
        render();
        const fresh = document.getElementById("search-input");
        if (fresh) {
          fresh.focus();
          fresh.setSelectionRange(pos, pos);
        }
      };
    }
    const searchCh = document.getElementById("search-ch");
    if (searchCh) searchCh.onchange = () => { state.searchChapter = searchCh.value; state.searchPage = 1; render(); };
    const searchSrc = document.getElementById("search-src");
    if (searchSrc) searchSrc.onchange = () => { state.searchSource = searchSrc.value; state.searchPage = 1; render(); };
    const searchPrev = document.getElementById("search-prev");
    if (searchPrev) searchPrev.onclick = () => { state.searchPage--; render(); window.scrollTo({ top: 0, behavior: "smooth" }); };
    const searchNext = document.getElementById("search-next");
    if (searchNext) searchNext.onclick = () => { state.searchPage++; render(); window.scrollTo({ top: 0, behavior: "smooth" }); };
    const searchQuiz = document.getElementById("search-start-quiz");
    if (searchQuiz) {
      searchQuiz.onclick = () => {
        const kw = normZh(state.searchQuery.trim());
        const qs = DATA.questions.filter((q) => {
          if (state.searchChapter !== "all" && q.chapter !== Number(state.searchChapter)) return false;
          if (state.searchSource === "explained" && (!q.explanation || q.explanation.length < 5)) return false;
          if (state.searchSource === "official" && q.source !== "official_mock" && q.source !== "official_past") return false;
          if (state.searchSource === "chapter_bank" && q.source !== "chapter_bank") return false;
          if (!kw) return true;
          return normZh(q.stem + " " + Object.values(q.options).join(" ") + " " + (q.explanation || "")).includes(kw);
        });
        startSession({
          title: `关键词专题练习${state.searchQuery ? `：「${state.searchQuery}」` : ""}`,
          subtitle: `共 ${qs.length} 题 · 即时判分模式`,
          mode: "chapter",
          questions: qs,
          instantFeedback: true,
        });
      };
    }

    // Quiz Runner actions
    if (state.view === "quiz" && state.quiz) {
      const qz = state.quiz;
      const q = qz.questions[qz.index];

      const exitBtn = document.getElementById("quiz-exit");
      if (exitBtn) exitBtn.onclick = () => openLeaveQuizModal(qz.mode === "exam" ? "mock" : "chapters");

      const toggleMaskBtn = document.getElementById("quiz-toggle-mask");
      if (toggleMaskBtn) toggleMaskBtn.onclick = () => toggleQuizMask();

      const toggleMaskDock = document.getElementById("quiz-toggle-mask-dock");
      if (toggleMaskDock) toggleMaskDock.onclick = () => toggleQuizMask();

      const unmaskInline = document.getElementById("quiz-unmask-inline");
      if (unmaskInline) unmaskInline.onclick = () => toggleQuizMask();

      const clearRetest = document.getElementById("quiz-clear-retest");
      if (clearRetest) {
        clearRetest.onclick = () => {
          qz.retestAnswers = {};
          toast("已清空重测勾选，可继续盲刷");
          render();
        };
      }

      const resetSessionBtn = document.getElementById("quiz-reset-session");
      if (resetSessionBtn) {
        resetSessionBtn.onclick = () => {
          if (confirm("确定清空本轮全部已选答案和标记，重新刷这一套题吗？")) {
            qz.answers = {};
            qz.flagged = new Set();
            qz.struck = {};
            qz.retestAnswers = {};
            qz.index = 0;
            toast("已重置本轮作答，开始重新练习");
            render();
          }
        };
      }

      const redoOneBtn = document.getElementById("quiz-redo-one");
      if (redoOneBtn) {
        redoOneBtn.onclick = () => {
          if (qz.hideHints) {
            delete qz.retestAnswers[q.id];
          } else {
            delete qz.answers[q.id];
          }
          toast("已清除本题作答与提示，可重新作答");
          render();
        };
      }

      const pauseBtn = document.getElementById("quiz-pause");
      if (pauseBtn) pauseBtn.onclick = () => { qz.paused = !qz.paused; render(); };

      const resumeBig = document.getElementById("quiz-resume-big");
      if (resumeBig) resumeBig.onclick = () => { qz.paused = false; render(); };

      const submitBtn = document.getElementById("quiz-submit");
      if (submitBtn) submitBtn.onclick = () => finishSession(false);

      const finishLast = document.getElementById("quiz-finish-last");
      if (finishLast) finishLast.onclick = () => finishSession(false);

      const flagBtn = document.getElementById("quiz-flag");
      if (flagBtn) {
        flagBtn.onclick = () => {
          if (qz.flagged.has(q.id)) qz.flagged.delete(q.id);
          else qz.flagged.add(q.id);
          render();
        };
      }

      const bmBtn = document.getElementById("quiz-bm");
      if (bmBtn) bmBtn.onclick = () => { toggleBookmark(q.id); render(); };

      const prevBtn = document.getElementById("quiz-prev");
      if (prevBtn) prevBtn.onclick = () => { if (qz.index > 0) { qz.index--; render(); if (window.scrollY > 120) window.scrollTo({ top: 0 }); } };

      const nextBtn = document.getElementById("quiz-next");
      if (nextBtn) nextBtn.onclick = () => { if (qz.index < qz.questions.length - 1) { qz.index++; render(); if (window.scrollY > 120) window.scrollTo({ top: 0 }); } };

      const masterWrong = document.getElementById("quiz-master-wrong");
      if (masterWrong) {
        masterWrong.onclick = () => {
          removeFromWrong(q.id);
          render();
        };
      }

      main.querySelectorAll("[data-choose]").forEach((optEl) => {
        optEl.onclick = (e) => {
          if (e.target.closest("[data-strike]")) return;
          const isMasked = Boolean(qz.hideHints);
          const already = isMasked ? qz.retestAnswers[q.id] : qz.answers[q.id];
          if ((qz.instantFeedback || isMasked) && already) return;
          const letter = optEl.getAttribute("data-choose");
          selectOption(letter);
        };
      });

      main.querySelectorAll("[data-strike]").forEach((sBtn) => {
        sBtn.onclick = (e) => {
          e.stopPropagation();
          const L = sBtn.getAttribute("data-strike");
          if (!qz.struck[q.id]) qz.struck[q.id] = new Set();
          if (qz.struck[q.id].has(L)) qz.struck[q.id].delete(L);
          else qz.struck[q.id].add(L);
          render();
        };
      });

      main.querySelectorAll("[data-jump]").forEach((dot) => {
        dot.onclick = () => {
          qz.index = Number(dot.getAttribute("data-jump"));
          render();
        };
      });

      main.querySelectorAll("[data-navfilter]").forEach((chip) => {
        chip.onclick = () => {
          state.navFilter = chip.getAttribute("data-navfilter");
          render();
        };
      });
    }

    // Report actions
    if (state.view === "report" && state.report) {
      const r = state.report;
      main.querySelectorAll("[data-revfilter]").forEach((btn) => {
        btn.onclick = () => {
          state.reviewFilter = btn.getAttribute("data-revfilter");
          render();
        };
      });
      const retryWrong = document.getElementById("report-retry-wrong");
      if (retryWrong) {
        retryWrong.onclick = () => {
          const qs = r.items.filter((it) => !it.correct).map((it) => QMAP.get(it.qid)).filter(Boolean);
          startSession({
            title: `错题重练：${r.title}`,
            subtitle: `共 ${qs.length} 题 · 即时判分模式`,
            mode: "wrong",
            questions: qs,
            instantFeedback: true,
          });
        };
      }
      const newMock = document.getElementById("report-new-mock");
      if (newMock) newMock.onclick = () => navigateTo("mock");
      const backHome = document.getElementById("report-back-home");
      if (backHome) backHome.onclick = () => navigateTo("dashboard");
    }
  }

  function getActiveFlashcards() {
    let cards = DATA.flashcards.slice();
    if (state.flashChapterFilter === "v35") {
      cards = cards.filter((c) => c.id.startsWith("FC-V35-"));
    } else if (state.flashChapterFilter === "bookmarked") {
      cards = cards.filter((c) => progress.flashBookmarks.includes(c.id));
    } else if (state.flashChapterFilter !== "all") {
      cards = cards.filter((c) => c.chapter === Number(state.flashChapterFilter));
    }
    if (state.flashOnlyUnmastered) {
      cards = cards.filter((c) => !progress.flashMastered.includes(c.id));
    }
    return cards;
  }

  function launchPaper(paperId, runMode) {
    const p = DATA.papers.find((x) => x.id === paperId);
    if (!p) return;
    const qs = p.questionIds.map((id) => QMAP.get(id)).filter(Boolean);
    const isExam = runMode === "exam";
    startSession({
      title: p.title,
      subtitle: isExam ? `全真限时模考 · ${p.durationMin} 分钟 · ${p.passRate}% 合格` : "学习模式 · 逐题即时判分与解析",
      mode: isExam ? "exam" : "chapter",
      paperId: p.id,
      questions: qs,
      durationSec: isExam ? p.durationMin * 60 : 0,
      passPct: p.passRate,
      instantFeedback: !isExam,
    });
  }

  function toggleQuizMask() {
    const qz = state.quiz;
    if (!qz) return;
    qz.hideHints = !qz.hideHints;
    if (qz.hideHints) {
      qz.retestAnswers = {};
      if (state.navFilter === "flagged") state.navFilter = "all";
      toast("已暂时隐藏勾选标记和答案提示，可直接重练（原记录已保留）");
    } else {
      toast("已恢复原本的勾选标记与答案提示");
    }
    render();
  }

  function selectOption(letter) {
    const qz = state.quiz;
    if (!qz || qz.paused) return;
    const q = qz.questions[qz.index];
    if (qz.hideHints) {
      if (qz.retestAnswers[q.id]) return;
      qz.retestAnswers[q.id] = letter;
      recordAnswer(q.id, letter, letter === q.answer);
      render();
      return;
    }
    if (qz.instantFeedback && qz.answers[q.id]) return;
    qz.answers[q.id] = letter;
    if (qz.instantFeedback) {
      recordAnswer(q.id, letter, letter === q.answer);
    }
    render();
  }

  // Global Keyboard Shortcuts
  document.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT") return;
    if (document.getElementById("modal-root").innerHTML.trim()) {
      if (e.key === "Escape") closeModal();
      return;
    }

    if (state.view === "quiz" && state.quiz && !state.quiz.paused) {
      const k = e.key.toUpperCase();
      if (["A", "B", "C", "D"].includes(k)) {
        selectOption(k);
      } else if (["1", "2", "3", "4"].includes(e.key)) {
        selectOption(["A", "B", "C", "D"][Number(e.key) - 1]);
      } else if (e.key === "ArrowLeft") {
        if (state.quiz.index > 0) { state.quiz.index--; render(); }
      } else if (e.key === "ArrowRight" || e.key === "Enter") {
        if (state.quiz.index < state.quiz.questions.length - 1) {
          state.quiz.index++;
          render();
        }
      } else if (k === "F" && !state.quiz.hideHints) {
        const q = state.quiz.questions[state.quiz.index];
        if (state.quiz.flagged.has(q.id)) state.quiz.flagged.delete(q.id);
        else state.quiz.flagged.add(q.id);
        render();
      } else if (k === "S") {
        const q = state.quiz.questions[state.quiz.index];
        toggleBookmark(q.id);
        render();
      } else if (k === "H") {
        toggleQuizMask();
      }
    } else if (state.view === "flashcards") {
      const cards = getActiveFlashcards();
      if (!cards.length) return;
      if (e.code === "Space") {
        e.preventDefault();
        state.flashFlipped = !state.flashFlipped;
        render();
      } else if (e.key === "ArrowLeft") {
        state.flashIndex = Math.max(0, state.flashIndex - 1);
        state.flashFlipped = false;
        render();
      } else if (e.key === "ArrowRight") {
        state.flashIndex = Math.min(cards.length - 1, state.flashIndex + 1);
        state.flashFlipped = false;
        render();
      } else if (e.key.toUpperCase() === "M") {
        const cur = cards[state.flashIndex];
        const i = progress.flashMastered.indexOf(cur.id);
        if (i >= 0) progress.flashMastered.splice(i, 1);
        else progress.flashMastered.push(cur.id);
        saveProgress();
        render();
      } else if (e.key.toUpperCase() === "S" || e.key.toUpperCase() === "B") {
        const cur = cards[state.flashIndex];
        if (cur) {
          toggleFlashBookmark(cur.id);
          render();
        }
      }
    }
  });

  // Boot
  document.getElementById("btn-theme").onclick = toggleTheme;
  document.getElementById("btn-theme-mobile").onclick = toggleTheme;
  document.getElementById("btn-backup").onclick = openBackupModal;
  document.getElementById("btn-menu").onclick = () => {
    document.getElementById("sidebar").classList.toggle("open");
  };

  applyTheme();
  render();
})();
