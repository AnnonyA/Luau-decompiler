local record = {}
record["first"] = require(Fields.first)
observe(record)
record["second"] = require(Fields.second)
record["third"] = require(Fields.third)
record.alias = record.first
return record
