import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const wildcardDelivery = sqliteTable('wildcard_delivery', {
	deliveryId: text('delivery_id').notNull(),
	recipient: text('recipient').notNull(),
	emailId: integer('email_id').notNull(),
}, table => [primaryKey({ columns: [table.deliveryId, table.recipient] })]);
