import {computed, onActivated, onDeactivated, ref, shallowRef, watch} from 'vue'
import {getAllEmailCount, getAllEmailPage, getNewestAllEmail} from '@/request/all-email.js'
import {useSettingStore} from '@/store/setting.js'
import {allEmailWs} from '@/websocket/client.js'

export function useMailPages(filters) {
  const settings = useSettingStore()
  const size = ref(10)
  const rows = shallowRef([])
  const cursors = shallowRef([0])
  const pageNumber = computed(() => cursors.value.length)
  const hasMore = ref(false)
  const loading = ref(false)
  const failedPage = shallowRef(null)
  let failedThrough = 0
  const total = ref(null)
  const counting = ref(false)
  const newMail = ref(false)
  let pageRequest = 0
  let countRequest = 0
  let active = false
  let dirty = true
  let fetching = false
  let firstId = 0
  let checkedThrough = 0
  let probeTimer = null
  let probing = false
  let probePending = false
  let notifiedAfter = Infinity

  function invalidateCount() {
    countRequest++
    total.value = null
    counting.value = false
  }

  async function showCount() {
    if (counting.value || total.value !== null) return
    const request = ++countRequest
    counting.value = true
    try {
      const result = await getAllEmailCount(filters.value)
      if (request === countRequest) total.value = result.total
    } catch {
      // The request interceptor displays the error; the count button is available for retry.
    } finally {
      if (request === countRequest) counting.value = false
    }
  }

  async function loadPage(trail, {background = false, throughId = 0} = {}) {
    const request = ++pageRequest
    fetching = true
    loading.value = !background
    failedPage.value = null
    try {
      // A cleanup or a deletion can empty the last page while it is open.
      while (true) {
        const data = await getAllEmailPage({...filters.value, size: size.value, beforeId: trail.at(-1), throughId: throughId || undefined})
        if (request !== pageRequest) return false
        if (data.list.length || trail.length === 1) {
          cursors.value = trail
          rows.value = data.list
          hasMore.value = data.hasMore
          dirty = false
          if (trail.length === 1) {
            firstId = data.list[0]?.emailId ?? 0
            checkedThrough = Math.max(checkedThrough, firstId)
            if (!throughId) newMail.value = false
          }
          return true
        }
        trail = trail.slice(0, -1)
      }
    } catch {
      if (request === pageRequest) {
        failedPage.value = trail
        failedThrough = throughId
      }
      return false
    } finally {
      if (request === pageRequest) {
        fetching = false
        loading.value = false
        if (probePending) scheduleProbe()
      }
    }
  }

  async function refresh() {
    invalidateCount()
    if (await loadPage([0])) allEmailWs.retryNow()
  }

  function changePage(direction) {
    if (loading.value) return
    if (direction < 0 && pageNumber.value > 1) return loadPage(cursors.value.slice(0, -1), {throughId: firstId})
    if (direction > 0 && hasMore.value) return loadPage([...cursors.value, rows.value.at(-1).emailId])
  }

  function deleted(ids) {
    invalidateCount()
    if (!rows.value.some(row => ids.includes(row.emailId))) return
    dirty = true
    if (active) void loadPage(cursors.value)
  }

  watch([filters, size], () => {
    invalidateCount()
    rows.value = []
    cursors.value = [0]
    hasMore.value = false
    newMail.value = false
    failedPage.value = null
    firstId = checkedThrough = 0
    notifiedAfter = Infinity
    dirty = true
    if (active) void loadPage([0])
  })

  function scheduleProbe(message) {
    if (!active || !(settings.settings.autoRefresh > 1)) return
    if (message?.emailId) notifiedAfter = Math.min(notifiedAfter, Math.max(firstId, message.emailId - 1))
    probePending = true
    if (probeTimer === null && !probing && !fetching && !dirty) {
      probeTimer = window.setTimeout(checkNewest, 150)
    }
  }

  async function checkNewest() {
    probeTimer = null
    if (!active || fetching || dirty || !(settings.settings.autoRefresh > 1)) return
    probePending = false
    probing = true
    const request = pageRequest
    const notified = notifiedAfter
    const afterId = Math.min(checkedThrough, notifiedAfter)
    notifiedAfter = Infinity
    try {
      const result = await getNewestAllEmail({...filters.value, afterId})
      if (request !== pageRequest) {
        notifiedAfter = Math.min(notifiedAfter, notified)
        scheduleProbe()
        return
      }
      checkedThrough = Math.max(checkedThrough, result.throughId)
      if (result.emailId !== null) {
        invalidateCount()
        newMail.value = true
        if (pageNumber.value === 1 && !failedPage.value) await loadPage([0], {background: true})
      }
    } catch (error) {
      notifiedAfter = Math.min(notifiedAfter, notified)
      if (active && request === pageRequest && [401, 403].includes(error?.code)) settings.settings.autoRefresh = 0
    } finally {
      probing = false
      if (probePending) scheduleProbe()
    }
  }

  onActivated(() => {
    active = true
    allEmailWs.start({getRefreshInterval: () => settings.settings.autoRefresh, onMessage: scheduleProbe, onReconnect: scheduleProbe})
    if (dirty) void loadPage(cursors.value)
    else scheduleProbe()
  })

  onDeactivated(() => {
    active = false
    pageRequest++
    if (fetching) dirty = true
    fetching = loading.value = probePending = false
    notifiedAfter = Infinity
    window.clearTimeout(probeTimer)
    probeTimer = null
    allEmailWs.stop()
  })

  watch(() => settings.settings.autoRefresh, () => {
    if (!active) return
    allEmailWs.sync()
    scheduleProbe()
  })

  return {size, rows, pageNumber, hasMore, loading, failedPage, newMail, total, counting,
    showCount, refresh, changePage, deleted, retry: () => loadPage(failedPage.value, {throughId: failedThrough})}
}
