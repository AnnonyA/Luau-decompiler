local record = Box.finish({
    first = require(Fields.first),
    second = require(Fields.second),
    third = require(Fields.third),
})
record.alias = record.first
return record
