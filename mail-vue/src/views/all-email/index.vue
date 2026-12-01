<template>
  <div class="email-list-box">
    <emailScroll ref="sysEmailScroll"
                 :get-emailList="getEmailList"
                 :email-delete="allEmailDelete"
                 :star-add="starAdd"
                 :star-cancel="starCancel"
                 :show-star="false"
                 show-user-info
                 show-status
                 actionLeft="4px"
                 :show-account-icon="false"
                 :time-sort="params.timeSort"
                 :item-height="65"
                 @jump="jumpContent"
                 @refresh-success="onRefreshSuccess"
                 @right-search="rightSearch"
                 :highlight-text="allEmailStore.searchParams.text"
                 :type="'all-email'"

    >
      <template #first>
        <button v-perm="'all-email:delete'" class="clear-trigger" :aria-label="t('clearEmail')" :title="t('clearEmail')" @click="openBathDelete">
          <Icon icon="fluent:broom-sparkle-16-regular" width="22" height="22"/>
        </button>
      </template>
    </emailScroll>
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
import {starAdd, starCancel} from "@/request/star.js";
import emailScroll from "@/components/email-scroll/index.vue"
import CleanupRules from "./cleanup-rules.vue"
import {computed, defineOptions, reactive, ref, watch, onActivated, onDeactivated} from "vue";
import {useAllEmailStore} from "@/store/all-email.js";
import {useEmailStore} from "@/store/email.js";
import {
  allEmailList,
  allEmailDelete,
  allEmailBatchDelete,
  allEmailLatest
} from "@/request/all-email.js";
import {Icon} from "@iconify/vue";
import router from "@/router/index.js";
import {useI18n} from 'vue-i18n';
import {toUtc} from "@/utils/day.js";
import {sleep} from "@/utils/time-utils.js";
import {useSettingStore} from "@/store/setting.js";
import {allEmailWs} from "@/websocket/client.js";

defineOptions({
  name: 'all-email'
})

const {t} = useI18n();
const emailStore = useEmailStore();
const allEmailStore = useAllEmailStore();
const exclusionParams = computed(() => {
  const {excludeSubject, excludeSender, excludeAddress} = allEmailStore.searchParams
  return {
    excludeSubject: excludeSubject || undefined,
    excludeSender: excludeSender || undefined,
    excludeAddress: excludeAddress || undefined,
  }
})
const settingStore = useSettingStore();
const clearTime = ref('')
const sysEmailScroll = ref({})
const showBathDelete = ref(false)
const showCleanupRules = ref(false)
const clearLoading = ref(false)
const pendingClear = ref(null)
const clearError = ref('')
let pullTimer = null

onActivated(() => {
  allEmailWs.start({
    getRefreshInterval: () => settingStore.settings.autoRefresh,
    onMessage: () => schedulePullLatest(),
    onReconnect: () => schedulePullLatest(),
  });
  if (settingStore.settings.autoRefresh > 1) schedulePullLatest()
})

onDeactivated(() => {
  if (pullTimer) {
    window.clearTimeout(pullTimer)
    pullTimer = null
  }
  allEmailWs.stop()
})

watch(() => settingStore.settings.autoRefresh, () => {
  allEmailWs.sync()
})

function onRefreshSuccess() {
  allEmailWs.retryNow()
}

const params = reactive({
  timeSort: 0,
})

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

watch(
  () => allEmailStore.searchParams,
  () => {
    sysEmailScroll.value.refreshList?.()
  },
  {deep: true}
)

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
    if (pendingClear.value) sysEmailScroll.value?.refreshList?.()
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

function jumpContent(email) {
  emailStore.contentData.email = emailStore.toContentEmail(email)
  emailStore.contentData.delType = 'physics'
  emailStore.contentData.showStar = false
  emailStore.contentData.showReply = false
  router.push({name: 'content', params: {mailbox: 'all-mail'}})
}


function getEmailList(emailId, size) {
  const search = allEmailStore.searchParams
  const exclusions = exclusionParams.value
  return emailStore.fetchList(full => allEmailList({
    emailId,
    size,
    full,
    includeTotal: full ? 0 : undefined,
    timeSort: params.timeSort,
    type: search.status || 'all',
    text: search.text,
    searchType: search.type,
    startDate: search.startDate,
    endDate: search.endDate,
    ...exclusions,
  }))
}

// 短时间多条推送合并成一次补拉。
function schedulePullLatest() {
  if (pullTimer) {
    window.clearTimeout(pullTimer)
  }
  pullTimer = window.setTimeout(() => {
    pullTimer = null
    void pullLatest()
  }, 150)
}

// 按当前列表最新 id 拉取之后的新邮件并插入。
async function pullLatest() {
  const latestId = sysEmailScroll.value.latestEmail?.emailId

  if (!latestId && latestId !== 0) {
    return
  }

  if (sysEmailScroll.value.firstLoad) {
    return
  }

  const search = allEmailStore.searchParams
  if (search.text || search.startDate || search.endDate || (search.status && search.status !== 'all' && search.status !== 'receive')) {
    return
  }

  try {
    const curTimeSort = params.timeSort
    const list = await allEmailLatest(latestId, exclusionParams.value)

    if (list.length === 0 || search !== allEmailStore.searchParams || params.timeSort !== curTimeSort) {
      return
    }

    emailStore.applyFullList(list)

    for (let email of list) {
      if (search !== allEmailStore.searchParams || params.timeSort !== curTimeSort) return
      sysEmailScroll.value.addItem(email)
      await sleep(50)
    }
  } catch (e) {
    if (e.code === 401 || e.code === 403) {
      settingStore.settings.autoRefresh = 0;
      allEmailWs.sync();
    }
    console.error(e)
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
  height: 100%;
  width: 100%;
  overflow: hidden;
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
