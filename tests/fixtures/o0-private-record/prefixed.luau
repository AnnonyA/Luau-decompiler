local record = {
    version = { major = 0, minor = 4, isRelease = false },
    first = require(Fields.first),
    second = require(Fields.group.second),
    third = require(Fields.third),
}
record.alias = record.first
return record
