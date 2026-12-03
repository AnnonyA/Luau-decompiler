local holder = acquire()
local record = {
    first = require(Fields.first),
    extra = holder.selected,
    second = require(Fields.second),
    third = require(Fields.third),
    empty = {},
}
record.alias = record.first
return record
