import { defineStore } from 'pinia'

export const useAllEmailStore = defineStore('all-email', {
    state: () => ({
        searchParams: {
            text: '',
            type: 'subject',
            startDate: '',
            endDate: '',
            status: 'all',
            excludeSubject: '',
            excludeSender: '',
            excludeAddress: '',
        },
    }),
    actions: {
        setSearchParams(params) {
            this.searchParams = {
                ...this.searchParams,
                ...params,
            }
        },
    },
})
