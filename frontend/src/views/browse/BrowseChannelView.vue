<script setup lang="ts">
import BrowseNavigation from "../../components/navigation/BrowseNavigation.vue";
import PageBackButton from "../../components/navigation/PageBackButton.vue";
import ListRefreshButton from "../../components/browse/ListRefreshButton.vue";
/**
 * 浏览·频道页（插画/漫画/小说三路由共用，props.kind 区分）：
 * browse_channel 一次性快照 → 纵向分区「已关注的新作 / 为你推荐 / 每日排行 / #标签推荐（仅插画）/
 * 最新投稿」+ 底部热门标签。各板块按当前网格列数做整行折叠（1–2 个完整满行）并提供「展开全部 / 收起」；
 * 排行榜板块附 ranking_date，「查看完整榜单」跳 /browse/ranking 并预选对应类型；标签点击 → 搜索页预填关键词。
 */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import {
  browseChannel,
  errorMessage,
  type BrowseChannel as ChannelSnapshot,
  type BrowseWorkItem,
} from "../../api/browse";
import R18FilterBar from "../../components/browse/R18FilterBar.vue";
import WorkGrid from "../../components/browse/WorkGrid.vue";
import { filterByR18, useChannelR18Filter } from "../../components/browse/r18Filter";
import { useGridColumns } from "../../composables/useGridColumns";

const props = defineProps<{ kind: "illustration" | "manga" | "novel" }>();

const { t } = useI18n();
const router = useRouter();

/** 频道档 R-18 过滤：默认跟随全局，手动切换只在当前频道页生效（按 kind 分档，见 r18Filter.ts）。 */
const { filter, setFilter } = useChannelR18Filter(() => props.kind);

const data = shallowRef<ChannelSnapshot | null>(null);
const loading = ref(false);
const error = ref("");
const serverMode = computed(() => filter.value === "r18" ? "r18" : "all");
let requestId = 0;

async function load(): Promise<void> {
  const currentRequest = ++requestId;
  loading.value = true;
  error.value = "";
  try {
    const snapshot = await browseChannel(props.kind, serverMode.value);
    if (currentRequest === requestId) data.value = snapshot;
  } catch (err) {
    if (currentRequest === requestId) error.value = errorMessage(err);
  } finally {
    if (currentRequest === requestId) loading.value = false;
  }
}

/** 频道容器：测量当前列数，确保各板块默认按完整满行展示、不留末行残缺空白。 */
const pageEl = ref<HTMLElement | null>(null);
const { cols } = useGridColumns(pageEl);

/** 板块折叠态（按板块 key 记忆）；切换频道或 R-18 筛选时重置。 */
const expandedSections = ref<Record<string, boolean>>({});

/** R-18 使用独立服务端频道；一般向与全部复用普通快照，只改变本地过滤。 */
watch(
  [() => props.kind, serverMode],
  () => {
    data.value = null;
    expandedSections.value = {};
    void load();
  },
  { immediate: true }
);

watch(filter, () => {
  expandedSections.value = {};
});

onBeforeUnmount(() => { requestId++; });

const title = computed(() => {
  if (props.kind === "illustration") return t("nav.browseIllustration");
  if (props.kind === "manga") return t("nav.browseManga");
  return t("nav.browseNovel");
});

/** 整行折叠条数：不满 1 行全显，否则取 1–2 个完整满行（避免末行残缺）。 */
function foldedCount(total: number, c: number, maxRows = 2): number {
  if (total <= c) return total;
  return Math.max(1, Math.min(maxRows, Math.floor(total / c))) * c;
}

function isExpanded(key: string): boolean {
  return Boolean(expandedSections.value[key]);
}

function toggleExpand(key: string): void {
  expandedSections.value = {
    ...expandedSections.value,
    [key]: !expandedSections.value[key],
  };
}

function canExpand(pool: BrowseWorkItem[]): boolean {
  return pool.length > foldedCount(pool.length, cols.value);
}

function sectionSlice(key: string, pool: BrowseWorkItem[]): BrowseWorkItem[] {
  return isExpanded(key) ? pool : pool.slice(0, foldedCount(pool.length, cols.value));
}

const followPool = computed<BrowseWorkItem[]>(() =>
  filterByR18(data.value?.follow.items ?? [], filter.value)
);
const recommendPool = computed<BrowseWorkItem[]>(() =>
  filterByR18(data.value?.recommend.items ?? [], filter.value)
);
const rankingPool = computed<BrowseWorkItem[]>(() =>
  filterByR18(data.value?.ranking.items ?? [], filter.value)
);
const newPostPool = computed<BrowseWorkItem[]>(() =>
  filterByR18(data.value?.new_post.items ?? [], filter.value)
);

const followItems = computed<BrowseWorkItem[]>(() => sectionSlice("follow", followPool.value));
const recommendItems = computed<BrowseWorkItem[]>(() => sectionSlice("recommend", recommendPool.value));
const rankingItems = computed<BrowseWorkItem[]>(() =>
  rankingPool.value.slice(0, foldedCount(rankingPool.value.length, cols.value))
);
const newPostItems = computed<BrowseWorkItem[]>(() => sectionSlice("new_post", newPostPool.value));

/** #标签推荐板块（插画频道特有）：先按档位过滤，过滤后为空的板块整体隐藏。 */
const tagSections = computed(() =>
  (data.value?.tag_sections ?? [])
    .map((section) => {
      const pool = filterByR18(section.items, filter.value);
      const key = `tag:${section.tag}`;
      return {
        key,
        tag: section.tag,
        pool,
        items: sectionSlice(key, pool),
      };
    })
    .filter((section) => section.pool.length > 0)
);
const skeletonPortrait = computed(() => props.kind === "novel");
const skeletonCount = computed(() => cols.value * 2);
const trendingTags = computed(() => data.value?.trending_tags ?? []);

/** 当前档位下各板块合计隐藏的 R-18 条数（按快照全量计，不受 12 条展示上限影响）。 */
const hiddenCount = computed(() => {
  const snapshot = data.value;
  if (!snapshot) return 0;
  const lists = [snapshot.follow, snapshot.recommend, snapshot.ranking, snapshot.new_post];
  const fromLists = lists.reduce(
    (sum, list) => sum + list.items.length - filterByR18(list.items, filter.value).length,
    0
  );
  return (
    fromLists +
    (snapshot.tag_sections ?? []).reduce(
      (sum, section) => sum + section.items.length - filterByR18(section.items, filter.value).length,
      0
    )
  );
});
/** 榜单板块日期（YYYYMMDD → YYYY-MM-DD，缺失为空）。 */
const rankingDate = computed(() => formatYmd(data.value?.ranking_date));
/** 已关注板块仅在「已加载且为空」时整体隐藏；加载中仍显示骨架。 */
const showFollow = computed(() => loading.value || followItems.value.length > 0);
/**
 * 最新投稿板块：Pixiv 仅插画频道返回非空 page.newPost；漫画频道无该字段，
 * 小说频道登录态 page.newNovels 实测亦返回空数组。加载态只为插画频道预留骨架，
 * 已加载且为空时整体隐藏（与已关注/标签板块同口径，避免底部误显「空空如也」）。
 */
const showNewPost = computed(
  () => (loading.value && props.kind === "illustration") || newPostItems.value.length > 0
);

/** YYYYMMDD → YYYY-MM-DD（非法/缺失返回空串）。 */
function formatYmd(ymd?: string | null): string {
  if (!ymd || !/^\d{8}$/.test(ymd)) return "";
  return `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;
}

/** 卡片跳转：novel → 小说阅读器；其余 → 作品查看器（ugoira 按 illust 详情拉取）。 */
function openWork(item: BrowseWorkItem): void {
  const kindPath = item.kind === "novel" ? "novel" : item.kind === "manga" ? "manga" : "illust";
  void router.push(`/browse/work/${kindPath}/${item.id}`);
}

/** 完整榜单：预选对应类型（频道 illustration 对应 ranking 的 illust）。 */
function openRanking(): void {
  const kindParam = props.kind === "illustration" ? "illust" : props.kind;
  void router.push({ path: "/browse/ranking", query: { kind: kindParam, mode: serverMode.value === "r18" ? "daily_r18" : "daily" } });
}

/** 热门标签 → 搜索页并预填关键词（query.word）。 */
function openTag(name: string): void {
  void router.push({ path: "/browse/search", query: { word: name, mode: filter.value } });
}
</script>

<template>
  <div ref="pageEl" class="page-view browse-channel">
    <div class="app-page-head">
      <div class="browse-list-header">
        <div class="page-heading"><PageBackButton /><h1 class="page-title">{{ title }}</h1></div>
        <ListRefreshButton :busy="loading" @refresh="load" />
      </div>
      <BrowseNavigation />

      <!-- R-18 切换服务端频道；计数提示统一在筛选条右侧 -->
      <R18FilterBar :model-value="filter" :hidden-count="hiddenCount" @update:model-value="setFilter" />
    </div>
    <p v-if="error && data" role="alert">{{ error }}</p>

    <!-- 整页错误（快照尚未到手）→ 文案 + 重试 -->
    <div v-if="error && !data" class="channel-state" role="alert">
      <p class="state-text">{{ error }}</p>
      <md-outlined-button @click="load">{{ t("common.retry") }}</md-outlined-button>
    </div>

    <template v-else>
      <section v-if="showFollow" class="channel-section">
        <div class="section-head">
          <h2 class="section-title">{{ t("browse.channel.followNew") }}</h2>
          <md-text-button
            v-if="canExpand(followPool)"
            :aria-expanded="isExpanded('follow')"
            @click="toggleExpand('follow')"
          >
            {{ isExpanded('follow') ? t("browse.channel.collapse") : t("browse.channel.expandAll", { count: followPool.length }) }}
          </md-text-button>
        </div>
        <WorkGrid
          :items="followItems"
          :loading="loading"
          :r18-filter="filter"
          :skeleton-count="skeletonCount"
          :skeleton-portrait="skeletonPortrait"
          hooks
          hide-r18-hint
          @select="openWork"
        />
      </section>

      <section class="channel-section">
        <div class="section-head">
          <h2 class="section-title">{{ t("browse.channel.recommend") }}</h2>
          <md-text-button
            v-if="canExpand(recommendPool)"
            :aria-expanded="isExpanded('recommend')"
            @click="toggleExpand('recommend')"
          >
            {{ isExpanded('recommend') ? t("browse.channel.collapse") : t("browse.channel.expandAll", { count: recommendPool.length }) }}
          </md-text-button>
        </div>
        <WorkGrid
          :items="recommendItems"
          :loading="loading"
          :r18-filter="filter"
          :skeleton-count="skeletonCount"
          :skeleton-portrait="skeletonPortrait"
          hooks
          hide-r18-hint
          @select="openWork"
        />
      </section>

      <section class="channel-section">
        <div class="section-head">
          <h2 class="section-title">{{ t("browse.channel.dailyRanking") }}</h2>
          <div class="section-head-side">
            <span v-if="rankingDate" class="ranking-date">{{ rankingDate }}</span>
            <md-text-button @click="openRanking">{{ t("browse.channel.viewFullRanking") }}</md-text-button>
          </div>
        </div>
        <WorkGrid
          :items="rankingItems"
          :loading="loading"
          :r18-filter="filter"
          :skeleton-count="skeletonCount"
          :skeleton-portrait="skeletonPortrait"
          hooks
          hide-r18-hint
          @select="openWork"
        />
      </section>

      <!-- #标签推荐板块（官方 /illustration 同位置：排行之后、最新投稿之前；仅插画频道有数据） -->
      <section v-for="section in tagSections" :key="section.tag" class="channel-section">
        <div class="section-head">
          <h2 class="section-title">
            <span class="section-tag">#{{ section.tag }}</span>
            <span>{{ t("browse.channel.tagRecommendSuffix") }}</span>
          </h2>
          <md-text-button
            v-if="canExpand(section.pool)"
            :aria-expanded="isExpanded(section.key)"
            @click="toggleExpand(section.key)"
          >
            {{ isExpanded(section.key) ? t("browse.channel.collapse") : t("browse.channel.expandAll", { count: section.pool.length }) }}
          </md-text-button>
        </div>
        <WorkGrid
          :items="section.items"
          :loading="loading"
          :r18-filter="filter"
          :skeleton-count="skeletonCount"
          :skeleton-portrait="skeletonPortrait"
          hooks
          hide-r18-hint
          @select="openWork"
        />
      </section>

      <section v-if="showNewPost" class="channel-section">
        <div class="section-head">
          <h2 class="section-title">{{ t("browse.channel.newPost") }}</h2>
          <md-text-button
            v-if="canExpand(newPostPool)"
            :aria-expanded="isExpanded('new_post')"
            @click="toggleExpand('new_post')"
          >
            {{ isExpanded('new_post') ? t("browse.channel.collapse") : t("browse.channel.expandAll", { count: newPostPool.length }) }}
          </md-text-button>
        </div>
        <WorkGrid
          :items="newPostItems"
          :loading="loading"
          :r18-filter="filter"
          :skeleton-count="skeletonCount"
          :skeleton-portrait="skeletonPortrait"
          hooks
          hide-r18-hint
          @select="openWork"
        />
      </section>

      <section v-if="trendingTags.length" class="channel-section">
        <div class="section-head">
          <h2 class="section-title">{{ t("browse.channel.trendingTags") }}</h2>
        </div>
        <div class="tag-row">
          <button
            v-for="tag in trendingTags"
            :key="tag.name"
            type="button"
            class="tag-chip"
            :title="tag.translated_name"
            @click="openTag(tag.name)"
          >
            {{ tag.name }}
          </button>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
/* 各板块作为内部 WorkGrid 的容器上下文（供窄容器 <384px 2 列兜底查询）。 */
.channel-section {
  container-type: inline-size;
}

.channel-section + .channel-section {
  margin-top: var(--space-xl);
}

.section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-xxs) var(--space-md);
  margin-bottom: var(--space-md);
}

/* 区标题：16px/600，on-surface-variant（DESIGN.md 正文/辅助层级） */
.section-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--ink-muted);
}

/* #标签板块标题：标签名升为 on-surface 强调，后缀沿用区标题辅助色（DESIGN.md 分区规则） */
.section-tag {
  color: var(--ink);
  margin-right: var(--space-xxs);
  overflow-wrap: anywhere;
}

.section-head-side {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
}

.ranking-date {
  color: var(--ink-subtle);
  font-size: 12px;
  font-weight: 600;
}

.tag-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
}

/* 标签胶囊：primary-container 底 + on-primary-container 文字（DESIGN.md 分类 label 惯例） */
.tag-chip {
  padding: var(--space-xxs) var(--space-md);
  border: 0;
  border-radius: 999px;
  background: var(--md-sys-color-primary-container);
  color: var(--md-sys-color-on-primary-container);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.6;
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.tag-chip:hover {
  background: color-mix(in srgb, var(--md-sys-color-on-primary-container) 10%, var(--md-sys-color-primary-container));
}

.tag-chip:focus-visible {
  outline: 2px solid var(--md-sys-color-primary);
  outline-offset: 2px;
}

.channel-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-xl) var(--space-lg);
  text-align: center;
}

.state-text {
  margin: 0;
  max-width: 480px;
  color: var(--ink-muted);
  font-size: 14px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
</style>
