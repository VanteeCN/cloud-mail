<template>
  <el-dialog v-model="open" :title="t('scheduledCleanup')" width="min(490px, calc(100vw - 24px))"
             append-to-body align-center :show-close="!busy" :close-on-click-modal="!busy" :close-on-press-escape="!busy"
             @open="load" @closed="reset">
    <div class="rule-body" v-loading="loading">
      <template v-if="draft">
        <p class="hint">{{ t('cleanupMatchHint') }}</p>
        <el-form label-position="top" :disabled="busy" @submit.prevent="save">
          <div class="field-grid">
            <el-form-item v-for="field in fields" :key="field.key" :label="t(field.label)">
              <el-input v-model="draft.filters[field.key]" maxlength="256" clearable/>
            </el-form-item>
            <el-form-item :label="t('cleanupMatchType')">
              <el-select v-model="draft.filters.type">
                <el-option v-for="(label, value) in matchTypes" :key="value" :value="value" :label="t(label)"/>
              </el-select>
            </el-form-item>
            <el-form-item :label="t('cleanupFrequency')">
              <el-select v-model="draft.intervalHours">
                <el-option v-for="hours in [1, 6, 24]" :key="hours" :value="hours" :label="t(frequency[hours])"/>
              </el-select>
            </el-form-item>
            <el-form-item :label="t('cleanupMinAge')">
              <el-input-number v-model="draft.filters.minAgeDays" :min="0" :max="3650" :precision="0" controls-position="right"/>
            </el-form-item>
            <el-form-item :label="t('cleanupDelayMinutes')">
              <el-input-number v-model="draft.filters.minAgeMinutes" :min="0" :max="3650 * 24 * 60" :precision="0" controls-position="right"/>
            </el-form-item>
            <el-form-item :label="t('enableCleanupRule')">
              <el-switch v-model="draft.enabled"/>
            </el-form-item>
          </div>
        </el-form>
        <p v-if="previewTotal !== null" role="status">{{ t('cleanupMatches', {count: previewTotal}) }}</p>
      </template>
      <template v-else-if="!loading && loaded">
        <p v-if="!rules.length">{{ t('noCleanupRules') }}</p>
        <article v-for="rule in rules" :key="rule.id" class="rule">
          <div class="rule-header">
            <strong>{{ t(frequency[rule.intervalHours]) }}</strong>
            <el-tag size="small" :type="rule.enabled ? 'success' : 'info'">{{ t(rule.enabled ? 'enabled' : 'disabled') }}</el-tag>
          </div>
          <p>{{ describe(rule.filters) }}</p>
          <p v-if="rule.runAt" class="hint">{{ t('cleanupInProgress', {count: rule.runDeleted}) }}</p>
          <p v-else-if="rule.nextRunAt" class="hint">{{ t('cleanupNextRun', {time: date(rule.nextRunAt)}) }}</p>
          <p v-if="rule.lastRunAt" class="hint">{{ t('cleanupLastRun', {time: date(rule.lastRunAt), count: rule.lastDeleted}) }}</p>
          <div class="rule-actions">
            <el-button link type="primary" :disabled="busy" @click="edit(rule)">{{ t('change') }}</el-button>
            <el-button link type="danger" :disabled="busy" @click="remove(rule)">{{ t('delete') }}</el-button>
          </div>
        </article>
      </template>
      <p v-if="errorText" role="alert">{{ errorText }}</p>
    </div>
    <template #footer>
      <div class="rule-footer" v-if="draft">
        <el-button :disabled="busy" @click="cancelEdit">{{ t('cancel') }}</el-button>
        <el-button :disabled="busy || !hasCondition" @click="preview">{{ t('preview') }}</el-button>
        <el-button type="primary" :loading="busy" :disabled="!hasCondition" @click="save">{{ t('save') }}</el-button>
      </div>
      <el-button v-else-if="loaded" type="primary" :disabled="busy" @click="edit()">{{ t('addCleanupRule') }}</el-button>
      <el-button v-else-if="!loading" @click="load">{{ t('retry') }}</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { getCleanupRules, previewCleanupRule, saveCleanupRule, removeCleanupRule } from '@/request/all-email';
import { tzDayjs } from '@/utils/day';

const open = defineModel({type: Boolean});
const { t } = useI18n();
const fields = [
  {key: 'subject', label: 'subject'}, {key: 'sendName', label: 'sender'},
  {key: 'sendEmail', label: 'sendEmailAddress'}, {key: 'toEmail', label: 'toEmail'},
];
const frequency = {1: 'cleanupHourly', 6: 'cleanupSixHourly', 24: 'cleanupDaily'};
const matchTypes = {eq: 'equal', left: 'leading', include: 'include'};
const rules = ref([]);
const draft = ref(null);
const loading = ref(false);
const loaded = ref(false);
const busy = ref(false);
const errorText = ref('');
const previewTotal = ref(null);
const hasCondition = computed(() => {
  const filters = draft.value?.filters;
  return filters && Number.isInteger(filters.minAgeDays) && Number.isInteger(filters.minAgeMinutes) &&
      (filters.minAgeDays > 0 || filters.minAgeMinutes > 0 || fields.some(({key}) => filters[key]?.trim()));
});

watch(() => draft.value?.filters, () => { previewTotal.value = null; }, {deep: true});

function date(at) {
  return tzDayjs(at).format('YYYY-MM-DD HH:mm');
}

function describe(filters) {
  const terms = fields.filter(({key}) => filters[key]).map(({key, label}) =>
      t('cleanupTextCondition', {field: t(label), mode: t(matchTypes[filters.type]), value: filters[key]}));
  const {minAgeDays: days, minAgeMinutes: minutes} = filters;
  if (minutes) terms.push(t(days ? 'cleanupAgeDaysMinutes' : 'cleanupAgeMinutes', {days, minutes}));
  else if (days) terms.push(t('cleanupAgeCondition', {days}));
  return terms.join(' · ');
}

async function load() {
  loading.value = true;
  loaded.value = false;
  errorText.value = '';
  try {
    rules.value = await getCleanupRules();
    loaded.value = true;
  } catch (error) {
    errorText.value = error.message || t('reqFailErrorMsg');
  } finally {
    loading.value = false;
  }
}

function cancelEdit() {
  draft.value = null;
  previewTotal.value = null;
  errorText.value = '';
}

function reset() {
  cancelEdit();
  loaded.value = false;
  rules.value = [];
}

function edit(rule) {
  errorText.value = '';
  draft.value = rule ? {...rule, filters: {minAgeDays: 0, minAgeMinutes: 0, ...rule.filters}} : {
    id: crypto.randomUUID(), revision: 0, intervalHours: 1, enabled: false,
    filters: {subject: '', sendName: '', sendEmail: '', toEmail: '', type: 'include', minAgeDays: 0, minAgeMinutes: 0},
  };
}

async function perform(action) {
  if (busy.value) return;
  busy.value = true;
  errorText.value = '';
  try {
    await action();
  } catch (error) {
    if (error.code === 409) {
      cancelEdit();
      await load();
    }
    errorText.value = error.message || t('reqFailErrorMsg');
  } finally {
    busy.value = false;
  }
}

function preview() {
  return perform(async () => {
    previewTotal.value = (await previewCleanupRule(draft.value.filters)).total;
  });
}

function confirm(message) {
  return ElMessageBox.confirm(message, {type: 'warning', confirmButtonText: t('confirm'), cancelButtonText: t('cancel')})
      .then(() => true, () => false);
}

function save() {
  if (!hasCondition.value) return;
  return perform(async () => {
    if (draft.value.enabled) {
      previewTotal.value = (await previewCleanupRule(draft.value.filters)).total;
      if (!await confirm(t('confirmCleanupSchedule', {count: previewTotal.value, frequency: t(frequency[draft.value.intervalHours])}))) return;
    }
    await saveCleanupRule(draft.value);
    cancelEdit();
    await load();
    ElMessage.success(t('saveSuccessMsg'));
  });
}

function remove(rule) {
  return perform(async () => {
    if (!await confirm(t('confirmRemoveCleanupRule'))) return;
    await removeCleanupRule(rule);
    await load();
  });
}
</script>

<style scoped>
.rule-body { max-height: 64dvh; min-height: 40px; overflow-y: auto; overflow-wrap: anywhere; }
.rule-body p { margin: 0 0 8px; }
.hint { color: var(--el-text-color-secondary); }
.field-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0 12px; }
.field-grid :deep(.el-form-item) { min-width: 0; margin-bottom: 12px; }
.field-grid :deep(.el-input-number) { width: 100%; }
.rule + .rule { border-top: 1px solid var(--el-border-color-lighter); padding-top: 12px; margin-top: 12px; }
.rule-header, .rule-actions, .rule-footer { display: flex; align-items: center; gap: 10px; }
.rule-header { margin-bottom: 6px; }
.rule-actions, .rule-footer { justify-content: flex-end; }
.rule-actions .el-button, .rule-footer .el-button { margin: 0; }
</style>
