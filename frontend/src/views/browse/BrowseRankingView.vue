<script setup lang="ts">
import BrowseNavigation from "../../components/navigation/BrowseNavigation.vue";
import PageBackButton from "../../components/navigation/PageBackButton.vue";
import ListRefreshButton from "../../components/browse/ListRefreshButton.vue";
/**
 * 浏览·排行榜：类型 tab（插画/漫画/动图/小说）+ 周期 select + 日期导航 + 整行窗口分页。
 * ?kind=&mode= query 回显（router.replace 同步）；kind/mode/日期变更回到第 1 页重查。
 * 按当前网格列数对齐每页条数（≤50 的最大整行数），结合内存接口页缓存保证首屏仅 1 次请求且每页铺满。
 * 条目带 rank 徽标（前三名 primary-container 底突出）；R-18 周期用文案后缀标注。
 */
import { computed, onMounted, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import {
  browseRanking,
  errorMessage,
  type BrowseWorkItem,
  type RankingKind,
  type RankingMode,
} from "../../api/browse";
import AppPagination from "../../components/common/AppPagination.vue";
import SectionTabs, { type SectionTab } from "../../components/browse/SectionTabs.vue";
import WorkCard from "../../components/browse/WorkCard.vue";
import WorkGrid from "../../components/browse/WorkGrid.vue";
import { filterByR18, useGlobalR18Filter } from "../../components/browse/r18Filter";
import { alignPageSizeToColumns, useGridColumns } from "../../composables/useGridColumns";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();

/** v2 契约：illust/manga/ugoira 与 novel 各有一套合法 mode。 */
const ART_MODES: RankingMode[] = ["daily", "weekly", "monthly", "rookie", "daily_r18", "weekly_r18"];
const NOVEL_MODES: RankingMode[] = ["daily", "weekly", "monthly", "male", "female", "daily_r18"];
const RANKING_KINDS: RankingKind[] = ["illust", "manga", "ugoira", "novel"];
const API_PAGE_SIZE = 50;

const pageEl = ref<HTMLElement | null>(null);
const { cols, measure } = useGridColumns(pageEl, { debounceMs: 150 });
/** 对齐列数的展示页容量（45..50，≤ API_PAGE_SIZE），保证首屏 1 次请求且每页满行。 */
const displayPageSize = computed(() =>
  alignPageSizeToColumns(API_PAGE_SIZE, cols.value, {
    minRows: 2,
    maxItems: API_PAGE_SIZE,
    mode: "floor",
  })
);

const kind = ref<RankingKind>("illust");
const mode = ref<RankingMode>("daily");
const page = ref(1);
/** 历史榜单日期（YYYYMMDD）；undefined = 最新一期。 */
const date = ref<string | undefined>(undefined);

const items = shallowRef<BrowseWorkItem[]>([]);
const loading = ref(false);
const error = ref("");
const hasNextPage = ref(false);
const resDate = ref("");
const prevDate = ref<string | null>(null);
const nextDate = ref<string | null>(null);

interface CachedRankingPage {
  items: BrowseWorkItem[];
  nextPage: number | null;
  date: string;
  prevDate: string | null;
  nextDate: string | null;
}

/** 内存接口页缓存：kind / mode / date 变化或显式刷新时清空。 */
const apiCache = new Map<number, CachedRankingPage>();
let initialized = false;

function normalizeKind(value: unknown): RankingKind {
  return RANKING_KINDS.includes(value as RankingKind) ? (value as RankingKind) : "illust";
}

function modesFor(k: RankingKind): RankingMode[] {
  return k === "novel" ? NOVEL_MODES : ART_MODES;
}

function normalizeMode(value: unknown, k: RankingKind): RankingMode {
  return modesFor(k).includes(value as RankingMode) ? (value as RankingMode) : "daily";
}

/** 请求序号守卫：快速切换条件时丢弃过期响应。 */
let seq = 0;

async function load(): Promise<void> {
  const current = ++seq;
  const size = displayPageSize.value;
  const start = (page.value - 1) * size;
  const end = start + size;
  const firstApiPage = Math.floor(start / API_PAGE_SIZE) + 1;
  const lastApiPage = Math.floor((end - 1) / API_PAGE_SIZE) + 1;

  const missingPages: number[] = [];
  for (let ap = firstApiPage; ap <= lastApiPage; ap += 1) {
    const cached = apiCache.get(ap);
    if (cached) {
      if (cached.nextPage === null || cached.items.length < API_PAGE_SIZE) break;
    } else {
      missingPages.push(ap);
    }
  }

  if (missingPages.length > 0) {
    loading.value = true;
    error.value = "";
    try {
      for (const ap of missingPages) {
        const prev = apiCache.get(ap - 1);
        if (prev && (prev.nextPage === null || prev.items.length < API_PAGE_SIZE)) break;
        const data = await browseRanking(kind.value, mode.value, ap, date.value);
        if (current !== seq) return;
        const entry: CachedRankingPage = {
          items: data.items,
          nextPage: data.next_page ?? null,
          date: data.date,
          prevDate: data.prev_date ?? null,
          nextDate: data.next_date ?? null,
        };
        apiCache.set(ap, entry);
        if (entry.nextPage === null || entry.items.length < API_PAGE_SIZE) break;
      }
    } catch (err) {
      if (current !== seq) return;
      items.value = [];
      hasNextPage.value = false;
      error.value = errorMessage(err);
      loading.value = false;
      return;
    } finally {
      if (current === seq) loading.value = false;
    }
  } else {
    loading.value = false;
    error.value = "";
  }

  if (current !== seq) return;
  const sliced: BrowseWorkItem[] = [];
  let lastExaminedAp = firstApiPage;
  let reachedEnd = false;
  for (let ap = firstApiPage; ap <= lastApiPage; ap += 1) {
    const cached = apiCache.get(ap);
    if (!cached) break;
    lastExaminedAp = ap;
    const pageOffset = (ap - 1) * API_PAGE_SIZE;
    const from = Math.max(0, start - pageOffset);
    const to = Math.min(cached.items.length, end - pageOffset);
    if (to > from) sliced.push(...cached.items.slice(from, to));
    if (cached.nextPage === null || cached.items.length < API_PAGE_SIZE) {
      reachedEnd = true;
      break;
    }
  }

  const lastEntry = apiCache.get(lastExaminedAp);
  const lastPageEnd = (lastExaminedAp - 1) * API_PAGE_SIZE + (lastEntry?.items.length ?? 0);
  const metaPage = apiCache.get(1) ?? lastEntry;

  items.value = sliced;
  hasNextPage.value = end < lastPageEnd || (!reachedEnd && lastEntry?.nextPage != null);
  resDate.value = metaPage?.date ?? "";
  prevDate.value = metaPage?.prevDate ?? null;
  nextDate.value = metaPage?.nextDate ?? null;
}

/** 参数变更后的公共收尾：清空列表 → 可选清缓存 → 同步 URL → 重新加载。 */
function reload(clearCache = true): void {
  if (clearCache) apiCache.clear();
  items.value = [];
  hasNextPage.value = false;
  syncQuery();
  void load();
}

function refresh(): void {
  reload(true);
}

function changeKind(value: string): void {
  if (value === kind.value) return;
  kind.value = normalizeKind(value);
  mode.value = "daily"; // 两套 mode 集合不同，切换类型一律回到日榜
  page.value = 1;
  date.value = undefined;
  reload(true);
}

function changeMode(value: string): void {
  if (value === mode.value) return;
  mode.value = normalizeMode(value, kind.value);
  page.value = 1;
  reload(true);
}

function goPage(value: number): void {
  if (loading.value || value < 1 || value === page.value) return;
  if (value > page.value && !hasNextPage.value) return;
  page.value = value;
  reload(false);
}

function goDate(value: string | null): void {
  if (!value || loading.value) return;
  date.value = value;
  page.value = 1;
  reload(true);
}

function syncQuery(): void {
  if (route.query.kind === kind.value && route.query.mode === mode.value) return;
  void router.replace({ query: { kind: kind.value, mode: mode.value } });
}

/** 外部导航（浏览器前进/后退、他页跳转）带来的 query 变化 → 回显并重查。 */
watch(
  () => route.query,
  (query) => {
    if (route.path !== "/browse/ranking") return;
    const nextKind = normalizeKind(query.kind);
    const nextMode = normalizeMode(query.mode, nextKind);
    if (nextKind === kind.value && nextMode === mode.value) return;
    kind.value = nextKind;
    mode.value = nextMode;
    page.value = 1;
    date.value = undefined;
    reload(true);
  }
);

watch(displayPageSize, (next, prev) => {
  // Resize must supersede in-flight loads; the request sequence rejects stale responses.
  if (!initialized || next === prev) return;
  const startIdx = (page.value - 1) * prev;
  page.value = Math.floor(startIdx / next) + 1;
  void load();
});

onMounted(() => {
  kind.value = normalizeKind(route.query.kind);
  mode.value = normalizeMode(route.query.mode, kind.value);
  syncQuery();
  measure();
  initialized = true;
  void load();
});

const kindTabs = computed<SectionTab[]>(() => [
  { value: "illust", label: t("browse.ranking.kindIllust") },
  { value: "manga", label: t("browse.ranking.kindManga") },
  { value: "ugoira", label: t("browse.ranking.kindUgoira") },
  { value: "novel", label: t("browse.ranking.kindNovel") },
]);

const modeOptions = computed(() =>
  modesFor(kind.value).map((value) => ({ value, label: t(`browse.ranking.mode.${value}`) }))
);

const dateDisplay = computed(() => (resDate.value ? formatYmd(resDate.value) : "—"));

/** 页码制名次区间：按对齐后的展示窗口实时计算，末页以实际条数收尾。 */
const rangeLabel = computed(() => {
  const from = (page.value - 1) * displayPageSize.value + 1;
  const to =
    items.value.length > 0 ? (page.value - 1) * displayPageSize.value + items.value.length : from;
  return t("browse.ranking.pageRange", { from, to: Math.max(to, from) });
});

/**
 * 全局 R-18 过滤：后端 parse_ranking_illust / parse_ranking_novel 已补 x_restrict
 * （illust_content_type.sexual 优先，顶层 x_restrict 兜底），故与其它列表同口径。
 * 过滤只影响渲染，名次与分页仍按服务端口径（rangeLabel / 页码不变）。
 */
const r18Filter = useGlobalR18Filter();
const visibleItems = computed(() => filterByR18(items.value, r18Filter.value));
/** R-18 渲染期过滤隐藏数：整页被滤空时在空态下补辅助行——WorkGrid 收到的是空数组、
 *  内建 hiddenCount 恒 0，感知不到页级过滤口径，须由本页补齐。 */
const hiddenCount = computed(() => items.value.length - visibleItems.value.length);

/** YYYYMMDD → YYYY-MM-DD（非法格式原样返回）。 */
function formatYmd(ymd: string): string {
  if (!/^\d{8}$/.test(ymd)) return ymd;
  return `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;
}

/** 卡片跳转：novel → 小说阅读器；其余 → 作品查看器（ugoira 按 illust 详情拉取）。 */
function openWork(item: BrowseWorkItem): void {
  const kindPath = item.kind === "novel" ? "novel" : item.kind === "manga" ? "manga" : "illust";
  void router.push(`/browse/work/${kindPath}/${item.id}`);
}
</script>

<template>
  <div ref="pageEl" class="page-view browse-ranking">
    <div class="app-page-head">
      <div class="browse-list-header">
        <div class="page-heading"><PageBackButton /><h1 class="page-title">{{ t("nav.browseRanking") }}</h1></div>
        <ListRefreshButton :busy="loading" @refresh="refresh" />
      </div>
      <BrowseNavigation />

      <div class="ranking-toolbar">
        <SectionTabs class="kind-tabs" :tabs="kindTabs" :value="kind" @change="changeKind" />
        <div class="toolbar-controls">
          <md-outlined-select
            class="mode-select"
            :value="mode"
            :aria-label="t('browse.ranking.modeLabel')"
            @change="changeMode(($event.target as HTMLSelectElement).value)"
          >
            <md-select-option v-for="opt in modeOptions" :key="opt.value" :value="opt.value">
              {{ opt.label }}
            </md-select-option>
          </md-outlined-select>
          <div class="date-nav">
            <md-icon-button
              :disabled="!prevDate || loading"
              :aria-label="t('browse.ranking.prevDate')"
              :title="t('browse.ranking.prevDate')"
              @click="goDate(prevDate)"
            >
              <svg class="chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
            </md-icon-button>
            <span class="date-text">{{ dateDisplay }}</span>
            <md-icon-button
              :disabled="!nextDate || loading"
              :aria-label="t('browse.ranking.nextDate')"
              :title="t('browse.ranking.nextDate')"
              @click="goDate(nextDate)"
            >
              <svg class="chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
            </md-icon-button>
          </div>
        </div>
      </div>
    </div>

    <!-- 骨架 / 错误重试 / 空态交给 WorkGrid；条目分支自绘单元格以叠加 rank 徽标。
         整页被 R-18 滤空时经 #action 插槽在空态内补隐藏计数辅助行（WorkGrid 收到空数组、
         内建 hiddenCount 恒 0；条目分支保持自绘网格，徽标结构不受影响） -->
    <WorkGrid
      v-if="loading || error || !visibleItems.length"
      :items="[]"
      :loading="loading"
      :error="error"
      :skeleton-count="displayPageSize"
      :skeleton-portrait="kind === 'novel'"
      @retry="load"
    >
      <template v-if="!loading && !error && hiddenCount > 0" #action>
        <p class="r18-hidden-note">{{ t("common.browseR18Hidden", { count: hiddenCount }) }}</p>
      </template>
    </WorkGrid>
    <div v-else class="ranking-grid unified-work-grid">
      <div v-for="(item, index) in visibleItems" :key="`${item.kind}:${item.id}`" class="rank-cell">
        <span
          v-if="item.rank != null"
          class="rank-badge"
          :class="{ top: (item.rank ?? 0) <= 3 }"
          >#{{ item.rank }}</span
        >
        <WorkCard :item="item" :priority="index < 12" @click="openWork" />
      </div>
    </div>

    <!-- 分页：AppPagination 未知总页数模式（pixiv 只回 next_page 链），名次区间入 #start 插槽；goPage 守卫语义不变 -->
    <AppPagination
      class="pager"
      :current-page="page"
      :has-next="hasNextPage"
      :disabled="loading"
      @update:currentPage="goPage"
    >
      <template #start>
        <span class="pager-range">{{ rangeLabel }}</span>
      </template>
    </AppPagination>
  </div>
</template>

<style scoped>
.ranking-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm) var(--space-md);
  margin-bottom: var(--space-md);
}

/* 类型 tabs 按内容定宽（DESIGN.md：页内筛选禁止均分整页宽度；与发现页 section-tabs
 * 的 width: max-content 同配方），max-width 兜底窄窗、配合工具行 flex-wrap 自然换行 */
.kind-tabs {
  width: max-content;
  max-width: 100%;
}

.toolbar-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm) var(--space-md);
}

.mode-select {
  width: 168px;
  min-width: 0; /* md-outlined-select 宿主默认 min-width:210px，会压过 width，需显式放开 */
}

.date-nav {
  display: flex;
  align-items: center;
  gap: var(--space-xxs);
}

/* 日期/分页箭头：与系列分集、小说阅读器翻页器同一 recipe（md-icon-button + 20px 线性 chevron） */
.chevron {
  width: 20px;
  height: 20px;
  stroke-width: 2;
}

.date-text {
  min-width: 88px;
  color: var(--ink);
  font-size: 12px;
  font-weight: 600;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

/* 页面宿主容器上下文（供窄容器 <384px 2 列兜底查询）。 */
.browse-ranking {
  container-type: inline-size;
}

.rank-cell {
  position: relative;
}

/* rank 徽标：盖在封面右上（左上是页数 + R-18 徽标并排、右下是 novel 角标，互不遮挡） */
.rank-badge {
  position: absolute;
  top: var(--space-xs);
  right: var(--space-xs);
  z-index: 1;
  padding: 1px var(--space-sm);
  border-radius: 999px;
  background: var(--md-sys-color-surface-container);
  color: var(--ink);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
}

/* 前三名：primary-container 底突出（M3 角色，不造新色） */
.rank-badge.top {
  background: var(--md-sys-color-primary-container);
  color: var(--md-sys-color-on-primary-container);
}

/* 整页被 R-18 滤空的隐藏计数辅助行（经 WorkGrid #action 插槽注入空态内）：
 * 隐藏计数沿用辅助行层级（DESIGN.md：12px、--ink-subtle），不升标题、不占卡片徽标 */
.r18-hidden-note {
  margin: 0;
  color: var(--ink-subtle);
  font-size: 12px;
  font-weight: 600;
}

/* AppPagination 落位：仅负责与网格的间距，行内布局由组件自身承担 */
.pager {
  margin-top: var(--space-lg);
}

.pager-range {
  color: var(--ink-muted);
  font-size: 12px;
  font-weight: 600;
}

@media (max-width: 640px) {
  .mode-select {
    width: 100%;
  }
}
</style>
