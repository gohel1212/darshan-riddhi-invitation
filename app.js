/* Gujarati Wedding Invitation Name Generator - Main Application */

(() => {
  const EXPORT_DPI_SCALE = 4; // 4x = 288 DPI crisp Gujarati rendering
  const STORAGE_KEY_GUESTS = 'guj_inv_guests_v1';
  const STORAGE_KEY_SETTINGS = 'guj_inv_settings_v1';

  const SAMPLE_GUEST = {
    name: 'શ્રી રમેશભાઈ મગનભાઈ પટેલ',
    line2: 'સહપરિવાર, કેશોદ'
  };

  // Pre-calibrated slot presets (percentages of page width & height)
  const PDF_PRESETS = {
    'GOHEL.pdf': {
      0: {
        enabled: true,
        xPct: 33.2,
        yPct: 53.7,
        maxWidthPct: 42.3,
        line2XPct: 26.0,
        line2MaxWidthPct: 49.5,
        lineGapPct: 2.9,
        overflowMode: 'wrap',
        includeLine2: true,
        fontSizePt: 14,
        align: 'left'
      },
      2: {
        enabled: true,
        xPct: 42.8,
        yPct: 21.8,
        maxWidthPct: 48.2,
        line2XPct: 42.8,
        line2MaxWidthPct: 48.2,
        lineGapPct: 2.6,
        overflowMode: 'shrink',
        includeLine2: true,
        fontSizePt: 13,
        align: 'left'
      }
    },
    'GOHEL = card.pdf': {
      1: {
        enabled: true,
        xPct: 19.5,
        yPct: 27.6,
        maxWidthPct: 69.5,
        line2XPct: 19.5,
        line2MaxWidthPct: 69.5,
        lineGapPct: 2.8,
        overflowMode: 'shrink',
        includeLine2: true,
        fontSizePt: 12.5,
        align: 'left'
      }
    }
  };

  const state = {
    serverMode: false,
    outputDir: '',
    availablePdfs: [],
    currentPdfName: '',
    basePdfBytes: null, // Uint8Array
    pdfJsDoc: null,
    numPages: 0,
    activePageIndex: 0,
    pageDimensions: [], // [{ width, height }] in PDF points
    pageConfigs: {}, // { [pdfName]: { [pageIdx]: slotConfig } }
    style: {
      fontFamily: 'Noto Serif Gujarati',
      fontWeight: '600',
      color: '#6E1F1A',
      prefix: '',
      suffix: '',
      fileNaming: 'numbered',
      subfolder: ''
    },
    guests: [], // [{ id, name, line2 }]
    previewGuestIndex: 0,
    searchQuery: '',
    sheetRows: [], // raw 2D array from uploaded sheet
    sheetFileName: '',
    isGenerating: false,
    cancelRequested: false,
    dirHandle: null,
    renderTask: null
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function showToast(msg, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type === 'success' ? 'toast-success' : type === 'error' ? 'toast-error' : ''}`;
    el.textContent = msg;
    $('toastContainer').appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  function encodeB64Utf8(str) {
    const bytes = new TextEncoder().encode(str || '');
    let bin = '';
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
  }

  function defaultSlotConfig(pageIndex) {
    return {
      enabled: false,
      xPct: 25,
      yPct: 45,
      maxWidthPct: 55,
      line2XPct: 25,
      line2MaxWidthPct: 55,
      lineGapPct: 2.9,
      overflowMode: 'shrink',
      includeLine2: true,
      fontSizePt: 14,
      align: 'left'
    };
  }

  function getSlotConfig(pageIndex = state.activePageIndex) {
    const pdfKey = state.currentPdfName || '__custom__';
    if (!state.pageConfigs[pdfKey]) {
      state.pageConfigs[pdfKey] = {};
    }
    if (!state.pageConfigs[pdfKey][pageIndex]) {
      const preset = PDF_PRESETS[pdfKey]?.[pageIndex];
      state.pageConfigs[pdfKey][pageIndex] = preset
        ? { ...defaultSlotConfig(pageIndex), ...preset }
        : defaultSlotConfig(pageIndex);
    }
    return state.pageConfigs[pdfKey][pageIndex];
  }

  function saveStateToStorage() {
    try {
      localStorage.setItem(STORAGE_KEY_GUESTS, JSON.stringify(state.guests));
      localStorage.setItem(
        STORAGE_KEY_SETTINGS,
        JSON.stringify({
          style: state.style,
          pageConfigs: state.pageConfigs,
          currentPdfName: state.currentPdfName
        })
      );
    } catch {
      // ignore quota errors
    }
  }

  function loadStateFromStorage() {
    try {
      const gRaw = localStorage.getItem(STORAGE_KEY_GUESTS);
      if (gRaw) {
        const parsed = JSON.parse(gRaw);
        if (Array.isArray(parsed)) state.guests = parsed;
      }
      const sRaw = localStorage.getItem(STORAGE_KEY_SETTINGS);
      if (sRaw) {
        const parsed = JSON.parse(sRaw);
        if (parsed.style) state.style = { ...state.style, ...parsed.style };
        if (parsed.pageConfigs) state.pageConfigs = parsed.pageConfigs;
        if (parsed.currentPdfName) state.currentPdfName = parsed.currentPdfName;
      }
    } catch {
      // ignore corrupted storage
    }
  }

  // =========================================================================
  // INITIALIZATION
  // =========================================================================
  async function init() {
    loadStateFromStorage();
    bindEvents();
    syncStyleInputs();
    renderGuestTable();

    try {
      await window.__libLoadPromises;
    } catch (err) {
      showToast('Failed to load PDF/Excel libraries. Please check internet connection.', 'error');
      console.error(err);
      return;
    }

    if (window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    }

    // Wait for Gujarati web fonts
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => renderOverlayPreview());
    }

    await detectServerAndLoadPdfs();
  }

  async function detectServerAndLoadPdfs() {
    const badge = $('serverBadge');
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data.ok) {
          state.serverMode = true;
          state.outputDir = data.outputDir || '';
          badge.textContent = 'Local Folder Save Ready';
          badge.className = 'status-pill status-ok';

          const pdfRes = await fetch('/api/pdfs', { cache: 'no-store' });
          const pdfData = await pdfRes.json();
          state.availablePdfs = pdfData.pdfs || [];
          populatePdfDropdown();

          if (state.availablePdfs.length > 0) {
            const preferred =
              state.availablePdfs.find((p) => p.name === state.currentPdfName)?.name ||
              state.availablePdfs.find((p) => p.name === 'GOHEL.pdf')?.name ||
              state.availablePdfs[0].name;
            await loadServerPdf(preferred);
          }
          return;
        }
      }
    } catch {
      // Not running behind server.ps1
    }

    state.serverMode = false;
    badge.textContent = 'Live Web Mode (Browser / ZIP)';
    badge.className = 'status-pill status-browser';
    $('btnOpenOutput').classList.add('hidden');

    // Auto-load static PDFs when hosted on GitHub Pages / static hosting
    const staticCandidates = window.__STATIC_PDFS__ || [
      { name: 'GOHEL.pdf', urls: ['./GOHEL.pdf', '../GOHEL.pdf'] },
      { name: 'GOHEL = card.pdf', urls: ['./GOHEL-card.pdf', './GOHEL = card.pdf', '../GOHEL = card.pdf'] }
    ];
    state.availablePdfs = [];
    for (const item of staticCandidates) {
      for (const u of item.urls) {
        try {
          const headRes = await fetch(u, { method: 'HEAD' });
          if (headRes.ok) {
            const sz = parseInt(headRes.headers.get('content-length') || '0', 10);
            state.availablePdfs.push({ name: item.name, size: sz, url: u });
            break;
          }
        } catch {
          // try next
        }
      }
    }
    populatePdfDropdown();
    if (state.availablePdfs.length > 0) {
      const preferred =
        state.availablePdfs.find((p) => p.name === state.currentPdfName) || state.availablePdfs[0];
      await loadStaticPdf(preferred);
    } else {
      showToast('Tip: Upload your PDF or run Start_Invitation_Generator.bat locally.', 'info');
    }
  }

  async function loadStaticPdf(pdfEntry) {
    try {
      const res = await fetch(pdfEntry.url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = await res.arrayBuffer();
      await loadPdfBytes(new Uint8Array(buf), pdfEntry.name);
    } catch (err) {
      showToast(`Could not load ${pdfEntry.name}: ${err.message}`, 'error');
    }
  }

  function populatePdfDropdown() {
    const sel = $('pdfTemplateSelect');
    sel.innerHTML = '';
    if (state.availablePdfs.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '-- Select or Upload PDF --';
      sel.appendChild(opt);
      return;
    }
    state.availablePdfs.forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p.name;
      const mb = (p.size / (1024 * 1024)).toFixed(1);
      opt.textContent = `${p.name} (${mb} MB)`;
      sel.appendChild(opt);
    });
    if (state.currentPdfName) {
      sel.value = state.currentPdfName;
    }
  }

  async function loadServerPdf(name) {
    try {
      const res = await fetch('/pdfs/' + encodeURIComponent(name));
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = await res.arrayBuffer();
      await loadPdfBytes(new Uint8Array(buf), name);
    } catch (err) {
      showToast(`Could not load ${name}: ${err.message}`, 'error');
    }
  }

  async function loadPdfBytes(uint8Bytes, pdfName) {
    state.currentPdfName = pdfName;
    state.basePdfBytes = uint8Bytes;

    // Auto-suggest subfolder based on PDF name if user hasn't typed a custom one
    if (!state.style.subfolder) {
      if (pdfName.toLowerCase().includes('card')) {
        $('ctrlSubfolder').placeholder = 'e.g. Reception_Card';
      } else {
        $('ctrlSubfolder').placeholder = 'e.g. Main_Invitation';
      }
    }

    // Load in pdf.js (pass a copy so pdf.js worker doesn't detach our basePdfBytes!)
    const loadingTask = window.pdfjsLib.getDocument({ data: uint8Bytes.slice() });
    state.pdfJsDoc = await loadingTask.promise;
    state.numPages = state.pdfJsDoc.numPages;

    // Collect exact PDF point dimensions for every page
    state.pageDimensions = [];
    for (let i = 1; i <= state.numPages; i++) {
      const page = await state.pdfJsDoc.getPage(i);
      const vp = page.getViewport({ scale: 1 });
      state.pageDimensions.push({ width: vp.width, height: vp.height });
    }

    // Initialize presets if this PDF hasn't been configured yet
    for (let i = 0; i < state.numPages; i++) {
      getSlotConfig(i);
    }

    // Jump to first enabled page (if any)
    let firstEnabled = 0;
    for (let i = 0; i < state.numPages; i++) {
      if (getSlotConfig(i).enabled) {
        firstEnabled = i;
        break;
      }
    }
    state.activePageIndex = firstEnabled;

    populatePdfDropdown();
    $('pdfTemplateSelect').value = pdfName;
    renderPageTabs();
    await renderActivePdfPage();
    saveStateToStorage();
  }

  // =========================================================================
  // PAGE TABS & PREVIEW RENDERING
  // =========================================================================
  function renderPageTabs() {
    const container = $('pageTabs');
    container.innerHTML = '';
    for (let i = 0; i < state.numPages; i++) {
      const cfg = getSlotConfig(i);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `page-pill ${i === state.activePageIndex ? 'active' : ''} ${cfg.enabled ? 'enabled' : ''}`;
      btn.innerHTML = `<span class="page-dot"></span>Page ${i + 1}`;
      btn.addEventListener('click', async () => {
        state.activePageIndex = i;
        renderPageTabs();
        await renderActivePdfPage();
      });
      container.appendChild(btn);
    }

    const activeCfg = getSlotConfig(state.activePageIndex);
    $('chkPageEnabled').checked = !!activeCfg.enabled;
    $('activePageNameLabel').textContent = `Page ${state.activePageIndex + 1}`;
    syncPageControls();
  }

  function syncPageControls() {
    const cfg = getSlotConfig(state.activePageIndex);
    $('ctrlXPct').value = Number(cfg.xPct).toFixed(1);
    $('ctrlYPct').value = Number(cfg.yPct).toFixed(1);
    $('ctrlMaxWidthPct').value = Number(cfg.maxWidthPct).toFixed(1);
    $('ctrlLine2XPct').value = Number(cfg.line2XPct).toFixed(1);
    $('ctrlLineGapPct').value = Number(cfg.lineGapPct).toFixed(1);
    $('ctrlOverflowMode').value = cfg.overflowMode || 'shrink';
    $('chkIncludeLine2OnPage').checked = cfg.includeLine2 !== false;
    $('ctrlFontSize').value = cfg.fontSizePt;
    $('ctrlAlign').value = cfg.align || 'left';
  }

  function syncStyleInputs() {
    $('ctrlFontFamily').value = state.style.fontFamily;
    $('ctrlFontWeight').value = state.style.fontWeight;
    $('ctrlColor').value = state.style.color;
    $('ctrlPrefix').value = state.style.prefix;
    $('ctrlSuffix').value = state.style.suffix;
    $('ctrlFileNaming').value = state.style.fileNaming;
    $('ctrlSubfolder').value = state.style.subfolder;

    document.querySelectorAll('.swatch').forEach((sw) => {
      sw.classList.toggle('active', sw.dataset.color.toLowerCase() === state.style.color.toLowerCase());
    });
  }

  async function renderActivePdfPage() {
    if (!state.pdfJsDoc) return;
    const page = await state.pdfJsDoc.getPage(state.activePageIndex + 1);

    // Target crisp preview width fitting container cleanly on desktop & mobile
    const baseVp = page.getViewport({ scale: 1 });
    const wrap = $('pdfRenderCanvas').closest('.canvas-stage-wrap');
    const availW = wrap ? Math.max(240, wrap.clientWidth - 22) : 680;
    const targetCssWidth = Math.min(680, availW);
    const cssScale = targetCssWidth / baseVp.width;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const renderVp = page.getViewport({ scale: cssScale * dpr });
    const pdfCanvas = $('pdfRenderCanvas');
    const overlayCanvas = $('overlayPreviewCanvas');

    pdfCanvas.width = Math.round(renderVp.width);
    pdfCanvas.height = Math.round(renderVp.height);
    pdfCanvas.style.width = `${Math.round(baseVp.width * cssScale)}px`;
    pdfCanvas.style.height = `${Math.round(baseVp.height * cssScale)}px`;

    overlayCanvas.width = pdfCanvas.width;
    overlayCanvas.height = pdfCanvas.height;

    const ctx = pdfCanvas.getContext('2d');
    if (state.renderTask) {
      try {
        state.renderTask.cancel();
      } catch {
        // ignore
      }
    }
    state.renderTask = page.render({ canvasContext: ctx, viewport: renderVp });
    try {
      await state.renderTask.promise;
    } catch (err) {
      if (err && err.name === 'RenderingCancelledException') return;
      throw err;
    }

    renderOverlayPreview();
  }

  function getActivePreviewGuest() {
    if (state.guests.length === 0) {
      return { guest: SAMPLE_GUEST, index: -1, total: 0 };
    }
    const idx = Math.max(0, Math.min(state.previewGuestIndex, state.guests.length - 1));
    state.previewGuestIndex = idx;
    return { guest: state.guests[idx], index: idx, total: state.guests.length };
  }

  // =========================================================================
  // SHARED GUJARATI TEXT LAYOUT ENGINE (used by BOTH Preview & PDF Export!)
  // =========================================================================
  function buildFullMainText(guest) {
    const p = (state.style.prefix || '').trim();
    const s = (state.style.suffix || '').trim();
    const n = (guest.name || '').trim();
    return [p, n, s].filter(Boolean).join(' ');
  }

  function makeFontString(fontSizePt) {
    const weight = state.style.fontWeight || '600';
    const fam = state.style.fontFamily || 'Noto Serif Gujarati';
    return `${weight} ${fontSizePt}px "${fam}", "Nirmala UI", "Shruti", sans-serif`;
  }

  function wrapParagraph(ctx, text, firstLineMaxPt, nextLineMaxPt, isFirstGlobalLine) {
    const words = text.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    const lines = [];
    let current = '';
    let maxForCurrent = isFirstGlobalLine ? firstLineMaxPt : nextLineMaxPt;

    for (const w of words) {
      const candidate = current ? current + ' ' + w : w;
      if (ctx.measureText(candidate).width <= maxForCurrent || !current) {
        current = candidate;
      } else {
        lines.push(current);
        current = w;
        maxForCurrent = nextLineMaxPt;
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  function computeTextLayout(ctx, pageWidthPt, pageHeightPt, slotCfg, guest) {
    const align = slotCfg.align || 'left';
    const baseFontSize = Number(slotCfg.fontSizePt) || 14;
    const x1Pt = (Number(slotCfg.xPct) / 100) * pageWidthPt;
    const y1Pt = (Number(slotCfg.yPct) / 100) * pageHeightPt;
    const maxW1Pt = Math.max(30, (Number(slotCfg.maxWidthPct) / 100) * pageWidthPt);
    const x2Pt = (Number(slotCfg.line2XPct ?? slotCfg.xPct) / 100) * pageWidthPt;
    const maxW2Pt = Math.max(30, (Number(slotCfg.line2MaxWidthPct ?? slotCfg.maxWidthPct) / 100) * pageWidthPt);
    const lineGapPt = (Number(slotCfg.lineGapPct) / 100) * pageHeightPt;

    const mainText = buildFullMainText(guest);
    const subText = slotCfg.includeLine2 !== false ? (guest.line2 || '').trim() : '';
    const overflowMode = slotCfg.overflowMode || 'shrink';

    let lines = []; // [{ text, xPt, yPt, maxWPt, fontSizePt }]

    if (overflowMode === 'wrap') {
      ctx.font = makeFontString(baseFontSize);
      const wrappedMain = wrapParagraph(ctx, mainText, maxW1Pt, maxW2Pt, true);
      const allLineTexts = [...wrappedMain];

      if (subText) {
        const wrappedSub = wrapParagraph(ctx, subText, maxW2Pt, maxW2Pt, false);
        allLineTexts.push(...wrappedSub);
      }

      // Limit to max 3 lines cleanly; adjust font if any single unbreakable line is wider
      allLineTexts.forEach((txt, idx) => {
        const lx = idx === 0 ? x1Pt : x2Pt;
        const lMaxW = idx === 0 ? maxW1Pt : maxW2Pt;
        let fSize = baseFontSize;
        ctx.font = makeFontString(fSize);
        const w = ctx.measureText(txt).width;
        if (w > lMaxW && w > 0) {
          fSize = Math.max(7, baseFontSize * (lMaxW / w));
        }
        lines.push({
          text: txt,
          xPt: lx,
          yPt: y1Pt + idx * lineGapPt,
          maxWPt: lMaxW,
          fontSizePt: fSize
        });
      });
    } else {
      // Single-line auto-shrink (ideal for single blank lines like Page 3 & Card Page 2)
      const combined = subText ? `${mainText}, ${subText}` : mainText;
      let fSize = baseFontSize;
      ctx.font = makeFontString(fSize);
      const w = ctx.measureText(combined).width;
      if (w > maxW1Pt && w > 0) {
        fSize = Math.max(6.5, baseFontSize * (maxW1Pt / w));
      }
      lines.push({
        text: combined,
        xPt: x1Pt,
        yPt: y1Pt,
        maxWPt: maxW1Pt,
        fontSizePt: fSize
      });
    }

    // Compute exact bounding box in PDF points for tight high-DPI PNG cropping
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const ln of lines) {
      ctx.font = makeFontString(ln.fontSizePt);
      const m = ctx.measureText(ln.text);
      const w = m.width;
      const asc = m.actualBoundingBoxAscent || ln.fontSizePt * 0.95;
      const desc = m.actualBoundingBoxDescent || ln.fontSizePt * 0.35;

      let left = ln.xPt;
      if (align === 'center') {
        left = ln.xPt + (ln.maxWPt - w) / 2;
      }
      const right = left + w;
      const top = ln.yPt - asc;
      const bottom = ln.yPt + desc;

      minX = Math.min(minX, left);
      maxX = Math.max(maxX, right);
      minY = Math.min(minY, top);
      maxY = Math.max(maxY, bottom);
    }

    if (!isFinite(minX)) {
      minX = x1Pt;
      maxX = x1Pt + 10;
      minY = y1Pt - 12;
      maxY = y1Pt + 4;
    }

    return { lines, align, bounds: { minX, maxX, minY, maxY } };
  }

  function renderOverlayPreview() {
    const overlayCanvas = $('overlayPreviewCanvas');
    const ctx = overlayCanvas.getContext('2d');
    ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

    const dims = state.pageDimensions[state.activePageIndex];
    if (!dims) return;

    const { guest, index, total } = getActivePreviewGuest();
    $('previewGuestLabel').textContent =
      total > 0 ? `#${index + 1} of ${total}: ${guest.name}` : `Sample Preview: ${guest.name}`;

    const slotCfg = getSlotConfig(state.activePageIndex);
    const scaleX = overlayCanvas.width / dims.width;
    const scaleY = overlayCanvas.height / dims.height;

    ctx.save();
    ctx.scale(scaleX, scaleY);

    // Draw subtle placement guide box
    const x1Pt = (Number(slotCfg.xPct) / 100) * dims.width;
    const y1Pt = (Number(slotCfg.yPct) / 100) * dims.height;
    const maxW1Pt = (Number(slotCfg.maxWidthPct) / 100) * dims.width;

    ctx.save();
    ctx.strokeStyle = slotCfg.enabled ? 'rgba(123, 30, 30, 0.45)' : 'rgba(120, 120, 120, 0.35)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(x1Pt, y1Pt - 16, maxW1Pt, 22);
    ctx.restore();

    if (slotCfg.enabled) {
      const layout = computeTextLayout(ctx, dims.width, dims.height, slotCfg, guest);
      ctx.fillStyle = state.style.color || '#6E1F1A';
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'left';

      for (const ln of layout.lines) {
        ctx.font = makeFontString(ln.fontSizePt);
        let drawX = ln.xPt;
        if (layout.align === 'center') {
          const w = ctx.measureText(ln.text).width;
          drawX = ln.xPt + (ln.maxWPt - w) / 2;
        }
        ctx.fillText(ln.text, drawX, ln.yPt);
      }
    } else {
      ctx.font = '600 11px sans-serif';
      ctx.fillStyle = 'rgba(100, 100, 100, 0.7)';
      ctx.fillText('(Name disabled on this page)', x1Pt + 4, y1Pt - 3);
    }

    ctx.restore();
  }

  // Render crisp high-DPI transparent PNG for PDF embedding
  async function renderSlotToPngBytes(pageWidthPt, pageHeightPt, slotCfg, guest) {
    const measureCanvas = document.createElement('canvas');
    const mCtx = measureCanvas.getContext('2d');
    const layout = computeTextLayout(mCtx, pageWidthPt, pageHeightPt, slotCfg, guest);

    const padPt = 14; // generous padding for Gujarati matras / conjuncts
    const boxLeftPt = Math.max(0, layout.bounds.minX - padPt);
    const boxTopPt = Math.max(0, layout.bounds.minY - padPt);
    const boxRightPt = Math.min(pageWidthPt, layout.bounds.maxX + padPt);
    const boxBottomPt = Math.min(pageHeightPt, layout.bounds.maxY + padPt);

    const boxWidthPt = Math.max(10, boxRightPt - boxLeftPt);
    const boxHeightPt = Math.max(10, boxBottomPt - boxTopPt);

    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(boxWidthPt * EXPORT_DPI_SCALE);
    canvas.height = Math.ceil(boxHeightPt * EXPORT_DPI_SCALE);

    const ctx = canvas.getContext('2d');
    ctx.scale(EXPORT_DPI_SCALE, EXPORT_DPI_SCALE);
    ctx.translate(-boxLeftPt, -boxTopPt);

    ctx.fillStyle = state.style.color || '#6E1F1A';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';

    for (const ln of layout.lines) {
      ctx.font = makeFontString(ln.fontSizePt);
      let drawX = ln.xPt;
      if (layout.align === 'center') {
        const w = ctx.measureText(ln.text).width;
        drawX = ln.xPt + (ln.maxWPt - w) / 2;
      }
      ctx.fillText(ln.text, drawX, ln.yPt);
    }

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    const pngBytes = new Uint8Array(await blob.arrayBuffer());

    return {
      pngBytes,
      xPt: boxLeftPt,
      yPdfPt: pageHeightPt - boxTopPt - boxHeightPt,
      widthPt: boxWidthPt,
      heightPt: boxHeightPt
    };
  }

  async function buildPersonalizedPdfBytes(guest) {
    const pdfDoc = await window.PDFLib.PDFDocument.load(state.basePdfBytes);
    const pages = pdfDoc.getPages();

    for (let i = 0; i < pages.length; i++) {
      const cfg = getSlotConfig(i);
      if (!cfg.enabled) continue;

      const page = pages[i];
      const { width, height } = page.getSize();
      const overlay = await renderSlotToPngBytes(width, height, cfg, guest);
      const pngImage = await pdfDoc.embedPng(overlay.pngBytes);
      page.drawImage(pngImage, {
        x: overlay.xPt,
        y: overlay.yPdfPt,
        width: overlay.widthPt,
        height: overlay.heightPt
      });
    }

    return await pdfDoc.save();
  }

  // =========================================================================
  // GUEST LIST MANAGEMENT
  // =========================================================================
  function createGuestId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function addGuest(name, line2 = '') {
    const cleanName = (name || '').trim();
    if (!cleanName) return false;
    state.guests.push({
      id: createGuestId(),
      name: cleanName,
      line2: (line2 || '').trim()
    });
    return true;
  }

  function renderGuestTable() {
    const tbody = $('guestTableBody');
    const q = (state.searchQuery || '').trim().toLowerCase();
    const filtered = state.guests
      .map((g, idx) => ({ g, idx }))
      .filter(({ g }) => !q || g.name.toLowerCase().includes(q) || (g.line2 || '').toLowerCase().includes(q));

    $('guestCountBadge').textContent = `${state.guests.length} Guest${state.guests.length === 1 ? '' : 's'}`;
    $('btnGenerateAll').textContent = `Generate All Invitations (${state.guests.length})`;

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="4">${
        state.guests.length === 0
          ? 'No guests added yet. Upload a sheet or add names manually above.'
          : 'No guests match your search.'
      }</td></tr>`;
      renderOverlayPreview();
      return;
    }

    tbody.innerHTML = '';
    const frag = document.createDocumentFragment();

    filtered.forEach(({ g, idx }) => {
      const tr = document.createElement('tr');
      if (idx === state.previewGuestIndex) tr.className = 'active-preview';

      const tdNum = document.createElement('td');
      tdNum.className = 'col-num';
      tdNum.textContent = String(idx + 1);

      const tdName = document.createElement('td');
      const inpName = document.createElement('input');
      inpName.type = 'text';
      inpName.className = 'cell-input';
      inpName.value = g.name;
      inpName.addEventListener('input', () => {
        g.name = inpName.value;
        saveStateToStorage();
        if (state.previewGuestIndex === idx) renderOverlayPreview();
      });
      tdName.appendChild(inpName);

      const tdLine2 = document.createElement('td');
      const inpLine2 = document.createElement('input');
      inpLine2.type = 'text';
      inpLine2.className = 'cell-input';
      inpLine2.value = g.line2 || '';
      inpLine2.placeholder = '-';
      inpLine2.addEventListener('input', () => {
        g.line2 = inpLine2.value;
        saveStateToStorage();
        if (state.previewGuestIndex === idx) renderOverlayPreview();
      });
      tdLine2.appendChild(inpLine2);

      const tdAct = document.createElement('td');
      tdAct.className = 'col-act';

      const btnPrev = document.createElement('button');
      btnPrev.type = 'button';
      btnPrev.className = 'btn btn-ghost btn-xs';
      btnPrev.textContent = 'Preview';
      btnPrev.addEventListener('click', () => {
        state.previewGuestIndex = idx;
        renderGuestTable();
        renderOverlayPreview();
      });

      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'btn btn-ghost-danger btn-xs';
      btnDel.textContent = '×';
      btnDel.title = 'Delete guest';
      btnDel.addEventListener('click', () => {
        state.guests.splice(idx, 1);
        if (state.previewGuestIndex >= state.guests.length) {
          state.previewGuestIndex = Math.max(0, state.guests.length - 1);
        }
        saveStateToStorage();
        renderGuestTable();
        renderOverlayPreview();
      });

      tdAct.append(btnPrev, btnDel);
      tr.append(tdNum, tdName, tdLine2, tdAct);
      frag.appendChild(tr);
    });

    tbody.appendChild(frag);
    renderOverlayPreview();
  }

  // =========================================================================
  // SHEET UPLOAD (.XLSX / .XLS / .CSV)
  // =========================================================================
  async function handleSheetFile(file) {
    if (!file) return;
    if (!window.XLSX) {
      showToast('Excel parser library is still loading. Try again in a moment.', 'error');
      return;
    }

    try {
      const ext = file.name.split('.').pop().toLowerCase();
      let workbook;
      if (ext === 'csv' || ext === 'tsv' || ext === 'txt') {
        const text = await file.text(); // Always UTF-8! Preserves Gujarati script cleanly
        workbook = window.XLSX.read(text, { type: 'string' });
      } else {
        const buf = await file.arrayBuffer();
        workbook = window.XLSX.read(buf, { type: 'array' });
      }

      const firstSheetName = workbook.SheetNames[0];
      const sheet = workbook.Sheets[firstSheetName];
      const rows = window.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });

      // Remove completely empty rows
      const nonEmpty = rows.filter((r) => Array.isArray(r) && r.some((cell) => String(cell).trim() !== ''));
      if (nonEmpty.length === 0) {
        showToast('The uploaded sheet is empty.', 'error');
        return;
      }

      state.sheetRows = nonEmpty;
      state.sheetFileName = file.name;
      populateSheetColumnMapper();
    } catch (err) {
      showToast('Could not read sheet: ' + err.message, 'error');
    }
  }

  function populateSheetColumnMapper() {
    const mapper = $('sheetMapper');
    mapper.classList.remove('hidden');
    $('sheetFileName').textContent = state.sheetFileName;

    const firstRow = state.sheetRows[0] || [];
    const maxCols = state.sheetRows.reduce((m, r) => Math.max(m, r.length), 0);
    const hasHeader = $('chkSheetHasHeader').checked;
    const dataCount = hasHeader ? Math.max(0, state.sheetRows.length - 1) : state.sheetRows.length;
    $('sheetRowCount').textContent = `${dataCount} rows detected`;

    const selName = $('selectNameCol');
    const selLine2 = $('selectLine2Col');
    selName.innerHTML = '';
    selLine2.innerHTML = '<option value="-1">-- None --</option>';

    let guessedNameCol = 0;
    let guessedLine2Col = -1;

    for (let c = 0; c < maxCols; c++) {
      const headerVal = String(firstRow[c] || `Column ${c + 1}`).trim();
      const label = hasHeader ? `${headerVal} (Col ${c + 1})` : `Column ${c + 1} (${headerVal.slice(0, 20)})`;

      const o1 = document.createElement('option');
      o1.value = String(c);
      o1.textContent = label;
      selName.appendChild(o1);

      const o2 = document.createElement('option');
      o2.value = String(c);
      o2.textContent = label;
      selLine2.appendChild(o2);

      const lower = headerVal.toLowerCase();
      if (lower.includes('name') || lower.includes('નામ') || lower.includes('guest')) {
        guessedNameCol = c;
      } else if (
        guessedLine2Col === -1 &&
        (lower.includes('city') ||
          lower.includes('village') ||
          lower.includes('ગામ') ||
          lower.includes('line2') ||
          lower.includes('note') ||
          lower.includes('address'))
      ) {
        guessedLine2Col = c;
      }
    }

    if (guessedLine2Col === -1 && maxCols >= 2 && guessedNameCol === 0) {
      guessedLine2Col = 1;
    }

    selName.value = String(guessedNameCol);
    selLine2.value = String(guessedLine2Col);
  }

  function importMappedSheet(replaceExisting) {
    if (!state.sheetRows || state.sheetRows.length === 0) return;
    const hasHeader = $('chkSheetHasHeader').checked;
    const nameCol = parseInt($('selectNameCol').value, 10);
    const line2Col = parseInt($('selectLine2Col').value, 10);

    const startIdx = hasHeader ? 1 : 0;
    const imported = [];
    for (let i = startIdx; i < state.sheetRows.length; i++) {
      const row = state.sheetRows[i];
      const nameVal = String(row[nameCol] ?? '').trim();
      if (!nameVal) continue;
      const line2Val = line2Col >= 0 ? String(row[line2Col] ?? '').trim() : '';
      imported.push({ id: createGuestId(), name: nameVal, line2: line2Val });
    }

    if (imported.length === 0) {
      showToast('No non-empty names found in the selected column.', 'error');
      return;
    }

    if (replaceExisting) {
      state.guests = imported;
      state.previewGuestIndex = 0;
    } else {
      state.guests.push(...imported);
    }

    saveStateToStorage();
    renderGuestTable();
    showToast(`Imported ${imported.length} Gujarati guest names!`, 'success');
  }

  // =========================================================================
  // OUTPUT SAVING & BATCH GENERATION
  // =========================================================================
  function buildOutputFileName(guest, indexZeroBased, usedNamesMap = null) {
    const rawName = (guest.name || 'Guest').trim().replace(/[\\/:*?"<>|]/g, '_');
    let base = state.style.fileNaming === 'numbered'
      ? `${String(indexZeroBased + 1).padStart(3, '0')} - ${rawName}`
      : rawName;

    if (usedNamesMap) {
      const key = base.toLowerCase();
      const count = usedNamesMap.get(key) || 0;
      usedNamesMap.set(key, count + 1);
      if (count > 0) {
        base = `${base} (${count + 1})`;
      }
    }
    return `${base}.pdf`;
  }

  async function savePdfViaServer(pdfBytes, fileName) {
    const res = await fetch('/api/save', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/pdf',
        'X-Filename-B64': encodeB64Utf8(fileName),
        'X-Subfolder-B64': encodeB64Utf8(state.style.subfolder || '')
      },
      body: pdfBytes
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(errText || 'Server save failed');
    }
    return await res.json();
  }

  function triggerBrowserDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function generateSingleTest() {
    if (!state.basePdfBytes) {
      showToast('Please select or upload an invitation PDF first.', 'error');
      return;
    }
    const hasAnyEnabled = Array.from({ length: state.numPages }, (_, i) => getSlotConfig(i).enabled).some(Boolean);
    if (!hasAnyEnabled) {
      showToast('Enable "Write name on this page" on at least one page.', 'error');
      return;
    }

    await document.fonts.ready;
    const { guest, index } = getActivePreviewGuest();
    const btn = $('btnTestSingle');
    btn.disabled = true;
    btn.textContent = 'Generating Test PDF...';

    try {
      const bytes = await buildPersonalizedPdfBytes(guest);
      const fileName = 'TEST_' + buildOutputFileName(guest, Math.max(0, index));
      if (state.serverMode) {
        const res = await savePdfViaServer(bytes, fileName);
        showToast(`Saved test PDF: ${res.fileName}`, 'success');
      } else {
        triggerBrowserDownload(new Blob([bytes], { type: 'application/pdf' }), fileName);
        showToast(`Downloaded ${fileName}`, 'success');
      }
    } catch (err) {
      showToast('Error generating test PDF: ' + err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Test Current Preview PDF';
    }
  }

  async function generateAllInvitations() {
    if (state.isGenerating) return;
    if (!state.basePdfBytes) {
      showToast('Please select or upload an invitation PDF first.', 'error');
      return;
    }
    if (state.guests.length === 0) {
      showToast('Please add at least one guest name first.', 'error');
      return;
    }
    const hasAnyEnabled = Array.from({ length: state.numPages }, (_, i) => getSlotConfig(i).enabled).some(Boolean);
    if (!hasAnyEnabled) {
      showToast('Enable "Write name on this page" on at least one page.', 'error');
      return;
    }

    // In browser-only mode, try File System Access API so 150+ PDFs don't crash RAM
    let dirHandle = null;
    let useZipFallback = false;
    if (!state.serverMode) {
      if (window.showDirectoryPicker) {
        try {
          dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
        } catch (err) {
          if (err.name === 'AbortError') return;
          useZipFallback = true;
        }
      } else {
        useZipFallback = true;
      }
    }

    await document.fonts.ready;

    state.isGenerating = true;
    state.cancelRequested = false;
    $('progressArea').classList.remove('hidden');
    $('btnCancelGenerate').classList.remove('hidden');
    $('btnGenerateAll').disabled = true;
    $('btnTestSingle').disabled = true;

    const total = state.guests.length;
    const zip = useZipFallback ? new window.JSZip() : null;
    const usedNamesMap = new Map();
    let completed = 0;

    try {
      for (let i = 0; i < total; i++) {
        if (state.cancelRequested) {
          showToast(`Cancelled after ${completed} invitations.`, 'info');
          break;
        }

        const guest = state.guests[i];
        const fileName = buildOutputFileName(guest, i, usedNamesMap);
        $('progressLabel').textContent = `Generating: ${guest.name}`;
        $('progressCount').textContent = `${i + 1} / ${total}`;
        $('progressBar').style.width = `${Math.round(((i + 0.3) / total) * 100)}%`;

        const pdfBytes = await buildPersonalizedPdfBytes(guest);

        if (state.serverMode) {
          await savePdfViaServer(pdfBytes, fileName);
        } else if (dirHandle) {
          const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
          const writable = await fileHandle.createWritable();
          await writable.write(pdfBytes);
          await writable.close();
        } else if (zip) {
          zip.file(fileName, pdfBytes);
        }

        completed++;
        $('progressBar').style.width = `${Math.round((completed / total) * 100)}%`;

        // Yield to UI event loop every file so browser stays responsive
        await new Promise((r) => setTimeout(r, 0));
      }

      if (!state.cancelRequested) {
        if (zip) {
          $('progressLabel').textContent = 'Packaging ZIP archive...';
          const zipBlob = await zip.generateAsync({ type: 'blob' });
          triggerBrowserDownload(zipBlob, 'Gujarati_Invitations.zip');
        }
        $('progressLabel').textContent = `Completed ${completed} invitations!`;
        showToast(`Successfully generated ${completed} personalized PDF invitations!`, 'success');
      }
    } catch (err) {
      showToast('Generation error: ' + err.message, 'error');
      console.error(err);
    } finally {
      state.isGenerating = false;
      $('btnCancelGenerate').classList.add('hidden');
      $('btnGenerateAll').disabled = false;
      $('btnTestSingle').disabled = false;
    }
  }

  // =========================================================================
  // EVENTS & INTERACTIONS
  // =========================================================================
  function bindEvents() {
    // Tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.tab-content').forEach((c) => c.classList.remove('active'));
        btn.classList.add('active');
        $('tab-' + btn.dataset.tab).classList.add('active');
      });
    });

    // Manual Add
    $('manualAddForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = $('inputGuestName').value;
      const line2 = $('inputGuestLine2').value;
      if (addGuest(name, line2)) {
        $('inputGuestName').value = '';
        $('inputGuestLine2').value = '';
        $('inputGuestName').focus();
        state.previewGuestIndex = state.guests.length - 1;
        saveStateToStorage();
        renderGuestTable();
      }
    });

    // Sheet Upload
    $('btnBrowseSheet').addEventListener('click', () => $('sheetFileInput').click());
    $('sheetFileInput').addEventListener('change', (e) => {
      if (e.target.files[0]) handleSheetFile(e.target.files[0]);
      e.target.value = '';
    });

    const dz = $('sheetDropZone');
    dz.addEventListener('dragover', (e) => {
      e.preventDefault();
      dz.classList.add('dragover');
    });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      if (e.dataTransfer.files[0]) handleSheetFile(e.dataTransfer.files[0]);
    });

    $('chkSheetHasHeader').addEventListener('change', () => {
      if (state.sheetRows.length > 0) populateSheetColumnMapper();
    });
    $('btnImportAppend').addEventListener('click', () => importMappedSheet(false));
    $('btnImportReplace').addEventListener('click', () => importMappedSheet(true));

    // Bulk Paste
    $('btnBulkAdd').addEventListener('click', () => {
      const raw = $('pasteTextarea').value;
      const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      let added = 0;
      for (const ln of lines) {
        const parts = ln.includes('|') ? ln.split('|') : ln.includes('\t') ? ln.split('\t') : [ln];
        if (addGuest(parts[0], parts[1] || '')) added++;
      }
      if (added > 0) {
        $('pasteTextarea').value = '';
        saveStateToStorage();
        renderGuestTable();
        showToast(`Added ${added} guests from pasted list.`, 'success');
      }
    });

    // Search & Table actions
    $('guestSearch').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderGuestTable();
    });

    $('btnDeduplicate').addEventListener('click', () => {
      const seen = new Set();
      const before = state.guests.length;
      state.guests = state.guests.filter((g) => {
        const key = g.name.trim() + '||' + (g.line2 || '').trim();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      const removed = before - state.guests.length;
      state.previewGuestIndex = 0;
      saveStateToStorage();
      renderGuestTable();
      showToast(removed > 0 ? `Removed ${removed} duplicate entries.` : 'No duplicates found.');
    });

    $('btnClearGuests').addEventListener('click', () => {
      if (state.guests.length === 0) return;
      if (confirm(`Clear all ${state.guests.length} guests from the list?`)) {
        state.guests = [];
        state.previewGuestIndex = 0;
        saveStateToStorage();
        renderGuestTable();
      }
    });

    // PDF Template Picker & Custom Upload
    $('pdfTemplateSelect').addEventListener('change', async (e) => {
      const val = e.target.value;
      if (!val) return;
      if (state.serverMode) {
        await loadServerPdf(val);
      } else {
        const entry = state.availablePdfs.find((p) => p.name === val);
        if (entry) await loadStaticPdf(entry);
      }
    });

    $('customPdfInput').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const bytes = new Uint8Array(await file.arrayBuffer());
      await loadPdfBytes(bytes, file.name);
      e.target.value = '';
    });

    // Preview Navigation
    $('btnPrevGuest').addEventListener('click', () => {
      if (state.guests.length === 0) return;
      state.previewGuestIndex = (state.previewGuestIndex - 1 + state.guests.length) % state.guests.length;
      renderGuestTable();
    });

    $('btnNextGuest').addEventListener('click', () => {
      if (state.guests.length === 0) return;
      state.previewGuestIndex = (state.previewGuestIndex + 1) % state.guests.length;
      renderGuestTable();
    });

    // Page Enable & Slot Controls
    $('chkPageEnabled').addEventListener('change', (e) => {
      getSlotConfig().enabled = e.target.checked;
      saveStateToStorage();
      renderPageTabs();
      renderOverlayPreview();
    });

    const bindSlotNum = (id, key) => {
      $(id).addEventListener('input', (e) => {
        const v = parseFloat(e.target.value);
        if (!isNaN(v)) {
          getSlotConfig()[key] = v;
          saveStateToStorage();
          renderOverlayPreview();
        }
      });
    };
    bindSlotNum('ctrlXPct', 'xPct');
    bindSlotNum('ctrlYPct', 'yPct');
    bindSlotNum('ctrlMaxWidthPct', 'maxWidthPct');
    bindSlotNum('ctrlLine2XPct', 'line2XPct');
    bindSlotNum('ctrlLineGapPct', 'lineGapPct');
    bindSlotNum('ctrlFontSize', 'fontSizePt');

    $('ctrlOverflowMode').addEventListener('change', (e) => {
      getSlotConfig().overflowMode = e.target.value;
      saveStateToStorage();
      renderOverlayPreview();
    });

    $('chkIncludeLine2OnPage').addEventListener('change', (e) => {
      getSlotConfig().includeLine2 = e.target.checked;
      saveStateToStorage();
      renderOverlayPreview();
    });

    $('ctrlAlign').addEventListener('change', (e) => {
      getSlotConfig().align = e.target.value;
      saveStateToStorage();
      renderOverlayPreview();
    });

    $('btnResetPreset').addEventListener('click', () => {
      const pdfKey = state.currentPdfName || '__custom__';
      const preset = PDF_PRESETS[pdfKey]?.[state.activePageIndex];
      state.pageConfigs[pdfKey][state.activePageIndex] = preset
        ? { ...defaultSlotConfig(state.activePageIndex), ...preset }
        : defaultSlotConfig(state.activePageIndex);
      saveStateToStorage();
      renderPageTabs();
      renderOverlayPreview();
      showToast('Position reset to default preset.');
    });

    // Drag-to-reposition on PDF Canvas (mouse + touch)
    const stage = $('canvasStage');
    stage.style.touchAction = 'none';
    let dragging = false;
    let dragStartPt = { x: 0, y: 0 };
    let dragStartCfg = { xPct: 0, yPct: 0, line2XPct: 0 };

    function startDrag(clientX, clientY) {
      if (!state.pdfJsDoc) return false;
      const cfg = getSlotConfig();
      if (!cfg.enabled) return false;
      dragging = true;
      dragStartPt = { x: clientX, y: clientY };
      dragStartCfg = {
        xPct: Number(cfg.xPct),
        yPct: Number(cfg.yPct),
        line2XPct: Number(cfg.line2XPct ?? cfg.xPct)
      };
      return true;
    }

    function moveDrag(clientX, clientY) {
      if (!dragging) return;
      const rect = $('pdfRenderCanvas').getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const dxPct = ((clientX - dragStartPt.x) / rect.width) * 100;
      const dyPct = ((clientY - dragStartPt.y) / rect.height) * 100;

      const cfg = getSlotConfig();
      cfg.xPct = Math.max(0, Math.min(95, +(dragStartCfg.xPct + dxPct).toFixed(2)));
      cfg.yPct = Math.max(2, Math.min(98, +(dragStartCfg.yPct + dyPct).toFixed(2)));
      cfg.line2XPct = Math.max(0, Math.min(95, +(dragStartCfg.line2XPct + dxPct).toFixed(2)));

      syncPageControls();
      renderOverlayPreview();
    }

    function endDrag() {
      if (dragging) {
        dragging = false;
        saveStateToStorage();
      }
    }

    stage.addEventListener('mousedown', (e) => {
      if (startDrag(e.clientX, e.clientY)) e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => moveDrag(e.clientX, e.clientY));
    window.addEventListener('mouseup', endDrag);

    stage.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length === 1 && startDrag(e.touches[0].clientX, e.touches[0].clientY)) {
          e.preventDefault();
        }
      },
      { passive: false }
    );
    window.addEventListener(
      'touchmove',
      (e) => {
        if (dragging && e.touches.length === 1) {
          e.preventDefault();
          moveDrag(e.touches[0].clientX, e.touches[0].clientY);
        }
      },
      { passive: false }
    );
    window.addEventListener('touchend', endDrag);

    let resizeTimer = null;
    let lastWinW = window.innerWidth;
    window.addEventListener('resize', () => {
      if (Math.abs(window.innerWidth - lastWinW) < 12) return;
      lastWinW = window.innerWidth;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        renderActivePdfPage();
      }, 220);
    });

    // Global Style Controls
    $('ctrlFontFamily').addEventListener('change', (e) => {
      state.style.fontFamily = e.target.value;
      saveStateToStorage();
      document.fonts.ready.then(() => renderOverlayPreview());
    });
    $('ctrlFontWeight').addEventListener('change', (e) => {
      state.style.fontWeight = e.target.value;
      saveStateToStorage();
      renderOverlayPreview();
    });
    $('ctrlColor').addEventListener('input', (e) => {
      state.style.color = e.target.value;
      syncStyleInputs();
      saveStateToStorage();
      renderOverlayPreview();
    });
    document.querySelectorAll('.swatch').forEach((sw) => {
      sw.addEventListener('click', () => {
        state.style.color = sw.dataset.color;
        syncStyleInputs();
        saveStateToStorage();
        renderOverlayPreview();
      });
    });

    $('ctrlPrefix').addEventListener('input', (e) => {
      state.style.prefix = e.target.value;
      saveStateToStorage();
      renderOverlayPreview();
    });
    $('ctrlSuffix').addEventListener('input', (e) => {
      state.style.suffix = e.target.value;
      saveStateToStorage();
      renderOverlayPreview();
    });
    $('ctrlFileNaming').addEventListener('change', (e) => {
      state.style.fileNaming = e.target.value;
      saveStateToStorage();
    });
    $('ctrlSubfolder').addEventListener('input', (e) => {
      state.style.subfolder = e.target.value;
      saveStateToStorage();
    });

    // Header & Generate Buttons
    $('btnDownloadSample').addEventListener('click', () => {
      const csv =
        '\uFEFFName,Line2\n' +
        'શ્રી રમેશભાઈ મગનભાઈ પટેલ,"સહપરિવાર, કેશોદ"\n' +
        'શ્રી સુરેશભાઈ કાનજીભાઈ ગોહેલ,"સહપરિવાર, રાજકોટ"\n' +
        'અ.સૌ. ભાવનાબેન જગદીશભાઈ પરમાર,અમદાવાદ\n';
      triggerBrowserDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'Sample_Guest_List.csv');
    });

    $('btnOpenOutput').addEventListener('click', async () => {
      try {
        await fetch('/api/open-output', {
          method: 'POST',
          headers: { 'X-Subfolder-B64': encodeB64Utf8(state.style.subfolder || '') }
        });
      } catch {
        showToast('Could not open output folder.', 'error');
      }
    });

    $('btnTestSingle').addEventListener('click', generateSingleTest);
    $('btnGenerateAll').addEventListener('click', generateAllInvitations);
    $('btnCancelGenerate').addEventListener('click', () => {
      state.cancelRequested = true;
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
