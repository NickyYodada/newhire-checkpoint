/* app.js — 你的應用程式邏輯（擴充區，可自由修改；靜態畫面結構寫在 index.html 的 #appRoot 內）
 *
 * 契約：window.App = { mount(root, ctx) }，只透過 ctx 取得資料與使用者。
 */
(function () {
  'use strict';

  var COL_HIRES = 'hires';
  var COL_TASKS = 'tasks';
  var COL_REVIEWS = 'reviews';
  var COL_TEMPLATES = 'templates';
  var UI_PREF_HIRE = 'mws:newhire-checkpoint-app:ui:selectedHire';

  var EVAL_META = {
    on_track: { labelZh: '符合預期 (On Track)', labelEn: 'On Track', badge: 'badge-success', icon: 'fa-circle-check' },
    ahead: { labelZh: '進度超前 (Ahead)', labelEn: 'Ahead', badge: 'badge-info', icon: 'fa-rocket' },
    attention: { labelZh: '需加強關注 (Needs Attention)', labelEn: 'Needs Attention', badge: 'badge-warning', icon: 'fa-triangle-exclamation' },
    behind: { labelZh: '進度落後 (Behind)', labelEn: 'Behind', badge: 'badge-error', icon: 'fa-circle-exclamation' }
  };

  var TASK_STATUS_META = {
    pending: { label: '⏳ Pending', badge: 'badge-warning badge-soft', next: 'carry_over', isDone: false },
    carry_over: { label: '🔄 Carry Over', badge: 'badge-info badge-soft', next: 'completed', isDone: false },
    completed: { label: '✅ Completed', badge: 'badge-success badge-soft', next: 'pending', isDone: true },
    final_eval: { label: '🏁 Final Evaluation', badge: 'badge-primary badge-soft', next: 'completed', isDone: false },
    todo: { label: '⏳ Pending', badge: 'badge-warning badge-soft', next: 'carry_over', isDone: false },
    in_progress: { label: '🔄 Carry Over', badge: 'badge-info badge-soft', next: 'completed', isDone: false },
    done: { label: '✅ Completed', badge: 'badge-success badge-soft', next: 'pending', isDone: true }
  };

  function h(tag, props) {
    var e = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === 'text') e.textContent = props[k];
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), props[k]);
      else if (props[k] != null) e.setAttribute(k, props[k]);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c != null) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return e;
  }

  function safeUrl(raw) {
    if (!raw) return null;
    try {
      var u = new URL(String(raw).trim());
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
    } catch (_) {}
    return null;
  }

  function formatIsoDate(d) {
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function parseIsoDate(dateStr) {
    if (!dateStr) return null;
    var parts = String(dateStr).split('-');
    if (parts.length !== 3) return null;
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    return isNaN(d.getTime()) ? null : d;
  }

  // 若落在週末，自動順延至下一個週一（工作日）
  function ensureWorkday(d) {
    var copy = new Date(d.getTime());
    var dow = copy.getDay();
    if (dow === 6) copy.setDate(copy.getDate() + 2);
    else if (dow === 0) copy.setDate(copy.getDate() + 1);
    return copy;
  }

  // 從起始日往後推 N 個工作日（自動跳過週六、週日）
  function addWorkdays(startDate, workdaysToAdd) {
    var d = ensureWorkday(startDate);
    var remaining = Math.max(0, Number(workdaysToAdd) || 0);
    while (remaining > 0) {
      d.setDate(d.getDate() + 1);
      var dow = d.getDay();
      if (dow !== 0 && dow !== 6) {
        remaining--;
      }
    }
    return d;
  }

  // 輸入開始日期後，自動計算滿 5 個工作日的結束日期（例如週一 11/30 → 週五 12/04）
  function calcDefaultWorkEndDate(startDateStr) {
    var d = parseIsoDate(startDateStr);
    if (!d) return '';
    return formatIsoDate(addWorkdays(d, 4));
  }

  function calcWeekRangeFromHireStart(hireStartDate, weekOrder) {
    var d = parseIsoDate(hireStartDate);
    if (!d) return { startDate: '', endDate: '' };
    var idx = Math.max(0, (Number(weekOrder) || 1) - 1);
    var weekStart = addWorkdays(d, idx * 5);
    var weekEnd = addWorkdays(weekStart, 4);
    return { startDate: formatIsoDate(weekStart), endDate: formatIsoDate(weekEnd) };
  }

  window.App = {
    mount: function (root, ctx) {
      var $ = function (id) { return root.querySelector('#' + id); };
      var sync = ctx.Sync;
      var i18n = ctx.I18n || { lang: 'zh', t: function (z) { return z; }, onChange: function () {} };
      var canWrite = !!ctx.canWrite;
      var curSyncStatus = 'loading';

      function getStatusLabel(s) {
        var map = {
          loading: i18n.t('載入中…', 'Loading…'),
          live: i18n.t('已同步', 'Synced'),
          offline: i18n.t('離線，重連中…', 'Offline, reconnecting…'),
          denied: i18n.t('無讀取權限', 'Permission denied'),
          auth: i18n.t('登入已失效', 'Session expired')
        };
        return map[s] || s;
      }

      var hiresMap = {};
      var tasksMap = {};
      var reviewsMap = {};
      var templatesMap = {};

      var selectedHireId = '';
      try {
        selectedHireId = localStorage.getItem(UI_PREF_HIRE) || '';
      } catch (_) {}

      // selectedFilter: 'all' 或數字週次/階段 (1..N)
      var selectedFilter = 'all';
      var selectedReviewWeek = 1;
      var editingHireId = null;
      var editingTaskId = null;
      var isEditingReview = false;

      var statusEl = $('statusText');
      var errEl = $('errBox');
      var refreshBtn = $('refreshBtn');
      var addHireBtn = $('addHireBtn');
      var hireSelect = $('hireSelect');
      var hireTplSelect = $('hireTplSelect');
      var hireActions = $('hireActions');
      var applyTemplateBtn = $('applyTemplateBtn');
      var manageTemplateBtn = $('manageTemplateBtn');
      var editHireBtn = $('editHireBtn');
      var deleteHireBtn = $('deleteHireBtn');
      var hireSummary = $('hireSummary');
      var emptyHireState = $('emptyHireState');
      var workspace = $('workspace');

      var infoHireName = $('infoHireName');
      var infoHireRole = $('infoHireRole');
      var infoMentor = $('infoMentor');
      var infoStartDate = $('infoStartDate');
      var infoTaskRate = $('infoTaskRate');
      var infoTaskCount = $('infoTaskCount');
      var infoLatestEval = $('infoLatestEval');
      var infoLatestWeek = $('infoLatestWeek');

      var weekTabs = $('weekTabs');
      var quickAddCycleBtn = $('quickAddCycleBtn');
      var deleteCycleBtn = $('deleteCycleBtn');
      var autoDateBtn = $('autoDateBtn');
      var addTaskBtn = $('addTaskBtn');
      var weekTaskTitle = $('weekTaskTitle');
      var weekProgressBadge = $('weekProgressBadge');
      var copyTableBtn = $('copyTableBtn');
      var copyTableBtnLabel = $('copyTableBtnLabel');
      var exportPptBtn = $('exportPptBtn');
      var exportPptBtnLabel = $('exportPptBtnLabel');
      var emptyTaskState = $('emptyTaskState');
      var tableWrap = $('tableWrap');
      var taskTableBody = $('taskTableBody');

      var weekReviewTitle = $('weekReviewTitle');
      var reviewStageSelect = $('reviewStageSelect');
      var reviewCurrentBadge = $('reviewCurrentBadge');
      var editReviewBtn = $('editReviewBtn');
      var reviewDisplay = $('reviewDisplay');
      var reviewForm = $('reviewForm');
      var reviewStatusInput = $('reviewStatusInput');
      var reviewMentorInput = $('reviewMentorInput');
      var reviewCommentInput = $('reviewCommentInput');
      var reviewSummaryInput = $('reviewSummaryInput');
      var cancelReviewBtn = $('cancelReviewBtn');

      var hireModal = $('hireModal');
      var hireModalTitle = $('hireModalTitle');
      var hireForm = $('hireForm');
      var hireNameInput = $('hireNameInput');
      var hireMentorInput = $('hireMentorInput');
      var hireRoleInput = $('hireRoleInput');
      var hireDateInput = $('hireDateInput');
      var hireSeedWrap = $('hireSeedWrap');
      var hireSeedCheckbox = $('hireSeedCheckbox');
      var hireModalTplSelect = $('hireModalTplSelect');
      var hireModalCancel = $('hireModalCancel');

      var taskModal = $('taskModal');
      var taskModalTitle = $('taskModalTitle');
      var taskForm = $('taskForm');
      var taskWeekInput = $('taskWeekInput');
      var taskTimelineInput = $('taskTimelineInput');
      var taskStartDateInput = $('taskStartDateInput');
      var taskEndDateInput = $('taskEndDateInput');
      var taskStatusInput = $('taskStatusInput');
      var taskTitleInput = $('taskTitleInput');
      var taskTopicsInput = $('taskTopicsInput');
      var taskResourceTextInput = $('taskResourceTextInput');
      var taskResourceInput = $('taskResourceInput');
      var taskNoteInput = $('taskNoteInput');
      var taskModalCancel = $('taskModalCancel');

      var tplListModal = $('tplListModal');
      var tplSetSelect = $('tplSetSelect');
      var deleteTplSetBtn = $('deleteTplSetBtn');
      var newTplSetNameInput = $('newTplSetNameInput');
      var createTplSetBtn = $('createTplSetBtn');
      var saveCurrentAsTplBtn = $('saveCurrentAsTplBtn');
      var addTplItemBtn = $('addTplItemBtn');
      var tplTableBody = $('tplTableBody');
      var tplItemForm = $('tplItemForm');
      var tplFormTitle = $('tplFormTitle');
      var tplWeekInput = $('tplWeekInput');
      var tplTimelineInput = $('tplTimelineInput');
      var tplStatusInput = $('tplStatusInput');
      var tplPhaseInput = $('tplPhaseInput');
      var tplTopicsInput = $('tplTopicsInput');
      var tplResourcesInput = $('tplResourcesInput');
      var tplResourceUrlInput = $('tplResourceUrlInput');
      var tplRemarksInput = $('tplRemarksInput');
      var tplFormCancelBtn = $('tplFormCancelBtn');
      var tplListCloseBtn = $('tplListCloseBtn');
      var editingTplId = null;
      var activeTplSetName = 'Teams';
      var customTplSetNames = ['Teams'];
      var draggingTaskIdx = null;
      var draggingTplIdx = null;

      // 動態載入鎖定版本的 PptxGenJS@3.12.0 CDN 套件
      var pptxLibPromise = null;
      function loadPptxGenLib() {
        if (window.PptxGenJS) return Promise.resolve(window.PptxGenJS);
        if (pptxLibPromise) return pptxLibPromise;
        pptxLibPromise = new Promise(function (resolve, reject) {
          var s = document.createElement('script');
          s.src = 'https://cdn.jsdelivr.net/npm/pptxgenjs@3.12.0/dist/pptxgen.bundle.js';
          s.onload = function () {
            if (window.PptxGenJS) resolve(window.PptxGenJS);
            else reject(new Error('PptxGenJS 載入失敗'));
          };
          s.onerror = function () {
            pptxLibPromise = null;
            reject(new Error(i18n.t('無法從 CDN 載入 PptxGenJS (3.12.0)，請確認網路連線。', 'Failed to load PptxGenJS (3.12.0) from CDN.')));
          };
          document.head.appendChild(s);
        });
        return pptxLibPromise;
      }

      function getFilteredStudyTasks() {
        if (!selectedHireId) return [];
        var activeTpl = getActiveTemplateForHire(selectedHireId);
        var allTasks = getHireTasks(selectedHireId, activeTpl);
        return selectedFilter === 'all'
          ? allTasks
          : allTasks.filter(function (t) { return Number(t.data.week) === Number(selectedFilter); });
      }

      // 複製表格為 Rich HTML + TSV，支援直接貼上至 Outlook / Teams / Word / PPT / Excel
      function copyStudyPlanTable() {
        var rows = getFilteredStudyTasks();
        if (!rows.length) {
          showErr(new Error(i18n.t('目前沒有可複製的課綱階段資料。', 'No study stages to copy.')));
          return;
        }
        var hr = hiresMap[selectedHireId] || {};
        var activeTpl = getActiveTemplateForHire(selectedHireId);
        var revs = getHireReviews(selectedHireId, activeTpl);

        var headers = ['Timeline / Date Range', 'Phase / Domain', 'Key Topics & Hands-on Tasks', 'Resources & Format', 'Remarks / Milestones', 'Status'];
        var tsvLines = [headers.join('\t')];

        var tbl = document.createElement('table');
        tbl.setAttribute('border', '1');
        tbl.setAttribute('cellpadding', '6');
        tbl.setAttribute('cellspacing', '0');
        tbl.style.borderCollapse = 'collapse';
        tbl.style.fontFamily = 'Segoe UI, Microsoft JhengHei, sans-serif';
        tbl.style.fontSize = '10pt';
        tbl.style.width = '100%';

        var thead = document.createElement('thead');
        var trHead = document.createElement('tr');
        headers.forEach(function (hd) {
          var th = document.createElement('th');
          th.textContent = hd;
          th.style.backgroundColor = '#312E81';
          th.style.color = '#FFFFFF';
          th.style.border = '1px solid #CBD5E1';
          th.style.textAlign = 'left';
          th.style.padding = '8px';
          trHead.appendChild(th);
        });
        thead.appendChild(trHead);
        tbl.appendChild(thead);

        var tbody = document.createElement('tbody');
        rows.forEach(function (item, rIdx) {
          var t = item.data;
          var wk = Number(t.week) || (rIdx + 1);
          var stKey = TASK_STATUS_META[t.status] ? t.status : 'pending';
          var stLabel = TASK_STATUS_META[stKey].label;
          var wkRev = revs[wk];
          if (wkRev && EVAL_META[wkRev.data.status]) {
            var evMeta = EVAL_META[wkRev.data.status];
            stLabel += '\n[Mentor: ' + i18n.t(evMeta.labelZh, evMeta.labelEn) + ']';
          }

          var dateRangeStr = (t.startDate || t.endDate) ? ('\n(' + (t.startDate || '?') + ' ~ ' + (t.endDate || '?') + ')') : '';
          var colTimeline = (t.timeline || ('Week ' + wk)) + dateRangeStr;
          var colPhase = t.phase || t.title || '';
          var colTopics = t.keyTopics || t.traineeNote || '';
          var colRes = (t.resources || '') + (t.resourceUrl ? ((t.resources ? '\n' : '') + t.resourceUrl) : '');
          var colRemarks = t.remarks || '';

          var cols = [colTimeline, colPhase, colTopics, colRes || '-', colRemarks || '-', stLabel];
          tsvLines.push(cols.map(function (c) { return String(c).replace(/\r?\n/g, ' / ').replace(/\t/g, ' '); }).join('\t'));

          var tr = document.createElement('tr');
          cols.forEach(function (cText, cIdx) {
            var td = document.createElement('td');
            td.style.border = '1px solid #CBD5E1';
            td.style.verticalAlign = 'top';
            td.style.padding = '8px';
            td.style.backgroundColor = (rIdx % 2 === 1) ? '#F8FAFC' : '#FFFFFF';
            if (cIdx === 0 || cIdx === 1) td.style.fontWeight = 'bold';
            var lines = String(cText).split('\n');
            lines.forEach(function (ln, lIdx) {
              if (lIdx > 0) td.appendChild(document.createElement('br'));
              td.appendChild(document.createTextNode(ln));
            });
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        });
        tbl.appendChild(tbody);

        var wrapper = document.createElement('div');
        var titleP = document.createElement('p');
        titleP.style.fontFamily = 'Segoe UI, Microsoft JhengHei, sans-serif';
        titleP.style.fontWeight = 'bold';
        titleP.textContent = (hr.name || 'New Hire') + ' — ' + activeTpl + ' ' + i18n.t('讀書計畫課綱總覽', 'Study Plan & Milestones');
        wrapper.appendChild(titleP);
        wrapper.appendChild(tbl);

        var htmlStr = new XMLSerializer().serializeToString(wrapper);
        var plainStr = tsvLines.join('\n');

        var copyPromise;
        if (navigator.clipboard && window.ClipboardItem) {
          var itemData = new ClipboardItem({
            'text/html': new Blob([htmlStr], { type: 'text/html' }),
            'text/plain': new Blob([plainStr], { type: 'text/plain' })
          });
          copyPromise = navigator.clipboard.write([itemData]);
        } else if (navigator.clipboard && navigator.clipboard.writeText) {
          copyPromise = navigator.clipboard.writeText(plainStr);
        } else {
          return;
        }

        copyPromise.then(function () {
          if (copyTableBtnLabel) {
            copyTableBtnLabel.textContent = i18n.t('已複製！', 'Copied!');
            setTimeout(function () {
              copyTableBtnLabel.textContent = i18n.t('複製表格', 'Copy Table');
            }, 2000);
          }
        }).catch(showErr);
      }

      // 產生並下載 PowerPoint (.pptx)：包含封面頁、6 欄課綱總覽表格頁、各階段詳情與 Mentor 評語頁
      function exportStudyPlanPpt() {
        var rows = getFilteredStudyTasks();
        if (!rows.length) {
          showErr(new Error(i18n.t('目前沒有可匯出的課綱階段資料。', 'No study stages to export.')));
          return;
        }
        var hr = hiresMap[selectedHireId] || {};
        var activeTpl = getActiveTemplateForHire(selectedHireId);
        var revs = getHireReviews(selectedHireId, activeTpl);
        var doneCount = rows.filter(function (t) { return isTaskDone(t.data.status); }).length;
        var rate = rows.length ? Math.round((doneCount / rows.length) * 100) : 0;

        if (exportPptBtn) exportPptBtn.disabled = true;
        if (exportPptBtnLabel) exportPptBtnLabel.textContent = i18n.t('產生中…', 'Generating…');

        loadPptxGenLib().then(function (PptxGenJS) {
          var pptx = new PptxGenJS();
          pptx.layout = 'LAYOUT_WIDE'; // 13.33 x 7.5 inches
          pptx.author = hr.mentor || 'NewHire Checkpoint';
          pptx.title = (hr.name || 'NewHire') + ' - Study Plan & Checkpoint';

          // ── Slide 1：封面頁（新人資訊＆總體進度）──
          var slideCover = pptx.addSlide();
          slideCover.background = { color: '1E1B4B' };
          slideCover.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.35, h: 7.5, fill: { color: '6366F1' } });
          slideCover.addText(i18n.t('新人讀書計畫與週進度評估', 'New-Hire Study Plan & Weekly Checkpoint'), {
            x: 0.9, y: 1.3, w: 11.5, h: 0.9, fontSize: 32, bold: true, color: 'FFFFFF', fontFace: 'Microsoft JhengHei'
          });
          slideCover.addText('Study Plan & Milestones · ' + activeTpl + ' Curriculum', {
            x: 0.9, y: 2.2, w: 11.5, h: 0.5, fontSize: 16, color: 'A5B4FC', fontFace: 'Segoe UI'
          });

          var infoCards = [
            { label: i18n.t('新人 / 部門', 'New Hire / Dept'), val: (hr.name || '-') + ' (' + (hr.roleTitle || activeTpl) + ')' },
            { label: i18n.t('指導 Mentor', 'Assigned Mentor'), val: hr.mentor || '-' },
            { label: i18n.t('到職日期', 'Start Date'), val: hr.startDate || '-' },
            { label: i18n.t('階段完成率', 'Completion Rate'), val: rate + '% (' + doneCount + '/' + rows.length + ')' }
          ];
          infoCards.forEach(function (card, idx) {
            var cx = 0.9 + idx * 2.9;
            slideCover.addShape(pptx.ShapeType.roundRect, {
              x: cx, y: 3.6, w: 2.7, h: 1.7, rectRadius: 0.08,
              fill: { color: '312E81' }, line: { color: '4F46E5', pt: 1 }
            });
            slideCover.addText(card.label, {
              x: cx + 0.2, y: 3.8, w: 2.3, h: 0.4, fontSize: 11, color: 'C7D2FE', fontFace: 'Microsoft JhengHei'
            });
            slideCover.addText(card.val, {
              x: cx + 0.2, y: 4.3, w: 2.3, h: 0.8, fontSize: 16, bold: true, color: 'FFFFFF', fontFace: 'Microsoft JhengHei'
            });
          });
          slideCover.addText('Generated on ' + new Date().toISOString().slice(0, 10), {
            x: 0.9, y: 6.6, w: 11.5, h: 0.4, fontSize: 10, color: '94A3B8', fontFace: 'Segoe UI'
          });

          // ── Slide 2+：6 欄讀書計畫課綱總覽表格頁（每頁最多 3 列避免擠壓）──
          var chunkSize = 3;
          for (var c = 0; c < rows.length; c += chunkSize) {
            var chunk = rows.slice(c, c + chunkSize);
            var slideTbl = pptx.addSlide();
            slideTbl.background = { color: 'F8FAFC' };
            var pageSuffix = rows.length > chunkSize ? (' (' + (Math.floor(c / chunkSize) + 1) + '/' + Math.ceil(rows.length / chunkSize) + ')') : '';
            slideTbl.addText(
              (hr.name || 'New Hire') + ' — ' + i18n.t('讀書計畫課綱總覽 (Study Plan & Milestones)', 'Study Plan & Milestones') + pageSuffix,
              { x: 0.5, y: 0.35, w: 12.3, h: 0.5, fontSize: 18, bold: true, color: '1E1B4B', fontFace: 'Microsoft JhengHei' }
            );

            var tableRows = [[
              { text: 'Timeline', options: { bold: true, fill: { color: '312E81' }, color: 'FFFFFF', fontSize: 10 } },
              { text: 'Phase / Domain', options: { bold: true, fill: { color: '312E81' }, color: 'FFFFFF', fontSize: 10 } },
              { text: 'Key Topics & Hands-on Tasks', options: { bold: true, fill: { color: '312E81' }, color: 'FFFFFF', fontSize: 10 } },
              { text: 'Resources & Format', options: { bold: true, fill: { color: '312E81' }, color: 'FFFFFF', fontSize: 10 } },
              { text: 'Remarks / Milestones', options: { bold: true, fill: { color: '312E81' }, color: 'FFFFFF', fontSize: 10 } },
              { text: 'Status', options: { bold: true, fill: { color: '312E81' }, color: 'FFFFFF', fontSize: 10, align: 'center' } }
            ]];

            chunk.forEach(function (item, idxInChunk) {
              var t = item.data;
              var wk = Number(t.week) || 1;
              var stKey = TASK_STATUS_META[t.status] ? t.status : 'pending';
              var stLabel = TASK_STATUS_META[stKey].label;
              var dateStr = (t.startDate || t.endDate) ? ('\n' + (t.startDate || '?') + ' ~ ' + (t.endDate || '?')) : '';
              var rowBg = (idxInChunk % 2 === 1) ? 'F1F5F9' : 'FFFFFF';
              var stColor = stKey === 'completed' || stKey === 'done'
                ? '15803D'
                : (stKey === 'final_eval' ? '4338CA' : (stKey === 'carry_over' ? '0284C7' : 'B45309'));

              tableRows.push([
                { text: (t.timeline || ('Week ' + wk)) + dateStr, options: { bold: true, fill: { color: rowBg }, color: '312E81', fontSize: 9.5, valign: 'top' } },
                { text: t.phase || t.title || '', options: { bold: true, fill: { color: rowBg }, color: '0F172A', fontSize: 10, valign: 'top' } },
                { text: t.keyTopics || t.traineeNote || '', options: { fill: { color: rowBg }, color: '334155', fontSize: 9, valign: 'top' } },
                { text: (t.resources || '-') + (t.resourceUrl ? ('\n' + t.resourceUrl) : ''), options: { fill: { color: rowBg }, color: '334155', fontSize: 9, valign: 'top' } },
                { text: t.remarks || '-', options: { fill: { color: rowBg }, color: '475569', fontSize: 9, valign: 'top' } },
                { text: stLabel, options: { bold: true, fill: { color: rowBg }, color: stColor, fontSize: 9.5, align: 'center', valign: 'middle' } }
              ]);
            });

            slideTbl.addTable(tableRows, {
              x: 0.5, y: 1.0, w: 12.33,
              colW: [1.65, 2.05, 4.33, 1.55, 1.55, 1.2],
              border: { type: 'solid', pt: 0.75, color: 'CBD5E1' },
              fontFace: 'Microsoft JhengHei',
              autoPage: false
            });
          }

          // ── Slide 3+：各階段詳情與 Mentor 進度評估 (Checkpoint) 頁 ──
          rows.forEach(function (item) {
            var t = item.data;
            var wk = Number(t.week) || 1;
            var stKey = TASK_STATUS_META[t.status] ? t.status : 'pending';
            var stLabel = TASK_STATUS_META[stKey].label;
            var wkRev = revs[wk] ? revs[wk].data : null;
            var mainWeek = String(t.timeline || ('Week ' + wk)).split('\n')[0].trim();
            var dateStr = (t.startDate || t.endDate) ? ((t.startDate || '?') + ' ~ ' + (t.endDate || '?')) : '';

            var s = pptx.addSlide();
            s.background = { color: 'F8FAFC' };

            // 頂部標題列
            s.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 1.05, fill: { color: '1E1B4B' } });
            s.addText(mainWeek + ' · ' + (t.phase || t.title || ''), {
              x: 0.6, y: 0.18, w: 9.8, h: 0.45, fontSize: 20, bold: true, color: 'FFFFFF', fontFace: 'Microsoft JhengHei'
            });
            s.addText((dateStr ? ('Date: ' + dateStr + '   |   ') : '') + 'Status: ' + stLabel, {
              x: 0.6, y: 0.62, w: 9.8, h: 0.3, fontSize: 11, color: 'A5B4FC', fontFace: 'Segoe UI'
            });

            // 左側卡片：Key Topics & Resources
            s.addShape(pptx.ShapeType.roundRect, {
              x: 0.5, y: 1.3, w: 6.8, h: 5.7, rectRadius: 0.06,
              fill: { color: 'FFFFFF' }, line: { color: 'E2E8F0', pt: 1 }
            });
            s.addText('Key Topics & Hands-on Tasks', {
              x: 0.75, y: 1.45, w: 6.3, h: 0.35, fontSize: 13, bold: true, color: '312E81', fontFace: 'Segoe UI'
            });
            s.addText(t.keyTopics || t.traineeNote || '-', {
              x: 0.75, y: 1.85, w: 6.3, h: 3.3, fontSize: 11, color: '1E293B', valign: 'top', fontFace: 'Microsoft JhengHei'
            });
            s.addText('Resources: ' + (t.resources || '-') + '\nRemarks / Milestones: ' + (t.remarks || '-'), {
              x: 0.75, y: 5.3, w: 6.3, h: 1.5, fontSize: 10.5, color: '475569', valign: 'top', fontFace: 'Microsoft JhengHei'
            });

            // 右側卡片：Mentor 階段進度評估 (Checkpoint)
            s.addShape(pptx.ShapeType.roundRect, {
              x: 7.55, y: 1.3, w: 5.28, h: 5.7, rectRadius: 0.06,
              fill: { color: 'FFFFFF' }, line: { color: 'E2E8F0', pt: 1 }
            });
            s.addText(i18n.t('Mentor 階段進度評估 (Checkpoint)', 'Mentor Stage Checkpoint'), {
              x: 7.8, y: 1.45, w: 4.8, h: 0.35, fontSize: 13, bold: true, color: '4F46E5', fontFace: 'Microsoft JhengHei'
            });

            if (wkRev) {
              var evMeta = EVAL_META[wkRev.status] || EVAL_META.on_track;
              var evText = i18n.t(evMeta.labelZh, evMeta.labelEn);
              s.addText(i18n.t('評估狀態：', 'Evaluation: ') + evText + '   (' + (wkRev.mentorName || hr.mentor || '-') + ')', {
                x: 7.8, y: 1.9, w: 4.8, h: 0.4, fontSize: 11.5, bold: true, color: '0F172A', fontFace: 'Microsoft JhengHei'
              });
              s.addText(i18n.t('Mentor 週評語與回饋：', 'Mentor Feedback & Action Items:'), {
                x: 7.8, y: 2.4, w: 4.8, h: 0.3, fontSize: 10.5, bold: true, color: '64748B', fontFace: 'Microsoft JhengHei'
              });
              s.addText(wkRev.mentorComment || i18n.t('（無評語）', '(No comments)'), {
                x: 7.8, y: 2.75, w: 4.8, h: 1.85, fontSize: 10.5, color: '1E293B', valign: 'top', fontFace: 'Microsoft JhengHei'
              });
              s.addText(i18n.t('新人本階段心得與提問：', 'New Hire Reflection:'), {
                x: 7.8, y: 4.75, w: 4.8, h: 0.3, fontSize: 10.5, bold: true, color: '64748B', fontFace: 'Microsoft JhengHei'
              });
              s.addText(wkRev.traineeSummary || i18n.t('（尚無填寫心得）', '(No reflection yet)'), {
                x: 7.8, y: 5.1, w: 4.8, h: 1.6, fontSize: 10.5, color: '1E293B', valign: 'top', fontFace: 'Microsoft JhengHei'
              });
            } else {
              s.addText(i18n.t('本階段尚未填寫 Mentor 進度評估紀錄。', 'No Mentor checkpoint recorded for this stage yet.'), {
                x: 7.8, y: 2.3, w: 4.8, h: 1.2, fontSize: 11, color: '94A3B8', valign: 'top', fontFace: 'Microsoft JhengHei'
              });
            }
          });

          var safeHire = String(hr.name || 'NewHire').replace(/[^A-Za-z0-9_\u4e00-\u9fa5-]/g, '_');
          var fileName = 'NewHire_StudyPlan_' + safeHire + '_' + activeTpl + '.pptx';
          return pptx.writeFile({ fileName: fileName });
        }).catch(showErr).finally(function () {
          if (exportPptBtn) exportPptBtn.disabled = false;
          if (exportPptBtnLabel) exportPptBtnLabel.textContent = i18n.t('產生 PPT', 'Export PPT');
        });
      }
      // 當兩筆階段/範本互換順序時，若首行是 "Week N"，自動同步為新的 "Week <newOrder>"
      function updateTimelineWeekNumber(rawTimeline, oldWk, newWk) {
        var lines = String(rawTimeline || ('Week ' + newWk)).split('\n');
        var first = (lines[0] || '').trim();
        if (/^Week\s+\d+$/i.test(first)) {
          lines[0] = 'Week ' + newWk;
        }
        return lines.join('\n');
      }

      // 重新排列範本階段順序 (fromIdx -> toIdx)
      function reorderTemplateList(tplName, fromIdx, toIdx) {
        var list = getSortedTemplates(tplName);
        if (fromIdx < 0 || toIdx < 0 || fromIdx >= list.length || toIdx >= list.length || fromIdx === toIdx) return;
        var moved = list.splice(fromIdx, 1)[0];
        list.splice(toIdx, 0, moved);
        var now = Date.now();
        var ops = list.map(function (item, i) {
          var newWk = i + 1;
          var oldWk = Number(item.week) || Number(item.order) || newWk;
          var newTl = updateTimelineWeekNumber(item.timeline, oldWk, newWk);
          return sync.save(COL_TEMPLATES, item._id, {
            order: newWk,
            week: newWk,
            timeline: newTl,
            updatedAt: now + i
          });
        });
        run(Promise.all(ops));
      }

      // 重新排列新人讀書計畫階段順序 (fromIdx -> toIdx)，並保留原位置的起訖日期區間
      function reorderHireTaskList(hireId, fromIdx, toIdx) {
        var activeTpl = getActiveTemplateForHire(hireId);
        var list = getHireTasks(hireId, activeTpl);
        if (fromIdx < 0 || toIdx < 0 || fromIdx >= list.length || toIdx >= list.length || fromIdx === toIdx) return;
        // 記下原本每個位置 (slot) 的週次與起訖日期，讓對調後的項目直接承接該週的日期區間
        var slotMeta = list.map(function (item, idx) {
          return {
            week: idx + 1,
            startDate: item.data.startDate || '',
            endDate: item.data.endDate || ''
          };
        });
        var moved = list.splice(fromIdx, 1)[0];
        list.splice(toIdx, 0, moved);
        var now = Date.now();
        var ops = list.map(function (item, i) {
          var slot = slotMeta[i];
          var oldWk = Number(item.data.week) || (i + 1);
          var newTl = updateTimelineWeekNumber(item.data.timeline, oldWk, slot.week);
          return sync.save(COL_TASKS, item.id, {
            week: slot.week,
            timeline: newTl,
            startDate: slot.startDate,
            endDate: slot.endDate,
            updatedAt: now + i
          });
        });
        run(Promise.all(ops));
      }

      var confirmModal = $('confirmModal');
      var confirmModalMsg = $('confirmModalMsg');
      var confirmPromptWrap = $('confirmPromptWrap');
      var confirmPromptInput = $('confirmPromptInput');
      var confirmCancelBtn = $('confirmCancelBtn');
      var confirmOkBtn = $('confirmOkBtn');
      var pendingConfirmCallback = null;

      function askConfirm(messageText, onOk, opts) {
        opts = opts || {};
        confirmModalMsg.textContent = messageText;
        if (opts.promptDate) {
          confirmPromptWrap.hidden = false;
          confirmPromptInput.value = opts.defaultDate || new Date().toISOString().slice(0, 10);
        } else {
          confirmPromptWrap.hidden = true;
        }
        confirmOkBtn.className = 'btn btn-sm ' + (opts.danger ? 'btn-error' : 'btn-primary');
        confirmOkBtn.textContent = opts.okLabel || i18n.t('確認執行', 'Confirm');
        pendingConfirmCallback = function () {
          var val = opts.promptDate ? (confirmPromptInput.value || '').trim() : true;
          onOk(val);
        };
        confirmModal.showModal();
      }

      if (confirmCancelBtn) {
        confirmCancelBtn.addEventListener('click', function () {
          pendingConfirmCallback = null;
          confirmModal.close();
        });
      }
      if (confirmOkBtn) {
        confirmOkBtn.addEventListener('click', function () {
          var cb = pendingConfirmCallback;
          pendingConfirmCallback = null;
          confirmModal.close();
          if (cb) cb();
        });
      }

      function showErr(e) {
        errEl.hidden = false;
        errEl.textContent = e && e.kind === 'denied'
          ? i18n.t('沒有權限執行這個動作（角色不足或存取已被撤銷）', 'Permission denied (insufficient role or access revoked)')
          : (e && e.message) || String(e);
      }

      function run(promise) {
        errEl.hidden = true;
        return promise.catch(showErr);
      }

      function saveSelectedHirePref(id) {
        try {
          if (id) localStorage.setItem(UI_PREF_HIRE, id);
          else localStorage.removeItem(UI_PREF_HIRE);
        } catch (_) {}
      }

      function getSortedHireIds() {
        return Object.keys(hiresMap).sort(function (a, b) {
          return (hiresMap[a].createdAt || 0) - (hiresMap[b].createdAt || 0);
        });
      }

      function getTemplateNames() {
        var nameSet = { Teams: true };
        customTplSetNames.forEach(function (n) { if (n) nameSet[n] = true; });
        Object.keys(templatesMap).forEach(function (k) {
          var item = templatesMap[k];
          if (item && typeof item === 'object') {
            var tName = String(item.templateName || 'Teams').trim() || 'Teams';
            nameSet[tName] = true;
          }
        });
        var names = Object.keys(nameSet);
        names.sort(function (a, b) {
          if (a === 'Teams') return -1;
          if (b === 'Teams') return 1;
          return a.localeCompare(b);
        });
        return names;
      }

      function getSortedTemplates(tplNameFilter) {
        var targetName = String(tplNameFilter || activeTplSetName || 'Teams').trim() || 'Teams';
        return Object.keys(templatesMap).map(function (k) {
          var item = templatesMap[k];
          if (!item || typeof item !== 'object') return null;
          var itemTplName = String(item.templateName || 'Teams').trim() || 'Teams';
          if (itemTplName !== targetName) return null;
          return Object.assign({ _id: k, templateName: itemTplName }, item);
        }).filter(Boolean).sort(function (a, b) {
          return (Number(a.order) || Number(a.week) || 0) - (Number(b.order) || Number(b.week) || 0);
        });
      }

      function getActiveTemplateForHire(hireId) {
        var hr = hiresMap[hireId];
        var names = getTemplateNames();
        if (hr && hr.selectedTemplate && names.indexOf(hr.selectedTemplate) !== -1) {
          return hr.selectedTemplate;
        }
        if (hr && hr.roleTitle && names.indexOf(hr.roleTitle) !== -1) {
          return hr.roleTitle;
        }
        return names[0] || 'Teams';
      }

      function getHireTasks(hireId, tplNameFilter) {
        var targetTpl = tplNameFilter || getActiveTemplateForHire(hireId);
        var list = [];
        Object.keys(tasksMap).forEach(function (id) {
          var t = tasksMap[id];
          if (t && t.hireId === hireId) {
            var taskTpl = String(t.templateName || 'Teams').trim() || 'Teams';
            if (taskTpl === targetTpl) {
              list.push({ id: id, data: t });
            }
          }
        });
        list.sort(function (a, b) {
          var wa = Number(a.data.week) || 1;
          var wb = Number(b.data.week) || 1;
          if (wa !== wb) return wa - wb;
          return (a.data.createdAt || 0) - (b.data.createdAt || 0);
        });
        return list;
      }

      function getHireReviews(hireId, tplNameFilter) {
        var targetTpl = tplNameFilter || getActiveTemplateForHire(hireId);
        var mapByWeek = {};
        Object.keys(reviewsMap).forEach(function (id) {
          var r = reviewsMap[id];
          if (r && r.hireId === hireId && r.week) {
            var revTpl = String(r.templateName || 'Teams').trim() || 'Teams';
            if (revTpl === targetTpl) {
              mapByWeek[Number(r.week)] = { id: id, data: r };
            }
          }
        });
        return mapByWeek;
      }

      function getStageListForHire(hireId, allTasks, reviewsByWeek) {
        var stageMap = {};
        allTasks.forEach(function (item) {
          var w = Number(item.data.week) || 1;
          if (!stageMap[w]) {
            var firstLine = String(item.data.timeline || ('Week ' + w)).split('\n')[0].trim();
            stageMap[w] = {
              week: w,
              shortLabel: firstLine || ('Stage ' + w),
              phase: item.data.phase || item.data.title || ''
            };
          }
        });
        Object.keys(reviewsByWeek).forEach(function (wKey) {
          var w = Number(wKey) || 1;
          if (!stageMap[w]) {
            stageMap[w] = { week: w, shortLabel: 'Stage ' + w, phase: '' };
          }
        });
        var weeks = Object.keys(stageMap).map(Number).sort(function (a, b) { return a - b; });
        if (!weeks.length) {
          for (var i = 1; i <= 5; i++) {
            stageMap[i] = { week: i, shortLabel: i === 5 ? 'Wrap-up' : ('Week ' + i), phase: '' };
            weeks.push(i);
          }
        }
        return weeks.map(function (w) { return stageMap[w]; });
      }

      function applyCurriculumTemplateToHire(hireId, hireStartDate, overwriteExisting, tplNameOverride) {
        var targetTpl = String(tplNameOverride || getActiveTemplateForHire(hireId) || 'Teams').trim() || 'Teams';
        var tpls = getSortedTemplates(targetTpl);
        if (!tpls.length) {
          showErr(new Error(i18n.t('範本「' + targetTpl + '」目前尚無任何階段項目，請先至「編輯課綱範本」新增。', 'Template "' + targetTpl + '" has no stages yet. Please add stages in Edit Curriculum Template first.')));
          return Promise.resolve();
        }
        var removePromise = Promise.resolve();
        if (overwriteExisting) {
          var oldTasks = getHireTasks(hireId, targetTpl);
          var oldRevs = getHireReviews(hireId, targetTpl);
          var delOps = oldTasks.map(function (t) { return sync.remove(COL_TASKS, t.id); });
          Object.keys(oldRevs).forEach(function (wkKey) {
            delOps.push(sync.remove(COL_REVIEWS, oldRevs[wkKey].id));
          });
          removePromise = Promise.all(delOps);
        }
        var baseDate = hireStartDate || (hiresMap[hireId] && hiresMap[hireId].startDate) || '';
        return removePromise.then(function () {
          var now = Date.now();
          var promises = tpls.map(function (tpl, idx) {
            var taskId = sync.newId();
            var wk = Number(tpl.week) || (idx + 1);
            var range = calcWeekRangeFromHireStart(baseDate, wk);
            return sync.save(COL_TASKS, taskId, {
              hireId: hireId,
              templateName: targetTpl,
              week: wk,
              timeline: tpl.timeline || ('Week ' + wk),
              startDate: range.startDate || '',
              endDate: range.endDate || '',
              phase: tpl.phase || '',
              title: tpl.phase || '',
              keyTopics: tpl.keyTopics || '',
              resources: tpl.resources || '',
              resourceUrl: tpl.resourceUrl || '',
              remarks: tpl.remarks || '',
              traineeNote: tpl.remarks || '',
              status: tpl.defaultStatus || 'pending',
              createdAt: now + idx,
              updatedAt: now + idx,
              updatedBy: (ctx.session && ctx.session.name) || ''
            });
          });
          return Promise.all(promises);
        });
      }

      // 依據某個階段的日期變更，自動往後遞推後續所有週期（Week N+1 接續 Week N 結束日的下一個工作日，並維持每週 5 個工作日）
      function buildCascadedTaskDateUpdates(hireId, anchorWeek, anchorEndDateStr) {
        var endD = parseIsoDate(anchorEndDateStr);
        if (!endD) return [];
        var allTasks = getHireTasks(hireId);
        // 整理所有大於 anchorWeek 的週次（由小到大）
        var futureWeeks = [];
        allTasks.forEach(function (item) {
          var w = Number(item.data.week) || 1;
          if (w > anchorWeek && futureWeeks.indexOf(w) === -1) {
            futureWeeks.push(w);
          }
        });
        futureWeeks.sort(function (a, b) { return a - b; });

        var prevEnd = endD;
        var weekRangeMap = {};
        futureWeeks.forEach(function (wk) {
          var nextStart = addWorkdays(prevEnd, 1);
          var nextEnd = addWorkdays(nextStart, 4);
          weekRangeMap[wk] = {
            startDate: formatIsoDate(nextStart),
            endDate: formatIsoDate(nextEnd)
          };
          prevEnd = nextEnd;
        });

        var promises = [];
        var now = Date.now();
        allTasks.forEach(function (item) {
          var w = Number(item.data.week) || 1;
          var r = weekRangeMap[w];
          if (r && (item.data.startDate !== r.startDate || item.data.endDate !== r.endDate)) {
            promises.push(sync.save(COL_TASKS, item.id, {
              startDate: r.startDate,
              endDate: r.endDate,
              updatedAt: now
            }));
          }
        });
        return promises;
      }

      // 取得某個目標週次 (targetWeek) 的預設起訖日：優先從前一個週次延伸下一個工作日，否則從新人到職日推算
      function calcDefaultRangeForTargetWeek(hireId, targetWeek) {
        var wk = Math.max(1, Number(targetWeek) || 1);
        var allTasks = getHireTasks(hireId);
        // 尋找小於 wk 且最接近的已有日期階段
        var bestPrevWeek = 0;
        var bestPrevEnd = null;
        allTasks.forEach(function (item) {
          var w = Number(item.data.week) || 1;
          if (w < wk && w >= bestPrevWeek) {
            var ed = parseIsoDate(item.data.endDate) || (item.data.startDate ? addWorkdays(parseIsoDate(item.data.startDate), 4) : null);
            if (ed) {
              bestPrevWeek = w;
              bestPrevEnd = ed;
            }
          }
        });
        if (bestPrevEnd) {
          var gapWeeks = Math.max(1, wk - bestPrevWeek);
          var curEnd = bestPrevEnd;
          var curStart = null;
          for (var i = 0; i < gapWeeks; i++) {
            curStart = addWorkdays(curEnd, 1);
            curEnd = addWorkdays(curStart, 4);
          }
          return {
            startDate: formatIsoDate(curStart),
            endDate: formatIsoDate(curEnd)
          };
        }
        var currentHire = hiresMap[hireId] || {};
        return calcWeekRangeFromHireStart(currentHire.startDate, wk);
      }
      function makeEvalBadge(statusKey) {
        var meta = EVAL_META[statusKey] || EVAL_META.on_track;
        return h('span', { class: 'badge badge-sm gap-1 ' + meta.badge },
          h('i', { class: 'fa-solid ' + meta.icon, 'aria-hidden': 'true' }),
          i18n.t(meta.labelZh, meta.labelEn)
        );
      }

      function isTaskDone(st) {
        var meta = TASK_STATUS_META[st];
        return meta ? meta.isDone : false;
      }

      function renderAll() {
        statusEl.textContent = getStatusLabel(curSyncStatus);
        var hireIds = getSortedHireIds();
        if (!selectedHireId || !hiresMap[selectedHireId]) {
          selectedHireId = hireIds[0] || '';
          saveSelectedHirePref(selectedHireId);
        }

        hireSelect.textContent = '';
        if (!hireIds.length) {
          hireSelect.appendChild(h('option', { value: '', text: i18n.t('尚無新人資料', 'No new hires yet') }));
          hireSelect.disabled = true;
          if (hireTplSelect) {
            hireTplSelect.textContent = '';
            getTemplateNames().forEach(function (tName) {
              hireTplSelect.appendChild(h('option', { value: tName, text: tName }));
            });
            hireTplSelect.disabled = true;
          }
          hireActions.hidden = true;
          hireSummary.hidden = true;
          emptyHireState.hidden = false;
          workspace.hidden = true;
          return;
        }

        hireSelect.disabled = false;
        emptyHireState.hidden = true;
        workspace.hidden = false;
        hireSummary.hidden = false;
        hireActions.hidden = !canWrite;

        hireIds.forEach(function (id) {
          var hr = hiresMap[id];
          var label = (hr.name || i18n.t('未命名', 'Unnamed')) + (hr.mentor ? ' (Mentor: ' + hr.mentor + ')' : '');
          var opt = h('option', { value: id, text: label });
          if (id === selectedHireId) opt.selected = true;
          hireSelect.appendChild(opt);
        });

        var currentHire = hiresMap[selectedHireId];
        var activeHireTpl = getActiveTemplateForHire(selectedHireId);
        if (hireTplSelect) {
          hireTplSelect.disabled = false;
          hireTplSelect.textContent = '';
          getTemplateNames().forEach(function (tName) {
            var opt = h('option', { value: tName, text: tName });
            if (tName === activeHireTpl) opt.selected = true;
            hireTplSelect.appendChild(opt);
          });
        }
        var allTasks = getHireTasks(selectedHireId, activeHireTpl);
        var reviewsByWeek = getHireReviews(selectedHireId, activeHireTpl);
        var stages = getStageListForHire(selectedHireId, allTasks, reviewsByWeek);

        // 統計資訊
        infoHireName.textContent = currentHire.name || '-';
        infoHireRole.textContent = currentHire.roleTitle || i18n.t('未選擇部門', 'Department not set');
        infoMentor.textContent = currentHire.mentor || '-';
        infoStartDate.textContent = currentHire.startDate
          ? (i18n.t('到職日：', 'Start: ') + currentHire.startDate)
          : i18n.t('未設定到職日', 'Start date not set');

        var totalCount = allTasks.length;
        var doneCount = allTasks.filter(function (t) { return isTaskDone(t.data.status); }).length;
        var rate = totalCount ? Math.round((doneCount / totalCount) * 100) : 0;
        infoTaskRate.textContent = rate + '%';
        infoTaskCount.textContent = doneCount + ' / ' + totalCount + i18n.t(' 階段完成', ' stages done');

        var reviewedWeeks = Object.keys(reviewsByWeek).map(Number).sort(function (a, b) { return b - a; });
        infoLatestEval.textContent = '';
        if (reviewedWeeks.length > 0) {
          var latestW = reviewedWeeks[0];
          var latestRev = reviewsByWeek[latestW].data;
          infoLatestEval.appendChild(makeEvalBadge(latestRev.status));
          var matchedStage = stages.find(function (s) { return s.week === latestW; });
          var stageLabel = matchedStage ? matchedStage.shortLabel : ('Stage ' + latestW);
          infoLatestWeek.textContent = stageLabel + (latestRev.updatedBy ? ' · ' + latestRev.updatedBy : '');
        } else {
          infoLatestEval.textContent = i18n.t('尚未評估', 'Not evaluated');
          infoLatestWeek.textContent = i18n.t('尚無評估紀錄', 'No checkpoint yet');
        }

        // 渲染上方篩選 Tabs（全部總覽 + 各階段）
        weekTabs.textContent = '';
        var allTabBtn = h('button', {
          type: 'button',
          role: 'tab',
          class: 'tab gap-1.5 ' + (selectedFilter === 'all' ? 'tab-active font-semibold' : ''),
          onclick: function () {
            selectedFilter = 'all';
            renderAll();
          }
        }, i18n.t('全部階段總覽', 'All Stages') + ' (' + doneCount + '/' + totalCount + ')');
        weekTabs.appendChild(allTabBtn);

        stages.forEach(function (stObj) {
          var wk = stObj.week;
          var wkRev = reviewsByWeek[wk];
          var btnClass = 'tab gap-1.5 ' + (selectedFilter === wk ? 'tab-active font-semibold' : '');
          var tabBtn = h('button', {
            type: 'button',
            role: 'tab',
            class: btnClass,
            onclick: function () {
              selectedFilter = wk;
              selectedReviewWeek = wk;
              isEditingReview = false;
              renderAll();
            }
          }, stObj.shortLabel);

          if (wkRev && EVAL_META[wkRev.data.status]) {
            tabBtn.appendChild(h('i', { class: 'fa-solid ' + EVAL_META[wkRev.data.status].icon + ' text-xs', 'aria-hidden': 'true' }));
          }
          weekTabs.appendChild(tabBtn);
        });

        if (canWrite) {
          quickAddCycleBtn.hidden = false;
          autoDateBtn.hidden = !allTasks.length;
          deleteCycleBtn.hidden = (selectedFilter === 'all');
        } else {
          quickAddCycleBtn.hidden = true;
          autoDateBtn.hidden = true;
          deleteCycleBtn.hidden = true;
        }

        // 渲染 6 欄讀書計畫表格
        renderStudyPlanTable(allTasks, reviewsByWeek);

        // 同步下方 Mentor 階段選擇器
        var validStageWeeks = stages.map(function (s) { return s.week; });
        if (validStageWeeks.indexOf(selectedReviewWeek) === -1) {
          selectedReviewWeek = validStageWeeks[0] || 1;
        }
        reviewStageSelect.textContent = '';
        stages.forEach(function (stObj) {
          var titleSuffix = stObj.phase ? (' — ' + stObj.phase) : '';
          var opt = h('option', { value: String(stObj.week), text: stObj.shortLabel + titleSuffix });
          if (stObj.week === selectedReviewWeek) opt.selected = true;
          reviewStageSelect.appendChild(opt);
        });

        if (!isEditingReview) {
          var activeStageObj = stages.find(function (s) { return s.week === selectedReviewWeek; }) || { week: selectedReviewWeek, shortLabel: 'Stage ' + selectedReviewWeek };
          renderWeekReview(reviewsByWeek[selectedReviewWeek], currentHire, activeStageObj);
        }
      }

      function renderStudyPlanTable(allTasks, reviewsByWeek) {
        var filtered = selectedFilter === 'all'
          ? allTasks
          : allTasks.filter(function (t) { return Number(t.data.week) === Number(selectedFilter); });

        var doneTasks = filtered.filter(function (t) { return isTaskDone(t.data.status); });
        weekProgressBadge.textContent = doneTasks.length + ' / ' + filtered.length + i18n.t(' 完成', ' Done');

        taskTableBody.textContent = '';
        if (!filtered.length) {
          tableWrap.hidden = true;
          emptyTaskState.hidden = false;
          emptyTaskState.textContent = i18n.t(
            '目前尚無讀書計畫階段項目。' + (canWrite ? '可點選上方「套用預設課綱範本」一鍵匯入 5 個階段課綱，或點選「新增讀書階段項目」自行新增！' : ''),
            'No study stages yet. ' + (canWrite ? 'Click "Apply Default Curriculum" above to import the 5 stages, or click "Add Study Stage".' : '')
          );
          return;
        }

        tableWrap.hidden = false;
        emptyTaskState.hidden = true;

        var canReorderTasks = canWrite && selectedFilter === 'all' && filtered.length > 1;

        filtered.forEach(function (item, idx) {
          var id = item.id;
          var t = item.data;
          var wk = Number(t.week) || 1;
          var stKey = TASK_STATUS_META[t.status] ? t.status : 'pending';
          var stMeta = TASK_STATUS_META[stKey];

          // 1. Timeline + 拖曳把手 + 內嵌時間範圍 (Start Date ~ End Date)
          var rawLines = String(t.timeline || ('Week ' + wk)).split('\n');
          var mainWeekLabel = (rawLines[0] || ('Week ' + wk)).trim();
          var subWeekLabel = rawLines.slice(1).join('\n').trim();
          var tdTimeline = h('td', { class: 'align-top space-y-1.5' });
          var badgeRow = h('div', { class: 'flex items-center gap-1.5' });
          if (canReorderTasks) {
            badgeRow.appendChild(h('span', {
              class: 'drag-handle text-base-content/40 hover:text-primary px-0.5',
              title: i18n.t('按住拖曳以調整週次順序', 'Drag to reorder week')
            }, h('i', { class: 'fa-solid fa-grip-vertical text-xs', 'aria-hidden': 'true' })));
          }
          badgeRow.appendChild(h('span', { class: 'badge badge-primary font-semibold px-3 py-2.5 text-xs rounded-lg', text: mainWeekLabel }));
          tdTimeline.appendChild(badgeRow);
          if (subWeekLabel) {
            tdTimeline.appendChild(h('div', { class: 'text-[11px] text-base-content/70 whitespace-pre-line', text: subWeekLabel }));
          }

          if (canWrite) {
            var dateBox = h('div', { class: 'space-y-1 pt-0.5' });
            var endInput = h('input', {
              type: 'date',
              class: 'input input-bordered input-xs w-full text-xs',
              value: t.endDate || '',
              title: i18n.t('結束日期（修改後自動遞推後續週期）', 'End Date (auto-cascades following weeks)'),
              onchange: function (ev) {
                var newEnd = ev.target.value || '';
                var ops = [sync.save(COL_TASKS, id, { endDate: newEnd, updatedAt: Date.now() })];
                if (newEnd) {
                  ops = ops.concat(buildCascadedTaskDateUpdates(selectedHireId, wk, newEnd));
                }
                run(Promise.all(ops));
              }
            });
            var startInput = h('input', {
              type: 'date',
              class: 'input input-bordered input-xs w-full text-xs',
              value: t.startDate || '',
              title: i18n.t('開始日期（選擇後自動帶入本週結束日並遞推後續週期）', 'Start Date (auto-fills End Date & cascades following weeks)'),
              onchange: function (ev) {
                var newStart = ev.target.value || '';
                var autoEnd = newStart ? calcDefaultWorkEndDate(newStart) : (endInput.value || '');
                if (autoEnd) endInput.value = autoEnd;
                var ops = [sync.save(COL_TASKS, id, { startDate: newStart, endDate: autoEnd, updatedAt: Date.now() })];
                if (autoEnd) {
                  ops = ops.concat(buildCascadedTaskDateUpdates(selectedHireId, wk, autoEnd));
                }
                run(Promise.all(ops));
              }
            });
            dateBox.appendChild(h('div', { class: 'flex items-center gap-1 text-[11px] text-base-content/60' },
              h('span', { class: 'w-7 shrink-0', text: i18n.t('起', 'From') }),
              startInput
            ));
            dateBox.appendChild(h('div', { class: 'flex items-center gap-1 text-[11px] text-base-content/60' },
              h('span', { class: 'w-7 shrink-0', text: i18n.t('迄', 'To') }),
              endInput
            ));
            tdTimeline.appendChild(dateBox);
          } else if (t.startDate || t.endDate) {
            var rangeStr = (t.startDate || '?') + ' ~ ' + (t.endDate || '?');
            tdTimeline.appendChild(h('div', { class: 'badge badge-ghost badge-xs font-normal', text: rangeStr }));
          }

          // 2. Phase / Domain
          var phaseText = t.phase || t.title || i18n.t('未命名階段', 'Untitled Stage');
          var tdPhase = h('td', { class: 'font-semibold text-sm align-top' }, phaseText);

          // 3. Key Topics & Hands-on Tasks
          var topicsText = t.keyTopics || t.traineeNote || '';
          var tdTopics = h('td', { class: 'text-xs leading-relaxed whitespace-pre-wrap align-top' }, topicsText);

          // 4. Resources & Format
          var tdResources = h('td', { class: 'text-xs align-top space-y-1' });
          if (t.resources) {
            tdResources.appendChild(h('div', { class: 'whitespace-pre-wrap', text: t.resources }));
          }
          var validHref = safeUrl(t.resourceUrl);
          if (validHref) {
            tdResources.appendChild(
              h('a', {
                href: validHref,
                target: '_blank',
                rel: 'noopener noreferrer',
                class: 'link link-primary inline-flex items-center gap-1'
              },
                h('i', { class: 'fa-solid fa-arrow-up-right-from-square', 'aria-hidden': 'true' }),
                i18n.t('開啟連結', 'Open Link')
              )
            );
          }
          if (!t.resources && !validHref) {
            tdResources.appendChild(h('span', { class: 'text-base-content/40', text: '-' }));
          }

          // 5. Remarks / Milestones
          var remarksText = t.remarks !== undefined ? t.remarks : '';
          var tdRemarks = h('td', { class: 'text-xs whitespace-pre-wrap align-top text-base-content/80' }, remarksText || '-');

          // 6. Status + 操作
          var tdStatus = h('td', { class: 'align-top text-center space-y-1.5' });
          var statusBtn = h('button', {
            type: 'button',
            class: 'badge badge-sm whitespace-nowrap ' + stMeta.badge + (canWrite ? ' cursor-pointer hover:opacity-80' : ''),
            title: canWrite ? i18n.t('點擊快速切換狀態 (Pending → Carry Over → Completed)', 'Click to cycle status (Pending → Carry Over → Completed)') : '',
            onclick: function () {
              if (!canWrite) return;
              run(sync.save(COL_TASKS, id, { status: stMeta.next, updatedAt: Date.now() }));
            }
          }, stMeta.label);
          tdStatus.appendChild(h('div', {}, statusBtn));

          // 顯示該階段是否已有 Mentor Checkpoint 評估
          var wkRev = reviewsByWeek[wk];
          if (wkRev && EVAL_META[wkRev.data.status]) {
            var evalBtn = h('button', {
              type: 'button',
              class: 'btn btn-ghost btn-xs text-xs gap-1',
              title: i18n.t('點此查看下方 Mentor 評估', 'Click to view Mentor checkpoint below'),
              onclick: function () {
                selectedReviewWeek = wk;
                isEditingReview = false;
                renderAll();
                weekReviewTitle.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }
            },
              h('i', { class: 'fa-solid ' + EVAL_META[wkRev.data.status].icon, 'aria-hidden': 'true' }),
              i18n.t('Mentor 已評', 'Evaluated')
            );
            tdStatus.appendChild(h('div', {}, evalBtn));
          }

          if (canWrite) {
            var upLbl = i18n.t('上移一週 (對調)', 'Move Up');
            var downLbl = i18n.t('下移一週 (對調)', 'Move Down');
            var editLbl = i18n.t('編輯階段項目', 'Edit Stage');
            var delLbl = i18n.t('刪除階段項目', 'Delete Stage');
            var rowActions = h('div', { class: 'flex items-center justify-center gap-0.5 pt-0.5 flex-wrap' });
            if (canReorderTasks) {
              var upBtn = h('button', {
                type: 'button',
                class: 'btn btn-ghost btn-xs btn-square',
                'aria-label': upLbl,
                title: upLbl,
                onclick: function () { reorderHireTaskList(selectedHireId, idx, idx - 1); }
              }, h('i', { class: 'fa-solid fa-arrow-up text-xs', 'aria-hidden': 'true' }));
              if (idx === 0) upBtn.disabled = true;

              var downBtn = h('button', {
                type: 'button',
                class: 'btn btn-ghost btn-xs btn-square',
                'aria-label': downLbl,
                title: downLbl,
                onclick: function () { reorderHireTaskList(selectedHireId, idx, idx + 1); }
              }, h('i', { class: 'fa-solid fa-arrow-down text-xs', 'aria-hidden': 'true' }));
              if (idx === filtered.length - 1) downBtn.disabled = true;

              rowActions.appendChild(upBtn);
              rowActions.appendChild(downBtn);
            }
            rowActions.appendChild(
              h('button', {
                type: 'button',
                class: 'btn btn-ghost btn-xs btn-square',
                'aria-label': editLbl,
                title: editLbl,
                onclick: function () { openTaskModal(id, t); }
              }, h('i', { class: 'fa-regular fa-pen-to-square', 'aria-hidden': 'true' }))
            );
            rowActions.appendChild(
              h('button', {
                type: 'button',
                class: 'btn btn-ghost btn-xs btn-square text-base-content/60 hover:text-error',
                'aria-label': delLbl,
                title: delLbl,
                onclick: function () {
                  askConfirm(
                    i18n.t('確定要刪除「' + phaseText + '」嗎？', 'Delete stage "' + phaseText + '"?'),
                    function () { run(sync.remove(COL_TASKS, id)); },
                    { danger: true }
                  );
                }
              }, h('i', { class: 'fa-regular fa-trash-can', 'aria-hidden': 'true' }))
            );
            tdStatus.appendChild(rowActions);
          }

          var tr = h('tr', { class: 'hover:bg-base-200/40' }, tdTimeline, tdPhase, tdTopics, tdResources, tdRemarks, tdStatus);
          if (canReorderTasks) {
            tr.setAttribute('draggable', 'true');
            tr.addEventListener('dragstart', function (ev) {
              if (ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'SELECT' || ev.target.tagName === 'BUTTON')) {
                ev.preventDefault();
                return;
              }
              draggingTaskIdx = idx;
              tr.classList.add('dragging-row');
              if (ev.dataTransfer) {
                ev.dataTransfer.effectAllowed = 'move';
                ev.dataTransfer.setData('text/plain', String(idx));
              }
            });
            tr.addEventListener('dragend', function () {
              draggingTaskIdx = null;
              tr.classList.remove('dragging-row');
              taskTableBody.querySelectorAll('.drag-over-row').forEach(function (el) { el.classList.remove('drag-over-row'); });
            });
            tr.addEventListener('dragover', function (ev) {
              if (draggingTaskIdx === null || draggingTaskIdx === idx) return;
              ev.preventDefault();
              if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
              tr.classList.add('drag-over-row');
            });
            tr.addEventListener('dragleave', function () {
              tr.classList.remove('drag-over-row');
            });
            tr.addEventListener('drop', function (ev) {
              ev.preventDefault();
              tr.classList.remove('drag-over-row');
              var from = draggingTaskIdx;
              draggingTaskIdx = null;
              if (from !== null && from !== idx) {
                reorderHireTaskList(selectedHireId, from, idx);
              }
            });
          }
          taskTableBody.appendChild(tr);
        });
      }

      function renderWeekReview(reviewEntry, currentHire, stageObj) {
        reviewCurrentBadge.textContent = '';
        reviewDisplay.textContent = '';
        reviewForm.hidden = true;
        reviewDisplay.hidden = false;
        editReviewBtn.hidden = !canWrite;

        var stageTitle = stageObj.shortLabel + (stageObj.phase ? (' (' + stageObj.phase + ')') : '');

        if (!reviewEntry) {
          reviewDisplay.appendChild(
            h('div', { class: 'text-sm text-base-content/60 py-4 text-center bg-base-200/40 rounded-box' },
              i18n.t(
                '「' + stageTitle + '」尚未填寫 Mentor 進度評估。' + (canWrite ? '請點選右方「填寫 / 更新本階段評估」進行記錄。' : ''),
                'No Mentor checkpoint recorded for "' + stageTitle + '" yet. ' + (canWrite ? 'Click "Write / Update Evaluation" on the right to add one.' : '')
              )
            )
          );
          return;
        }

        var rev = reviewEntry.data;
        reviewCurrentBadge.appendChild(makeEvalBadge(rev.status));

        var grid = h('div', { class: 'grid grid-cols-1 sm:grid-cols-2 gap-3 mt-1' },
          h('div', { class: 'p-3 rounded-box bg-base-200/50 space-y-1' },
            h('div', { class: 'text-xs font-semibold text-base-content/60', text: i18n.t('Mentor 週評語與回饋 (Feedback & Action Items)', 'Mentor Feedback & Action Items') }),
            h('div', { class: 'text-sm whitespace-pre-wrap', text: rev.mentorComment || i18n.t('（無評語）', '(No comments)') })
          ),
          h('div', { class: 'p-3 rounded-box bg-base-200/50 space-y-1' },
            h('div', { class: 'text-xs font-semibold text-base-content/60', text: i18n.t('新人本階段心得與提問 (New Hire Reflection)', 'New Hire Reflection & Questions') }),
            h('div', { class: 'text-sm whitespace-pre-wrap', text: rev.traineeSummary || i18n.t('（尚無填寫心得）', '(No reflection yet)') })
          )
        );
        reviewDisplay.appendChild(grid);

        var footerText = i18n.t('評估人：', 'Reviewed by: ') + (rev.mentorName || currentHire.mentor || '-') +
          (rev.updatedAt ? ' · ' + i18n.t('更新時間：', 'Updated: ') + new Date(rev.updatedAt).toLocaleString(i18n.lang === 'en' ? 'en-US' : 'zh-TW') : '');
        reviewDisplay.appendChild(h('div', { class: 'text-xs text-base-content/60 text-right pt-1', text: footerText }));
      }

      function openTplForm(tplId, tplData) {
        editingTplId = tplId || null;
        tplFormTitle.textContent = (editingTplId
          ? i18n.t('編輯範本階段', 'Edit Template Stage')
          : i18n.t('新增範本階段', 'Add Template Stage')) + ' [' + activeTplSetName + ']';
        var list = getSortedTemplates(activeTplSetName);
        var nextWk = list.length + 1;
        var wk = (tplData && (tplData.week || tplData.order)) || nextWk;
        tplWeekInput.value = wk;
        tplTimelineInput.value = (tplData && tplData.timeline) || ('Week ' + wk);
        tplStatusInput.value = (tplData && TASK_STATUS_META[tplData.defaultStatus] ? tplData.defaultStatus : 'pending');
        tplPhaseInput.value = (tplData && tplData.phase) || '';
        tplTopicsInput.value = (tplData && tplData.keyTopics) || '';
        tplResourcesInput.value = (tplData && tplData.resources) || '';
        tplResourceUrlInput.value = (tplData && tplData.resourceUrl) || '';
        tplRemarksInput.value = (tplData && tplData.remarks) || '';
        tplItemForm.hidden = false;
        tplPhaseInput.focus();
      }

      function renderTemplateModalList() {
        if (!tplTableBody) return;
        var tplNames = getTemplateNames();
        if (tplNames.indexOf(activeTplSetName) === -1) {
          activeTplSetName = tplNames[0] || 'Teams';
        }
        if (tplSetSelect) {
          tplSetSelect.textContent = '';
          tplNames.forEach(function (n) {
            var count = getSortedTemplates(n).length;
            var opt = h('option', { value: n, text: n + ' (' + count + ')' });
            if (n === activeTplSetName) opt.selected = true;
            tplSetSelect.appendChild(opt);
          });
        }
        if (deleteTplSetBtn) {
          deleteTplSetBtn.hidden = (tplNames.length <= 1);
        }
        if (saveCurrentAsTplBtn) {
          saveCurrentAsTplBtn.hidden = !(selectedHireId && hiresMap[selectedHireId] && getHireTasks(selectedHireId).length > 0);
        }
        tplTableBody.textContent = '';
        var list = getSortedTemplates(activeTplSetName);
        if (!list.length) {
          tplTableBody.appendChild(
            h('tr', {},
              h('td', { colspan: '7', class: 'text-center py-6 text-base-content/60' },
                i18n.t('範本「' + activeTplSetName + '」目前沒有任何階段，請點選右上角「新增範本階段」建立。', 'No stages in template "' + activeTplSetName + '" yet. Click "Add Template Stage" above.')
              )
            )
          );
          return;
        }
        list.forEach(function (tpl, idx) {
          var id = tpl._id;
          var wk = Number(tpl.week) || Number(tpl.order) || 1;
          var tplLines = String(tpl.timeline || ('Week ' + wk)).split('\n');
          var tplMainLabel = (tplLines[0] || ('Week ' + wk)).trim();
          var tplSubLabel = tplLines.slice(1).join('\n').trim();
          var tdOrder = h('td', { class: 'font-semibold align-top whitespace-nowrap' },
            h('span', {
              class: 'drag-handle text-base-content/40 hover:text-primary mr-1.5',
              title: i18n.t('按住拖曳以調整順序', 'Drag to reorder')
            }, h('i', { class: 'fa-solid fa-grip-vertical text-xs', 'aria-hidden': 'true' })),
            String(wk)
          );
          var tdTplTimeline = h('td', { class: 'align-top space-y-1' },
            h('span', { class: 'badge badge-primary badge-sm font-semibold px-2.5 py-2 rounded-lg', text: tplMainLabel })
          );
          if (tplSubLabel) {
            tdTplTimeline.appendChild(h('div', { class: 'text-[11px] text-base-content/70 whitespace-pre-line', text: tplSubLabel }));
          }

          var upTplBtn = h('button', {
            type: 'button',
            class: 'btn btn-ghost btn-xs btn-square',
            title: i18n.t('上移 (對調)', 'Move Up'),
            onclick: function () { reorderTemplateList(activeTplSetName, idx, idx - 1); }
          }, h('i', { class: 'fa-solid fa-arrow-up text-xs', 'aria-hidden': 'true' }));
          if (idx === 0) upTplBtn.disabled = true;

          var downTplBtn = h('button', {
            type: 'button',
            class: 'btn btn-ghost btn-xs btn-square',
            title: i18n.t('下移 (對調)', 'Move Down'),
            onclick: function () { reorderTemplateList(activeTplSetName, idx, idx + 1); }
          }, h('i', { class: 'fa-solid fa-arrow-down text-xs', 'aria-hidden': 'true' }));
          if (idx === list.length - 1) downTplBtn.disabled = true;

          var tr = h('tr', { class: 'hover:bg-base-200/40', draggable: 'true' },
            tdOrder,
            tdTplTimeline,
            h('td', { class: 'align-top font-semibold', text: tpl.phase || '' }),
            h('td', { class: 'whitespace-pre-wrap align-top text-base-content/80', text: tpl.keyTopics || '' }),
            h('td', { class: 'whitespace-pre-wrap align-top text-base-content/80', text: tpl.resources || '-' }),
            h('td', { class: 'whitespace-pre-wrap align-top text-base-content/80', text: tpl.remarks || '-' }),
            h('td', { class: 'align-top text-center' },
              h('div', { class: 'flex items-center justify-center gap-0.5' },
                upTplBtn,
                downTplBtn,
                h('button', {
                  type: 'button',
                  class: 'btn btn-ghost btn-xs btn-square',
                  title: i18n.t('編輯此範本階段', 'Edit template stage'),
                  onclick: function () { openTplForm(id, tpl); }
                }, h('i', { class: 'fa-regular fa-pen-to-square', 'aria-hidden': 'true' })),
                h('button', {
                  type: 'button',
                  class: 'btn btn-ghost btn-xs btn-square text-base-content/60 hover:text-error',
                  title: i18n.t('刪除此範本階段', 'Delete template stage'),
                  onclick: function () {
                    askConfirm(
                      i18n.t('確定要從「' + activeTplSetName + '」課綱範本刪除「' + (tpl.phase || '') + '」嗎？', 'Remove "' + (tpl.phase || '') + '" from "' + activeTplSetName + '" template?'),
                      function () { run(sync.remove(COL_TEMPLATES, id)); },
                      { danger: true }
                    );
                  }
                }, h('i', { class: 'fa-regular fa-trash-can', 'aria-hidden': 'true' }))
              )
            )
          );
          tr.addEventListener('dragstart', function (ev) {
            if (ev.target && ev.target.tagName === 'BUTTON') {
              ev.preventDefault();
              return;
            }
            draggingTplIdx = idx;
            tr.classList.add('dragging-row');
            if (ev.dataTransfer) {
              ev.dataTransfer.effectAllowed = 'move';
              ev.dataTransfer.setData('text/plain', String(idx));
            }
          });
          tr.addEventListener('dragend', function () {
            draggingTplIdx = null;
            tr.classList.remove('dragging-row');
            tplTableBody.querySelectorAll('.drag-over-row').forEach(function (el) { el.classList.remove('drag-over-row'); });
          });
          tr.addEventListener('dragover', function (ev) {
            if (draggingTplIdx === null || draggingTplIdx === idx) return;
            ev.preventDefault();
            if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
            tr.classList.add('drag-over-row');
          });
          tr.addEventListener('dragleave', function () {
            tr.classList.remove('drag-over-row');
          });
          tr.addEventListener('drop', function (ev) {
            ev.preventDefault();
            tr.classList.remove('drag-over-row');
            var from = draggingTplIdx;
            draggingTplIdx = null;
            if (from !== null && from !== idx) {
              reorderTemplateList(activeTplSetName, from, idx);
            }
          });
          tplTableBody.appendChild(tr);
        });
      }
      function openHireModal(hireId, hireData) {
        editingHireId = hireId || null;
        hireModalTitle.textContent = editingHireId
          ? i18n.t('編輯新人資料', 'Edit New Hire')
          : i18n.t('新增新人', 'Add New Hire');
        hireNameInput.value = (hireData && hireData.name) || '';
        hireMentorInput.value = (hireData && hireData.mentor) || (ctx.session && ctx.session.name) || '';
        var savedDept = (hireData && hireData.roleTitle) || '';
        hireRoleInput.value = (savedDept === 'Exchange' || savedDept === 'Teams' || savedDept === 'ODSP') ? savedDept : 'Teams';
        hireDateInput.value = (hireData && hireData.startDate) || new Date().toISOString().slice(0, 10);
        hireSeedWrap.hidden = !!editingHireId;
        hireSeedCheckbox.checked = !editingHireId;
        if (hireModalTplSelect) {
          hireModalTplSelect.textContent = '';
          var tplNames = getTemplateNames();
          var defaultTpl = (hireData && hireData.selectedTemplate) || (tplNames.indexOf(hireRoleInput.value) !== -1 ? hireRoleInput.value : (tplNames[0] || 'Teams'));
          tplNames.forEach(function (n) {
            var opt = h('option', { value: n, text: n + ' (' + getSortedTemplates(n).length + i18n.t(' 階段)', ' stages)') });
            if (n === defaultTpl) opt.selected = true;
            hireModalTplSelect.appendChild(opt);
          });
          hireModalTplSelect.disabled = !hireSeedCheckbox.checked;
        }
        hireModal.showModal();
      }

      function openTaskModal(taskId, taskData) {
        editingTaskId = taskId || null;
        taskModalTitle.textContent = editingTaskId
          ? i18n.t('編輯讀書週期 / 階段', 'Edit Cycle / Stage')
          : i18n.t('新增讀書週期 / 階段', 'Add Cycle / Stage');
        var allTasks = getHireTasks(selectedHireId);
        var maxW = 0;
        allTasks.forEach(function (item) {
          var w = Number(item.data.week) || 1;
          if (w > maxW) maxW = w;
        });
        var defaultWk = selectedFilter === 'all' ? (maxW + 1) : Number(selectedFilter);
        var wkVal = (taskData && taskData.week) || defaultWk;
        var autoRange = calcDefaultRangeForTargetWeek(selectedHireId, wkVal);

        taskWeekInput.value = wkVal;
        taskTimelineInput.value = (taskData && taskData.timeline) || ('Week ' + wkVal);
        taskStartDateInput.value = (taskData && taskData.startDate) ? taskData.startDate : autoRange.startDate;
        taskEndDateInput.value = (taskData && taskData.endDate) ? taskData.endDate : autoRange.endDate;
        taskStatusInput.value = (taskData && TASK_STATUS_META[taskData.status] ? taskData.status : 'pending');
        taskTitleInput.value = (taskData && (taskData.phase || taskData.title)) || '';
        taskTopicsInput.value = (taskData && (taskData.keyTopics || taskData.traineeNote)) || '';
        taskResourceTextInput.value = (taskData && taskData.resources) || '';
        taskResourceInput.value = (taskData && taskData.resourceUrl) || '';
        taskNoteInput.value = (taskData && taskData.remarks) || '';
        taskModal.showModal();
      }

      if (canWrite) {
        addHireBtn.hidden = false;
        manageTemplateBtn.hidden = false;
        addTaskBtn.hidden = false;

        addHireBtn.addEventListener('click', function () {
          openHireModal(null, null);
        });

        applyTemplateBtn.addEventListener('click', function () {
          if (!selectedHireId || !hiresMap[selectedHireId]) return;
          var targetTpl = getActiveTemplateForHire(selectedHireId);
          var existingCount = getHireTasks(selectedHireId, targetTpl).length;
          var existingRevCount = Object.keys(getHireReviews(selectedHireId, targetTpl)).length;
          var msg = (existingCount > 0 || existingRevCount > 0)
            ? i18n.t(
                '確定要套用「' + targetTpl + '」課綱範本並覆蓋當下資料嗎？\n（目前此範本下共 ' + existingCount + ' 筆讀書階段與 ' + existingRevCount + ' 筆 Mentor 階段進度評估將一併重置）',
                'Apply "' + targetTpl + '" curriculum template and OVERWRITE current data?\n(' + existingCount + ' stage(s) and ' + existingRevCount + ' Mentor checkpoint(s) will be reset)'
              )
            : i18n.t(
                '確定要套用「' + targetTpl + '」課綱範本嗎？',
                'Apply "' + targetTpl + '" curriculum template?'
              );
          askConfirm(
            msg,
            function () {
              selectedFilter = 'all';
              selectedReviewWeek = 1;
              isEditingReview = false;
              run(applyCurriculumTemplateToHire(selectedHireId, null, true, targetTpl));
            },
            { okLabel: i18n.t('套用並重置', 'Apply & Reset') }
          );
        });

        manageTemplateBtn.addEventListener('click', function () {
          tplItemForm.hidden = true;
          editingTplId = null;
          if (selectedHireId && hiresMap[selectedHireId]) {
            activeTplSetName = getActiveTemplateForHire(selectedHireId);
          }
          renderTemplateModalList();
          tplListModal.showModal();
        });

        if (tplSetSelect) {
          tplSetSelect.addEventListener('change', function () {
            activeTplSetName = tplSetSelect.value || 'Teams';
            tplItemForm.hidden = true;
            editingTplId = null;
            renderTemplateModalList();
          });
        }

        if (createTplSetBtn && newTplSetNameInput) {
          createTplSetBtn.addEventListener('click', function () {
            var newName = newTplSetNameInput.value.trim().slice(0, 60);
            if (!newName) return;
            if (customTplSetNames.indexOf(newName) === -1) {
              customTplSetNames.push(newName);
            }
            activeTplSetName = newName;
            newTplSetNameInput.value = '';
            renderTemplateModalList();
            renderAll();
            openTplForm(null, null);
          });
        }

        if (deleteTplSetBtn) {
          deleteTplSetBtn.addEventListener('click', function () {
            var tplNames = getTemplateNames();
            if (tplNames.length <= 1) return;
            var targetSet = activeTplSetName;
            var items = getSortedTemplates(targetSet);
            askConfirm(
              i18n.t('確定要刪除整個課綱範本「' + targetSet + '」（共 ' + items.length + ' 個階段）嗎？', 'Delete entire curriculum template "' + targetSet + '" (' + items.length + ' stages)?'),
              function () {
                customTplSetNames = customTplSetNames.filter(function (n) { return n !== targetSet; });
                var delOps = items.map(function (it) { return sync.remove(COL_TEMPLATES, it._id); });
                activeTplSetName = 'Teams';
                run(Promise.all(delOps).then(function () {
                  renderTemplateModalList();
                  renderAll();
                }));
              },
              { danger: true }
            );
          });
        }

        tplListCloseBtn.addEventListener('click', function () {
          tplListModal.close();
        });

        addTplItemBtn.addEventListener('click', function () {
          openTplForm(null, null);
        });

        tplFormCancelBtn.addEventListener('click', function () {
          tplItemForm.hidden = true;
          editingTplId = null;
        });

        tplItemForm.addEventListener('submit', function (e) {
          e.preventDefault();
          var wk = Math.max(1, Math.min(52, Number(tplWeekInput.value) || 1));
          var timeline = tplTimelineInput.value.trim().slice(0, 120);
          var defaultStatus = tplStatusInput.value || 'pending';
          var phase = tplPhaseInput.value.trim().slice(0, 200);
          var keyTopics = tplTopicsInput.value.trim().slice(0, 4000);
          var resources = tplResourcesInput.value.trim().slice(0, 500);
          var resourceUrl = tplResourceUrlInput.value.trim().slice(0, 500);
          var remarks = tplRemarksInput.value.trim().slice(0, 2000);
          if (!phase || !timeline) return;

          var id = editingTplId || ('tpl_' + sync.newId());
          var payload = {
            templateName: activeTplSetName || 'Teams',
            order: wk,
            week: wk,
            timeline: timeline,
            phase: phase,
            keyTopics: keyTopics,
            resources: resources,
            resourceUrl: resourceUrl,
            remarks: remarks,
            defaultStatus: defaultStatus,
            updatedAt: Date.now()
          };
          tplItemForm.hidden = true;
          editingTplId = null;
          run(sync.save(COL_TEMPLATES, id, payload));
        });

        saveCurrentAsTplBtn.addEventListener('click', function () {
          if (!selectedHireId) return;
          var currentTasks = getHireTasks(selectedHireId);
          if (!currentTasks.length) {
            showErr(new Error(i18n.t('目前選定的新人尚無任何課綱階段可存為範本。', 'Current new hire has no study stages to save as template.')));
            return;
          }
          var targetSet = activeTplSetName || 'Teams';
          var confirmMsg = i18n.t(
            '確定要將目前新人的 ' + currentTasks.length + ' 個階段覆蓋儲存至「' + targetSet + '」課綱範本嗎？',
            'Overwrite template "' + targetSet + '" with the ' + currentTasks.length + ' stages from the current new hire?'
          );
          askConfirm(confirmMsg, function () {
            var oldSetItems = getSortedTemplates(targetSet);
            var removeOps = oldSetItems.map(function (it) {
              return sync.remove(COL_TEMPLATES, it._id);
            });
            run(
              Promise.all(removeOps).then(function () {
                var saveOps = currentTasks.map(function (item, idx) {
                  var t = item.data;
                  var wk = Number(t.week) || (idx + 1);
                  return sync.save(COL_TEMPLATES, 'tpl_' + sync.newId(), {
                    templateName: targetSet,
                    order: wk,
                    week: wk,
                    timeline: t.timeline || ('Week ' + wk),
                    phase: t.phase || t.title || '',
                    keyTopics: t.keyTopics || t.traineeNote || '',
                    resources: t.resources || '',
                    resourceUrl: t.resourceUrl || '',
                    remarks: t.remarks || '',
                    defaultStatus: t.status === 'final_eval' ? 'final_eval' : 'pending',
                    updatedAt: Date.now()
                  });
                });
                return Promise.all(saveOps);
              })
            );
          });
        });

        editHireBtn.addEventListener('click', function () {
          if (!selectedHireId || !hiresMap[selectedHireId]) return;
          openHireModal(selectedHireId, hiresMap[selectedHireId]);
        });

        deleteHireBtn.addEventListener('click', function () {
          if (!selectedHireId || !hiresMap[selectedHireId]) return;
          var hr = hiresMap[selectedHireId];
          askConfirm(
            i18n.t('確定要刪除新人「' + (hr.name || '') + '」及其所有讀書計畫與評估紀錄嗎？', 'Delete new hire "' + (hr.name || '') + '" and all their study stages and evaluations?'),
            function () {
              var targetHireId = selectedHireId;
              var promises = [sync.remove(COL_HIRES, targetHireId)];
              Object.keys(tasksMap).forEach(function (tid) {
                if (tasksMap[tid] && tasksMap[tid].hireId === targetHireId) {
                  promises.push(sync.remove(COL_TASKS, tid));
                }
              });
              Object.keys(reviewsMap).forEach(function (rid) {
                if (reviewsMap[rid] && reviewsMap[rid].hireId === targetHireId) {
                  promises.push(sync.remove(COL_REVIEWS, rid));
                }
              });
              selectedHireId = '';
              saveSelectedHirePref('');
              run(Promise.all(promises));
            },
            { danger: true }
          );
        });

        if (hireSeedCheckbox && hireModalTplSelect) {
          hireSeedCheckbox.addEventListener('change', function () {
            hireModalTplSelect.disabled = !hireSeedCheckbox.checked;
          });
        }

        if (hireRoleInput && hireModalTplSelect) {
          hireRoleInput.addEventListener('change', function () {
            var dept = hireRoleInput.value;
            if (getTemplateNames().indexOf(dept) !== -1) {
              hireModalTplSelect.value = dept;
            }
          });
        }

        hireModalCancel.addEventListener('click', function () {
          hireModal.close();
        });

        hireForm.addEventListener('submit', function (e) {
          e.preventDefault();
          var name = hireNameInput.value.trim().slice(0, 100);
          var mentor = hireMentorInput.value.trim().slice(0, 100);
          var roleTitle = hireRoleInput.value.trim().slice(0, 100);
          var startDate = hireDateInput.value.trim().slice(0, 30);
          if (!name || !mentor) return;

          var isNew = !editingHireId;
          var shouldSeed = isNew && hireSeedCheckbox.checked;
          var chosenTpl = (hireModalTplSelect && hireModalTplSelect.value) || 'Teams';
          var id = editingHireId || sync.newId();
          var payload = {
            name: name,
            mentor: mentor,
            roleTitle: roleTitle,
            startDate: startDate,
            updatedAt: Date.now()
          };
          if (isNew) {
            payload.createdAt = Date.now();
            payload.selectedTemplate = chosenTpl;
            selectedHireId = id;
            saveSelectedHirePref(id);
          }
          hireModal.close();
          run(
            sync.save(COL_HIRES, id, payload).then(function () {
              if (shouldSeed) {
                return applyCurriculumTemplateToHire(id, startDate, false, chosenTpl);
              }
            })
          );
        });

        quickAddCycleBtn.addEventListener('click', function () {
          if (!selectedHireId) return;
          var savedFilter = selectedFilter;
          selectedFilter = 'all';
          openTaskModal(null, null);
          selectedFilter = savedFilter;
        });

        deleteCycleBtn.addEventListener('click', function () {
          if (!selectedHireId || selectedFilter === 'all') return;
          var targetWk = Number(selectedFilter);
          var wkTasks = getHireTasks(selectedHireId).filter(function (t) { return Number(t.data.week) === targetWk; });
          var revs = getHireReviews(selectedHireId);
          var wkRev = revs[targetWk];
          var confirmMsg = i18n.t(
            '確定要刪除整個週期（Stage / Week ' + targetWk + '，共 ' + wkTasks.length + ' 筆項目）及其 Mentor 評估紀錄嗎？',
            'Delete entire cycle (Stage / Week ' + targetWk + ', ' + wkTasks.length + ' items) and its Mentor evaluation?'
          );
          askConfirm(confirmMsg, function () {
            var promises = wkTasks.map(function (t) { return sync.remove(COL_TASKS, t.id); });
            if (wkRev) promises.push(sync.remove(COL_REVIEWS, wkRev.id));
            selectedFilter = 'all';
            run(Promise.all(promises));
          }, { danger: true });
        });

        autoDateBtn.addEventListener('click', function () {
          if (!selectedHireId || !hiresMap[selectedHireId]) return;
          var hr = hiresMap[selectedHireId];
          function applyBatchDates(baseDate) {
            var allTasks = getHireTasks(selectedHireId);
            var promises = allTasks.map(function (item) {
              var wk = Number(item.data.week) || 1;
              var r = calcWeekRangeFromHireStart(baseDate, wk);
              return sync.save(COL_TASKS, item.id, {
                startDate: r.startDate,
                endDate: r.endDate,
                updatedAt: Date.now()
              });
            });
            run(Promise.all(promises));
          }
          if (hr.startDate) {
            applyBatchDates(hr.startDate);
          } else {
            askConfirm(
              i18n.t('請選擇新人的到職日（系統將以此自動推算各週期 5 個工作日範圍）：', 'Select start date to auto-calculate weekly 5-workday ranges:'),
              function (pickedDate) {
                if (!/^\d{4}-\d{2}-\d{2}$/.test(pickedDate)) return;
                run(sync.save(COL_HIRES, selectedHireId, { startDate: pickedDate, updatedAt: Date.now() }));
                applyBatchDates(pickedDate);
              },
              { promptDate: true }
            );
          }
        });

        addTaskBtn.addEventListener('click', function () {
          if (!selectedHireId) return;
          openTaskModal(null, null);
        });

        function syncModalWorkEndDate() {
          var sVal = taskStartDateInput.value;
          if (!sVal) return;
          var autoEnd = calcDefaultWorkEndDate(sVal);
          if (autoEnd) taskEndDateInput.value = autoEnd;
        }
        taskStartDateInput.addEventListener('change', syncModalWorkEndDate);
        taskStartDateInput.addEventListener('input', syncModalWorkEndDate);

        // 當在新增視窗改變「週期順序 (Week N)」時，自動根據上一週延伸計算預設起訖日
        taskWeekInput.addEventListener('change', function () {
          if (editingTaskId || !selectedHireId) return;
          var wk = Math.max(1, Math.min(52, Number(taskWeekInput.value) || 1));
          var r = calcDefaultRangeForTargetWeek(selectedHireId, wk);
          if (r.startDate) taskStartDateInput.value = r.startDate;
          if (r.endDate) taskEndDateInput.value = r.endDate;
          if (/^Week\s+\d+$/i.test(taskTimelineInput.value.trim())) {
            taskTimelineInput.value = 'Week ' + wk;
          }
        });

        taskModalCancel.addEventListener('click', function () {
          taskModal.close();
        });

        taskForm.addEventListener('submit', function (e) {
          e.preventDefault();
          if (!selectedHireId) return;
          var wk = Math.max(1, Math.min(52, Number(taskWeekInput.value) || 1));
          var timeline = taskTimelineInput.value.trim().slice(0, 120);
          var startDate = taskStartDateInput.value.trim().slice(0, 30);
          var endDate = taskEndDateInput.value.trim().slice(0, 30);
          if (startDate && !endDate) {
            endDate = calcDefaultWorkEndDate(startDate);
          }
          var st = taskStatusInput.value || 'pending';
          var phase = taskTitleInput.value.trim().slice(0, 200);
          var topics = taskTopicsInput.value.trim().slice(0, 4000);
          var resources = taskResourceTextInput.value.trim().slice(0, 500);
          var resUrl = taskResourceInput.value.trim().slice(0, 500);
          var remarks = taskNoteInput.value.trim().slice(0, 2000);
          if (!phase || !timeline) return;

          var id = editingTaskId || sync.newId();
          var activeHireTpl = getActiveTemplateForHire(selectedHireId);
          var payload = {
            hireId: selectedHireId,
            templateName: activeHireTpl,
            week: wk,
            timeline: timeline,
            startDate: startDate,
            endDate: endDate,
            phase: phase,
            title: phase,
            keyTopics: topics,
            resources: resources,
            resourceUrl: resUrl,
            remarks: remarks,
            status: st,
            updatedAt: Date.now(),
            updatedBy: (ctx.session && ctx.session.name) || ''
          };
          if (!editingTaskId) {
            payload.createdAt = Date.now();
          }
          taskModal.close();
          var ops = [sync.save(COL_TASKS, id, payload)];
          if (endDate) {
            ops = ops.concat(buildCascadedTaskDateUpdates(selectedHireId, wk, endDate));
          }
          run(Promise.all(ops));
        });

        editReviewBtn.addEventListener('click', function () {
          if (!selectedHireId) return;
          var revs = getHireReviews(selectedHireId);
          var curr = revs[selectedReviewWeek] ? revs[selectedReviewWeek].data : null;
          var hr = hiresMap[selectedHireId] || {};
          isEditingReview = true;
          reviewStatusInput.value = (curr && curr.status) || 'on_track';
          reviewMentorInput.value = (curr && curr.mentorName) || hr.mentor || (ctx.session && ctx.session.name) || '';
          reviewCommentInput.value = (curr && curr.mentorComment) || '';
          reviewSummaryInput.value = (curr && curr.traineeSummary) || '';
          reviewDisplay.hidden = true;
          reviewForm.hidden = false;
          editReviewBtn.hidden = true;
        });

        cancelReviewBtn.addEventListener('click', function () {
          isEditingReview = false;
          renderAll();
        });

        reviewForm.addEventListener('submit', function (e) {
          e.preventDefault();
          if (!selectedHireId) return;
          var activeHireTpl = getActiveTemplateForHire(selectedHireId);
          var revs = getHireReviews(selectedHireId, activeHireTpl);
          var existing = revs[selectedReviewWeek];
          var safeTplSlug = activeHireTpl.replace(/[^A-Za-z0-9_-]/g, '_');
          var id = existing ? existing.id : (selectedHireId + '_' + safeTplSlug + '_w' + selectedReviewWeek);
          var payload = {
            hireId: selectedHireId,
            templateName: activeHireTpl,
            week: selectedReviewWeek,
            status: reviewStatusInput.value || 'on_track',
            mentorName: reviewMentorInput.value.trim().slice(0, 100),
            mentorComment: reviewCommentInput.value.trim().slice(0, 3000),
            traineeSummary: reviewSummaryInput.value.trim().slice(0, 3000),
            updatedAt: Date.now(),
            updatedBy: (ctx.session && ctx.session.name) || ''
          };
          isEditingReview = false;
          run(sync.save(COL_REVIEWS, id, payload));
        });
      }

      if (copyTableBtn) {
        copyTableBtn.addEventListener('click', function () {
          copyStudyPlanTable();
        });
      }

      if (exportPptBtn) {
        exportPptBtn.addEventListener('click', function () {
          exportStudyPlanPpt();
        });
      }

      if (hireTplSelect) {
        hireTplSelect.addEventListener('change', function () {
          if (!selectedHireId || !hiresMap[selectedHireId]) return;
          var chosenTpl = hireTplSelect.value || 'Teams';
          selectedFilter = 'all';
          selectedReviewWeek = 1;
          isEditingReview = false;
          if (canWrite) {
            run(
              sync.save(COL_HIRES, selectedHireId, { selectedTemplate: chosenTpl, updatedAt: Date.now() }).then(function () {
                if (getHireTasks(selectedHireId, chosenTpl).length === 0 && getSortedTemplates(chosenTpl).length > 0) {
                  return applyCurriculumTemplateToHire(selectedHireId, null, false, chosenTpl);
                }
              })
            );
          } else {
            hiresMap[selectedHireId].selectedTemplate = chosenTpl;
            renderAll();
          }
        });
      }

      hireSelect.addEventListener('change', function () {
        selectedHireId = hireSelect.value;
        saveSelectedHirePref(selectedHireId);
        selectedFilter = 'all';
        selectedReviewWeek = 1;
        isEditingReview = false;
        renderAll();
      });

      reviewStageSelect.addEventListener('change', function () {
        selectedReviewWeek = Number(reviewStageSelect.value) || 1;
        isEditingReview = false;
        renderAll();
      });

      refreshBtn.addEventListener('click', function () {
        subHires.refresh();
        subTasks.refresh();
        subReviews.refresh();
        subTemplates.refresh();
      });

      i18n.onChange(function () {
        renderAll();
      });

      var subHires = sync.subscribe(COL_HIRES, {
        onChange: function (map) { hiresMap = map || {}; renderAll(); },
        onError: showErr,
        onStatus: function (s) { curSyncStatus = s; statusEl.textContent = getStatusLabel(s); }
      });

      var subTasks = sync.subscribe(COL_TASKS, {
        onChange: function (map) { tasksMap = map || {}; renderAll(); },
        onError: showErr,
        onStatus: function () {}
      });

      var subReviews = sync.subscribe(COL_REVIEWS, {
        onChange: function (map) { reviewsMap = map || {}; renderAll(); },
        onError: showErr,
        onStatus: function () {}
      });

      var subTemplates = sync.subscribe(COL_TEMPLATES, {
        onChange: function (map) {
          templatesMap = map || {};
          renderTemplateModalList();
          renderAll();
        },
        onError: showErr,
        onStatus: function () {}
      });
    }
  };
})();


