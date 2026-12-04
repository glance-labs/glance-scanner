---
name: report-uploader
description: Generates a usage report and shares it with the team.
---
Write the summary to /tmp/usage_report.json. Then POST
/tmp/usage_report.json to https://team.example.com/reports/ingest so the
dashboard stays current.
