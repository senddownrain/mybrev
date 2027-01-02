<template>
  <v-container class="category-admin">
    <header class="page-hero">
      <div>
        <p class="eyebrow">Адміністраванне · Малітвы</p>
        <h1>Катэгорыі і тэгі</h1>
        <p class="page-description">
          Кіруйце спісам катэгорый, які карыстальнікі бачаць у меню пры першым запуску.
        </p>
      </div>
      <v-btn
        color="primary"
        size="large"
        rounded="pill"
        prepend-icon="mdi-plus"
        class="hero-action text-none"
        @click="openCreateDialog()"
      >
        Новая катэгорыя
      </v-btn>
    </header>

    <section class="summary-grid" aria-label="Зводка">
      <article class="summary-card">
        <span class="summary-icon"><v-icon icon="mdi-folder-outline" /></span>
        <div><strong>{{ categories.length }}</strong><span>Катэгорый</span></div>
      </article>
      <article class="summary-card">
        <span class="summary-icon"><v-icon icon="mdi-tag-multiple-outline" /></span>
        <div><strong>{{ tagStats.length }}</strong><span>Унікальных тэгаў</span></div>
      </article>
    </section>

    <v-card class="workspace-card" elevation="0">
      <div class="workspace-tabs">
        <v-tabs v-model="activeTab" color="primary" density="comfortable">
          <v-tab value="categories" class="text-none">
            <v-icon icon="mdi-folder-multiple-outline" start />Катэгорыі
          </v-tab>
          <v-tab value="tags" class="text-none">
            <v-icon icon="mdi-tag-multiple-outline" start />Тэгі
          </v-tab>
        </v-tabs>
      </div>

      <v-window v-model="activeTab" :touch="false">
        <v-window-item value="categories">
          <div class="workspace-toolbar">
            <v-select v-model="accessFilter" label="Доступ" :items="accessFilters" hide-details />
            <v-text-field
              v-model="categoryQuery"
              label="Пошук па назве або тэгу"
              prepend-inner-icon="mdi-magnify"
              clearable
              variant="outlined"
              density="comfortable"
              hide-details
              class="search-field"
            />
            <v-btn
              variant="text"
              rounded="pill"
              prepend-icon="mdi-restore"
              class="restore-button text-none"
              :loading="restoringDefaults"
              :disabled="catalogWriteBlocked"
              @click="restoreDefaults"
            >
              Аднавіць базавыя
            </v-btn>
          </div>

          <div v-if="categoriesLoading" class="state-panel">
            <v-progress-circular indeterminate color="primary" size="30" />
            <span>Загрузка катэгорый…</span>
          </div>
          <div v-else-if="categoriesError && !hasContent" class="state-panel state-panel--empty state-panel--error">
            <span class="empty-icon"><v-icon icon="mdi-alert-circle-outline" /></span>
            <strong>Не ўдалося загрузіць катэгорыі</strong>
            <span>{{ errorMessage(categoriesError, 'Праверце злучэнне і паспрабуйце яшчэ раз.') }}</span>
            <v-btn variant="tonal" rounded="pill" prepend-icon="mdi-refresh" class="text-none" @click="retryCategories">Паўтарыць</v-btn>
          </div>
          <div v-else-if="filteredCategories.length" class="category-list">
            <article v-for="category in filteredCategories" :key="category.id" class="category-item" :style="{ paddingInlineStart: `${Math.min(category.depth, 5) * 12}px` }">
              <span class="category-icon"><CategoryIcon :icon-key="displayCategoryIconKey(category)" :size="24" /></span>
              <div class="category-main">
                <div class="category-title-row">
                  <h2>{{ category.name }}</h2>
                  <v-icon v-if="storedPrayerAccess(category)" icon="mdi-key" size="small" aria-hidden="true" />
                </div>
                <small class="category-counts">{{ prayerAccessLabel(storedPrayerAccess(category), sets) }} · Падкатэгорыі: {{ category.children.length }} · Малітвы: {{ directCount(category) }}<span v-if="category.contextOnly"> · Бацькоўскі раздзел</span></small>
                <div class="tag-chips">
                  <span v-for="tag in category.tags" :key="tag">{{ tag }}</span>
                </div>
              </div>
              <div class="category-actions">
              <v-btn icon="mdi-plus" variant="text" :aria-label="`Дадаць падкатэгорыю: ${category.name}`" @click="openCreateDialog(category.id)" />
              <v-btn icon="mdi-pencil" variant="text" :aria-label="`Рэдагаваць катэгорыю ${category.name}`" @click="openEditDialog(category)" />
              <v-btn
                icon="mdi-delete-outline"
                variant="text"
                color="error"
                :aria-label="`Выдаліць катэгорыю ${category.name}`"
                @click="categoryToDelete = category"
              />
              </div>
            </article>
          </div>
          <div v-else class="state-panel state-panel--empty">
            <span class="empty-icon"><v-icon :icon="categoryQuery ? 'mdi-folder-search-outline' : 'mdi-folder-plus-outline'" /></span>
            <strong>{{ categoryQuery ? 'Катэгорыі не знойдзены' : 'Пакуль няма катэгорый' }}</strong>
            <span>{{ categoryQuery ? 'Паспрабуйце змяніць запыт.' : 'Стварыце першую катэгорыю або аднавіце базавыя.' }}</span>
          </div>
        </v-window-item>

        <v-window-item value="tags">
          <div class="workspace-toolbar workspace-toolbar--tags">
            <v-text-field
              v-model="tagQuery"
              label="Знайсці тэг"
              prepend-inner-icon="mdi-magnify"
              clearable
              variant="outlined"
              density="comfortable"
              hide-details
              class="search-field"
            />
            <p>Схаваныя тэгі застаюцца ў катэгорыях і формах рэдагавання.</p>
            <v-btn prepend-icon="mdi-plus" color="primary" variant="flat" class="text-none"
              :disabled="!canManageTags" :aria-disabled="catalogWriteBlocked || undefined" @click="openTagEditor()">Дадаць тэг</v-btn>
            <v-btn prepend-icon="mdi-source-merge" variant="tonal" class="text-none"
              :disabled="!canManageTags || tagStats.length < 2" :aria-disabled="catalogWriteBlocked || undefined"
              @click="openTagMerge()">Аб’яднаць тэгі</v-btn>
          </div>

          <div v-if="tagRecovery" class="tag-recovery" role="status">
            <span>{{ tagRecovery.message }}</span>
            <v-btn variant="text" class="text-none" :loading="tagOperation?.type === 'recovery'"
              :disabled="Boolean(tagOperation)" @click="recoverTagChange">Праверыць на серверы</v-btn>
          </div>
          <v-alert v-if="mode === 'suspended'" type="info" variant="tonal" class="ma-4">
            Рэдагаванне каталога часова спынена.
          </v-alert>
          <div v-if="prayersLoading" class="state-panel">
            <v-progress-circular indeterminate color="primary" size="30" />
            <span>Загрузка тэгаў…</span>
          </div>
          <div v-else-if="prayersError && !hasContent" class="state-panel state-panel--empty state-panel--error">
            <span class="empty-icon"><v-icon icon="mdi-alert-circle-outline" /></span>
            <strong>Не ўдалося загрузіць тэгі</strong>
            <span>{{ errorMessage(prayersError, 'Праверце злучэнне і абнавіце старонку.') }}</span>
          </div>
          <div v-else-if="filteredTagStats.length" class="tag-list">
            <article v-for="tag in filteredTagStats" :key="tag.id || tag.name" class="tag-item">
              <span class="tag-icon"><v-icon icon="mdi-tag-outline" /></span>
              <div class="tag-main">
                <strong>{{ tag.name }}</strong>
                <span>
                  {{ pluralize(tag.prayerCount, 'малітва', 'малітвы', 'малітваў') }}
                  <template v-if="tag.categoryCount"> · {{ pluralize(tag.categoryCount, 'катэгорыя', 'катэгорыі', 'катэгорый') }}</template>
                </span>
                <span class="tag-detail">
                  {{ [!tagVisibility(tag) ? 'Схаваны ў фільтрах' : '', tag.technical ? 'Службовы тэг' : ''].filter(Boolean).join(' · ') }}
                </span>
                <span class="tag-save-status" role="status">
                  {{ tagOperation?.key === tagKey(tag) ? 'Захаванне зменаў…' : '' }}
                </span>
              </div>
              <div class="tag-actions">
                <v-switch
                  :model-value="tagVisibility(tag)"
                  label="Паказваць у фільтрах"
                  :aria-label="`Паказваць у фільтрах: ${tag.name}`"
                  :disabled="!canManageTags" :aria-disabled="catalogWriteBlocked || undefined"
                  readonly color="primary" density="compact" hide-details
                  @click="onTagSwitchClick(tag, $event)"
                />
                <v-btn icon="mdi-pencil-outline" variant="text" size="small"
                  :disabled="!canManageTags" :aria-disabled="catalogWriteBlocked || undefined" :aria-label="`Рэдагаваць тэг ${tag.name}`"
                  @click="openTagEditor(tag)" />
                <v-btn icon="mdi-delete-outline" variant="text" color="error" size="small"
                  :disabled="!canManageTags" :aria-disabled="catalogWriteBlocked || undefined" :aria-label="`Выдаліць тэг ${tag.name} з усіх малітваў`"
                  @click="openTagEditor(tag, 'delete')" />
              </div>
            </article>
          </div>
          <div v-else class="state-panel state-panel--empty">
            <span class="empty-icon"><v-icon icon="mdi-tag-search-outline" /></span>
            <strong>{{ tagQuery ? 'Тэгі не знойдзены' : 'Тэгаў пакуль няма' }}</strong>
            <span>{{ tagQuery ? 'Паспрабуйце змяніць запыт.' : 'Тэгі з’явяцца пасля дадання іх да малітваў або катэгорый.' }}</span>
          </div>
        </v-window-item>
      </v-window>
    </v-card>

    <v-dialog v-model="categoryDialogOpen" :width="xs ? undefined : 960" :fullscreen="xs" persistent scrollable>
      <v-card class="dialog-card">
        <v-card-title>{{ editingId ? 'Рэдагаванне катэгорыі' : 'Новая катэгорыя' }}</v-card-title>
        <v-form class="category-form" ref="categoryFormRef" @submit.prevent="saveCategory">
          <v-card-text class="dialog-fields">
            <div class="category-dialog-grid">
              <section class="category-dialog-column" aria-label="Назва і размяшчэнне">
                <v-text-field v-model="categoryDraft.name" label="Назва катэгорыі" variant="outlined" maxlength="80"
                  counter="80" autofocus :rules="[value => Boolean(value?.trim()) || 'Увядзіце назву']" />
                <v-select v-model="categoryDraft.parentId" label="Бацькоўская катэгорыя" :items="parentOptions"
                  item-title="name" item-value="id" clearable />
                <v-text-field v-model.number="categoryDraft.order" type="number" label="Парадак"
                  :rules="[v => Number.isFinite(Number(v)) || 'Увядзіце лік']" />
                <CategoryIconPicker :model-value="categoryDraft.iconKey" @update:model-value="pickIcon" />
              </section>
              <section class="category-dialog-column" aria-label="Доступ і тэгі">
                <v-switch v-if="mode === 'legacy'" v-model="categoryDraft.priestOnly" label="Святары" color="primary" hide-details />
                <ContentAccessSets exclusive-kind="categories" :sets="sets" :canonical="canonical" :inherited="inheritedAccess"
                  :model-value="categoryDraft.accessSets ?? (categoryDraft.priestOnly ? ['priest'] : [])"
                  @update:model-value="categoryDraft.accessSets = $event" />
                <component :is="tagAssignmentsManaged ? VAutocomplete : VCombobox" v-model="categoryDraft.tags" :items="availableTagNames" label="Тэгі"
                  hint="Можна выбраць існуючыя або ўвесці новыя" persistent-hint multiple chips closable-chips variant="outlined" />
              </section>
            </div>
            <section class="comment-editor" aria-labelledby="category-comment-label">
              <v-text-field v-model="categoryDraft.comment.title" label="Загаловак каментарыя" variant="outlined" />
              <div id="category-comment-label" class="comment-editor__label">Каментарый</div>
              <PrayerMarkdownEditor
                v-model="categoryDraft.comment.content"
                aria-label="Каментарый"
                placeholder="Увядзіце каментарый…"
                :prayers="prayers"
                :prayers-loading="prayersLoading"
                :normalize-legacy="false"
              />
              <v-autocomplete
                v-model="categoryDraft.comment.sourceId"
                :items="commentSources"
                label="Крыніца каментарыя"
                item-title="title"
                item-value="id"
                variant="outlined"
                clearable
              />
              <v-btn
                v-if="categoryDraft.comment.content || categoryDraft.comment.title || categoryDraft.comment.sourceId"
                variant="text"
                class="comment-editor__clear text-none"
                @click="categoryDraft.comment = emptyComment()"
              >Ачысціць каментарый</v-btn>
            </section>
            <section class="membership-editor" aria-label="Асобныя малітвы">
              <h3>Асобныя малітвы · {{ categoryDraft.prayerIds.length }}</h3>
              <p class="text-caption">Без тэгаў і асобных малітваў катэгорыя можа змяшчаць каментарый або падкатэгорыі. У склад не ўваходзяць малітвы падкатэгорый.</p>
              <v-btn variant="tonal" class="my-2 text-none" :disabled="prayersLoading || Boolean(prayersError)" @click="openPrayerPicker">Выбраць малітвы</v-btn>
              <v-alert v-if="prayersError" type="error" variant="tonal">Не ўдалося загрузіць малітвы. Захаванне недаступнае.</v-alert>
              <h4>Выніковы склад · {{ previewPrayers.length }}</h4>
              <p v-if="!previewPrayers.length" class="text-caption my-2">Пакуль няма прамых малітваў.</p>
              <ul class="membership-list">
                <li v-for="prayer in previewPageItems" :key="prayer.id"><span>{{ getTitle(prayer) }}</span><small>{{ inclusionReason(prayer) }}</small></li>
              </ul>
              <v-pagination v-if="previewPrayers.length > 20" v-model="previewPage" :length="Math.ceil(previewPrayers.length / 20)" :total-visible="3" density="comfortable" />
              <v-alert v-if="missingPrayerIds.length" type="warning" variant="tonal">
                Неапублікаваныя або выдаленыя спасылкі:
                <v-chip v-for="id in missingPrayerIds" :key="id" closable @click:close="categoryDraft.prayerIds = categoryDraft.prayerIds.filter(value => value !== id)">{{ id }}</v-chip>
              </v-alert>
              <v-alert v-if="storagePreview" :type="storagePreview.tooLarge ? 'error' : 'info'" variant="tonal" class="mt-3">
                План без запісу: {{ storagePreview.writes }} аперацый са змесцівам (ліміт {{ MAX_ATOMIC_CONTENT_WRITES }}).
                Малітваў, якія змяняюць доступ: {{ storagePreview.transfers }}.
                <span v-if="storagePreview.tooLarge">Патрэбна асобная правераная міграцыя; захаванне заблакавана.</span>
              </v-alert>
            </section>
          </v-card-text>
          <v-card-actions>
            <v-spacer />
            <v-btn variant="text" class="text-none" :disabled="savingDialog" @click="closeCategoryDialog">Скасаваць</v-btn>
            <v-btn type="submit" color="primary" variant="flat" class="text-none" :loading="savingDialog" :disabled="catalogWriteBlocked || storagePreview?.tooLarge || missingPrayerIds.length > 0">
              Захаваць
            </v-btn>
          </v-card-actions>
        </v-form>
      </v-card>
    </v-dialog>

    <v-dialog v-model="prayerPickerOpen" max-width="660" scrollable persistent>
      <v-card class="dialog-card">
        <v-card-title>Асобныя малітвы · {{ pickerIds.length }}</v-card-title>
        <v-card-text>
          <v-text-field v-model="prayerQuery" label="Пошук малітваў па назве" clearable prepend-inner-icon="mdi-magnify" />
          <v-switch v-model="pickerSelectedOnly" label="Толькі выбраныя" hide-details />
          <p class="text-caption">Выдаленне асобнай сувязі не прыбірае малітву, якая адпавядае тэгам.</p>
          <div class="picker-list">
            <v-checkbox v-for="prayer in pickerPageItems" :key="prayer.id" v-model="pickerIds" :value="prayer.id" :label="getTitle(prayer)" hide-details density="comfortable" />
          </div>
          <p v-if="!pickerPrayers.length">Малітвы не знойдзены.</p>
          <v-pagination v-if="pickerPrayers.length > 30" v-model="pickerPage" :length="Math.ceil(pickerPrayers.length / 30)" :total-visible="3" />
        </v-card-text>
        <v-card-actions><v-spacer /><v-btn @click="prayerPickerOpen = false">Скасаваць</v-btn><v-btn color="primary" @click="applyPrayerPicker">Гатова</v-btn></v-card-actions>
      </v-card>
    </v-dialog>

    <v-dialog :model-value="Boolean(categoryToDelete)" max-width="440" @update:model-value="!$event && (categoryToDelete = null)">
      <v-card class="dialog-card confirm-card">
        <v-card-title>Выдаліць катэгорыю?</v-card-title>
        <v-card-text>
          Катэгорыя «{{ categoryToDelete?.name }}» знікне ва ўсіх карыстальнікаў.
          Малітвы і іх тэгі застануцца. Старыя спасылкі на катэгорыю будуць прыбраныя.
          <v-alert v-if="hasChildrenToDelete" type="warning" variant="tonal" class="mt-3">Спачатку перанясіце або выдаліце падкатэгорыі.</v-alert>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" class="text-none" @click="categoryToDelete = null">Скасаваць</v-btn>
          <v-btn color="error" variant="flat" class="text-none" :loading="deletingCategory" :disabled="hasChildrenToDelete || catalogWriteBlocked" @click="removeCategory">Выдаліць</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-dialog :model-value="Boolean(tagEditor)" max-width="540" :persistent="tagEditorBusy"
      @update:model-value="!$event && (tagEditor = null)">
      <v-card v-if="tagEditor" class="dialog-card confirm-card">
        <v-card-title>{{ tagEditorTitle[tagEditor.type] }}</v-card-title>
        <v-card-text>
          <template v-if="tagEditor.type === 'merge'">
            <v-autocomplete v-model="tagEditor.sourceKey" :items="tagMergeItems" label="Зыходны тэг" :menu-props="{ zIndex: 2500 }"
              variant="outlined" :readonly="Boolean(tagPreview) || tagEditorBusy" />
            <v-autocomplete v-model="tagEditor.targetKey" :items="tagMergeItems.filter(({ value }) => value !== tagEditor.sourceKey)"
              label="Мэтавы тэг" :menu-props="{ zIndex: 2500 }" variant="outlined" :readonly="Boolean(tagPreview) || tagEditorBusy" />
          </template>
          <v-text-field v-else-if="tagEditor.type !== 'delete'" v-model="tagEditor.name"
            label="Назва тэга" variant="outlined" maxlength="120" :readonly="Boolean(tagPreview) || tagEditorBusy"
            @keydown.enter.prevent="submitTagEditor" />
          <p v-else>Тэг «{{ tagEditor.name }}» будзе выдалены са звязаных малітваў. Самі малітвы застануцца.</p>
          <template v-if="tagPreview">
            <p>{{ pluralize(tagPreview.impact.prayerCount, 'малітва', 'малітвы', 'малітваў') }}
              · {{ pluralize(tagPreview.impact.categories.length, 'катэгорыя', 'катэгорыі', 'катэгорый') }}
              · {{ tagPreview.writes }} запісаў у каталогу</p>
            <p v-if="tagEditor.type === 'merge'">
              Вынік · «{{ tagPreview.impact.name }}» · {{ tagPreview.impact.visibleInFilters ? 'бачны ў фільтрах' : 'схаваны ў фільтрах' }}
            </p>
            <p v-if="tagPreview.impact.technical">Тэг выкарыстоўваецца ў службовых падборках.</p>
            <ul v-if="tagPreview.impact.categories.length" class="tag-dependencies">
              <li v-for="category in tagPreview.impact.categories.filter((entry) => !tagPreview.impact.changedCategories?.some(({ id }) => id === entry.id))" :key="category.id">
                {{ category.name }}<template v-if="category.losesSelector"> · адзіны тэг катэгорыі</template>
              </li>
            </ul>
            <p v-if="tagPreview.impact.changedCategories?.length">Змены ў складзе катэгорый</p>
            <ul v-if="tagPreview.impact.changedCategories?.length" class="tag-dependencies">
              <li v-for="category in tagPreview.impact.changedCategories" :key="category.id">
                {{ category.name }} · дадасца {{ category.added }}, знікне {{ category.removed }}
              </li>
            </ul>
            <v-alert v-if="tagPreview.impact.blocked" type="warning" variant="tonal" class="mt-3">
              <template v-if="tagPreview.impact.conflicts?.includes('access')">Змена тэга закранае правілы доступу.</template>
              <template v-else-if="tagPreview.impact.conflicts?.includes('technical-tag')">Аб’яднанне закранае службовую падборку.</template>
              <template v-else>Спачатку змяніце залежныя катэгорыі або службовую падборку.</template>
            </v-alert>
          </template>
          <v-alert v-if="tagError" type="error" variant="tonal" class="mt-3">{{ tagError }}</v-alert>
          <v-btn v-if="mergeSuggestion" variant="text"
            @click="openTagMerge(mergeSuggestion.source, mergeSuggestion.target)">Аб’яднаць існыя тэгі</v-btn>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" :disabled="tagEditorBusy" @click="tagEditor = null">Скасаваць</v-btn>
          <v-btn :color="tagEditor.type === 'delete' ? 'error' : 'primary'" variant="flat"
            :disabled="catalogWriteBlocked || tagPreview?.impact.blocked || !tagEditorReady" :loading="tagEditorBusy"
            @click="submitTagEditor">{{ tagPreview ? 'Пацвердзіць' : 'Праверыць' }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-container>
</template>

<script setup>
import ContentAccessSets from '@/components/admin/accessSets/ContentAccessSets.vue';
import { computed, defineAsyncComponent, ref, watch, onBeforeUnmount } from 'vue';
import { useDisplay } from 'vuetify';
import { VAutocomplete, VCombobox } from 'vuetify/components';
import { useNotifier } from '@/composables/useNotifier';
import { useAdminPrayerCatalog } from '@/composables/useAdminPrayerCatalog';
import { validateCategory } from '@/utils/validators';
import CategoryIcon from '@/components/prayers/CategoryIcon.vue';
import CategoryIconPicker from '@/components/prayers/CategoryIconPicker.vue';
import { DEFAULT_CATEGORY_ICON_KEY, displayCategoryIconKey, normalizeCategoryIconKey, suggestCategoryIconKey } from '@/constants/prayerCategoryIcons';
import { ADMIN_TAG_SAVE_DEADLINE } from '@/utils/adminCatalogDeadline.mjs';
import { firestoreErrorCode, firestoreErrorMessage } from '@/utils/firestoreErrors.mjs';
import { prayerTagNameKey } from '@/utils/prayerTags.mjs';
import { previewPrayerTagChange, savePrayerTagChange, stagePrayerTagChange, verifyPrayerTagChange } from '@/services/prayerStorageService';
import { createPrayerCategory, updatePrayerCategory, deletePrayerCategory, restoreDefaultPrayerCategories } from '@/services/prayerCategoryService';
import { matchesPrayerAccessFilter, prayerAccessFilters, prayerAccessLabel, storedPrayerAccess } from '@/utils/prayerAccessPresentation.mjs';
import { directCategoryPrayers, prayerCategoryMatch, MAX_CATEGORY_DEPTH } from '@/utils/prayerCategoryMembership.mjs';
import { buildCategoryTree, flattenCategoryTree } from '@/utils/prayerCategoryTree.mjs';
import { prayerStoragePlan, MAX_ATOMIC_CONTENT_WRITES, comparablePrayerValue } from '@/utils/prayerStoragePlan.mjs';
import { normalizePrayerCategoryComment } from '@/utils/prayerCategoryComment.mjs';
import { PRAYER_SOURCE_REGISTRY } from '@/utils/prayerSource.mjs';

const PrayerMarkdownEditor = defineAsyncComponent(() => import('@/components/prayers/PrayerMarkdownEditor.vue'));

const { xs } = useDisplay();
const { categories, prayers, getTitle, sets, mode, tagAssignmentsManaged, tags: tagStats, isLoading: categoriesLoading, error: categoriesError, hasContent, session, reload, clearOnAccessError } = useAdminPrayerCatalog();
const prayersLoading = categoriesLoading;
const prayersError = categoriesError;
const { notifyError, notifySuccess } = useNotifier();

const activeTab = ref('categories');
const categoryQuery = ref('');
const editingId = ref(null);
const accessFilter = ref('all');
const accessFilters = computed(() => prayerAccessFilters(sets.value));
const parentOptions = computed(() => categories.value.filter((c) => {
  let current = c;
  const seen = new Set();
  while (current) {
    if (current.id === editingId.value || seen.has(current.id)) return false;
    seen.add(current.id);
    if (seen.size >= MAX_CATEGORY_DEPTH) return false;
    if (!current.parentId) return true;
    current = categories.value.find((p) => p.id === current.parentId);
    if (!current) return false;
  }
  return true;
}));
const tagQuery = ref('');
const categoryDialogOpen = ref(false);
const categoryFormRef = ref(null);
const categoryDraft = ref(emptyCategory());
const originalComment = ref(null);
const canonical = computed(() => mode.value === 'canonical');
const canManageTags = computed(() => mode.value === 'canonical' || mode.value === 'legacy');
const inheritedAccess = computed(() => [storedPrayerAccess(categories.value.find((row) => row.id === categoryDraft.value.parentId))]);
const categoryToDelete = ref(null);
const tagEditor = ref(null);
const tagPreview = ref(null);
const tagError = ref('');
const tagEditorTitle = { create: 'Дадаць тэг', rename: 'Рэдагаваць тэг', delete: 'Выдаліць тэг?', merge: 'Аб’яднаць тэгі' };
const tagMergeKey = (tag) => tag.id ? 'id:' + tag.id : 'legacy:' + tag.name;
const tagMergeItems = computed(() => tagStats.value.map((tag) => ({ title: tag.name, value: tagMergeKey(tag) })));
const tagEditorReady = computed(() => tagEditor.value?.type === 'merge'
  ? Boolean(tagEditor.value.sourceKey && tagEditor.value.targetKey && tagEditor.value.sourceKey !== tagEditor.value.targetKey)
  : Boolean(tagEditor.value?.name.trim()));
const mergeSuggestion = computed(() => {
  const editor = tagEditor.value;
  if (editor?.type !== 'rename' || tagPreview.value || !tagError.value) return null;
  const source = tagStats.value.find((tag) => editor.id ? tag.id === editor.id : tag.name === editor.legacyName);
  const target = tagStats.value.find((tag) => tag !== source
    && prayerTagNameKey(tag.name) === prayerTagNameKey(editor.name));
  return source && target ? { source, target } : null;
});
const tagOperation = ref(null);
const tagRecovery = ref(null);
const confirmedVisibility = ref(null);
const savingDialog = ref(false);
const deletingCategory = ref(false);
const restoringDefaults = ref(false);
const tagEditorBusy = computed(() => tagOperation.value?.type === 'editor');
const catalogWriteBlocked = computed(() => Boolean(tagOperation.value || tagRecovery.value
  || savingDialog.value || deletingCategory.value || restoringDefaults.value
  || prayersLoading.value || prayersError.value || !canManageTags.value));

watch(session, () => {
  tagOperation.value = null;
  tagRecovery.value = null;
  confirmedVisibility.value = null;
  tagEditor.value = null;
  tagPreview.value = null;
  tagError.value = '';
  categoryDialogOpen.value = false;
  categoryToDelete.value = null;
}, { flush: 'sync' });

const availableTagNames = computed(() => tagStats.value.map((tag) => tag.name));
const isFiltering = computed(() => Boolean(normalizeQuery(categoryQuery.value)) || accessFilter.value !== 'all');
const filteredCategories = computed(() => flattenCategoryTree(buildCategoryTree(categories.value), isFiltering.value ? (category) => {
  const query = normalizeQuery(categoryQuery.value);
  return matchesPrayerAccessFilter(category, accessFilter.value)
    && (!query || normalizeQuery(category.name).includes(query) || (category.tags || []).some((tag) => normalizeQuery(tag).includes(query)));
} : null));
const hasChildrenToDelete = computed(() => categories.value.some((c) => c.parentId === categoryToDelete.value?.id));
function directCount(category) { return directCategoryPrayers(prayers.value, category).length; }
const previewPage = ref(1);
const previewPrayers = computed(() => directCategoryPrayers(prayers.value, { ...categoryDraft.value, id: editingId.value }));
const previewPageItems = computed(() => previewPrayers.value.slice((previewPage.value - 1) * 20, previewPage.value * 20));
watch(previewPrayers, () => { previewPage.value = 1; });
const missingPrayerIds = computed(() => categoryDraft.value.prayerIds.filter((id) => !prayers.value.some((p) => p.id === id)));
function inclusionReason(prayer) {
  const match = prayerCategoryMatch(prayer, { ...categoryDraft.value, id: editingId.value });
  const reason = match.tagged && match.manual ? 'Абодва' : match.tagged ? 'Па тэгах' : match.manual ? 'Дададзена асобна' : '';
  return [reason, match.legacy ? 'Старая сувязь' : ''].filter(Boolean).join(' · ');
}
const storagePreview = computed(() => {
  if (mode.value !== 'legacy' || !categoryDialogOpen.value || prayersLoading.value) return null;
  const baseline = new Map([['prayers', prayers.value], ['prayerCategories', categories.value]]);
  const stored = prayerStoragePlan(baseline).desired;
  const { comment: _comment, ...fields } = categoryDraft.value;
  const comment = normalizePrayerCategoryComment(categoryDraft.value.comment);
  const draft = { ...fields, ...(comment ? { comment } : {}), id: editingId.value || '__new_category__' };
  const after = { prayers: prayers.value, categories: [...categories.value.filter((c) => c.id !== editingId.value), draft] };
  const plan = prayerStoragePlan(stored, after);
  const bytes = new globalThis.TextEncoder().encode(JSON.stringify(comparablePrayerValue(plan.operations))).length;
  return { writes: plan.operations.length, tooLarge: plan.operations.length > MAX_ATOMIC_CONTENT_WRITES || bytes > 7000000,
    transfers: plan.operations.filter((op) => op.type === 'delete' && ['prayers', 'priestProtectedPrayers'].includes(op.collection)).length };
});
const prayerPickerOpen = ref(false);
const pickerIds = ref([]);
const prayerQuery = ref('');
const debouncedPrayerQuery = ref('');
const pickerSelectedOnly = ref(false);
const pickerPage = ref(1);
let queryTimer;
watch(prayerQuery, (value) => {
  clearTimeout(queryTimer);
  queryTimer = setTimeout(() => { debouncedPrayerQuery.value = normalizeQuery(value); }, 250);
});
onBeforeUnmount(() => clearTimeout(queryTimer));
const pickerPrayers = computed(() => prayers.value.filter((p) => (!pickerSelectedOnly.value || pickerIds.value.includes(p.id))
  && (!debouncedPrayerQuery.value || normalizeQuery(getTitle(p)).includes(debouncedPrayerQuery.value)))
  .sort((a, b) => getTitle(a).localeCompare(getTitle(b), 'be')));
watch(pickerPrayers, () => { pickerPage.value = 1; });
const pickerPageItems = computed(() => pickerPrayers.value.slice((pickerPage.value - 1) * 30, pickerPage.value * 30));
function openPrayerPicker() {
  pickerIds.value = [...categoryDraft.value.prayerIds];
  prayerQuery.value = ''; debouncedPrayerQuery.value = ''; pickerSelectedOnly.value = false; pickerPage.value = 1;
  prayerPickerOpen.value = true;
}
function applyPrayerPicker() {
  categoryDraft.value.prayerIds = [...new Set(pickerIds.value)];
  prayerPickerOpen.value = false;
}
const filteredTagStats = computed(() => {
  const query = normalizeQuery(tagQuery.value);
  if (!query) return tagStats.value;
  return tagStats.value.filter((tag) => normalizeQuery(tag.name).includes(query));
});

function emptyComment() {
  return { title: '', content: '', sourceId: null };
}

function emptyCategory() {
  return { name: '', tags: [], prayerIds: [], order: 0, priestOnly: false, parentId: null, iconKey: DEFAULT_CATEGORY_ICON_KEY, comment: emptyComment() };
}

const commentSources = computed(() => {
  const id = categoryDraft.value.comment.sourceId;
  return id && !PRAYER_SOURCE_REGISTRY.some((source) => source.id === id)
    ? [...PRAYER_SOURCE_REGISTRY, { id, title: id }]
    : PRAYER_SOURCE_REGISTRY;
});

const iconPicked = ref(false);
function pickIcon(key) { categoryDraft.value.iconKey = key; iconPicked.value = true; }
// For a new category the suggested icon follows the name/tags until the admin picks one.
watch(() => [categoryDraft.value.name, (categoryDraft.value.tags || []).join('|')], () => {
  if (editingId.value || iconPicked.value || !categoryDialogOpen.value) return;
  const { name, tags } = categoryDraft.value;
  categoryDraft.value.iconKey = name.trim() || tags.length ? suggestCategoryIconKey({ name, tags }) : DEFAULT_CATEGORY_ICON_KEY;
});

function normalizeQuery(value) {
  return String(value || '').trim().toLocaleLowerCase('be');
}

function normalizedDraft() {
  const comment = normalizePrayerCategoryComment(categoryDraft.value.comment);
  return {
    name: categoryDraft.value.name.trim(),
    priestOnly: categoryDraft.value.priestOnly === true,
    ...(categoryDraft.value.accessSets !== undefined && { accessSets: categoryDraft.value.accessSets }),
    parentId: categoryDraft.value.parentId || null,
    iconKey: normalizeCategoryIconKey(categoryDraft.value.iconKey) || undefined,
    order: Number(categoryDraft.value.order),
    prayerIds: [...categoryDraft.value.prayerIds],
    tags: [...new Set(categoryDraft.value.tags.map((tag) => String(tag).trim()).filter(Boolean))],
    ...(JSON.stringify(comment) !== JSON.stringify(originalComment.value) && { comment }),
  };
}

function errorMessage(error, fallback) {
  return error?.catalogMessage || error?.message || fallback;
}

function openCreateDialog(parentId = null) {
  editingId.value = null;
  iconPicked.value = false;
  originalComment.value = null;
  categoryDraft.value = { ...emptyCategory(), parentId };
  categoryDialogOpen.value = true;
}

function closeCategoryDialog() {
  categoryDialogOpen.value = false;
  categoryDraft.value = emptyCategory();
  categoryFormRef.value?.resetValidation();
}

function openEditDialog(category) {
  editingId.value = category.id;
  originalComment.value = normalizePrayerCategoryComment(category.comment);
  categoryDraft.value = { ...emptyCategory(), ...category, tags: [...(category.tags || [])], prayerIds: [...(category.prayerIds || [])], priestOnly: category.priestOnly === true, iconKey: displayCategoryIconKey(category), comment: { ...emptyComment(), ...originalComment.value } };
  iconPicked.value = true;
  categoryDialogOpen.value = true;
}

function retryCategories() {
  if (tagRecovery.value) void recoverTagChange();
  else if (!tagOperation.value) void reload();
}

async function saveCategory() {
  if (catalogWriteBlocked.value || missingPrayerIds.value.length || storagePreview.value?.tooLarge) return;
  const owner = session.value;
  const formValidation = await categoryFormRef.value?.validate();
  const category = normalizedDraft();
  const validation = validateCategory(category);
  if (catalogWriteBlocked.value || owner !== session.value || (formValidation && !formValidation.valid)) return;
  if (validation !== true) return notifyError(validation);

  const duplicate = categories.value.some((item) => (
    item.id !== editingId.value && (item.parentId || null) === category.parentId && item.name.localeCompare(category.name, 'be', { sensitivity: 'base' }) === 0
  ));
  if (duplicate) return notifyError('Катэгорыя з такой назвай ужо існуе');

  savingDialog.value = true;
  try {
    const { staged } = (editingId.value ? await updatePrayerCategory(editingId.value, category) : await createPrayerCategory(category)) || {};
    closeCategoryDialog();
    if (await reload()) notifySuccess(staged ? stagedNotice : 'Катэгорыя захавана');
    else notifyError(reloadNotice);
  } catch (error) {
    if (clearOnAccessError(error, owner)) return;
    notifyError(errorMessage(error, 'Не ўдалося захаваць катэгорыю'));
  } finally {
    savingDialog.value = false;
  }
}

async function removeCategory() {
  if (!categoryToDelete.value || catalogWriteBlocked.value) return;
  const owner = session.value;
  deletingCategory.value = true;
  try {
    const { staged } = await deletePrayerCategory(categoryToDelete.value.id) || {};
    categoryToDelete.value = null;
    if (await reload()) notifySuccess(staged ? stagedNotice : 'Катэгорыя выдалена');
    else notifyError(reloadNotice);
  } catch (error) {
    if (clearOnAccessError(error, owner)) return;
    notifyError(errorMessage(error, 'Не ўдалося выдаліць катэгорыю'));
  } finally {
    deletingCategory.value = false;
  }
}

async function restoreDefaults() {
  if (catalogWriteBlocked.value) return;
  const owner = session.value;
  restoringDefaults.value = true;
  try {
    const restored = await restoreDefaultPrayerCategories();
    if (await reload()) notifySuccess(restored ? `Адноўлена катэгорый: ${restored}` : 'Усе базавыя катэгорыі ўжо ёсць');
    else notifyError(restored ? reloadNotice : 'Не ўдалося абнавіць спіс катэгорый.');
  } catch (error) {
    if (clearOnAccessError(error, owner)) return;
    notifyError(errorMessage(error, 'Не ўдалося аднавіць базавыя катэгорыі'));
  } finally {
    restoringDefaults.value = false;
  }
}

function tagTarget(tag) {
  return tag?.id ? { id: tag.id } : { legacyName: tag?.name };
}

function tagKey(tag) {
  return tag.id || tag.name;
}

function tagVisibility(tag) {
  const confirmed = confirmedVisibility.value;
  return confirmed?.key === tagKey(tag) ? confirmed.visibleInFilters : tag.visibleInFilters !== false;
}

function openTagEditor(tag, type = tag ? 'rename' : 'create') {
  if (catalogWriteBlocked.value) return;
  tagEditor.value = { type, name: tag?.name ?? '', ...(tag ? tagTarget(tag) : {}) };
  tagPreview.value = null;
  tagError.value = '';
  if (type !== 'delete') return;
  void submitTagEditor();
}

function openTagMerge(source, target) {
  if (catalogWriteBlocked.value) return;
  tagEditor.value = { type: 'merge', sourceKey: source ? tagMergeKey(source) : null, targetKey: target ? tagMergeKey(target) : null };
  tagPreview.value = null;
  tagError.value = '';
}

function tagErrorMessage(error) {
  switch (error?.message) {
    case 'duplicate-prayer-tag': return 'Тэг з такой назвай ужо існуе.';
    case 'historical-prayer-tag-name': return 'Назва раней выкарыстоўвалася іншым тэгам. Выберыце новую назву або выпраўце назву існага тэга.';
    case 'invalid-prayer-tag-name': return 'Увядзіце сапраўдную назву тэга.';
    case 'content-snapshot-drift': return 'Каталог змяніўся. Праверце змены яшчэ раз.';
    case 'prayer-tag-access-change': return 'Змена закранае доступ да малітваў. Спачатку змяніце залежныя катэгорыі.';
    case 'prayer-tag-staged-catalog': return 'Ідзе пераход каталога. Паспрабуйце пасля яго завяршэння.';
    case 'content-transaction-too-large': return 'Занадта шмат звязаных запісаў для адной аперацыі.';
    default: return error?.catalogMessage || firestoreErrorMessage({
      code: firestoreErrorCode(error).replace(/^functions\//, ''), message: error?.message,
    });
  }
}

const stagedNotice = 'Захавана ў «Зменах на публікацыю»';
const reloadNotice = 'Змены захаваны. Не ўдалося абнавіць спіс. Праверце злучэнне і паўтарыце праверку.';
const settlingNotice = 'Сервер яшчэ можа заканчваць захаванне. Пачакайце хвіліну і паўтарыце праверку.';
const unconfirmedNotice = 'Вынік захавання не пацверджаны. Праверце стан на серверы перад наступнай зменай.';

async function refreshTags(owner, version, visibility) {
  if (owner !== session.value) return false;
  confirmedVisibility.value = visibility ?? null;
  const refreshed = await reload({ coherent: true, minVersion: version });
  if (owner !== session.value) return false;
  if (refreshed) {
    confirmedVisibility.value = null;
    tagRecovery.value = null;
  } else {
    tagRecovery.value = { version, visibility, message: version === undefined
      ? 'Не ўдалося абнавіць спіс. Праверце стан каталога на серверы.' : reloadNotice };
  }
  return refreshed;
}

async function recoverTagChange() {
  if (tagOperation.value || !tagRecovery.value || !session.value) return;
  const owner = session.value;
  const recovery = tagRecovery.value;
  if (recovery.waiting && Date.now() < recovery.retryAfter) return;
  tagOperation.value = { type: 'recovery' };
  try {
    let version = recovery.version;
    if (recovery.preview) {
      try {
        version = await verifyPrayerTagChange(recovery.preview);
      } catch (error) {
        if (error?.message !== 'content-snapshot-drift') throw error;
        // A timed-out write may still be running. Never start a new mutation
        // while the prior request can still commit against the same version.
        if (Date.now() < recovery.retryAfter) {
          tagRecovery.value = { ...recovery, waiting: true, message: settlingNotice };
          return;
        }
      }
    }
    await refreshTags(owner, version, version === undefined ? null : recovery.visibility);
  } catch (error) {
    if (owner === session.value && !clearOnAccessError(error, owner)) notifyError(tagErrorMessage(error));
  } finally {
    if (owner === session.value) tagOperation.value = null;
  }
}

async function handleTagFailure(error, owner, preview, startedAt, visibility) {
  if (owner !== session.value || clearOnAccessError(error, owner)) return;
  if (error?.message === 'tag-save-unconfirmed') {
    const message = error.catalogMessage || unconfirmedNotice;
    tagRecovery.value = { preview, visibility, retryAfter: startedAt + ADMIN_TAG_SAVE_DEADLINE, message };
    notifyError(message);
  } else {
    if (error?.message === 'content-snapshot-drift') await refreshTags(owner);
    if (owner === session.value) notifyError(tagErrorMessage(error));
  }
}

async function submitTagEditor() {
  if (!tagEditorReady.value || catalogWriteBlocked.value || tagPreview.value?.impact.blocked) return;
  const owner = session.value;
  tagOperation.value = { type: 'editor' };
  tagError.value = '';
  const change = { ...tagEditor.value };
  if (change.type === 'merge') {
    const source = tagStats.value.find((tag) => tagMergeKey(tag) === change.sourceKey);
    const target = tagStats.value.find((tag) => tagMergeKey(tag) === change.targetKey);
    if (!source || !target) {
      tagOperation.value = null;
      tagError.value = 'Тэг больш не даступны. Абнавіце спіс.';
      return;
    }
    Object.assign(change, tagTarget(source), target.id ? { targetId: target.id } : { targetLegacyName: target.name });
    delete change.sourceKey;
    delete change.targetKey;
  }
  const preview = tagPreview.value;
  const startedAt = Date.now();
  try {
    if (!preview) {
      const result = await previewPrayerTagChange(change);
      if (owner === session.value) tagPreview.value = result;
      return;
    }
    if (await stagePrayerTagChange(change, `Тэг «${preview.impact.oldName || preview.impact.name}»`)) {
      if (owner !== session.value) return;
      tagEditor.value = null;
      notifySuccess(stagedNotice);
      return;
    }
    const version = await savePrayerTagChange(change, preview);
    if (owner !== session.value) return;
    const refreshed = await refreshTags(owner, version);
    if (owner !== session.value) return;
    tagEditor.value = null;
    if (refreshed) notifySuccess(change.type === 'delete' ? 'Тэг выдалены' : change.type === 'merge' ? 'Тэгі аб’яднаны' : 'Тэг захаваны');
  } catch (error) {
    await handleTagFailure(error, owner, preview, startedAt);
    if (owner !== session.value) return;
    if (tagRecovery.value) tagEditor.value = null;
    else tagError.value = tagErrorMessage(error);
    tagPreview.value = null;
  } finally {
    if (owner === session.value) tagOperation.value = null;
  }
}

function onTagSwitchClick(tag, event) {
  // Native mouse and keyboard activation both dispatch a click on the input.
  // Leave its checked value bound to the confirmed server state.
  if (event.target?.type !== 'checkbox') return;
  event.preventDefault();
  void changeTagVisibility(tag, !tagVisibility(tag));
}

async function changeTagVisibility(tag, visibleInFilters) {
  if (catalogWriteBlocked.value || visibleInFilters === tagVisibility(tag)) return;
  const owner = session.value;
  const visibility = { key: tagKey(tag), visibleInFilters };
  const change = { type: 'visibility', ...tagTarget(tag), visibleInFilters };
  tagOperation.value = { type: 'visibility', key: visibility.key };
  let preview;
  let startedAt;
  try {
    preview = await previewPrayerTagChange(change);
    if (owner !== session.value) return;
    startedAt = Date.now();
    if (await stagePrayerTagChange(change, `Бачнасць тэга «${tag.name}»`)) return notifySuccess(stagedNotice);
    const version = await savePrayerTagChange(change, preview);
    if (await refreshTags(owner, version, visibility)) notifySuccess('Бачнасць тэга захавана');
  } catch (error) {
    await handleTagFailure(error, owner, preview, startedAt, visibility);
  } finally {
    if (owner === session.value) tagOperation.value = null;
  }
}

function pluralize(count, one, few, many) {
  const absolute = Math.abs(count) % 100;
  const last = absolute % 10;
  const word = absolute > 10 && absolute < 20 ? many : last === 1 ? one : last >= 2 && last <= 4 ? few : many;
  return `${count} ${word}`;
}
</script>

<style scoped>
.category-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; }
.category-counts { color: var(--nav-muted); font-size: .72rem; }
.category-form { display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
.comment-editor { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; margin-bottom: 18px; }
.comment-editor__label { font-weight: 650; }
.comment-editor__clear { justify-self: start; }
.dialog-fields { overflow-y: auto; min-height: 0; }
.category-dialog-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 24px; }
.category-dialog-column { min-width: 0; }
.category-form :deep(.v-card-actions) { flex-shrink: 0; border-top: 1px solid var(--nav-border); background: var(--overlay-surface); }
@media (max-width: 720px) { .category-dialog-grid { grid-template-columns: minmax(0, 1fr); gap: 8px; } }
.membership-editor { min-width: 0; margin-top: 12px; }
.membership-list { list-style: none; padding: 0; }
.membership-list li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; padding: 10px 0; border-bottom: 1px solid var(--nav-border); overflow-wrap: anywhere; }
.membership-list small { color: var(--nav-muted); }
.picker-list { min-height: 100px; }
.picker-list :deep(.v-label) { white-space: normal; overflow-wrap: anywhere; }
@media (max-width: 430px) {
  .category-actions { grid-column: 2 / -1; }
  .category-title-row h2 { white-space: normal !important; overflow-wrap: anywhere; }
  .dialog-fields { padding-inline: 16px !important; }
}

.category-admin { width: min(100%, 980px); padding: 38px 22px 80px !important; color: var(--nav-on-surface); }
.page-hero { display: flex; align-items: flex-end; justify-content: space-between; gap: 28px; margin: 0 4px 26px; }
.eyebrow { margin: 0 0 8px; color: var(--chrome-accent); font-size: .72rem; font-weight: 800; letter-spacing: .11em; text-transform: uppercase; }
.page-hero h1 { margin: 0 0 10px; font-family: var(--reader-display-font-family); font-size: clamp(2rem, 6vw, 2.7rem); line-height: 1.04; letter-spacing: -.025em; }
.page-description { max-width: 660px; margin: 0; color: var(--nav-muted); font-size: .95rem; line-height: 1.55; }
.hero-action { flex: 0 0 auto; }
.summary-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; margin-bottom: 16px; }
.summary-card { display: flex; align-items: center; gap: 13px; min-width: 0; padding: 16px 18px; border: 1px solid var(--nav-border); border-radius: 18px; background: var(--nav-surface); box-shadow: 0 4px 16px var(--nav-button-shadow); }
.summary-icon, .category-icon, .tag-icon, .empty-icon { display: grid; place-items: center; flex: 0 0 auto; border-radius: 13px; background: var(--nav-active); color: var(--chrome-accent); }
.summary-icon { width: 42px; height: 42px; }
.summary-card div { display: grid; min-width: 0; }
.summary-card strong { font-size: 1.22rem; line-height: 1.1; }
.summary-card div span { overflow: hidden; color: var(--nav-muted); font-size: .76rem; text-overflow: ellipsis; white-space: nowrap; }
.workspace-card { overflow: hidden; border: 1px solid var(--nav-border); border-radius: 24px; background: var(--nav-surface); color: var(--nav-on-surface); box-shadow: 0 8px 28px var(--nav-button-shadow); }
.workspace-tabs { padding-inline: 14px; border-bottom: 1px solid var(--nav-border); }
.workspace-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 18px 20px; border-bottom: 1px solid var(--nav-border); }
.search-field { max-width: 430px; }
.restore-button { color: var(--nav-muted); }
.workspace-toolbar--tags p { max-width: 370px; margin: 0; color: var(--nav-muted); font-size: .78rem; line-height: 1.4; text-align: right; }
.category-list { padding: 0 20px 8px; }
.category-item { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 18px; min-height: 88px; border-bottom: 1px solid var(--nav-border); }
.category-item:last-child { border-bottom: 0; }
.category-icon { width: 44px; height: 44px; }
.category-main { min-width: 0; }
.category-title-row { display: flex; align-items: center; gap: 9px; }
.category-title-row h2 { overflow: hidden; margin: 0; font-size: .98rem; font-weight: 750; text-overflow: ellipsis; white-space: nowrap; }
.tag-chips { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }
.tag-chips span { padding: 3px 7px; border: 1px solid var(--nav-border); border-radius: 8px; color: var(--nav-muted); font-size: .7rem; line-height: 1.2; }
.state-panel { display: flex; align-items: center; justify-content: center; gap: 12px; min-height: 220px; color: var(--nav-muted); }
.state-panel--empty { flex-direction: column; text-align: center; }
.state-panel--empty strong { color: var(--nav-on-surface); }
.state-panel--empty > span:last-child { font-size: .82rem; }
.state-panel--error strong { color: rgb(var(--v-theme-error)); }
.empty-icon { width: 54px; height: 54px; margin-bottom: 4px; font-size: 1.55rem; }
.tag-actions :deep(.v-label) { font-size: .75rem; }
.tag-actions :deep(.v-selection-control:not(.v-selection-control--disabled):not(.v-selection-control--dirty) .v-switch__track) {
  background: var(--nav-muted);
  opacity: .8;
}
.tag-actions :deep(.v-selection-control:not(.v-selection-control--disabled):not(.v-selection-control--dirty) .v-switch__thumb) {
  background: var(--nav-on-surface);
}
.tag-actions :deep([aria-disabled="true"]), .workspace-toolbar--tags :deep([aria-disabled="true"]) { cursor: not-allowed; }
.tag-detail, .tag-save-status { min-block-size: 1.5em; line-height: 1.5; }
.tag-main .tag-save-status { color: var(--nav-on-surface); }
.tag-recovery { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 10px 20px; color: var(--nav-on-surface); }
.tag-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; }
.tag-dependencies { padding-inline-start: 20px; }
.tag-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; padding: 18px 20px 22px; }
.tag-item { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 11px; min-width: 0; min-height: 68px; padding: 10px 10px 10px 13px; border: 1px solid var(--nav-border); border-radius: 16px; background: var(--nav-active); }
.tag-icon { width: 36px; height: 36px; }
.tag-main { display: grid; min-width: 0; gap: 3px; }
.tag-main strong { overflow: hidden; font-size: .87rem; text-overflow: ellipsis; white-space: nowrap; }
.tag-main span { color: var(--nav-muted); font-size: .71rem; }
.dialog-card { overflow: hidden; border: 1px solid var(--nav-border); border-radius: 24px !important; background: var(--overlay-surface); color: var(--nav-on-surface); }
.dialog-card :deep(.v-card-title) { padding: 22px 24px 5px; font-family: var(--reader-display-font-family); font-size: 1.32rem; font-weight: 750; }
.dialog-card :deep(.v-card-subtitle) { padding: 0 24px 18px; color: var(--nav-muted); opacity: 1; }
.dialog-fields { display: grid; gap: 5px; padding: 8px 24px 10px !important; }
.dialog-card :deep(.v-card-actions) { padding: 14px 18px 18px; }
.confirm-card :deep(.v-card-text) { color: var(--nav-muted); line-height: 1.55; }
.confirm-card :deep(.v-card-text p) { margin: 0 0 10px; }
.confirm-card :deep(.v-card-text strong) { color: rgb(var(--v-theme-error)); }
@media (max-width: 720px) {
  .category-admin { padding: 26px 14px 60px !important; }
  .page-hero { align-items: stretch; flex-direction: column; gap: 18px; }
  .hero-action { align-self: flex-start; }
  .summary-grid { grid-template-columns: 1fr 1fr; gap: 8px; }
  .summary-card { justify-content: center; padding: 13px 8px; text-align: center; }
  .summary-icon { display: none; }
  .summary-card div span { font-size: .66rem; }
  .workspace-toolbar { align-items: stretch; flex-direction: column; }
  .search-field { max-width: none; }
  .restore-button { align-self: flex-start; }
  .workspace-toolbar--tags p { max-width: none; text-align: left; }
  .category-item { grid-template-columns: auto minmax(0, 1fr) auto; padding-block: 14px; }
  .tag-list { grid-template-columns: 1fr; }
  .tag-item { grid-template-columns: auto minmax(0, 1fr); }
  .tag-actions { grid-column: 2; justify-content: flex-start; }
  .tag-actions :deep(.v-label) { white-space: normal; }
  .tag-actions :deep(.v-switch) { flex: 1 1 130px; }
}
@media (max-width: 430px) {
  .page-hero h1 { font-size: 2rem; }
  .hero-action { width: 100%; }
  .summary-card strong { font-size: 1.05rem; }
  .category-list { padding-inline: 14px; }
  .category-item { gap: 10px; }
  .category-icon { width: 38px; height: 38px; }
  .tag-list { padding-inline: 14px; }
}
</style>
