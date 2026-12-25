-- Media ids of the product's photos in display order (the first is the cover), comma-separated: at most 8 UUIDs.
ALTER TABLE products ADD COLUMN image_ids VARCHAR(295) DEFAULT '' NOT NULL;
