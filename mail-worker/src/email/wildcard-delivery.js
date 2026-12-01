import { and, eq, sql } from 'drizzle-orm';
import { att } from '../entity/att';
import email from '../entity/email';
import orm from '../entity/orm';
import { wildcardDelivery } from '../entity/wildcard-delivery';
import attService from '../service/att-service';

// Keep each insert within D1's 100 bound parameters, including the recipient lookup.
const attachmentsPerStatement = 5;

function deliveryFilter(deliveryId, recipient) {
	return and(eq(wildcardDelivery.deliveryId, deliveryId), eq(wildcardDelivery.recipient, recipient));
}

export async function isWildcardDeliveryRecorded(c, deliveryId, recipient) {
	const delivery = await orm(c).select({ emailId: wildcardDelivery.emailId })
		.from(wildcardDelivery)
		.where(deliveryFilter(deliveryId, recipient))
		.get();
	return Boolean(delivery);
}

export async function saveWildcardDelivery(c, deliveryId, params, attachments) {
	const recipient = params.toEmail;
	if (await isWildcardDeliveryRecorded(c, deliveryId, recipient)) return null;

	await attService.putAttachmentObjects(c, attachments);

	const db = orm(c);
	const statements = [
		db.insert(email).values(params).returning(),
		db.insert(wildcardDelivery).values({ deliveryId, recipient, emailId: sql`last_insert_rowid()` }),
	];
	const emailId = sql`(${db.select({ emailId: wildcardDelivery.emailId })
		.from(wildcardDelivery).where(deliveryFilter(deliveryId, recipient))})`;
	for (let index = 0; index < attachments.length; index += attachmentsPerStatement) {
		const rows = attachments.slice(index, index + attachmentsPerStatement).map(attachment => ({
			...attachment,
			emailId,
			userId: params.userId,
			accountId: params.accountId,
		}));
		statements.push(db.insert(att).values(rows));
	}

	try {
		const [insertedEmails] = await db.batch(statements);
		return insertedEmails[0];
	} catch (error) {
		// A concurrent retry can win the receipt insert. D1 rolls back the losing batch.
		if (await isWildcardDeliveryRecorded(c, deliveryId, recipient)) return null;
		throw error;
	}
}
