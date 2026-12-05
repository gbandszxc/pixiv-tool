/**
 * 统一作品网格列数推算与整行容量对齐工具。
 *
 * 与 styles/work-grid.css 严格同源：
 *   - 卡片最小宽 WORK_GRID_CARD_MIN = 184px
 *   - 列间距 WORK_GRID_GAP_X = 16px（--space-lg）
 * 用来驱动频道整行折叠、排行榜/搜索/历史页的整行窗口分页与容量选项，
 * 让各页既保持统一缩略图尺寸基线，又消除末行孤儿留白。
 */
import { onBeforeUnmount, onMounted, readonly, ref, watch, type Ref } from "vue";

export const WORK_GRID_CARD_MIN = 184;
export const WORK_GRID_GAP_X = 16;

/** 根据网格容器可用宽度计算当前 CSS auto-fill 实际渲染列数。 */
export function columnsForWidth(width: number, defaultCols = 4): number {
  if (!Number.isFinite(width) || width <= 0) return defaultCols;
  if (width < 240) return 1;
  if (width < 384) return 2;
  return Math.max(2, Math.floor((width + WORK_GRID_GAP_X) / (WORK_GRID_CARD_MIN + WORK_GRID_GAP_X)));
}

export interface AlignPageSizeOptions {
  /** 最少保留的完整行数（默认 1） */
  minRows?: number;
  /** 可选上限；当 maxItems >= cols 时保证返回值不超过 floor(maxItems / cols) * cols */
  maxItems?: number;
  /** 取最接近 target 的整倍数，还是向下取整（默认 nearest） */
  mode?: "nearest" | "floor";
}

/** 将目标每页条数对齐为当前列数 cols 的正整数倍。 */
export function alignPageSizeToColumns(
  target: number,
  cols: number,
  opts?: AlignPageSizeOptions
): number {
  const c = Math.max(1, Math.floor(cols) || 1);
  const minRows = Math.max(1, Math.floor(opts?.minRows ?? 1));
  const mode = opts?.mode ?? "nearest";
  const rawRows = mode === "floor" ? Math.floor(target / c) : Math.round(target / c);
  let aligned = Math.max(minRows, rawRows) * c;
  if (opts?.maxItems !== undefined && opts.maxItems >= c) {
    const maxAligned = Math.floor(opts.maxItems / c) * c;
    if (aligned > maxAligned) aligned = maxAligned;
  }
  return Math.max(c, aligned);
}

/** 围绕 24 / 48 / 96 生成三档严格递增且均为列数整数倍的容量选项（适配 SQLite 1..=200）。 */
export function gridPageSizeOptions(cols: number): [number, number, number] {
  const c = Math.max(1, Math.floor(cols) || 1);
  const s = alignPageSizeToColumns(24, c, { minRows: 2, maxItems: 120 });
  const m = Math.max(s + c, alignPageSizeToColumns(48, c, { minRows: 4, maxItems: 160 }));
  const l = Math.max(m + c, alignPageSizeToColumns(96, c, { minRows: 6, maxItems: 200 }));
  return [s, m, l];
}

export interface UseGridColumnsOptions {
  /** 容器尚未测量时的回落列数（默认 4） */
  defaultCols?: number;
  /** 紧凑网格的最小卡宽。指定时按 auto-fill 计算，不使用作品网格的窄容器断点。 */
  cardMinWidth?: number;
  /** ResizeObserver 更新列数时的防抖毫秒数（0 = 立即更新） */
  debounceMs?: number;
}

/**
 * 监听容器宽度并推算网格列数。
 * KeepAlive 停用期间元素 display:none 会上报 width === 0，必须忽略以免误重置或触发后台重载。
 */
export function useGridColumns(
  targetRef: Ref<HTMLElement | null | undefined>,
  options?: UseGridColumnsOptions
): { cols: Readonly<Ref<number>>; measure: () => number } {
  const defaultCols = options?.defaultCols ?? 4;
  const debounceMs = options?.debounceMs ?? 0;
  const cols = ref(defaultCols);
  let observer: ResizeObserver | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clearTimer(): void {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  }

  function applyWidth(width: number): number {
    if (!Number.isFinite(width) || width <= 0) return cols.value;
    const next = options?.cardMinWidth === undefined
      ? columnsForWidth(width, defaultCols)
      : Math.max(1, Math.floor((width + WORK_GRID_GAP_X) / (options.cardMinWidth + WORK_GRID_GAP_X)));
    if (next !== cols.value) cols.value = next;
    return next;
  }

  function measure(): number {
    clearTimer();
    const width = targetRef.value?.getBoundingClientRect().width ?? 0;
    return applyWidth(width);
  }

  function attach(el: HTMLElement | null | undefined): void {
    observer?.disconnect();
    observer = null;
    clearTimer();
    if (!el) return;
    measure();
    if (typeof ResizeObserver === "undefined") return;
    observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (!Number.isFinite(width) || width <= 0) return;
      if (debounceMs > 0) {
        clearTimer();
        timer = setTimeout(() => {
          timer = undefined;
          applyWidth(width);
        }, debounceMs);
      } else {
        applyWidth(width);
      }
    });
    observer.observe(el);
  }

  onMounted(() => {
    attach(targetRef.value);
  });

  watch(
    () => targetRef.value,
    (el) => {
      attach(el);
    },
    { flush: "post" }
  );

  onBeforeUnmount(() => {
    clearTimer();
    observer?.disconnect();
    observer = null;
  });

  return { cols: readonly(cols), measure };
}
