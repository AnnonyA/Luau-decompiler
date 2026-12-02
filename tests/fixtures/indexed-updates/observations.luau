local trace = {}
local items = setmetatable({}, {
    __index = function(_, name)
        trace[#trace + 1] = "get:" .. name
        return 9
    end,
    __newindex = function(_, name, amount)
        trace[#trace + 1] = "set:" .. name .. ":" .. amount
    end,
})
local holder = setmetatable({}, {
    __index = function(_, name)
        trace[#trace + 1] = "base:" .. name
        return items
    end,
})
local function rhs()
    trace[#trace + 1] = "rhs"
    return 2
end
local function update(owner, key)
    owner.items[key] ^= rhs()
    owner.items[key] //= rhs()
end
update(holder, "a")
local key = "old"
local rows = { old = 6, new = 8 }
local function changeKey()
    key = "new"
    return 1
end
rows[key] = rows[key] + changeKey()
print(table.concat(trace, ","), key, rows.old, rows.new)
return trace, rows, key
