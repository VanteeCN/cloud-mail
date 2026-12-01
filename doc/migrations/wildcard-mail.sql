CREATE TABLE IF NOT EXISTS wildcard_delivery (
  delivery_id TEXT NOT NULL,
  recipient TEXT NOT NULL,
  email_id INTEGER NOT NULL,
  PRIMARY KEY (delivery_id, recipient)
);
