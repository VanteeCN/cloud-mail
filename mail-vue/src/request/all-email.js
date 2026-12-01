import http from '@/axios/index.js';

export function allEmailList(params) {
    return http.get('/allEmail/list', {params: {...params}})
}

export function allEmailDelete(emailIds) {
    return http.delete('/allEmail/delete?emailIds=' + emailIds)
}

export function allEmailBatchDelete(params) {
    return http.post('/allEmail/batchDelete', params, {handleTransportError: true})
}

const cleanupRulesPath = '/allEmail/cleanupRules'

export function getCleanupRules() {
    return http.get(cleanupRulesPath)
}

export function previewCleanupRule(filters) {
    return http.post(cleanupRulesPath + '/preview', filters)
}

export function saveCleanupRule({id, revision, filters, intervalHours, enabled}) {
    return http.put(cleanupRulesPath + '/' + id, {revision, filters, intervalHours, enabled})
}

export function removeCleanupRule({id, revision}) {
    return http.delete(cleanupRulesPath + '/' + id, {params: {revision}})
}

export function allEmailLatest(emailId, exclusions) {
    return http.get('/allEmail/latest', {params: {emailId, ...exclusions}, noMsg: true, timeout: 35 * 1000})
}
