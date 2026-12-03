local record = {
    first = require(Fields.first),
    second = require(Fields.group.second),
    third = require(Fields.third),
}
record.alias = record.first
return record
