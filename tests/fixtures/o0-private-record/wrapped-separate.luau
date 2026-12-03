local convert = Box.finish
local data = {
    first = require(Fields.first),
    second = require(Fields.second),
    third = require(Fields.third),
}
observe(data)
local record = convert(data)
record.alias = record.first
return record
