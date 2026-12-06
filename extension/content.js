const DEFAULT_OVERLAY_STRINGS = {
  overlaySelect: "选中",
  overlaySelected: "✓ 已选",
  overlayOpen: "打开原图",
  overlayOpened: "✓ 已打开",
  overlayDownload: "下载图片",
  overlayDownloading: "下载中…",
  overlayDownloaded: "✓ 已下载",
  overlayDownloadFail: "下载失败"
};

const overlayState = {
  selected: new Set(),
  outputFormat: "original",
  imageById: new Map(),
  imgToOverlay: new Map(),
  resizeObserver: null,
  windowListenerBound: false,
  locale: "zh-CN",
  strings: { ...DEFAULT_OVERLAY_STRINGS }
};

function overlayText(key) {
  return overlayState.strings[key] || DEFAULT_OVERLAY_STRINGS[key] || key;
}

function repositionAllOverlays() {
  for (const [imgEl, overlayEl] of overlayState.imgToOverlay) {
    positionOverlay(overlayEl, imgEl);
  }
}

function ensureWindowListeners() {
  if (overlayState.windowListenerBound) return;
  overlayState.windowListenerBound = true;
  let rafPending = false;
  const onChange = () => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      repositionAllOverlays();
    });
  };
  window.addEventListener("resize", onChange);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "collect-images") {
    try {
      const images = collectImages();
      sendResponse({
        ok: true,
        images,
        pageTitle: document.title,
        selected: [...overlayState.selected]
      });
    } catch (error) {
      sendResponse({
        ok: false,
        error: error.message || "Unable to collect images."
      });
    }
    return false;
  }

  if (message?.type === "update-overlay-selections") {
    const selectedSet = new Set(message.selected || []);
    overlayState.selected = selectedSet;
    applySelectionClasses();
    return false;
  }

  if (message?.type === "update-output-format") {
    overlayState.outputFormat = message.format || "original";
    return false;
  }

  if (message?.type === "update-locale") {
    overlayState.locale = message.locale || overlayState.locale;
    if (message.strings && typeof message.strings === "object") {
      overlayState.strings = { ...DEFAULT_OVERLAY_STRINGS, ...message.strings };
      refreshOverlayLabels();
    }
    return false;
  }

  return false;
});

function refreshOverlayLabels() {
  document.querySelectorAll(".grabber-overlay").forEach((overlayEl) => {
    const imageId = overlayEl.dataset.grabberImageId;
    if (!imageId) return;
    const isSelected = overlayState.selected.has(imageId);
    const checkBtn = overlayEl.querySelector(".grabber-btn-check");
    if (checkBtn && !checkBtn.dataset.grabberOriginalLabel) {
      checkBtn.textContent = isSelected ? overlayText("overlaySelected") : overlayText("overlaySelect");
    }
    const openBtn = overlayEl.querySelector(".grabber-btn-open");
    if (openBtn && !openBtn.dataset.grabberOriginalLabel) {
      openBtn.textContent = overlayText("overlayOpen");
    }
    const dlBtn = overlayEl.querySelector(".grabber-btn-download");
    if (dlBtn && !dlBtn.classList.contains("grabber-btn-busy") && !dlBtn.dataset.grabberOriginalLabel) {
      dlBtn.textContent = overlayText("overlayDownload");
    }
  });
}

function applySelectionClasses() {
  document.querySelectorAll(".grabber-overlay").forEach((overlayEl) => {
    const imageId = overlayEl.dataset.grabberImageId;
    if (!imageId) return;
    const isSelected = overlayState.selected.has(imageId);
    const checkBtn = overlayEl.querySelector(".grabber-btn-check");
    if (checkBtn) {
      checkBtn.classList.toggle("grabber-btn-check-active", isSelected);
      checkBtn.textContent = isSelected ? overlayText("overlaySelected") : overlayText("overlaySelect");
    }
  });
  // Toggle red outline on the image element itself
  document.querySelectorAll(".grabber-img").forEach((imgEl) => {
    const imageId = imgEl.dataset.grabberImageId;
    if (!imageId) return;
    imgEl.classList.toggle("grabber-img-selected", overlayState.selected.has(imageId));
  });
}

function collectImages() {
  const entries = new Map();
  const imgElMap = new Map();
  const meta = extractProjectMetadata();

  collectFromImageTags(entries, imgElMap);

  const sorted = Array.from(entries.values()).sort(sortImages);
  const totalCount = sorted.length;
  const images = sorted.map((image, index) => ({
    ...image,
    id: `behance-image-${index + 1}`,
    imageIndex: index + 1,
    totalCount,
    pageTitle: document.title,
    creator: meta.creator,
    projectTitle: meta.projectTitle,
    projectId: meta.projectId
  }));

  injectOverlays(images, imgElMap);

  return images;
}

function collectFromImageTags(entries, imgElMap) {
  for (const imgEl of document.images) {
    // Skip images rendered too small — these are UI icons, avatars, etc.
    const rect = imgEl.getBoundingClientRect();
    const naturalW = imgEl.naturalWidth || 0;
    const naturalH = imgEl.naturalHeight || 0;
    const renderedW = rect.width || 0;
    const renderedH = rect.height || 0;
    const effectiveW = Math.max(naturalW, renderedW);
    const effectiveH = Math.max(naturalH, renderedH);

    // If the image has known dimensions and they are tiny, skip it.
    // Allow completely unknown (lazy-loaded placeholders) to pass — those are often
    // real content images that will load on scroll.
    if (effectiveW > 0 && effectiveH > 0 && (effectiveW < 180 || effectiveH < 180)) {
      continue;
    }

    const candidates = new Set([
      imgEl.currentSrc,
      imgEl.src,
      imgEl.getAttribute("data-src"),
      extractBestSrcsetCandidate(imgEl.getAttribute("srcset")),
      extractBestSrcsetCandidate(imgEl.getAttribute("data-srcset"))
    ]);

    for (const candidate of candidates) {
      if (candidate) {
        const normalizedUrl = normalizeUrl(candidate);
        if (normalizedUrl) {
          const key = buildImageKey(normalizedUrl);
          if (!imgElMap.has(key)) {
            imgElMap.set(key, imgEl);
          }
        }
      }
      registerImage(entries, candidate, {
        alt: imgEl.alt,
        width: naturalW || renderedW || 0,
        height: naturalH || renderedH || 0,
        source: "img"
      });
    }
  }
}

// ── Overlay injection ────────────────────────────────────────────────────────

function injectOverlayStyles() {
  if (document.getElementById("grabber-overlay-styles")) return;
  const style = document.createElement("style");
  style.id = "grabber-overlay-styles";
  style.textContent = `
    .grabber-img {
      outline: 3px solid #0057ff !important;
      outline-offset: -3px;
      transition: outline-color 0.15s ease;
    }
    .grabber-img.grabber-img-selected {
      outline-color: #e63946 !important;
    }
    .grabber-overlay {
      position: absolute;
      z-index: 9999;
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 8px;
      background: rgba(0, 0, 0, 0.62);
      border-radius: 999px;
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.2);
      pointer-events: auto;
      box-sizing: border-box;
    }
    .grabber-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 7px 14px;
      border: 0;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 700;
      font-family: "Helvetica Neue", "PingFang SC", sans-serif;
      cursor: pointer;
      background: rgba(255, 255, 255, 0.95);
      color: #1f1f1f;
      transition: background 0.12s ease, transform 0.12s ease, color 0.12s ease;
      white-space: nowrap;
      line-height: 1.4;
      flex-shrink: 0;
    }
    .grabber-btn:hover {
      background: #fff;
      transform: translateY(-1px);
    }
    .grabber-btn-download {
      background: #0057ff;
      color: #fff;
    }
    .grabber-btn-download:hover {
      background: #0042c7;
    }
    .grabber-btn-check {
      min-width: 56px;
    }
    .grabber-btn-check-active {
      background: #e63946;
      color: #fff;
    }
    .grabber-btn-check-active:hover {
      background: #c72c3d;
    }
    .grabber-btn-busy {
      opacity: 0.6;
      pointer-events: none;
    }
  `;
  document.head.appendChild(style);
}

function injectOverlays(images, imgElMap) {
  injectOverlayStyles();
  ensureWindowListeners();

  // Preserve prior selections that still match current image IDs; drop stale ones
  const validIds = new Set(images.map((img) => img.id));
  overlayState.selected = new Set(
    [...overlayState.selected].filter((id) => validIds.has(id))
  );
  overlayState.imageById = new Map(images.map((img) => [img.id, img]));

  // Tear down previous overlays + outlines
  if (overlayState.resizeObserver) {
    overlayState.resizeObserver.disconnect();
  }
  document.querySelectorAll(".grabber-overlay").forEach((el) => el.remove());
  document.querySelectorAll(".grabber-img").forEach((el) => {
    el.classList.remove("grabber-img", "grabber-img-selected");
    delete el.dataset.grabberImageId;
  });
  document.querySelectorAll(".grabber-host").forEach((el) => {
    el.classList.remove("grabber-host");
  });

  overlayState.imgToOverlay = new Map();
  overlayState.resizeObserver = new ResizeObserver(() => {
    for (const [imgEl, overlayEl] of overlayState.imgToOverlay) {
      positionOverlay(overlayEl, imgEl);
    }
  });

  const processedImgs = new Set();

  for (const imageData of images) {
    const imgEl = imgElMap.get(imageData.key);
    if (!imgEl || processedImgs.has(imgEl)) continue;
    processedImgs.add(imgEl);

    const host = imgEl.parentElement;
    if (!host) continue;

    const computed = getComputedStyle(host);
    if (computed.position === "static") {
      host.style.position = "relative";
    }
    host.classList.add("grabber-host");

    // Mark img element directly so outline draws around the actual image
    imgEl.classList.add("grabber-img");
    imgEl.dataset.grabberImageId = imageData.id;

    const overlay = buildOverlayElement(imageData);
    host.appendChild(overlay);
    overlayState.imgToOverlay.set(imgEl, overlay);
    positionOverlay(overlay, imgEl);

    overlayState.resizeObserver.observe(imgEl);
    overlayState.resizeObserver.observe(host);
  }

  applySelectionClasses();
}

// Places the overlay at the top-right of the image, within its host container.
function positionOverlay(overlayEl, imgEl) {
  const host = overlayEl.parentElement;
  if (!host) return;
  const hostRect = host.getBoundingClientRect();
  const imgRect = imgEl.getBoundingClientRect();
  if (imgRect.width === 0 || imgRect.height === 0) {
    overlayEl.style.display = "none";
    return;
  }
  overlayEl.style.display = "";
  overlayEl.style.top = `${Math.max(0, imgRect.top - hostRect.top + 10)}px`;
  overlayEl.style.right = `${Math.max(0, hostRect.right - imgRect.right + 10)}px`;
  overlayEl.style.left = "auto";
}

function buildOverlayElement(imageData) {
  const overlay = document.createElement("div");
  overlay.className = "grabber-overlay";
  overlay.dataset.grabberImageId = imageData.id;

  const checkBtn = document.createElement("button");
  checkBtn.type = "button";
  checkBtn.className = "grabber-btn grabber-btn-check";
  checkBtn.textContent = overlayText("overlaySelect");

  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "grabber-btn grabber-btn-open";
  openBtn.textContent = overlayText("overlayOpen");

  const dlBtn = document.createElement("button");
  dlBtn.type = "button";
  dlBtn.className = "grabber-btn grabber-btn-download";
  dlBtn.textContent = overlayText("overlayDownload");

  overlay.appendChild(checkBtn);
  overlay.appendChild(openBtn);
  overlay.appendChild(dlBtn);

  checkBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    e.preventDefault();
    const willSelect = !overlayState.selected.has(imageData.id);
    if (willSelect) {
      overlayState.selected.add(imageData.id);
    } else {
      overlayState.selected.delete(imageData.id);
    }
    applySelectionClasses();
    chrome.runtime.sendMessage({
      type: "overlay-toggle-selection",
      imageId: imageData.id,
      selected: willSelect
    });
  });

  openBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    e.preventDefault();
    // Match sidebar's "打开原图" link: open the plain URL in a new tab.
    // Reliable, no SW round-trip, no popup-blocker issues.
    const target = imageData.originalUrl || imageData.url;
    if (!target) return;
    window.open(target, "_blank", "noopener,noreferrer");
    flashButton(openBtn, overlayText("overlayOpened"));
  });

  dlBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    e.preventDefault();
    void runDownload(dlBtn, imageData);
  });

  // Block Behance's own click handlers from firing through the overlay
  overlay.addEventListener("click", (e) => e.stopPropagation());
  overlay.addEventListener("mousedown", (e) => e.stopPropagation());

  return overlay;
}

function flashButton(buttonEl, label, durationMs = 1500) {
  const original = buttonEl.dataset.grabberOriginalLabel || buttonEl.textContent;
  buttonEl.dataset.grabberOriginalLabel = original;
  buttonEl.textContent = label;
  setTimeout(() => {
    buttonEl.textContent = original;
    delete buttonEl.dataset.grabberOriginalLabel;
  }, durationMs);
}

async function runDownload(buttonEl, imageData) {
  if (buttonEl.classList.contains("grabber-btn-busy")) return;
  const originalLabel = overlayText("overlayDownload");
  buttonEl.classList.add("grabber-btn-busy");
  buttonEl.textContent = overlayText("overlayDownloading");

  let blobUrl = null;
  try {
    const response = await chrome.runtime.sendMessage({
      type: "process-single-image",
      url: imageData.url,
      originalUrl: imageData.originalUrl,
      format: overlayState.outputFormat || "original",
      filename: deriveDownloadFilename(imageData),
      pageTitle: imageData.pageTitle || document.title
    });

    if (!response?.ok || !response.dataUrl) {
      console.warn("[Grabber] Download failed:", response?.error);
      buttonEl.textContent = overlayText("overlayDownloadFail");
      return;
    }

    // Rebuild the blob in page context from the data URL (safe across the
    // JSON-serialized sendMessage boundary) — then use the same
    // URL.createObjectURL + <a download> recipe that the ZIP flow relies on.
    const blobResponse = await fetch(response.dataUrl);
    const blob = await blobResponse.blob();
    blobUrl = URL.createObjectURL(blob);

    const saveName = (response.filename || "image").split("/").pop() || "image";
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = saveName;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();

    buttonEl.textContent = overlayText("overlayDownloaded");
  } catch (error) {
    buttonEl.textContent = overlayText("overlayDownloadFail");
    console.warn("[Grabber] Download threw:", error);
  } finally {
    if (blobUrl) {
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    }
    setTimeout(() => {
      buttonEl.textContent = originalLabel;
      buttonEl.classList.remove("grabber-btn-busy");
    }, 1500);
  }
}

const BEHANCE_RESERVED_PATHS = new Set([
  "gallery", "search", "assets", "hire", "joblist", "jobs", "for_you",
  "following", "discover", "live", "galleries", "pro", "about", "misc",
  "onboarding", "settings", "notifications", "inbox", "collections",
  "moodboards", "adobe", "login", "signup"
]);

function sanitizeFilenamePart(value, maxLen = 80) {
  return String(value || "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s-]+|[.\s-]+$/g, "")
    .slice(0, maxLen)
    .trim();
}

function cleanBehanceTitle(rawTitle) {
  return sanitizeFilenamePart(
    String(rawTitle || "").replace(/\s*(?:on Behance|::\s*Behance|\|\s*Behance|-\s*Behance)\s*$/i, ""),
    80
  );
}

function extractProjectIdFromLocation() {
  const match = window.location.pathname.match(/\/gallery\/(\d+)/i);
  return match ? match[1] : "";
}

function findMatchingStoreProject(node, projectId, depth = 0) {
  if (!node || typeof node !== "object" || depth > 8) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findMatchingStoreProject(item, projectId, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (
    projectId &&
    String(node.id || "") === projectId &&
    (Array.isArray(node.owners) || typeof node.name === "string")
  ) {
    return node;
  }
  for (const value of Object.values(node)) {
    if (value && typeof value === "object") {
      const hit = findMatchingStoreProject(value, projectId, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function extractFromStoreState(projectId) {
  if (!projectId) return { creator: "", projectTitle: "" };
  try {
    const el = document.querySelector("script#beconfig-store_state");
    if (!el?.textContent) return { creator: "", projectTitle: "" };
    const data = JSON.parse(el.textContent);
    const project = findMatchingStoreProject(data, projectId);
    if (!project) return { creator: "", projectTitle: "" };

    const owners = Array.isArray(project.owners) ? project.owners : [];
    const ownerNames = owners
      .map((o) => sanitizeFilenamePart(o?.display_name || o?.username || "", 40))
      .filter(Boolean);
    const creator = ownerNames.slice(0, 2).join(" & ");
    const projectTitle = cleanBehanceTitle(project.name || "");
    return { creator, projectTitle };
  } catch {
    return { creator: "", projectTitle: "" };
  }
}

function extractProfileSlugFromHref(href) {
  if (!href) return "";
  try {
    const url = new URL(href, window.location.origin);
    if (!/(?:^|\.)behance\.net$/i.test(url.hostname)) return "";
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length !== 1) return "";
    const slug = parts[0];
    if (!slug || BEHANCE_RESERVED_PATHS.has(slug.toLowerCase())) return "";
    return slug;
  } catch {
    return "";
  }
}

function extractCreatorFromDom() {
  const selectors = [
    'a[class*="ProjectInfo-ownerLink"]',
    'a[class*="ProjectInfo-userName"]',
    'a[class*="UserInfo-userName"]',
    'a[class*="OwnerName"]',
    '[class*="Project-owner"] a[href]',
    '[class*="ProjectHeader"] a[href]',
    '[data-testid*="owner"] a[href]',
    'header a[href*="behance.net/"]'
  ];

  const found = [];
  const seen = new Set();

  for (const selector of selectors) {
    let nodes = [];
    try {
      nodes = Array.from(document.querySelectorAll(selector));
    } catch {
      continue;
    }
    for (const anchor of nodes) {
      const slug = extractProfileSlugFromHref(anchor.getAttribute("href") || anchor.href);
      if (!slug) continue;
      const rawText = (anchor.textContent || "").trim();
      const label = sanitizeFilenamePart(
        rawText && !/^follow$/i.test(rawText) && !/^multiple owners$/i.test(rawText) ? rawText : slug,
        40
      );
      if (!label) continue;
      const key = label.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        found.push(label);
      }
      if (found.length >= 2) {
        return found.join(" & ");
      }
    }
    if (found.length > 0) {
      return found.join(" & ");
    }
  }

  return "";
}

function extractFromJsonLd() {
  try {
    const scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const script of scripts) {
      if (!script.textContent) continue;
      const parsed = JSON.parse(script.textContent);
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        const author = item?.author || item?.creator;
        if (!author) continue;
        const list = Array.isArray(author) ? author : [author];
        const names = list
          .map((a) => sanitizeFilenamePart(typeof a === "string" ? a : a?.name || a?.alternateName || "", 40))
          .filter(Boolean);
        if (names.length > 0) {
          return {
            creator: names.slice(0, 2).join(" & "),
            projectTitle: cleanBehanceTitle(item?.name || item?.headline || "")
          };
        }
      }
    }
  } catch {
    // Ignore malformed JSON-LD blocks
  }
  return { creator: "", projectTitle: "" };
}

function extractProjectMetadata() {
  const projectId = extractProjectIdFromLocation();
  const fromStore = extractFromStoreState(projectId);
  const fromJsonLd = !fromStore.creator || !fromStore.projectTitle ? extractFromJsonLd() : { creator: "", projectTitle: "" };

  let creator = fromStore.creator || extractCreatorFromDom() || fromJsonLd.creator || "";
  if (!creator) {
    const pathSlug = extractProfileSlugFromHref(window.location.href);
    if (pathSlug) {
      creator = sanitizeFilenamePart(pathSlug, 40);
    }
  }

  const h1Text = cleanBehanceTitle(
    document.querySelector('[class*="Project-title"], [class*="ProjectInfo-projectTitle"], main h1, h1')?.textContent || ""
  );
  const ogTitle = cleanBehanceTitle(
    document.querySelector('meta[property="og:title"]')?.getAttribute("content") || ""
  );
  const docTitle = cleanBehanceTitle(document.title || "");

  const projectTitle = fromStore.projectTitle || h1Text || ogTitle || fromJsonLd.projectTitle || docTitle || "";

  return {
    creator: sanitizeFilenamePart(creator, 48),
    projectTitle: sanitizeFilenamePart(projectTitle, 80),
    projectId
  };
}

function deriveDownloadFilename(imageOrUrl) {
  if (imageOrUrl && typeof imageOrUrl === "object") {
    const liveMeta = extractProjectMetadata();
    const creator = sanitizeFilenamePart(imageOrUrl.creator || liveMeta.creator, 48);
    const projectTitle = sanitizeFilenamePart(
      imageOrUrl.projectTitle || liveMeta.projectTitle || cleanBehanceTitle(imageOrUrl.pageTitle || document.title),
      80
    );
    const total = Number(imageOrUrl.totalCount) || 0;
    const padWidth = total >= 100 ? 3 : 2;
    const order = String(Number(imageOrUrl.imageIndex) || 1).padStart(padWidth, "0");

    const prefix = [creator, projectTitle].filter(Boolean).join(" - ");
    if (prefix) {
      return `${prefix}_${order}`;
    }

    return deriveDownloadFilename(imageOrUrl.originalUrl || imageOrUrl.url);
  }

  try {
    const pathname = new URL(imageOrUrl).pathname;
    return pathname.split("/").filter(Boolean).pop() || "image.jpg";
  } catch {
    return "image.jpg";
  }
}

// ── Image collection helpers ─────────────────────────────────────────────────

function registerImage(entries, rawUrl, metadata = {}) {
  const normalizedUrl = normalizeUrl(rawUrl);

  if (!normalizedUrl) {
    return;
  }

  const originalUrl = deriveOriginalUrl(normalizedUrl);

  const candidate = {
    key: buildImageKey(normalizedUrl),
    url: normalizedUrl,
    originalUrl,
    width: Number(metadata.width) || 0,
    height: Number(metadata.height) || 0,
    alt: sanitizeText(metadata.alt),
    source: metadata.source || "page",
    score: scoreImage(originalUrl, metadata)
  };

  if (shouldSkip(candidate)) {
    return;
  }

  const existing = entries.get(candidate.key);

  if (!existing) {
    entries.set(candidate.key, candidate);
    return;
  }

  entries.set(candidate.key, chooseBetterCandidate(existing, candidate));
}

function chooseBetterCandidate(current, incoming) {
  if (incoming.score > current.score) {
    return incoming;
  }

  if (incoming.score === current.score && imageArea(incoming) > imageArea(current)) {
    return incoming;
  }

  return current;
}

function sortImages(a, b) {
  if (b.score !== a.score) {
    return b.score - a.score;
  }

  return imageArea(b) - imageArea(a);
}

function scoreImage(url, metadata) {
  let score = 0;

  if (url.includes("mir-s3-cdn-cf.behance.net")) {
    score += 4;
  }

  if (url.includes("project_modules")) {
    score += 4;
  }

  if (url.includes("/gallery/")) {
    score += 3;
  }

  if (url.includes("/source/")) {
    score += 2;
  }

  const width = Number(metadata.width) || 0;
  const height = Number(metadata.height) || 0;
  const area = width * height;

  if (area >= 1000000) {
    score += 3;
  } else if (area >= 250000) {
    score += 2;
  } else if (area >= 40000) {
    score += 1;
  } else if (area > 0) {
    score -= 1;
  }

  if (/avatar|profile|badge|favicon|sprite/i.test(url)) {
    score -= 5;
  }

  return score;
}

function shouldSkip(image) {
  if (!image.url) {
    return true;
  }

  if (!/^https?:/i.test(image.url)) {
    return true;
  }

  if (/\.svg(?:\?|$)/i.test(image.url)) {
    return true;
  }

  // Behance-specific UI elements (avatars, category badges, static icons, emoji)
  if (/user_images|\/users\/|\/stories\/|\/badges\/|\/emojis?\/|\/icons?\/|\/iconography\/|behance\.net\/img\//i.test(image.url)) {
    return true;
  }

  if (/avatar|profile|badge|favicon|sprite/i.test(image.url)) {
    return true;
  }

  // Catch-all size filter — likely UI chrome if natural size is tiny
  const area = imageArea(image);
  if (area > 0 && area < 32400) { // < 180x180
    return true;
  }

  return false;
}

function buildImageKey(url) {
  const parsed = new URL(url);

  return `${parsed.hostname}${parsed.pathname}`
    .replace(/\/(?:disp|fs|max|w|h|p)_\d+(?=\/)/gi, "")
    .replace(/\/source(?=\/)/gi, "")
    .toLowerCase();
}

function normalizeUrl(rawUrl) {
  if (!rawUrl) {
    return null;
  }

  const trimmed = String(rawUrl).trim().replace(/^["']|["']$/g, "");

  if (!trimmed || trimmed.startsWith("data:")) {
    return null;
  }

  try {
    const url = new URL(trimmed, window.location.href);
    return /^https?:$/i.test(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

function deriveOriginalUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);

    if (!/behance\.net$/i.test(url.hostname) && !/\.behance\.net$/i.test(url.hostname)) {
      return url.toString();
    }

    url.pathname = url.pathname
      .replace(/\/project_modules(?:\/|$)(?:source|cover|cover_b|cover_hd|fs|disp|orig|hd|max_\d+|w_\d+|h_\d+|p_\d+|\d+)(?=\/)/i, "/project_modules/source")
      .replace(/\/(?:disp|fs|max_\d+|w_\d+|h_\d+|p_\d+)(?=\/)/gi, "/source");

    return url.toString();
  } catch {
    return rawUrl;
  }
}

function extractBestSrcsetCandidate(srcset) {
  if (!srcset) {
    return null;
  }

  return srcset
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const parts = item.split(/\s+/);
      const descriptor = parts[1] || "";
      const size = Number.parseInt(descriptor, 10) || 0;
      return {
        url: parts[0],
        size
      };
    })
    .sort((a, b) => b.size - a.size)[0]?.url || null;
}

function sanitizeText(value) {
  return String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 140);
}

function imageArea(image) {
  return (Number(image.width) || 0) * (Number(image.height) || 0);
}
