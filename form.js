/* Gujarati Wedding Invitation Submit Form */

(() => {
  const EXPORT_DPI_SCALE = 4;
  const STORAGE_KEY_SETTINGS = 'guj_inv_settings_v1';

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
    currentPdfName: 'GOHEL.pdf',
    pdfCache: {}, // { [pdfName]: Uint8Array }
    pdfJsDoc: null,
    numPages: 0,
    activePageIndex: 0,
    pageDimensions: [],
    savedPageConfigs: {},
    fontFamily: 'Noto Serif Gujarati',
    fontWeight: '600',
    color: '#6E1F1A',
    lastGeneratedBlob: null,
    lastGeneratedName: '',
    history: [],
    renderTask: null
  };

  const $ = (id) => document.getElementById(id);

  function showToast(msg, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type === 'success' ? 'toast-success' : type === 'error' ? 'toast-error' : ''}`;
    el.textContent = msg;
    $('toastContainer').appendChild(el);
    setTimeout(() => el.remove(), 4000);
  }

  function encodeB64Utf8(str) {
    const bytes = new TextEncoder().encode(str || '');
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function getSlotConfig(pageIndex) {
    const saved = state.savedPageConfigs?.[state.currentPdfName]?.[pageIndex];
    if (saved) return saved;
    const preset = PDF_PRESETS[state.currentPdfName]?.[pageIndex];
    if (preset) return preset;
    return { enabled: false };
  }

  function loadSavedSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed.pageConfigs) state.savedPageConfigs = parsed.pageConfigs;
      if (parsed.style?.fontFamily) state.fontFamily = parsed.style.fontFamily;
      if (parsed.style?.fontWeight) state.fontWeight = parsed.style.fontWeight;
      if (parsed.style?.color) state.color = parsed.style.color;
    } catch {
      // ignore
    }
  }

  async function detectMode() {
    const badge = $('formModeBadge');
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data.ok) {
          state.serverMode = true;
          badge.textContent = 'Local Mode (Saves to Folder + Download)';
          badge.className = 'status-pill status-ok';
          $('btnOpenGeneratedFolder').classList.remove('hidden');
          return;
        }
      }
    } catch {
      // Static web hosting mode
    }
    state.serverMode = false;
    badge.textContent = 'Live Web Mode (Instant Download)';
    badge.className = 'status-pill status-ok';
  }

  async function fetchPdfBytes(pdfName) {
    if (state.pdfCache[pdfName]) return state.pdfCache[pdfName];

    const encoded = encodeURIComponent(pdfName);
    const altName = pdfName === 'GOHEL = card.pdf' ? 'GOHEL-card.pdf' : null;
    const candidates = state.serverMode
      ? [`/pdfs/${encoded}`, `./${encoded}`, `../${encoded}`]
      : [
          ...(altName ? [`./${altName}`] : []),
          `./${encoded}`,
          `../${encoded}`,
          `/pdfs/${encoded}`
        ];

    let lastErr = null;
    for (const url of candidates) {
      try {
        const res = await fetch(url);
        if (res.ok) {
          const bytes = new Uint8Array(await res.arrayBuffer());
          state.pdfCache[pdfName] = bytes;
          return bytes;
        }
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error(`Could not load ${pdfName}`);
  }

  async function selectCard(pdfName) {
    state.currentPdfName = pdfName;
    document.querySelectorAll('.card-choice').forEach((el) => {
      const active = el.dataset.pdf === pdfName;
      el.classList.toggle('selected', active);
      const radio = el.querySelector('input[type="radio"]');
      if (radio) radio.checked = active;
    });

    try {
      const bytes = await fetchPdfBytes(pdfName);
      const loadingTask = window.pdfjsLib.getDocument({ data: bytes.slice() });
      state.pdfJsDoc = await loadingTask.promise;
      state.numPages = state.pdfJsDoc.numPages;

      state.pageDimensions = [];
      for (let i = 1; i <= state.numPages; i++) {
        const page = await state.pdfJsDoc.getPage(i);
        const vp = page.getViewport({ scale: 1 });
        state.pageDimensions.push({ width: vp.width, height: vp.height });
      }

      // Pick first enabled page for preview
      let firstEnabled = 0;
      for (let i = 0; i < state.numPages; i++) {
        if (getSlotConfig(i).enabled) {
          firstEnabled = i;
          break;
        }
      }
      state.activePageIndex = firstEnabled;
      renderPageTabs();
      await renderPreviewPage();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function renderPageTabs() {
    const container = $('formPageTabs');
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
        await renderPreviewPage();
      });
      container.appendChild(btn);
    }
  }

  async function renderPreviewPage() {
    if (!state.pdfJsDoc) return;
    const page = await state.pdfJsDoc.getPage(state.activePageIndex + 1);
    const baseVp = page.getViewport({ scale: 1 });
    const wrap = $('formPdfCanvas').closest('.preview-body');
    const availW = wrap ? Math.max(240, wrap.clientWidth - 24) : 620;
    const targetCssWidth = Math.min(620, availW);
    const cssScale = targetCssWidth / baseVp.width;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const renderVp = page.getViewport({ scale: cssScale * dpr });
    const pdfCanvas = $('formPdfCanvas');
    const overlayCanvas = $('formOverlayCanvas');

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

    renderOverlay();
  }

  function makeFontString(fontSizePt) {
    return `${state.fontWeight} ${fontSizePt}px "${state.fontFamily}", "Nirmala UI", "Shruti", sans-serif`;
  }

  function wrapParagraph(ctx, text, firstLineMaxPt, nextLineMaxPt) {
    const words = text.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    const lines = [];
    let current = '';
    let maxForCurrent = firstLineMaxPt;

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

    const mainText = (guest.name || '').trim();
    const subText = slotCfg.includeLine2 !== false ? (guest.line2 || '').trim() : '';
    const overflowMode = slotCfg.overflowMode || 'shrink';

    const lines = [];
    if (overflowMode === 'wrap') {
      ctx.font = makeFontString(baseFontSize);
      const allLineTexts = [...wrapParagraph(ctx, mainText, maxW1Pt, maxW2Pt)];
      if (subText) {
        allLineTexts.push(...wrapParagraph(ctx, subText, maxW2Pt, maxW2Pt));
      }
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

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const ln of lines) {
      ctx.font = makeFontString(ln.fontSizePt);
      const m = ctx.measureText(ln.text);
      const w = m.width;
      const asc = m.actualBoundingBoxAscent || ln.fontSizePt * 0.95;
      const desc = m.actualBoundingBoxDescent || ln.fontSizePt * 0.35;
      let left = ln.xPt;
      if (align === 'center') left = ln.xPt + (ln.maxWPt - w) / 2;
      minX = Math.min(minX, left);
      maxX = Math.max(maxX, left + w);
      minY = Math.min(minY, ln.yPt - asc);
      maxY = Math.max(maxY, ln.yPt + desc);
    }

    if (!isFinite(minX)) {
      minX = x1Pt; maxX = x1Pt + 10; minY = y1Pt - 12; maxY = y1Pt + 4;
    }

    return { lines, align, bounds: { minX, maxX, minY, maxY } };
  }

  function getFormGuest() {
    const rawName = $('formGuestName').value.trim();
    const rawLine2 = $('formLine2').value.trim();
    return {
      name: rawName || 'શ્રી રમેશભાઈ મગનભાઈ પટેલ',
      line2: rawName ? rawLine2 : rawLine2 || 'સહપરિવાર, કેશોદ'
    };
  }

  function renderOverlay() {
    const overlayCanvas = $('formOverlayCanvas');
    const ctx = overlayCanvas.getContext('2d');
    ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

    const dims = state.pageDimensions[state.activePageIndex];
    if (!dims) return;

    const slotCfg = getSlotConfig(state.activePageIndex);
    if (!slotCfg.enabled) return;

    const guest = getFormGuest();
    const scaleX = overlayCanvas.width / dims.width;
    const scaleY = overlayCanvas.height / dims.height;

    ctx.save();
    ctx.scale(scaleX, scaleY);
    const layout = computeTextLayout(ctx, dims.width, dims.height, slotCfg, guest);
    ctx.fillStyle = state.color;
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
    ctx.restore();
  }

  async function renderSlotToPngBytes(pageWidthPt, pageHeightPt, slotCfg, guest) {
    const measureCanvas = document.createElement('canvas');
    const mCtx = measureCanvas.getContext('2d');
    const layout = computeTextLayout(mCtx, pageWidthPt, pageHeightPt, slotCfg, guest);

    const padPt = 14;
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
    ctx.fillStyle = state.color;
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
    return {
      pngBytes: new Uint8Array(await blob.arrayBuffer()),
      xPt: boxLeftPt,
      yPdfPt: pageHeightPt - boxTopPt - boxHeightPt,
      widthPt: boxWidthPt,
      heightPt: boxHeightPt
    };
  }

  function triggerDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function handleFormSubmit(e) {
    e.preventDefault();
    const rawName = $('formGuestName').value.trim();
    if (!rawName) {
      showToast('Please enter the guest full name in Gujarati.', 'error');
      return;
    }

    const btn = $('btnFormGenerate');
    btn.disabled = true;
    btn.textContent = 'Generating Invitation...';

    try {
      await document.fonts.ready;
      const baseBytes = await fetchPdfBytes(state.currentPdfName);
      const pdfDoc = await window.PDFLib.PDFDocument.load(baseBytes);
      const pages = pdfDoc.getPages();
      const guest = { name: rawName, line2: $('formLine2').value.trim() };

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

      const outBytes = await pdfDoc.save();
      const safeName = rawName.replace(/[\\/:*?"<>|]/g, '_');
      const fileName = `${safeName}.pdf`;
      const blob = new Blob([outBytes], { type: 'application/pdf' });

      state.lastGeneratedBlob = blob;
      state.lastGeneratedName = fileName;

      if (state.serverMode) {
        await fetch('/api/save', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/pdf',
            'X-Filename-B64': encodeB64Utf8(fileName),
            'X-Subfolder-B64': encodeB64Utf8('Form_Generated')
          },
          body: outBytes
        });
        $('resultTitle').textContent = `Saved to Generated_Invitations\\Form_Generated\\${fileName}`;
      } else {
        $('resultTitle').textContent = `Invitation ready: ${fileName}`;
      }

      // Download immediately so it's effortless both locally and live!
      triggerDownload(blob, fileName);
      $('resultBox').classList.remove('hidden');

      state.history.unshift({ fileName, blob, guestName: rawName });
      renderHistory();
      showToast(`Generated ${fileName}`, 'success');
    } catch (err) {
      showToast('Failed to generate PDF: ' + err.message, 'error');
      console.error(err);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Generate Invitation PDF';
    }
  }

  function renderHistory() {
    if (state.history.length === 0) return;
    $('recentHistory').classList.remove('hidden');
    const wrap = $('historyItems');
    wrap.innerHTML = '';
    state.history.slice(0, 8).forEach((item) => {
      const row = document.createElement('div');
      row.className = 'history-item';
      const label = document.createElement('span');
      label.textContent = item.guestName;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-secondary btn-xs';
      btn.textContent = 'Download';
      btn.addEventListener('click', () => triggerDownload(item.blob, item.fileName));
      row.append(label, btn);
      wrap.appendChild(row);
    });
  }

  function bindEvents() {
    document.querySelectorAll('.card-choice').forEach((card) => {
      card.addEventListener('click', () => {
        selectCard(card.dataset.pdf);
      });
    });

    $('formGuestName').addEventListener('input', renderOverlay);
    $('formLine2').addEventListener('input', renderOverlay);

    document.querySelectorAll('.chip-btn[data-prefix]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inp = $('formGuestName');
        const p = btn.dataset.prefix;
        if (!inp.value.startsWith(p)) {
          inp.value = p + inp.value.trimStart();
        }
        inp.focus();
        renderOverlay();
      });
    });

    document.querySelectorAll('.chip-btn[data-line2]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('formLine2').value = btn.dataset.line2;
        renderOverlay();
      });
    });

    $('formFontFamily').addEventListener('change', (e) => {
      state.fontFamily = e.target.value;
      document.fonts.ready.then(renderOverlay);
    });

    $('formColor').addEventListener('change', (e) => {
      state.color = e.target.value;
      renderOverlay();
    });

    $('inviteSubmitForm').addEventListener('submit', handleFormSubmit);

    $('btnDownloadLast').addEventListener('click', () => {
      if (state.lastGeneratedBlob) {
        triggerDownload(state.lastGeneratedBlob, state.lastGeneratedName);
      }
    });

    $('btnOpenGeneratedFolder').addEventListener('click', async () => {
      try {
        await fetch('/api/open-output', {
          method: 'POST',
          headers: { 'X-Subfolder-B64': encodeB64Utf8('Form_Generated') }
        });
      } catch {
        // ignore
      }
    });

    $('btnResetForm').addEventListener('click', () => {
      $('formGuestName').value = '';
      $('formLine2').value = '';
      $('resultBox').classList.add('hidden');
      $('formGuestName').focus();
      renderOverlay();
    });

    let resizeTimer = null;
    let lastWinW = window.innerWidth;
    window.addEventListener('resize', () => {
      if (Math.abs(window.innerWidth - lastWinW) < 12) return;
      lastWinW = window.innerWidth;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        renderPreviewPage();
      }, 220);
    });
  }

  async function init() {
    loadSavedSettings();
    $('formFontFamily').value = state.fontFamily;
    $('formColor').value = state.color;
    bindEvents();

    try {
      await window.__libLoadPromises;
    } catch (err) {
      showToast('Could not load PDF libraries. Check internet connection.', 'error');
      return;
    }

    if (window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    }

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(renderOverlay);
    }

    await detectMode();
    await selectCard('GOHEL.pdf');
  }

  document.addEventListener('DOMContentLoaded', init);
})();
