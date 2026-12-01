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

export function allEmailLatest(emailId, exclusions) {
    return http.get('/allEmail/latest', {params: {emailId, ...exclusions}, noMsg: true, timeout: 35 * 1000})
}
