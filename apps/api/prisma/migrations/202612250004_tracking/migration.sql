CREATE INDEX tracking_unpublished ON "OutboxEvent"("createdAt", id)
WHERE "publishedAt" IS NULL AND topic IN ('order.status_changed', 'dispatch.assigned');
