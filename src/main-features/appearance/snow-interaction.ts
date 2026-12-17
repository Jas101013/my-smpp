import { getExtensionImage } from "../../common/utils.js";
import { currentThemeName } from "./themes.js";

const COL_WIDTH = 4;
const MIN_PILE_HEIGHT = 6;
const MAX_MENU_PILE_HEIGHT = 18;
const MAX_BOTTOM_PILE_HEIGHT = 22;
const PILE_GRAVITY = 1800;
const MAX_AMOUNT = 3000;
const SURFACE_SCAN_INTERVAL_MS = 120;
const SETTLE_DURATION = 0.12;
const UNDER_SURFACE_HIDE_PX = 25;

const MENU_SURFACE_SELECTOR = [
  ".base-window:not(.hidden)",
  '[role="dialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  "dialog[open]",
  ".dialog-content",
  "[dialog-content]",
  ".splitdetail__content",
  ".splitdetail-dialog",
  ".smsc-modal",
  ".smscDialog",
  ".modal-dialog",
  ".modal-content",
  ".dropdown-menu",
  ".selectview__new-detail-ui",
  ".topnav__menu",
  ".smpp-dmenu",
  "#dmenu",
  ".smpp-pomo-popup",
  // Login page
  ".login-app__top",
  // Mail
  "#folders",
  ".smsc-column-nav",
  ".smscBlockContainer_left",
  ".smscleftnavcontainer",
  ".messageframe",
  ".context-menu",
  // Planner items & columns
  ".ple",
  ".js-ple",
  ".card-block",
  ".month-card-block",
  ".plan-tile-wrapper",
  ".bubble",
  ".todo-column__row",
  ".todo-column__container",
  ".todoColumnContent-vMdwk",
  // Results page
  ".wide-toolbar",
  ".side-panel__panel",
  ".side-panel__content__title__name",
  ".feedback",
  ".evaluation-list-item",
  ".goals-filter__item",
  ".goal-evaluations-details__row",
  ".js-emptystate",
  // Home widgets
  ".smpp-widget:not(.smpp-widget-preview)",
].join(", ");

type FallingFlake = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rotation: number;
  vr: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  alpha: number;
  settlingTimer: number; // > 0 when gently settling into snow pile
};

type SnowSurface = {
  id: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  radiusLeft: number;
  radiusRight: number;
  heights: Float32Array;
  targetHeights: Float32Array;
  maxHeights: Float32Array;
  isBottom: boolean;
};

type FallingPile = {
  left: number;
  heights: Float32Array;
  y: Float32Array;
  vy: Float32Array;
  active: Uint8Array;
};

let canvas: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;
let rafId: number | null = null;
let mutationObserver: MutationObserver | null = null;
let resizeHandler: (() => void) | null = null;
let scrollHandler: (() => void) | null = null;
let visibilityHandler: (() => void) | null = null;

let flakeImg: HTMLImageElement | null = null;
let flakeImgSrc = "";
let flakeImgReady = false;

let targetAmount = 0;
let overlayOpacity = 1;
let speedMultiplier = 1;
let lastTimestamp = 0;
let lastScanTime = 0;
let scanQueued = false;

let flakes: FallingFlake[] = [];
let fallingPiles: FallingPile[] = [];
let surfaces = new Map<number, SnowSurface>();
const elementIds = new WeakMap<Element, number>();
let nextSurfaceId = 1;

function getFlakeImageSrc(): string {
  return currentThemeName === "pink"
    ? getExtensionImage("icons/weather-overlay/blossom.svg")
    : getExtensionImage("icons/weather-overlay/snowflake.svg");
}

function ensureFlakeImage(): void {
  const src = getFlakeImageSrc();
  if (flakeImg && flakeImgSrc === src) return;
  flakeImgSrc = src;
  flakeImgReady = false;
  const img = new Image();
  img.onload = () => {
    flakeImgReady = true;
  };
  img.src = src;
  flakeImg = img;
}

function getElementId(el: Element): number {
  let id = elementIds.get(el);
  if (id === undefined) {
    id = nextSurfaceId++;
    elementIds.set(el, id);
  }
  return id;
}

function createFlake(spawnAtTop: boolean): FallingFlake {
  const width = window.innerWidth || 1280;
  const height = window.innerHeight || 720;
  return {
    x: Math.random() * width,
    y: spawnAtTop ? -Math.random() * 40 - 10 : Math.random() * height,
    vx: 0,
    vy: 42 + Math.random() * 58,
    size: 10 + Math.random() * 18,
    rotation: Math.random() * Math.PI * 2,
    vr: (Math.random() - 0.5) * 1.4,
    swayAmp: 10 + Math.random() * 18,
    swayFreq: 0.7 + Math.random() * 1.1,
    phase: Math.random() * Math.PI * 2,
    alpha: 0.75 + Math.random() * 0.25,
    settlingTimer: 0,
  };
}

function resizeFloatArray(
  oldArr: Float32Array,
  newCols: number
): Float32Array {
  if (oldArr.length === newCols) return oldArr;
  const next = new Float32Array(newCols);
  const copyLen = Math.min(oldArr.length, newCols);
  next.set(oldArr.subarray(0, copyLen));
  return next;
}

function generateOrganicMaxHeights(
  cols: number,
  isBottom: boolean,
  radiusLeft: number,
  radiusRight: number
): Float32Array {
  const maxH = isBottom ? MAX_BOTTOM_PILE_HEIGHT : MAX_MENU_PILE_HEIGHT;
  const result = new Float32Array(cols);
  if (cols <= 0) return result;

  const coarseStep = 8;
  const fineStep = 3;
  const coarseCount = Math.ceil(cols / coarseStep) + 2;
  const fineCount = Math.ceil(cols / fineStep) + 2;

  const coarsePts = new Float32Array(coarseCount);
  for (let i = 0; i < coarseCount; i++) {
    coarsePts[i] = MIN_PILE_HEIGHT + Math.random() * (maxH - MIN_PILE_HEIGHT);
  }

  const finePts = new Float32Array(fineCount);
  for (let i = 0; i < fineCount; i++) {
    finePts[i] = (Math.random() - 0.5) * 4;
  }

  const cosInterp = (a: number, b: number, t: number): number => {
    const mu = (1 - Math.cos(t * Math.PI)) * 0.5;
    return a * (1 - mu) + b * mu;
  };

  const leftTaperCols = Math.max(2, Math.ceil(radiusLeft / COL_WIDTH));
  const rightTaperCols = Math.max(2, Math.ceil(radiusRight / COL_WIDTH));

  for (let i = 0; i < cols; i++) {
    const cIdx = Math.floor(i / coarseStep);
    const cT = (i % coarseStep) / coarseStep;
    const coarseVal = cosInterp(
      coarsePts[cIdx] ?? MIN_PILE_HEIGHT,
      coarsePts[cIdx + 1] ?? MIN_PILE_HEIGHT,
      cT
    );

    const fIdx = Math.floor(i / fineStep);
    const fT = (i % fineStep) / fineStep;
    const fineVal = cosInterp(finePts[fIdx] ?? 0, finePts[fIdx + 1] ?? 0, fT);

    let val = Math.max(MIN_PILE_HEIGHT * 0.7, Math.min(maxH, coarseVal + fineVal));

    // Taper smoothly across rounded corners on floating menus
    if (!isBottom) {
      if (i < leftTaperCols) {
        val *= (i + 0.5) / (leftTaperCols + 0.5);
      } else if (i >= cols - rightTaperCols) {
        val *= (cols - i - 0.5) / (rightTaperCols + 0.5);
      }
    }

    result[i] = val;
  }

  return result;
}

function resizeMaxHeights(
  oldMax: Float32Array,
  newCols: number,
  isBottom: boolean,
  radiusLeft: number,
  radiusRight: number
): Float32Array {
  if (oldMax.length === newCols) return oldMax;
  const generated = generateOrganicMaxHeights(
    newCols,
    isBottom,
    radiusLeft,
    radiusRight
  );
  const copyLen = Math.min(oldMax.length, newCols);
  generated.set(oldMax.subarray(0, copyLen));
  return generated;
}

function getSurfaceBaseY(surface: SnowSurface, x: number): number {
  if (surface.isBottom) return surface.top;
  const width = surface.right - surface.left;
  const rL = Math.min(surface.radiusLeft, width * 0.5);
  const rR = Math.min(surface.radiusRight, width * 0.5);

  const dxL = x - surface.left;
  if (rL > 0.5 && dxL < rL) {
    const clamped = Math.max(0, dxL);
    const delta = rL - clamped;
    return surface.top + rL - Math.sqrt(Math.max(0, rL * rL - delta * delta));
  }

  const dxR = surface.right - x;
  if (rR > 0.5 && dxR < rR) {
    const clamped = Math.max(0, dxR);
    const delta = rR - clamped;
    return surface.top + rR - Math.sqrt(Math.max(0, rR * rR - delta * delta));
  }

  return surface.top;
}

function releaseSurfaceSnow(surface: SnowSurface): void {
  const len = surface.heights.length;
  let hasSnow = false;
  for (let i = 0; i < len; i++) {
    if ((surface.heights[i] ?? 0) > 0.3) {
      hasSnow = true;
      break;
    }
  }
  if (!hasSnow) return;

  const y = new Float32Array(len);
  const vy = new Float32Array(len);
  const active = new Uint8Array(len);
  const baseVy = 140 * Math.max(1, speedMultiplier);

  for (let i = 0; i < len; i++) {
    const h = surface.heights[i] ?? 0;
    const x = surface.left + (i + 0.5) * COL_WIDTH;
    y[i] = getSurfaceBaseY(surface, x);
    vy[i] = baseVy;
    active[i] = h > 0.3 ? 1 : 0;
  }

  fallingPiles.push({
    left: surface.left,
    heights: new Float32Array(surface.heights),
    y,
    vy,
    active,
  });
}

function getVisibleSurfaceMeta(
  el: Element,
  rect: DOMRect
): { radiusLeft: number; radiusRight: number } | null {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (rect.width < 36 || rect.height < 16) return null;
  if (rect.top < 12 || rect.top > vh - 12) return null;
  if (rect.right <= 0 || rect.left >= vw) return null;
  if (rect.top <= 4 && rect.height >= vh - 8) return null;

  const style = window.getComputedStyle(el);
  if (
    style.display === "none" ||
    style.visibility === "hidden" ||
    parseFloat(style.opacity) <= 0.05
  ) {
    return null;
  }

  // Skip transparent/borderless layout wrappers (e.g. wide-mode .side-panel__panel)
  const hasBg =
    (style.backgroundColor !== "rgba(0, 0, 0, 0)" &&
      style.backgroundColor !== "transparent") ||
    style.backgroundImage !== "none";
  const hasBorder =
    parseFloat(style.borderTopWidth) > 0 &&
    style.borderTopStyle !== "none" &&
    style.borderTopColor !== "rgba(0, 0, 0, 0)";
  if (!hasBg && !hasBorder) {
    return null;
  }

  // Respect scroll container clipping for scrollable lists/grids
  const scrollContainer = el.closest(
    ".timegrid__content-container, .results-evaluations__content"
  );
  if (scrollContainer) {
    const cRect = scrollContainer.getBoundingClientRect();
    if (rect.top < cRect.top || rect.top > cRect.bottom - 10) {
      return null;
    }
  }

  const radiusLeft = Math.max(0, parseFloat(style.borderTopLeftRadius) || 0);
  const radiusRight = Math.max(0, parseFloat(style.borderTopRightRadius) || 0);
  return { radiusLeft, radiusRight };
}

function scanSurfaces(): void {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const nextSurfaces = new Map<number, SnowSurface>();

  const candidates = Array.from(document.querySelectorAll(MENU_SURFACE_SELECTOR));
  candidates.sort(
    (a, b) =>
      Number(b.matches(".login-app__top")) -
      Number(a.matches(".login-app__top"))
  );
  const accepted: {
    id: number;
    left: number;
    right: number;
    top: number;
    bottom: number;
    radiusLeft: number;
    radiusRight: number;
  }[] = [];

  for (const el of candidates) {
    const rect = el.getBoundingClientRect();
    const meta = getVisibleSurfaceMeta(el, rect);
    if (!meta) continue;

    const left = Math.max(0, rect.left);
    const right = Math.min(vw, rect.right);
    if (right - left < 30) continue;

    const isDuplicate = accepted.some((other) => {
      if (Math.abs(other.top - rect.top) > 8) return false;
      const overlap = Math.max(
        0,
        Math.min(other.right, right) - Math.max(other.left, left)
      );
      const minWidth = Math.min(other.right - other.left, right - left);
      return overlap > minWidth * 0.7;
    });
    if (isDuplicate) continue;

    const id = getElementId(el);
    accepted.push({
      id,
      left,
      right,
      top: rect.top,
      bottom: Math.min(vh, rect.bottom),
      radiusLeft: meta.radiusLeft,
      radiusRight: meta.radiusRight,
    });
  }

  for (const item of accepted) {
    const cols = Math.max(1, Math.ceil((item.right - item.left) / COL_WIDTH));
    const prev = surfaces.get(item.id);
    if (prev) {
      if (item.top - prev.top > 10) {
        releaseSurfaceSnow(prev);
        nextSurfaces.set(item.id, {
          id: item.id,
          left: item.left,
          right: item.right,
          top: item.top,
          bottom: item.bottom,
          radiusLeft: item.radiusLeft,
          radiusRight: item.radiusRight,
          heights: new Float32Array(cols),
          targetHeights: new Float32Array(cols),
          maxHeights: generateOrganicMaxHeights(
            cols,
            false,
            item.radiusLeft,
            item.radiusRight
          ),
          isBottom: false,
        });
      } else {
        nextSurfaces.set(item.id, {
          id: item.id,
          left: item.left,
          right: item.right,
          top: item.top,
          bottom: item.bottom,
          radiusLeft: item.radiusLeft,
          radiusRight: item.radiusRight,
          heights: resizeFloatArray(prev.heights, cols),
          targetHeights: resizeFloatArray(prev.targetHeights, cols),
          maxHeights: resizeMaxHeights(
            prev.maxHeights,
            cols,
            false,
            item.radiusLeft,
            item.radiusRight
          ),
          isBottom: false,
        });
      }
    } else {
      nextSurfaces.set(item.id, {
        id: item.id,
        left: item.left,
        right: item.right,
        top: item.top,
        bottom: item.bottom,
        radiusLeft: item.radiusLeft,
        radiusRight: item.radiusRight,
        heights: new Float32Array(cols),
        targetHeights: new Float32Array(cols),
        maxHeights: generateOrganicMaxHeights(
          cols,
          false,
          item.radiusLeft,
          item.radiusRight
        ),
        isBottom: false,
      });
    }
  }

  for (const [id, prev] of surfaces.entries()) {
    if (!nextSurfaces.has(id)) {
      releaseSurfaceSnow(prev);
    }
  }

  surfaces = nextSurfaces;
}

function scheduleScan(): void {
  if (scanQueued) return;
  scanQueued = true;
  requestAnimationFrame(() => {
    scanQueued = false;
    if (canvas) {
      scanSurfaces();
      lastScanTime = performance.now();
    }
  });
}

function addSnowToSurface(surface: SnowSurface, x: number, size: number): void {
  const centerCol = Math.floor((x - surface.left) / COL_WIDTH);
  const jitter = Math.floor(Math.random() * 3) - 1;
  const col = centerCol + jitter;
  if (col < 0 || col >= surface.targetHeights.length) return;

  const amount = 0.35 + size * 0.025;
  const weights = [
    [-2, 0.2],
    [-1, 0.55],
    [0, 0.85],
    [1, 0.55],
    [2, 0.2],
  ] as const;

  for (const [offset, weight] of weights) {
    const idx = col + offset;
    if (idx < 0 || idx >= surface.targetHeights.length) continue;
    const maxH = surface.maxHeights[idx] ?? MAX_MENU_PILE_HEIGHT;
    const cur = surface.targetHeights[idx] ?? 0;
    if (cur < maxH) {
      surface.targetHeights[idx] = Math.min(maxH, cur + amount * weight);
    }
  }
}

function smoothAndInterpolatePiles(dt: number): void {
  const lerpRate = Math.min(1, dt * 6.5);

  for (const surface of surfaces.values()) {
    const h = surface.heights;
    const target = surface.targetHeights;
    const maxH = surface.maxHeights;
    const len = h.length;
    if (len < 3) continue;

    // Smooth targetHeights gently
    for (let i = 0; i < len - 1; i++) {
      const a = target[i] ?? 0;
      const b = target[i + 1] ?? 0;
      const maxA = maxH[i] ?? MAX_MENU_PILE_HEIGHT;
      const maxB = maxH[i + 1] ?? MAX_MENU_PILE_HEIGHT;
      const diff = a - b;
      if (diff > 2.4) {
        const transfer = (diff - 2.4) * 0.25;
        target[i] = a - transfer;
        target[i + 1] = Math.min(maxB, b + transfer);
      } else if (diff < -2.4) {
        const transfer = (-diff - 2.4) * 0.25;
        target[i] = Math.min(maxA, a + transfer);
        target[i + 1] = b - transfer;
      }
    }

    // Smoothly interpolate visible heights toward targetHeights
    for (let i = 0; i < len; i++) {
      const cur = h[i] ?? 0;
      const tgt = target[i] ?? 0;
      if (Math.abs(tgt - cur) > 0.01) {
        h[i] = cur + (tgt - cur) * lerpRate;
      } else {
        h[i] = tgt;
      }
    }
  }
}

function findLandingSurface(
  x: number,
  prevY: number,
  nextY: number
): { surface: SnowSurface; landY: number } | null {
  let best: SnowSurface | null = null;
  let bestLandY = Infinity;

  for (const surface of surfaces.values()) {
    if (x < surface.left || x > surface.right) continue;
    const col = Math.min(
      surface.heights.length - 1,
      Math.max(0, Math.floor((x - surface.left) / COL_WIDTH))
    );
    const baseY = getSurfaceBaseY(surface, x);
    const landY = baseY - (surface.heights[col] ?? 0);
    if (prevY <= landY + 6 && nextY >= landY && landY < bestLandY) {
      best = surface;
      bestLandY = landY;
    }
  }
  return best ? { surface: best, landY: bestLandY } : null;
}

function findMenuSideCollision(
  flake: FallingFlake,
  prevX: number,
  prevY: number,
  nextX: number,
  nextY: number
): number | null {
  if (Math.abs(nextX - prevX) > window.innerWidth / 2) return null;

  const radius = flake.size * 0.35;
  let bestX: number | null = null;
  let bestT = Infinity;

  for (const surface of surfaces.values()) {
    if (surface.isBottom) continue;

    const movingRight = nextX > prevX;
    const contactX = movingRight
      ? surface.left - radius
      : surface.right + radius;
    if (
      (movingRight && (prevX > contactX || nextX < contactX)) ||
      (!movingRight && (prevX < contactX || nextX > contactX))
    ) {
      continue;
    }

    const dx = nextX - prevX;
    if (dx === 0) continue;
    const t = (contactX - prevX) / dx;
    if (t < 0 || t > 1 || t >= bestT) continue;

    const yAtContact = prevY + (nextY - prevY) * t;
    if (
      yAtContact + radius < surface.top ||
      yAtContact - radius > surface.bottom
    ) {
      continue;
    }

    bestX = contactX;
    bestT = t;
  }

  return bestX;
}

function isJustUnderSurface(x: number, y: number): boolean {
  for (const surface of surfaces.values()) {
    if (surface.isBottom) continue;
    if (x < surface.left || x > surface.right) continue;
    const baseY = getSurfaceBaseY(surface, x);
    if (y > baseY - 2 && y < baseY + UNDER_SURFACE_HIDE_PX) {
      return true;
    }
  }
  return false;
}

function updateFallingPiles(dt: number, vh: number): void {
  const remaining: FallingPile[] = [];
  const gravity = PILE_GRAVITY * Math.max(1, speedMultiplier);

  for (const pile of fallingPiles) {
    let anyActive = false;
    const len = pile.heights.length;

    for (let i = 0; i < len; i++) {
      if (pile.active[i] !== 1) continue;

      const prevY = pile.y[i] ?? 0;
      const nextVy = (pile.vy[i] ?? 0) + gravity * dt;
      const nextY = prevY + nextVy * dt;
      pile.vy[i] = nextVy;
      pile.y[i] = nextY;

      const x = pile.left + (i + 0.5) * COL_WIDTH;
      const landed = findLandingSurface(x, prevY, nextY);
      if (landed) {
        const targetCol = Math.min(
          landed.surface.targetHeights.length - 1,
          Math.max(0, Math.floor((x - landed.surface.left) / COL_WIDTH))
        );
        const maxH = landed.surface.maxHeights[targetCol] ?? MAX_MENU_PILE_HEIGHT;
        const added = (pile.heights[i] ?? 0) * 0.85;
        landed.surface.targetHeights[targetCol] = Math.min(
          maxH,
          (landed.surface.targetHeights[targetCol] ?? 0) + added
        );
        pile.active[i] = 0;
        continue;
      }

      if (nextY > vh + 40) {
        pile.active[i] = 0;
        continue;
      }

      anyActive = true;
    }

    if (anyActive) {
      remaining.push(pile);
    }
  }

  fallingPiles = remaining;
}

function drawFallingPiles(context: CanvasRenderingContext2D): void {
  const fillAlpha = Math.min(0.9, 0.85 * overlayOpacity);
  if (fillAlpha <= 0.01) return;

  context.fillStyle =
    currentThemeName === "pink"
      ? `rgba(255, 240, 246, ${fillAlpha})`
      : `rgba(255, 255, 255, ${fillAlpha})`;

  for (const pile of fallingPiles) {
    const len = pile.heights.length;
    let i = 0;
    while (i < len) {
      if (pile.active[i] !== 1) {
        i++;
        continue;
      }
      const start = i;
      while (i < len && pile.active[i] === 1) {
        i++;
      }
      const end = i - 1;
      if (end - start < 1) continue;

      context.beginPath();
      const startX = pile.left + start * COL_WIDTH;
      const startY = pile.y[start] ?? 0;
      const startH = pile.heights[start] ?? 0;
      context.moveTo(startX, startY);
      context.lineTo(startX, startY - startH);

      for (let c = start; c < end; c++) {
        const x1 = pile.left + c * COL_WIDTH;
        const y1 = (pile.y[c] ?? 0) - (pile.heights[c] ?? 0);
        const x2 = pile.left + (c + 1) * COL_WIDTH;
        const y2 = (pile.y[c + 1] ?? 0) - (pile.heights[c + 1] ?? 0);
        context.quadraticCurveTo(x1, y1, (x1 + x2) * 0.5, (y1 + y2) * 0.5);
      }

      const endX = pile.left + (end + 1) * COL_WIDTH;
      const endY = pile.y[end] ?? 0;
      const endH = pile.heights[end] ?? 0;
      context.lineTo(endX, endY - endH);
      context.lineTo(endX, endY);

      // Trace bottom curve back to startX
      for (let c = end; c > start; c--) {
        const x1 = pile.left + c * COL_WIDTH;
        const y1 = pile.y[c] ?? 0;
        const x2 = pile.left + (c - 1) * COL_WIDTH;
        const y2 = pile.y[c - 1] ?? 0;
        context.quadraticCurveTo(x1, y1, (x1 + x2) * 0.5, (y1 + y2) * 0.5);
      }

      context.closePath();
      context.fill();
    }
  }
}

function syncFlakeCount(): void {
  if (flakes.length < targetAmount) {
    const toAdd = targetAmount - flakes.length;
    for (let i = 0; i < toAdd; i++) {
      flakes.push(createFlake(false));
    }
  } else if (flakes.length > targetAmount) {
    flakes.length = targetAmount;
  }
}

function drawSnowPiles(context: CanvasRenderingContext2D): void {
  const fillAlpha = Math.min(0.9, 0.85 * overlayOpacity);
  if (fillAlpha <= 0.01) return;

  context.fillStyle =
    currentThemeName === "pink"
      ? `rgba(255, 240, 246, ${fillAlpha})`
      : `rgba(255, 255, 255, ${fillAlpha})`;

  for (const surface of surfaces.values()) {
    const h = surface.heights;
    const len = h.length;
    if (len < 2) continue;

    let hasSnow = false;
    for (let i = 0; i < len; i++) {
      if ((h[i] ?? 0) > 0.2) {
        hasSnow = true;
        break;
      }
    }
    if (!hasSnow) continue;

    context.beginPath();

    // Start at bottom-left following the rounded corner curve
    const firstX = surface.left;
    const firstBaseY = getSurfaceBaseY(surface, firstX) + 1;
    context.moveTo(firstX, firstBaseY);
    context.lineTo(firstX, firstBaseY - (h[0] ?? 0));

    // Top curve of snow pile
    for (let i = 0; i < len - 1; i++) {
      const x1 = surface.left + i * COL_WIDTH;
      const y1 = getSurfaceBaseY(surface, x1) - (h[i] ?? 0);
      const x2 = surface.left + (i + 1) * COL_WIDTH;
      const y2 = getSurfaceBaseY(surface, x2) - (h[i + 1] ?? 0);
      context.quadraticCurveTo(x1, y1, (x1 + x2) * 0.5, (y1 + y2) * 0.5);
    }

    const lastX = surface.right;
    const lastBaseY = getSurfaceBaseY(surface, lastX) + 1;
    context.lineTo(lastX, lastBaseY - (h[len - 1] ?? 0));
    context.lineTo(lastX, lastBaseY);

    // Bottom curve following surface's rounded corners (or flat at bottom)
    if (!surface.isBottom && (surface.radiusLeft > 0 || surface.radiusRight > 0)) {
      for (let i = len - 1; i > 0; i--) {
        const x1 = surface.left + i * COL_WIDTH;
        const y1 = getSurfaceBaseY(surface, x1) + 1;
        const x2 = surface.left + (i - 1) * COL_WIDTH;
        const y2 = getSurfaceBaseY(surface, x2) + 1;
        context.quadraticCurveTo(x1, y1, (x1 + x2) * 0.5, (y1 + y2) * 0.5);
      }
    }

    context.closePath();
    context.fill();
  }
}

function tick(now: number): void {
  if (!canvas || !ctx) return;

  if (document.hidden) {
    lastTimestamp = now;
    rafId = requestAnimationFrame(tick);
    return;
  }

  const dt = lastTimestamp ? Math.min(0.05, (now - lastTimestamp) / 1000) : 0.016;
  lastTimestamp = now;

  if (now - lastScanTime >= SURFACE_SCAN_INTERVAL_MS) {
    scanSurfaces();
    lastScanTime = now;
  }

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const timeSec = now * 0.001;

  ctx.clearRect(0, 0, vw, vh);

  for (let i = 0; i < flakes.length; i++) {
    const flake = flakes[i];
    if (!flake) continue;

    if (flake.settlingTimer > 0) {
      flake.settlingTimer -= dt;
      if (flake.settlingTimer <= 0) {
        flakes[i] = createFlake(true);
      }
      continue;
    }

    const prevX = flake.x;
    const prevY = flake.y;
    const sway =
      Math.sin(timeSec * flake.swayFreq * speedMultiplier + flake.phase) *
      flake.swayAmp;
    flake.x += (flake.vx + sway) * dt;
    flake.y += flake.vy * speedMultiplier * dt;
    flake.rotation += flake.vr * speedMultiplier * dt;

    if (flake.x < -30) flake.x = vw + 20;
    else if (flake.x > vw + 30) flake.x = -20;

    const landed = findLandingSurface(
      flake.x,
      prevY + flake.size * 0.35,
      flake.y + flake.size * 0.35
    );

    if (landed) {
      addSnowToSurface(landed.surface, flake.x, flake.size);
      flake.y = landed.landY - flake.size * 0.25;
      flake.settlingTimer = SETTLE_DURATION;
      continue;
    }

    const sideCollisionX = findMenuSideCollision(
      flake,
      prevX,
      prevY,
      flake.x,
      flake.y
    );
    if (sideCollisionX !== null) {
      flake.x = sideCollisionX;
    }

    if (flake.y > vh + 30) {
      flakes[i] = createFlake(true);
    }
  }

  smoothAndInterpolatePiles(dt);
  updateFallingPiles(dt, vh);
  drawSnowPiles(ctx);
  drawFallingPiles(ctx);

  for (const flake of flakes) {
    if (flake.settlingTimer <= 0 && isJustUnderSurface(flake.x, flake.y)) {
      continue;
    }

    let settleAlpha = 1;
    let settleScale = 1;
    if (flake.settlingTimer > 0) {
      const t = Math.max(0, flake.settlingTimer / SETTLE_DURATION);
      settleAlpha = t;
      settleScale = 0.4 + 0.6 * t;
    }

    const alpha = Math.max(0, Math.min(1, flake.alpha * overlayOpacity * settleAlpha));
    if (alpha <= 0.01) continue;

    const drawSize = flake.size * settleScale;
    ctx.save();

    // Clip flakes above any surface they are about to land on so they never cross the border
    const nearSurface = findLandingSurface(
      flake.x,
      flake.y - drawSize * 0.5,
      flake.y + drawSize * 0.5
    );
    if (nearSurface) {
      ctx.beginPath();
      ctx.rect(0, 0, vw, nearSurface.landY + 1);
      ctx.clip();
    }

    ctx.globalAlpha = alpha;
    ctx.translate(flake.x, flake.y);
    ctx.rotate(flake.rotation);

    if (flakeImg && flakeImgReady) {
      const half = drawSize * 0.5;
      ctx.drawImage(flakeImg, -half, -half, drawSize, drawSize);
    } else {
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(0, 0, drawSize * 0.25, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  rafId = requestAnimationFrame(tick);
}

function resizeCanvas(): void {
  if (!canvas || !ctx) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  canvas.width = Math.floor(vw * dpr);
  canvas.height = Math.floor(vh * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  scanSurfaces();
}

export function startDynamicSnow(
  amount: number,
  opacity: number,
  speed = 1
): void {
  targetAmount = Math.max(0, Math.min(MAX_AMOUNT, amount));
  overlayOpacity = Math.max(0, Math.min(1, opacity));
  speedMultiplier = Math.max(0.2, Math.min(3, speed));

  if (targetAmount <= 0) {
    stopDynamicSnow();
    return;
  }

  ensureFlakeImage();

  if (canvas) {
    syncFlakeCount();
    return;
  }

  canvas = document.createElement("canvas");
  canvas.id = "snowflakes-dynamic";
  canvas.style.position = "fixed";
  canvas.style.inset = "0";
  canvas.style.width = "100vw";
  canvas.style.height = "100vh";
  canvas.style.pointerEvents = "none";
  canvas.style.zIndex = "999999";

  ctx = canvas.getContext("2d");
  if (!ctx) {
    canvas = null;
    return;
  }

  document.documentElement.appendChild(canvas);
  resizeCanvas();
  syncFlakeCount();

  resizeHandler = () => resizeCanvas();
  window.addEventListener("resize", resizeHandler);

  scrollHandler = () => scheduleScan();
  window.addEventListener("scroll", scrollHandler, {
    capture: true,
    passive: true,
  });

  visibilityHandler = () => {
    if (!document.hidden) {
      lastTimestamp = performance.now();
      scheduleScan();
    }
  };
  document.addEventListener("visibilitychange", visibilityHandler);

  mutationObserver = new MutationObserver(() => {
    scheduleScan();
  });
  if (document.body) {
    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "open"],
    });
  }

  lastTimestamp = performance.now();
  lastScanTime = lastTimestamp;
  rafId = requestAnimationFrame(tick);
}

export function stopDynamicSnow(): void {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  if (mutationObserver) {
    mutationObserver.disconnect();
    mutationObserver = null;
  }
  if (resizeHandler) {
    window.removeEventListener("resize", resizeHandler);
    resizeHandler = null;
  }
  if (scrollHandler) {
    window.removeEventListener("scroll", scrollHandler, true);
    scrollHandler = null;
  }
  if (visibilityHandler) {
    document.removeEventListener("visibilitychange", visibilityHandler);
    visibilityHandler = null;
  }
  if (canvas) {
    canvas.remove();
    canvas = null;
  }
  ctx = null;
  flakes = [];
  fallingPiles = [];
  surfaces.clear();
  scanQueued = false;
}
