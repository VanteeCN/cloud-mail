import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

export default defineWorkersConfig({
	test: {
		include: ['test/all-email-page.test.js'],
		poolOptions: { workers: { miniflare: {
			compatibilityDate: '2025-03-10', compatibilityFlags: ['nodejs_compat'], d1Databases: ['db'],
		} } },
	},
});
