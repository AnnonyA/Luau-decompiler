local cell = 10
local key = "before"
local function bump()
    cell += 4
    key = "after"
    return cell
end
print("prelude", cell, bump())
local t = {y = cell, [key] = cell}
local n = cell - bump()
print("snapshot", t.y, t.after, cell, n)
local function nested()
    local record = {y = cell, [key] = cell}
    local next = bump()
    return record, next
end
local record, current = nested()
print("nested", record.y, record.after, current)
