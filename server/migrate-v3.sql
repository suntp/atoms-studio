ALTER TABLE runs ADD COLUMN delivery_json TEXT CHECK (delivery_json IS NULL OR json_valid(delivery_json));
ALTER TABLE runs ADD COLUMN report_body TEXT;

UPDATE visitors
SET preferences_json=json_insert(preferences_json,'$.installed[#]','deepReports')
WHERE json_type(preferences_json,'$.installed')='array'
AND NOT EXISTS (SELECT 1 FROM json_each(preferences_json,'$.installed') WHERE value='deepReports');
