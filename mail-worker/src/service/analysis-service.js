import analysisDao from '../dao/analysis-dao';
import orm from '../entity/orm';
import email from '../entity/email';
import { desc, count, eq, and, ne, isNotNull } from 'drizzle-orm';
import { emailConst } from '../const/entity-const';
import kvConst from '../const/kv-const';
import dayjs from 'dayjs';
import { toUtc } from '../utils/date-uitil';

const ANALYSIS_CACHE_TTL_SECONDS = 30 * 60;

const analysisService = {

	async echarts(c, params) {
		const timeZone = params.timeZone || 'UTC';
		const [charts, daySendTotal] = await Promise.all([
			this.getEchartsStats(c, timeZone),
			c.env.kv.get(kvConst.SEND_DAY_COUNT + dayjs().format('YYYY-MM-DD')),
		]);
		return { ...charts, daySendTotal: Number(daySendTotal || 0) };
	},

	async getEchartsStats(c, timeZone) {
		if (c.env.analysis_cache === false || c.env.analysis_cache === 'false') {
			return this.queryEcharts(c, timeZone);
		}

		const localDay = toUtc().tz(timeZone).format('YYYY-MM-DD');
		const cacheKey = `${kvConst.ANALYSIS_ECHARTS}${encodeURIComponent(timeZone)}:${localDay}`;
		const cached = await c.env.kv.get(cacheKey, { type: 'json' }).catch(() => null);
		if (cached) return cached;

		const charts = await this.queryEcharts(c, timeZone);
		await c.env.kv.put(cacheKey, JSON.stringify(charts), {
			expirationTtl: ANALYSIS_CACHE_TTL_SECONDS,
		}).catch(error => console.warn('Could not cache analysis stats', error));
		return charts;
	},

	async queryEcharts(c, timeZone) {
		let utcDate = toUtc().startOf('day');

		let localDate = utcDate.tz(timeZone);

		utcDate = dayjs(utcDate.format('YYYY-MM-DD HH:mm:ss'))

		localDate = dayjs(localDate.format('YYYY-MM-DD HH:mm:ss'))

		//获取时差
		const diffHours = localDate.diff(utcDate, 'hour',true);


		const [
			numberCount,
			nameRatio,
			userDayCountRaw,
			receiveDayCountRaw,
			sendDayCountRaw
		] = await Promise.all([
			analysisDao.numberCount(c),

			orm(c)
				.select({ name: email.name, total: count() })
				.from(email)
				.where(and(eq(email.type, emailConst.type.RECEIVE), isNotNull(email.name),ne(email.name,'noreply'), ne(email.name,'')))
				.groupBy(email.name)
				.orderBy(desc(count()))
				.limit(6),


			analysisDao.userDayCount(c, diffHours),
			analysisDao.receiveDayCount(c, diffHours),
			analysisDao.sendDayCount(c, diffHours),
		]);


		const userDayCount = this.filterEmptyDay(userDayCountRaw, timeZone);
		const receiveDayCount = this.filterEmptyDay(receiveDayCountRaw, timeZone);
		const sendDayCount = this.filterEmptyDay(sendDayCountRaw, timeZone);

		return {
			numberCount,
			userDayCount,
			receiveRatio: {
				nameRatio
			},
			emailDayCount: {
				receiveDayCount,
				sendDayCount
			}
		};
	},

	filterEmptyDay(data, timeZone) {
		const today = toUtc().tz(timeZone).subtract(1, 'day');
		const previousDays = Array.from({ length: 15 }, (_, i) => {
			return today.subtract(i, 'day').format('YYYY-MM-DD');
		}).reverse();

		return  previousDays.map(day => {
			const index = data.findIndex(item => item.date === day)
			const total = index > - 1 ? data[index].total : 0
			return {date: day,total}
		})

	}
}

export default  analysisService
