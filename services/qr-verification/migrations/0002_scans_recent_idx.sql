-- LogScan looks up a code's latest scan on every public request.
CREATE INDEX scans_qr_code_scanned_at_idx ON scans (qr_code, scanned_at);
DROP INDEX scans_qr_code_idx;
