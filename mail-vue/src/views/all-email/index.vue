<template>
  <div class="email-list-box">
    <emailScroll :page-rows="rows"
                 :page-loading="loading"
                 :email-delete="allEmailDelete"
                 :show-star="false"
                 show-user-info
                 show-status
                 actionLeft="4px"
                 :show-account-icon="false"
                 @jump="jumpContent"
                 @page-refresh="refresh"
                 @page-deleted="deleted"
                 @right-search="rightSearch"
                 :highlight-text="allEmailStore.searchParams.text"
                 type="all-email">
      <template #first>
        <button v-perm="'all-email:delete'" class="clear-trigger" :aria-label="t('clearEmail')" :title="t('clearEmail')" @click="openBathDelete">
          <Icon icon="fluent:broom-sparkle-16-regular" width="22" height="22"/>
        </button>
      </template>
      <template #count>
        <span v-if="total !== null" class="mail-total">{{ t('emailCount', {total}) }}</span>
        <el-button v-else link type="primary" :loading="counting" @click="showCount">{{ t('showMailCount') }}</el-button>
      </template>
      <template v-if="failedPage" #empty><span>{{ t('mailPageFailed') }}</span></template>
    </emailScroll>
    <nav class="mail-pages" :aria-label="t('mailPagination')">
      <div class="page-status" aria-live="polite">
        <el-button v-if="failedPage" link type="primary" @click="retry">{{ t('retryMailPage') }}</el-button>
        <el-button v-else-if="newMail" link type="primary" @click="refresh">{{ t('showNewMail') }}</el-button>
        <span v-else-if="openingId">{{ t('openingMail') }}</span>
      </div>
      <select v-model.number="size" :aria-label="t('mailPageSize')">
        <option v-for="n in [10, 20, 50]" :key="n" :value="n">{{ t('mailsPerPage', {n}) }}</option>
      </select>
      <el-button size="small" :disabled="loading || pageNumber === 1" @click="changePage(-1)">{{ t('prevMailPage') }}</el-button>
      <span aria-live="polite">{{ t('mailPageNumber', {n: pageNumber}) }}</span>
      <el-button size="small" :disabled="loading || !hasMore" @click="changePage(1)">{{ t('nextMailPage') }}</el-button>
    </nav>
    <el-dialog v-model="showBathDelete" :title="$t('clearEmail')" width="335"
               :close-on-click-modal="!clearLoading" :close-on-press-escape="!clearLoading" :show-close="!clearLoading"
               @closed="closedClear">
      <el-form class="clear-email" :disabled="clearLoading" @submit.prevent="batchDelete">
        <el-input v-model="clearParams.sendName" :placeholder="$t('sender')"/>
        <el-input v-model="clearParams.subject" :placeholder="$t('subject')"/>
        <el-input v-model="clearParams.sendEmail" :placeholder="$t('sendEmailAddress')"/>
        <el-input v-model="clearParams.toEmail" :placeholder="$t('toEmail')"/>
        <el-date-picker popper-class="my-date-picker"
                        v-model="clearTime"
                        type="daterange"
                        :teleported="false"
                        unlink-panels
                        :range-separator="t('to')"
                        size="default"
        />
        <div class="clear-button">
          <el-select v-model="clearParams.type" style="width: 200px">
            <el-option key="eq" :label="t('equal')" value="eq"/>
            <el-option key="left" :label="t('leading')" value="left"/>
            <el-option key="include" :label="t('include')" value="include"/>
          </el-select>
          <el-button :loading="clearLoading" type="primary" native-type="submit">{{ t(pendingClear ? 'continueClear' : 'clear') }}</el-button>
        </div>
        <span v-if="pendingClear" role="status">{{ t('clearedCount', {count: pendingClear.deleted, total: pendingClear.total}) }}</span>
        <span v-if="clearError" role="alert">{{ clearError }}</span>
      </el-form>
      <template #footer>
        <el-button link type="primary" :disabled="clearLoading" @click="showCleanupRules = true">{{ t('scheduledCleanup') }}</el-button>
      </template>
    </el-dialog>
    <cleanup-rules v-model="showCleanupRules"/>
  </div>
</template>

<script setup>
import emailScroll from "@/components/email-scroll/index.vue"
import CleanupRules from "./cleanup-rules.vue"
import {useMailPages} from "./use-mail-pages.js"
import {computed, defineOptions, reactive, ref, watch, onDeactivated} from "vue";
import {useAllEmailStore} from "@/store/all-email.js";
import {useEmailStore} from "@/store/email.js";
import {
  allEmailDelete,
  allEmailBatchDelete,
  getAllEmailPageDetail
} from "@/request/all-email.js";
import {Icon} from "@iconify/vue";
import router from "@/router/index.js";
import {useI18n} from 'vue-i18n';
import {toUtc} from "@/utils/day.js";

defineOptions({
  name: 'all-email'
})

const {t} = useI18n();
const emailStore = useEmailStore();
const allEmailStore = useAllEmailStore();
const filters = computed(() => {
  const {type: searchType, status, ...search} = allEmailStore.searchParams
  return {...search, searchType, type: status || 'all'}
})
const {size, rows, pageNumber, hasMore, loading, failedPage, newMail, total, counting,
  showCount, refresh, changePage, deleted, retry} = useMailPages(filters)
const clearTime = ref('')
const showBathDelete = ref(false)
const showCleanupRules = ref(false)
const clearLoading = ref(false)
const pendingClear = ref(null)
const clearError = ref('')

const clearParams = reactive({
  subject: '',
  sendEmail: '',
  sendName: '',
  toEmail: '',
  type: 'eq',
})

function resetClearParams() {
  clearParams.subject = ''
  clearParams.sendEmail = ''
  clearParams.sendName = ''
  clearParams.toEmail = ''
}

function closedClear() {
  resetClearParams()
  clearParams.type = 'eq'
  clearTime.value = null
  pendingClear.value = null
  clearError.value = ''
}

watch([clearParams, clearTime], () => {
  pendingClear.value = null
  clearError.value = ''
}, {deep: true})

function openBathDelete() {
  showBathDelete.value = true
}

async function batchDelete() {
  if (clearLoading.value) return
  clearLoading.value = true
  clearError.value = ''
  try {
    if (!pendingClear.value) {
      const filters = {...clearParams}
      if (clearTime.value?.length === 2) {
        const [start, end] = clearTime.value
        const lastSecond = new Date(end)
        lastSecond.setHours(23, 59, 59, 0)
        filters.startTime = toUtc(start).format('YYYY-MM-DD HH:mm:ss')
        filters.endTime = toUtc(lastSecond).format('YYYY-MM-DD HH:mm:ss')
      }
      const {total, nextBeforeId} = await allEmailBatchDelete({...filters, preview: true})
      if (!total) {
        ElMessage.info(t('noMessagesFound'))
        return
      }
      const confirmed = await ElMessageBox.confirm(t('confirmClearCount', {count: total}), {
        confirmButtonText: t('confirm'), cancelButtonText: t('cancel'), type: 'warning',
      }).then(() => true, () => false)
      if (!confirmed) return
      pendingClear.value = {filters, total, deleted: 0, nextBeforeId}
    }
    const progress = pendingClear.value
    while (progress.nextBeforeId !== null) {
      const page = await allEmailBatchDelete({...progress.filters, beforeId: progress.nextBeforeId})
      progress.deleted += page.deleted
      progress.nextBeforeId = page.nextBeforeId
    }
    ElMessage.success(t('clearSuccess'))
    showBathDelete.value = false
  } catch (error) {
    const status = error?.response?.status
    const ray = error?.response?.headers?.['cf-ray']
    clearError.value = typeof error?.code === 'number' && error.message ? error.message : t('clearRetry')
    if (status) clearError.value += ` (HTTP ${status}${ray ? ', Ray ID ' + ray : ''})`
  } finally {
    if (pendingClear.value) void refresh()
    clearLoading.value = false
  }
}

function rightSearch(type, value) {
  const typeMap = {name: 'sender', user: 'user', account: 'account'}
  allEmailStore.setSearchParams({
    text: value || '',
    type: typeMap[type] || 'subject',
    startDate: '',
    endDate: '',
  })
}

const openingId = ref(null)
let detailRequest = 0
function cancelOpen() {
  detailRequest++
  openingId.value = null
}
watch([filters, size, loading], cancelOpen)
onDeactivated(cancelOpen)

async function jumpContent({emailId}) {
  if (openingId.value === emailId || loading.value) return
  const request = ++detailRequest
  openingId.value = emailId
  try {
    const email = await getAllEmailPageDetail(emailId)
    if (request !== detailRequest) return
    emailStore.applyFullList([email])
    Object.assign(emailStore.contentData, {
      email: emailStore.toContentEmail(email), delType: 'physics', showStar: false, showReply: false, showUnread: false,
    })
    await router.push({name: 'content', params: {mailbox: 'all-mail'}})
  } catch (error) {
    if (request === detailRequest && error?.code === 404) deleted([emailId])
  } finally {
    if (request === detailRequest) openingId.value = null
  }
}

</script>
<style>

@media (max-width: 767px) {
  .el-date-range-picker .el-picker-panel__body {
    min-width: auto;

  }

  .my-date-picker::after {
    content: "";
    position: absolute; /* 脱离文档流，不会撑开 */
    left: 0;
    right: 0;
    height: 20px;
    background: transparent; /* 方便看效果 */
  }

  .el-date-range-picker__content {
    width: 100%;
  }

  .el-date-range-picker {
    width: 300px;
  }

  .el-tooltip .el-picker_popper {
    padding-bottom: 200px;
  }

  .el-date-range-picker__content.is-left {
    border-right: 0;
  }
}

</style>
<style scoped lang="scss">
.email-list-box {
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  height: 100%;
  width: 100%;
  overflow: hidden;
}

.mail-total {
  align-self: center;
}

.mail-pages {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 8px 15px;
  border-top: 1px solid var(--el-border-color-lighter);
  color: var(--el-text-color-regular);
  font-size: 13px;

  select {
    padding: 2px 4px;
    border: 1px solid var(--el-border-color);
    border-radius: var(--el-border-radius-base);
    background: var(--el-bg-color);
    color: inherit;
    font: inherit;
  }
  .el-button { margin: 0; }
}

.page-status {
  margin-right: auto;
  &:empty { display: none; }
}

.clear-email {
  display: flex;
  flex-direction: column;
  gap: 15px;
}

.clear-button {
  display: flex;
  align-items: center;
  gap: 15px;

  .el-button {
    width: 100%;
  }
}

:deep(.el-date-editor.el-input__wrapper) {
  width: 303px;
}

.clear-trigger {
  display: inline-flex;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
</style>
